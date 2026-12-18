/**
 * ObsiForge API (Vercel Functions, free Hobby plan)
 *
 * Holds the Neon DATABASE_URL and JWT_SECRET as server-side secrets so the
 * desktop app never ships database credentials. The password hashing scheme is
 * identical to the old client-side one, so existing accounts keep working.
 *
 * Environment variables (set in the Vercel project settings):
 *   DATABASE_URL  Neon connection string
 *   JWT_SECRET    long random string (32+ chars)
 */
import { neon } from '@neondatabase/serverless';

export interface Env {
  DATABASE_URL: string;
  JWT_SECRET: string;
}

type Role = 'owner' | 'admin' | 'operator';
interface Session {
  uid: number;
  username: string;
  role: Role;
  exp: number;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const ALLOWED_CONFIGS = new Set(['oracle_cloud', 'servers_registry']);
const MAX_BLOB_BYTES = 512 * 1024;

const enc = new TextEncoder();

// ---------- helpers ----------
const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Access-Control-Max-Age': '86400'
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS }
  });
}

function fail(message: string, status = 400): Response {
  return json({ success: false, message }, status);
}

const toHex = (buf: ArrayBuffer | Uint8Array) =>
  Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return toHex(a);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Same PBKDF2 parameters as the legacy client hashPassword(), so old rows verify. */
async function hashPassword(password: string, salt: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password + salt), { name: 'PBKDF2' }, false, [
    'deriveBits'
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return toHex(bits);
}

const b64url = (data: string | Uint8Array) => {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  let s = '';
  bytes.forEach(b => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign'
  ]);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}

async function signToken(env: Env, s: Omit<Session, 'exp'>): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...s, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS }));
  return `${header}.${body}.${await hmac(env.JWT_SECRET, `${header}.${body}`)}`;
}

async function verifyToken(env: Env, token: string): Promise<Session | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = await hmac(env.JWT_SECRET, `${parts[0]}.${parts[1]}`);
  if (!safeEqual(expected, parts[2])) return null;
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))) as Session;
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

async function readBody(req: Request): Promise<Record<string, any>> {
  try {
    const text = await req.text();
    if (text.length > MAX_BLOB_BYTES + 4096) return {};
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

// ---------- schema ----------
let schemaReady: Promise<void> | null = null;

function ensureSchema(env: Env): Promise<void> {
  if (!schemaReady) {
    const sql = neon(env.DATABASE_URL);
    schemaReady = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS obsiforge_users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(64) UNIQUE NOT NULL,
        email VARCHAR(128) UNIQUE NOT NULL,
        password_hash VARCHAR(128) NOT NULL,
        salt VARCHAR(64) NOT NULL,
        role VARCHAR(32) DEFAULT 'operator',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        last_login TIMESTAMP,
        is_active BOOLEAN DEFAULT TRUE
      )`;
      await sql`ALTER TABLE obsiforge_users ADD COLUMN IF NOT EXISTS failed_count INT DEFAULT 0`;
      await sql`ALTER TABLE obsiforge_users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP`;
      await sql`CREATE TABLE IF NOT EXISTS obsiforge_audit_logs (
        id SERIAL PRIMARY KEY,
        username VARCHAR(64) NOT NULL,
        action VARCHAR(64) NOT NULL,
        details TEXT,
        ip_address VARCHAR(45),
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`;
      await sql`CREATE TABLE IF NOT EXISTS obsiforge_cloud_configs (
        id SERIAL PRIMARY KEY,
        username VARCHAR(64) NOT NULL,
        config_name VARCHAR(64) DEFAULT 'oracle_cloud',
        encrypted_payload TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(username, config_name)
      )`;
    })().catch(err => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function audit(env: Env, req: Request, username: string, action: string, details: string) {
  try {
    const sql = neon(env.DATABASE_URL);
    const ip = req.headers.get('CF-Connecting-IP') || '';
    await sql`INSERT INTO obsiforge_audit_logs (username, action, details, ip_address)
      VALUES (${username.slice(0, 64)}, ${action.slice(0, 64)}, ${details.slice(0, 1000)}, ${ip.slice(0, 45)})`;
  } catch (e) {
    console.warn('audit failed', e);
  }
}

const publicUser = (r: any) => ({
  id: r.id,
  username: r.username,
  email: r.email,
  role: r.role as Role,
  createdAt: r.created_at,
  lastLogin: r.last_login ?? undefined
});

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- handlers ----------
async function register(env: Env, req: Request): Promise<Response> {
  const b = await readBody(req);
  const username = String(b.username || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!USERNAME_RE.test(username)) return fail('Username must be 3-32 characters (letters, numbers, . _ -).');
  if (!EMAIL_RE.test(email) || email.length > 128) return fail('A valid email is required.');
  if (password.length < 8 || password.length > 256) return fail('Password must be at least 8 characters long.');

  const sql = neon(env.DATABASE_URL);
  const salt = randomHex(16);
  const hash = await hashPassword(password, salt);
  try {
    // Role is decided atomically in the same statement: first account becomes owner.
    const rows = await sql`
      INSERT INTO obsiforge_users (username, email, password_hash, salt, role)
      VALUES (${username}, ${email}, ${hash}, ${salt},
        (SELECT CASE WHEN count(*) = 0 THEN 'owner' ELSE 'operator' END FROM obsiforge_users))
      RETURNING id, username, email, role, created_at, last_login`;
    const user = publicUser(rows[0]);
    await audit(env, req, user.username, 'USER_REGISTER', `Account created with role [${user.role}]`);
    const token = await signToken(env, { uid: user.id, username: user.username, role: user.role });
    return json({ success: true, token, user });
  } catch (e: any) {
    if (/duplicate key|unique constraint/i.test(e?.message || '')) {
      return fail('Username or email already exists.', 409);
    }
    console.error(e);
    return fail('Registration failed.', 500);
  }
}

async function login(env: Env, req: Request): Promise<Response> {
  const b = await readBody(req);
  const identifier = String(b.identifier || '').trim();
  const password = String(b.password || '');
  if (!identifier || !password || password.length > 256) return fail('Invalid credentials entered.', 401);

  const sql = neon(env.DATABASE_URL);
  const rows = await sql`
    SELECT id, username, email, password_hash, salt, role, is_active, created_at, last_login,
           failed_count, locked_until
    FROM obsiforge_users
    WHERE LOWER(username) = LOWER(${identifier}) OR LOWER(email) = LOWER(${identifier})
    LIMIT 1`;
  if (!rows.length) {
    // Burn comparable time to blunt user-enumeration via timing.
    await hashPassword(password, 'unknown-user-salt');
    return fail('Invalid credentials entered.', 401);
  }
  const u = rows[0];

  if (u.locked_until && new Date(u.locked_until + 'Z').getTime() > Date.now()) {
    const mins = Math.ceil((new Date(u.locked_until + 'Z').getTime() - Date.now()) / 60000);
    return fail(`Account locked after ${MAX_FAILED} failed attempts. Retry in ${mins} minute(s).`, 429);
  }
  if (!u.is_active) return fail('Account is deactivated. Contact the server owner.', 403);

  const calc = await hashPassword(password, u.salt);
  if (!safeEqual(calc, u.password_hash)) {
    const failed = (u.failed_count || 0) + 1;
    if (failed >= MAX_FAILED) {
      await sql`UPDATE obsiforge_users SET failed_count = 0,
        locked_until = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + (${LOCK_MINUTES} * INTERVAL '1 minute')
        WHERE id = ${u.id}`;
    } else {
      await sql`UPDATE obsiforge_users SET failed_count = ${failed} WHERE id = ${u.id}`;
    }
    await audit(env, req, u.username, 'LOGIN_FAILED', 'Invalid password');
    return fail('Invalid credentials entered.', 401);
  }

  await sql`UPDATE obsiforge_users SET failed_count = 0, locked_until = NULL, last_login = CURRENT_TIMESTAMP
    WHERE id = ${u.id}`;
  const user = publicUser({ ...u, last_login: new Date().toISOString() });
  await audit(env, req, user.username, 'USER_LOGIN', 'Successful authentication');
  const token = await signToken(env, { uid: user.id, username: user.username, role: user.role });
  return json({ success: true, token, user });
}

async function authed(env: Env, req: Request): Promise<Session | null> {
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return null;
  return verifyToken(env, h.slice(7));
}

async function changePassword(env: Env, req: Request, s: Session): Promise<Response> {
  const b = await readBody(req);
  const oldPw = String(b.oldPassword || '');
  const newPw = String(b.newPassword || '');
  if (newPw.length < 8 || newPw.length > 256) return fail('Password must be at least 8 characters long.');
  const sql = neon(env.DATABASE_URL);
  const rows = await sql`SELECT password_hash, salt FROM obsiforge_users WHERE id = ${s.uid} LIMIT 1`;
  if (!rows.length) return fail('User not found.', 404);
  if (!safeEqual(await hashPassword(oldPw, rows[0].salt), rows[0].password_hash)) {
    return fail('Current password does not match.', 401);
  }
  const salt = randomHex(16);
  const hash = await hashPassword(newPw, salt);
  await sql`UPDATE obsiforge_users SET password_hash = ${hash}, salt = ${salt} WHERE id = ${s.uid}`;
  await audit(env, req, s.username, 'PASSWORD_CHANGE', 'Password was updated');
  return json({ success: true, message: 'Password updated successfully!' });
}

async function updateProfile(env: Env, req: Request, s: Session): Promise<Response> {
  const b = await readBody(req);
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 128) return fail('A valid email is required.');
  const sql = neon(env.DATABASE_URL);
  try {
    const rows = await sql`UPDATE obsiforge_users SET email = ${email} WHERE id = ${s.uid}
      RETURNING id, username, email, role, created_at, last_login`;
    await audit(env, req, s.username, 'PROFILE_UPDATE', 'Email updated');
    return json({ success: true, message: 'Profile details saved!', user: publicUser(rows[0]) });
  } catch (e: any) {
    if (/duplicate key|unique constraint/i.test(e?.message || '')) return fail('Email already in use.', 409);
    return fail('Error saving profile.', 500);
  }
}

async function listAudit(env: Env, url: URL, s: Session): Promise<Response> {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '25', 10) || 25, 1), 200);
  const sql = neon(env.DATABASE_URL);
  const privileged = s.role === 'owner' || s.role === 'admin';
  // Non-admins only ever see their own activity.
  const rows = privileged
    ? await sql`SELECT id, username, action, details,
        to_char(timestamp at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS iso_time
        FROM obsiforge_audit_logs ORDER BY id DESC LIMIT ${limit}`
    : await sql`SELECT id, username, action, details,
        to_char(timestamp at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS iso_time
        FROM obsiforge_audit_logs WHERE username = ${s.username} ORDER BY id DESC LIMIT ${limit}`;
  return json({
    success: true,
    logs: rows.map(r => ({
      id: r.id,
      username: r.username,
      action: r.action,
      details: r.details,
      timestamp: r.iso_time
    }))
  });
}

async function getConfig(env: Env, name: string, s: Session): Promise<Response> {
  if (!ALLOWED_CONFIGS.has(name)) return fail('Unknown config.', 404);
  const sql = neon(env.DATABASE_URL);
  const rows = await sql`SELECT encrypted_payload FROM obsiforge_cloud_configs
    WHERE username = ${s.username} AND config_name = ${name} LIMIT 1`;
  return json({ success: true, payload: rows.length ? rows[0].encrypted_payload : null });
}

async function putConfig(env: Env, req: Request, name: string, s: Session): Promise<Response> {
  if (!ALLOWED_CONFIGS.has(name)) return fail('Unknown config.', 404);
  const b = await readBody(req);
  const payload = typeof b.payload === 'string' ? b.payload : '';
  if (!payload) return fail('Payload required.');
  if (payload.length > MAX_BLOB_BYTES) return fail('Payload too large.', 413);
  // The server only stores opaque, client-encrypted blobs. Reject anything that is
  // obviously raw JSON so plaintext secrets cannot be stored by accident.
  if (payload.trimStart().startsWith('{') || payload.trimStart().startsWith('[')) {
    return fail('Payload must be encrypted before upload.', 400);
  }
  const sql = neon(env.DATABASE_URL);
  await sql`INSERT INTO obsiforge_cloud_configs (username, config_name, encrypted_payload, updated_at)
    VALUES (${s.username}, ${name}, ${payload}, CURRENT_TIMESTAMP)
    ON CONFLICT (username, config_name)
    DO UPDATE SET encrypted_payload = ${payload}, updated_at = CURRENT_TIMESTAMP`;
  return json({ success: true });
}

// ---------- router ----------
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (!env.DATABASE_URL || !env.JWT_SECRET || env.JWT_SECRET.length < 32) {
      return fail('Server is not configured (missing DATABASE_URL or JWT_SECRET).', 500);
    }

    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';

    try {
      if (path === '/' || path === '/health') return json({ success: true, service: 'obsiforge-api' });
      await ensureSchema(env);

      if (req.method === 'POST' && path === '/auth/register') return await register(env, req);
      if (req.method === 'POST' && path === '/auth/login') return await login(env, req);

      const session = await authed(env, req);
      if (!session) return fail('Not authenticated.', 401);

      if (req.method === 'GET' && path === '/me') {
        const sql = neon(env.DATABASE_URL);
        const rows = await sql`SELECT id, username, email, role, created_at, last_login, is_active
          FROM obsiforge_users WHERE id = ${session.uid} LIMIT 1`;
        if (!rows.length || !rows[0].is_active) return fail('Not authenticated.', 401);
        return json({ success: true, user: publicUser(rows[0]) });
      }
      if (req.method === 'POST' && path === '/auth/password') return await changePassword(env, req, session);
      if (req.method === 'POST' && path === '/auth/profile') return await updateProfile(env, req, session);

      if (req.method === 'POST' && path === '/audit') {
        const b = await readBody(req);
        // Username always comes from the verified token, never from the client.
        await audit(env, req, session.username, String(b.action || 'EVENT'), String(b.details || ''));
        return json({ success: true });
      }
      if (req.method === 'GET' && path === '/audit') return await listAudit(env, url, session);

      const cfg = path.match(/^\/config\/([a-z_]+)$/);
      if (cfg && req.method === 'GET') return await getConfig(env, cfg[1], session);
      if (cfg && req.method === 'PUT') return await putConfig(env, req, cfg[1], session);

      return fail('Not found.', 404);
    } catch (e) {
      console.error(e);
      return fail('Internal server error.', 500);
    }
  }
};
