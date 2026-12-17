import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanMinecraftText, getLogLevel, getLineColor } from '../ansi';
import { customConfirm, customPrompt, subscribeDialog, resolveActiveDialog, DialogRequest } from '../dialog';
import { THEME_PRESETS, loadAppPreferences } from '../appPreferences';
import { generateSalt, hashPassword, encryptSecret, decryptSecret } from '../crypto';

describe('ANSI & Minecraft log utilities', () => {
  it('strips ANSI escape sequences and Minecraft section color codes', () => {
    const raw = '\x1b[32m[12:00:00 INFO]\x1b[0m §aPlayer §lSteve §rjoined the game';
    expect(cleanMinecraftText(raw)).toBe('[12:00:00 INFO] Player Steve joined the game');
  });

  it('categorizes log severity and maps theme CSS variables', () => {
    expect(getLogLevel('[Server thread/WARN]: Can\'t keep up!')).toBe('WARN');
    expect(getLogLevel('[Server thread/ERROR]: Exception in server tick loop')).toBe('ERROR');
    expect(getLogLevel('[WATCHDOG] Restarting crashed node')).toBe('SYSTEM');
    expect(getLogLevel('[Server thread/INFO]: Done (2.41s)!')).toBe('INFO');

    expect(getLineColor('[WARN] Low memory')).toBe('var(--secondary)');
    expect(getLineColor('[ERROR] Port bound')).toBe('var(--error)');
    expect(getLineColor('[SYSTEM] Ready')).toBe('var(--cyan)');
    expect(getLineColor('[INFO] Tick')).toBe('var(--primary)');
  });
});

describe('Custom dialog controller', () => {
  it('resolves confirm dialogs with boolean values', async () => {
    let observed: DialogRequest | null = null;
    const unsub = subscribeDialog((req) => {
      observed = req;
    });

    const promise = customConfirm('Delete world?', { title: 'Reset World', danger: true });
    expect(observed).not.toBeNull();
    expect(observed!.kind).toBe('confirm');
    expect(observed!.title).toBe('Reset World');
    expect(observed!.danger).toBe(true);

    resolveActiveDialog(true);
    await expect(promise).resolves.toBe(true);
    expect(observed).toBeNull();
    unsub();
  });

  it('resolves prompt dialogs with user input or null', async () => {
    let observed: DialogRequest | null = null;
    const unsub = subscribeDialog((req) => {
      observed = req;
    });

    const promise = customPrompt('Enter seed:', { defaultValue: '12345' });
    expect(observed).not.toBeNull();
    expect(observed!.kind).toBe('prompt');
    expect(observed!.defaultValue).toBe('12345');

    resolveActiveDialog('obsidian-seed');
    await expect(promise).resolves.toBe('obsidian-seed');
    unsub();
  });
});

describe('App preferences & themes', () => {
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); }
      }
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalStorage
    });
  });

  it('provides four theme presets defaulting to Obsidian Violet', () => {
    expect(Object.keys(THEME_PRESETS)).toEqual(['violet', 'emerald', 'cobalt', 'crimson']);
    const prefs = loadAppPreferences();
    expect(prefs.theme).toBe('violet');
    expect(prefs.fontSize).toBe('13px');
  });

  it('merges persisted preferences from localStorage', () => {
    globalThis.localStorage.setItem('obsiforge_app_prefs', JSON.stringify({ theme: 'emerald', fontSize: '14px' }));
    const prefs = loadAppPreferences();
    expect(prefs.theme).toBe('emerald');
    expect(prefs.fontSize).toBe('14px');
  });
});

describe('Web Crypto utilities (crypto.ts)', () => {
  const hadWindow = 'window' in globalThis;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    if (!hadWindow) {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { crypto: globalThis.crypto }
      });
    }
  });

  afterEach(() => {
    if (!hadWindow) {
      Reflect.deleteProperty(globalThis, 'window');
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow
      });
    }
  });

  it('generates 16-byte (32-hex-char) random salts', () => {
    const saltA = generateSalt();
    const saltB = generateSalt();
    expect(saltA).toMatch(/^[0-9a-f]{32}$/);
    expect(saltB).toMatch(/^[0-9a-f]{32}$/);
    expect(saltA).not.toBe(saltB);
  });

  it('hashes passwords deterministically with PBKDF2-SHA256', async () => {
    const salt = generateSalt();
    const hash1 = await hashPassword('ObsiForge!2026', salt);
    const hash2 = await hashPassword('ObsiForge!2026', salt);
    const hashOther = await hashPassword('WrongPassword', salt);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hashOther);
  });

  it('encrypts and decrypts secrets using AES-GCM and rejects wrong keys', async () => {
    const secret = '-----BEGIN RSA PRIVATE KEY-----\nTEST_KEY\n-----END RSA PRIVATE KEY-----';
    const encrypted = await encryptSecret(secret, 'master-passphrase');
    expect(encrypted).not.toContain('TEST_KEY');

    const decrypted = await decryptSecret(encrypted, 'master-passphrase');
    expect(decrypted).toBe(secret);

    await expect(decryptSecret(encrypted, 'wrong-passphrase')).rejects.toThrow(
      'Failed to decrypt secret: invalid master key or corrupted ciphertext'
    );
  });
});
