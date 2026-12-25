import { encryptSecret, decryptSecret } from '../utils/crypto';
import { ENDPOINTS } from '../config/endpoints';

export interface ObsiUser {
  id: number;
  username: string;
  email: string;
  role: 'owner' | 'admin' | 'operator';
  createdAt: string;
  lastLogin?: string;
}

export interface AuditLogEntry {
  id?: number;
  username: string;
  action: string;
  details: string;
  timestamp: string;
}

export type CloudProvider = 'oci' | 'aws' | 'gcp' | 'azure';

export interface OciGuiConfig {
  provider?: CloudProvider;
  tenancyOcid: string;
  userOcid: string;
  compartmentOcid: string;
  fingerprint: string;
  region: string;
  privateKeyPem: string;
  instanceIp: string;
  instancePort: number;
  tunnelAddress?: string; // e.g. survival-node.a8f2.obsiforge.ply.gg or mc.mydomain.com
  securityListOcid?: string;
  cloudTier?: string;
  allocatedRamGb?: number;
  allocatedCpus?: number;
  // Multi-cloud provider fields (AWS / GCP / Azure)
  awsAccessKeyId?: string;
  awsSecretAccessKey?: string;
  curseForgeApiKey?: string;
  awsInstanceType?: string;
  awsSshUser?: string;
  awsSshKeyPath?: string;
  gcpProjectId?: string;
  gcpZone?: string;
  gcpMachineType?: string;
  azureResourceGroup?: string;
  azureLocation?: string;
  azureVmSize?: string;
  // Tailscale Mesh VPN
  tailscaleIp?: string;
  tailscaleHostname?: string;
  tailscaleAuthKey?: string;
  // Aternos Auto-Wake
  aternosAddress?: string;
  aternosServerUrl?: string;
  aternosWakePort?: number;
  aternosWakeWebhook?: string;
  aternosAutoWakeEnabled?: boolean;
}

/**
 * Strips http/https and trailing slashes so the address can be directly pasted into Minecraft Java
 * e.g. "https://survival-node.a8f2.obsiforge.ply.gg/" -> "survival-node.a8f2.obsiforge.ply.gg"
 */
export function cleanMinecraftAddress(input?: string | null): string {
  if (!input) return '';
  let cleaned = input.trim();
  cleaned = cleaned.replace(/^https?:\/\//i, '');
  cleaned = cleaned.replace(/\/.*$/, '');
  return cleaned.trim();
}

/**
 * Generates Minecraft joining address formatted as:
 * {SERVER_NAME}.{RANDOM_CODE}.obsiforge.ply.gg
 */
export function generateObsiForgeAddress(serverName?: string, baseDomain: string = 'obsiforge.ply.gg'): string {
  const clean = (serverName || 'server')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'node';
  const randCode = Math.random().toString(36).substring(2, 6);
  return `${clean}.${randCode}.${baseDomain}`;
}

const STORAGE_KEYS = {
  API_URL: 'obsiforge_api_url',
  AUTH_SESSION: 'obsiforge_auth_session',
  AUTH_TOKEN: 'obsiforge_auth_token',
  LOCAL_OCI_CONFIG: 'obsiforge_oci_gui_config'
};

type ApiResult<T = Record<string, any>> = { ok: boolean; status: number; data: T & { success?: boolean; message?: string } };

/**
 * Client for the ObsiForge API (see /backend). The desktop app never talks to the
 * database directly: the database URL lives only on the API server.
 * Method names are unchanged from the previous direct-to-Neon implementation.
 */
class NeonAuthService {
  private sessionMasterKey: string | null = null;
  private lastCloudSyncError: string | null = null;

  public getLastCloudSyncError(): string | null {
    return this.lastCloudSyncError;
  }

  public setSessionMasterKey(key: string) {
    this.sessionMasterKey = key;
  }

  public getSessionMasterKey(): string | null {
    return this.sessionMasterKey;
  }

  // ---------- API plumbing ----------
  private getApiUrl(): string {
    return (
      localStorage.getItem(STORAGE_KEYS.API_URL) ||
      ENDPOINTS.API_BASE_URL ||
      ''
    ).replace(/\/+$/, '');
  }

  /** Lets self-hosters point the app at their own API deployment. */
  public setApiUrl(url: string) {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (trimmed) localStorage.setItem(STORAGE_KEYS.API_URL, trimmed);
    else localStorage.removeItem(STORAGE_KEYS.API_URL);
  }

  /** Kept for backwards compatibility: true when an API endpoint is configured. */
  public isNeonConfigured(): boolean {
    return Boolean(this.getApiUrl());
  }

  private getToken(): string | null {
    return localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN);
  }

  private async api<T = Record<string, any>>(method: string, path: string, body?: unknown, auth = true): Promise<ApiResult<T>> {
    const base = this.getApiUrl();
    if (!base) throw new Error('ObsiForge API URL is not configured.');
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const token = this.getToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;
    }
    let res: Response;
    try {
      res = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw new Error('Cannot reach the ObsiForge server. Check your internet connection.');
    }
    let data: any = {};
    try {
      data = await res.json();
    } catch {}
    if (res.status === 401 && auth && this.getToken()) {
      // Token expired or revoked: drop the session so the login screen shows again.
      this.sessionMasterKey = null;
      localStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
      localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
    }
    return { ok: res.ok, status: res.status, data };
  }

  /**
   * Checks that the API is reachable.
   */
  public async testConnection(): Promise<{ success: boolean; message: string; version?: string }> {
    try {
      const r = await this.api('GET', '/health', undefined, false);
      return r.ok
        ? { success: true, message: 'Connected to ObsiForge API', version: r.data.service }
        : { success: false, message: r.data.message || 'API returned an error' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Connection failed' };
    }
  }

  /**
   * The API creates its own tables on first request; nothing to do client-side.
   * Kept so existing callers keep working.
   */
  public async initializeSchema(): Promise<{ success: boolean; message: string }> {
    const t = await this.testConnection();
    return { success: t.success, message: t.success ? 'ObsiForge API is ready.' : t.message };
  }

  // ---------- auth ----------
  private applyAuth(token: string, user: ObsiUser, password: string) {
    localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, token);
    this.setSession(user);
    this.sessionMasterKey = password;
  }

  public async registerUser(username: string, email: string, password: string): Promise<{ success: boolean; user?: ObsiUser; message?: string }> {
    if (!username || !email || !password) {
      return { success: false, message: 'All registration fields are required.' };
    }
    if (password.length < 8) {
      return { success: false, message: 'Password must be at least 8 characters long.' };
    }
    try {
      const r = await this.api<{ token: string; user: ObsiUser }>('POST', '/auth/register', { username, email, password }, false);
      if (r.ok && r.data.success && r.data.user) {
        this.applyAuth(r.data.token, r.data.user, password);
        return { success: true, user: r.data.user };
      }
      return { success: false, message: r.data.message || 'Registration failed.' };
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  }

  public async loginUser(usernameOrEmail: string, password: string): Promise<{ success: boolean; user?: ObsiUser; message?: string }> {
    try {
      const r = await this.api<{ token: string; user: ObsiUser }>('POST', '/auth/login', { identifier: usernameOrEmail, password }, false);
      if (r.ok && r.data.success && r.data.user) {
        this.applyAuth(r.data.token, r.data.user, password);
        return { success: true, user: r.data.user };
      }
      return { success: false, message: r.data.message || 'Invalid credentials entered.' };
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  }

  public setSession(user: ObsiUser) {
    localStorage.setItem(STORAGE_KEYS.AUTH_SESSION, JSON.stringify(user));
  }

  /** Only counts as signed in when both the profile and a token are present. */
  public getCurrentUser(): ObsiUser | null {
    try {
      if (!this.getToken()) return null;
      const raw = localStorage.getItem(STORAGE_KEYS.AUTH_SESSION);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  public logoutUser() {
    const user = this.getCurrentUser();
    if (user) {
      // Fire-and-forget; must not block logout.
      this.logAuditEvent(user.username, 'USER_LOGOUT', 'User logged out of session').catch(() => {});
    }
    this.sessionMasterKey = null;
    // Token removal is deferred a tick so the audit request above can still authenticate.
    setTimeout(() => {
      localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
    }, 1500);
    localStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
  }

  /**
   * Audit logging. The server records the username from the verified token;
   * the first argument is kept only for call-site compatibility.
   */
  public async logAuditEvent(_username: string, action: string, details: string) {
    if (!this.isNeonConfigured() || !this.getToken()) return;
    try {
      await this.api('POST', '/audit', { action, details });
    } catch (e) {
      console.warn('Audit log write failed:', e);
    }
  }

  public async fetchAuditLogs(limit: number = 25): Promise<AuditLogEntry[]> {
    if (!this.isNeonConfigured() || !this.getToken()) return [];
    try {
      const r = await this.api<{ logs: AuditLogEntry[] }>('GET', `/audit?limit=${encodeURIComponent(String(limit))}`);
      return r.ok && Array.isArray(r.data.logs) ? r.data.logs : [];
    } catch (e) {
      console.error('Failed fetching audit logs:', e);
      return [];
    }
  }

  public async changePassword(oldPassword: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    if (!this.getCurrentUser()) return { success: false, message: 'No active session.' };
    try {
      // Snapshot any encrypted cloud blobs encrypted with the old password before changing it
      const oldKey = this.sessionMasterKey || oldPassword;
      const decryptedBlobs: Array<{ name: string; plaintext: string }> = [];
      if (this.isNeonConfigured() && oldKey) {
        for (const blobName of ['oracle_cloud', 'servers_registry']) {
          try {
            const payload = await this.getConfigPayload(blobName);
            if (payload && !payload.trimStart().startsWith('[')) {
              const plaintext = await decryptSecret(payload, oldKey);
              decryptedBlobs.push({ name: blobName, plaintext });
            }
          } catch {}
        }
      }

      const r = await this.api('POST', '/auth/password', { oldPassword, newPassword });
      if (r.ok && r.data.success) {
        this.sessionMasterKey = newPassword;
        for (const blob of decryptedBlobs) {
          try {
            await this.putConfig(blob.name, blob.plaintext, newPassword);
          } catch (reErr) {
            console.warn(`Failed re-encrypting ${blob.name} after password change:`, reErr);
          }
        }
        return { success: true, message: r.data.message || 'Password updated successfully!' };
      }
      return { success: false, message: r.data.message || 'Error updating password.' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error updating password.' };
    }
  }

  public async updateProfile(email: string): Promise<{ success: boolean; message: string; user?: ObsiUser }> {
    if (!this.getCurrentUser()) return { success: false, message: 'No active session.' };
    try {
      const r = await this.api<{ user: ObsiUser }>('POST', '/auth/profile', { email });
      if (r.ok && r.data.success && r.data.user) {
        this.setSession(r.data.user);
        return { success: true, message: r.data.message || 'Profile details saved!', user: r.data.user };
      }
      return { success: false, message: r.data.message || 'Error saving profile.' };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error saving profile.' };
    }
  }

  // ---------- encrypted config blobs ----------
  private async putConfig(name: string, plaintext: string, key: string) {
    const encrypted = await encryptSecret(plaintext, key);
    const r = await this.api('PUT', `/config/${name}`, { payload: encrypted });
    if (!r.ok || !r.data.success) throw new Error(r.data.message || 'Cloud sync failed');
  }

  private async getConfigPayload(name: string): Promise<string | null> {
    const r = await this.api<{ payload: string | null }>('GET', `/config/${name}`);
    return r.ok ? r.data.payload ?? null : null;
  }

  /**
   * Oracle Cloud GUI Configuration Management
   * Credentials are stored locally via Electron OS-backed safeStorage, and optionally
   * synced to the API as a client-side-encrypted blob when a session key is available.
   */
  public async saveOciConfig(config: OciGuiConfig, masterPass?: string): Promise<boolean> {
    try {
      const bridge = typeof window !== 'undefined' ? window.mcServerAPI : undefined;
      if (!bridge?.saveOciCredentials) {
        console.error('Failed saving OCI config: OS-backed credential storage is unavailable.');
        return false;
      }

      const localRes = await bridge.saveOciCredentials(config as unknown as Record<string, unknown>);
      if (!localRes?.success) {
        console.error('Failed saving OCI config to OS-backed storage:', localRes?.error || 'Unknown error');
        return false;
      }

      // Cloud sync is best-effort and never fails the local save.
      this.lastCloudSyncError = null;
      const user = this.getCurrentUser();
      const cloudKey = masterPass || this.sessionMasterKey;
      if (this.isNeonConfigured() && user && cloudKey) {
        try {
          await this.putConfig('oracle_cloud', JSON.stringify(config), cloudKey);
          await this.logAuditEvent(user.username, 'OCI_CONFIG_SAVE', 'Cloud credentials updated & encrypted');
        } catch (cloudErr: any) {
          this.lastCloudSyncError = cloudErr?.message || 'Cloud sync failed';
          console.warn('Local credentials saved, but cloud sync failed:', cloudErr);
        }
      }

      return true;
    } catch (err) {
      console.error('Failed saving OCI config:', err);
      return false;
    }
  }

  private async tryDecryptLegacyOciPayload(encrypted: string, masterPass?: string): Promise<OciGuiConfig | null> {
    const legacyFallback = ['obsiforge', 'secure', 'session', 'key'].join('_');
    const candidateKeys = [masterPass, this.sessionMasterKey, legacyFallback].filter(
      (k): k is string => typeof k === 'string' && k.length > 0
    );

    for (const key of candidateKeys) {
      try {
        const decryptedJson = await decryptSecret(encrypted, key);
        const parsed = JSON.parse(decryptedJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as OciGuiConfig;
        }
      } catch {
        // Try next candidate key
      }
    }
    return null;
  }

  public async loadOciConfig(masterPass?: string): Promise<OciGuiConfig | null> {
    try {
      const bridge = typeof window !== 'undefined' ? window.mcServerAPI : undefined;
      if (!bridge?.loadOciCredentials || !bridge?.saveOciCredentials) {
        return null;
      }

      const localRes = await bridge.loadOciCredentials();
      if (!localRes?.success) {
        console.error('Failed loading OCI config from OS-backed storage:', localRes?.error || 'Unknown error');
        return null;
      }
      if (localRes.config) {
        return localRes.config as unknown as OciGuiConfig;
      }

      // Migrate an encrypted payload into OS-backed safeStorage:
      // 1. cloud payload (when signed in), 2. legacy localStorage payload.
      const legacyPayloads: Array<{ source: 'local' | 'neon'; payload: string }> = [];

      const user = this.getCurrentUser();
      if (this.isNeonConfigured() && user) {
        try {
          const payload = await this.getConfigPayload('oracle_cloud');
          if (payload) legacyPayloads.push({ source: 'neon', payload });
        } catch {}
      }

      const localLegacy = localStorage.getItem(STORAGE_KEYS.LOCAL_OCI_CONFIG);
      if (localLegacy) {
        legacyPayloads.push({ source: 'local', payload: localLegacy });
      }

      for (const item of legacyPayloads) {
        const migrated = await this.tryDecryptLegacyOciPayload(item.payload, masterPass);
        if (!migrated) continue;

        const saveRes = await bridge.saveOciCredentials(migrated as unknown as Record<string, unknown>);
        if (saveRes?.success) {
          if (item.source === 'local') {
            localStorage.removeItem(STORAGE_KEYS.LOCAL_OCI_CONFIG);
          }
          return migrated;
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  /**
   * Syncs the user's server registry to the cloud, encrypted client-side.
   * Without a session key (e.g. after an app restart) nothing is uploaded; plaintext is never sent.
   */
  public async syncServersToCloud(servers: any[]): Promise<boolean> {
    try {
      const user = this.getCurrentUser();
      const key = this.sessionMasterKey;
      if (!user || !key || !this.isNeonConfigured()) return false;
      await this.putConfig('servers_registry', JSON.stringify(servers), key);
      return true;
    } catch (e) {
      console.warn('Could not sync servers registry to cloud:', e);
      return false;
    }
  }

  /**
   * Loads the user's server registry. Accepts the new encrypted format and the old
   * plaintext-JSON format (which is re-uploaded encrypted on the next sync).
   */
  public async loadServersFromCloud(): Promise<any[] | null> {
    try {
      const user = this.getCurrentUser();
      if (!user || !this.isNeonConfigured()) return null;
      const payload = await this.getConfigPayload('servers_registry');
      if (!payload) return null;
      const trimmed = payload.trimStart();
      if (trimmed.startsWith('[')) {
        const legacy = JSON.parse(payload);
        return Array.isArray(legacy) ? legacy : null;
      }
      const key = this.sessionMasterKey;
      if (!key) return null;
      const parsed = JSON.parse(await decryptSecret(payload, key));
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

export const neonAuth = new NeonAuthService();
