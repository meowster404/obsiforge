import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { neonAuth, OciGuiConfig } from '../../services/neonAuth';
import { encryptSecret } from '../crypto';

const SAMPLE_CONFIG: OciGuiConfig = {
  provider: 'oci',
  tenancyOcid: 'ocid1.tenancy.oc1..example',
  userOcid: 'ocid1.user.oc1..example',
  compartmentOcid: 'ocid1.compartment.oc1..example',
  fingerprint: '20:3b:97:13:55:1c:xx',
  region: 'us-ashburn-1',
  privateKeyPem: '-----BEGIN RSA PRIVATE KEY-----\nTEST\n-----END RSA PRIVATE KEY-----',
  instanceIp: '129.153.44.12',
  instancePort: 25565
};

describe('OCI credential storage & legacy migration', () => {
  const store = new Map<string, string>();
  const hadWindow = 'window' in globalThis;
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); }
      }
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { crypto: globalThis.crypto }
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalStorage
    });
    if (!hadWindow) {
      Reflect.deleteProperty(globalThis, 'window');
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow
      });
    }
  });

  it('fails safely without writing plaintext or fallback-encrypted data when OS storage is unavailable', async () => {
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async () => ({ success: false, error: 'OS-backed encryption is unavailable' }),
      loadOciCredentials: async () => ({ success: false, error: 'OS-backed encryption is unavailable' })
    };

    const ok = await neonAuth.saveOciConfig(SAMPLE_CONFIG);
    expect(ok).toBe(false);
    expect(store.get('obsiforge_oci_gui_config')).toBeUndefined();

    const loaded = await neonAuth.loadOciConfig();
    expect(loaded).toBeNull();
  });

  it('saves and loads OCI credentials via OS-backed safeStorage across logout', async () => {
    let persisted: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        persisted = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: persisted })
    };

    neonAuth.setSessionMasterKey('user-session-secret');
    expect(await neonAuth.saveOciConfig(SAMPLE_CONFIG)).toBe(true);
    expect(store.get('obsiforge_oci_gui_config')).toBeUndefined();

    // Logout clears account session key, but OS-backed OCI credentials remain accessible
    neonAuth.logoutUser();
    expect(neonAuth.getSessionMasterKey()).toBeNull();

    const loaded = await neonAuth.loadOciConfig();
    expect(loaded).toEqual(SAMPLE_CONFIG);
  });

  it('migrates legacy encrypted OCI config only after verified safeStorage save', async () => {
    const legacyKey = ['obsiforge', 'secure', 'session', 'key'].join('_');
    const legacyEncrypted = await encryptSecret(JSON.stringify(SAMPLE_CONFIG), legacyKey);
    store.set('obsiforge_oci_gui_config', legacyEncrypted);

    // 1. If safeStorage save fails, legacy payload must NOT be deleted
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async () => ({ success: false, error: 'Disk full' }),
      loadOciCredentials: async () => ({ success: true, config: null })
    };
    const failedMigration = await neonAuth.loadOciConfig();
    expect(failedMigration).toBeNull();
    expect(store.get('obsiforge_oci_gui_config')).toBe(legacyEncrypted);

    // 2. Once safeStorage save succeeds, legacy payload is migrated and removed
    let migratedStore: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        migratedStore = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: migratedStore })
    };
    const migrated = await neonAuth.loadOciConfig();
    expect(migrated).toEqual(SAMPLE_CONFIG);
    expect(migratedStore).toEqual(SAMPLE_CONFIG);
    expect(store.get('obsiforge_oci_gui_config')).toBeUndefined();
  });

  it('does not delete local legacy data when migration succeeds from a Neon DB payload', async () => {
    const untouchedLocal = 'corrupted-or-other-local-legacy-payload';
    store.set('obsiforge_oci_gui_config', untouchedLocal);

    const neonKey = 'neon-session-password';
    const neonEncrypted = await encryptSecret(JSON.stringify(SAMPLE_CONFIG), neonKey);

    let migratedStore: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        migratedStore = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: migratedStore })
    };

    const neonAny = neonAuth as unknown as {
      api: (method: string, path: string, body?: unknown, auth?: boolean) => Promise<unknown>;
    };
    const origIsNeon = neonAuth.isNeonConfigured.bind(neonAuth);
    const origGetUser = neonAuth.getCurrentUser.bind(neonAuth);
    const origApi = neonAny.api.bind(neonAuth);

    neonAuth.isNeonConfigured = () => true;
    neonAuth.getCurrentUser = () => ({ id: 1, username: 'admin', email: 'a@b.c', role: 'owner', createdAt: '' });
    neonAny.api = async () => ({ ok: true, status: 200, data: { payload: neonEncrypted } });

    try {
      const migrated = await neonAuth.loadOciConfig(neonKey);
      expect(migrated).toEqual(SAMPLE_CONFIG);
      expect(migratedStore).toEqual(SAMPLE_CONFIG);
      expect(store.get('obsiforge_oci_gui_config')).toBe(untouchedLocal);
    } finally {
      neonAuth.isNeonConfigured = origIsNeon;
      neonAuth.getCurrentUser = origGetUser;
      neonAny.api = origApi;
    }
  });

  it('prioritizes Neon DB config over valid localStorage config during migration without deleting localStorage', async () => {
    const localConfig: OciGuiConfig = { ...SAMPLE_CONFIG, region: 'eu-frankfurt-1', instanceIp: '10.0.0.1' };
    const neonConfig: OciGuiConfig = { ...SAMPLE_CONFIG, region: 'ap-mumbai-1', instanceIp: '129.154.1.2' };

    const sharedKey = 'shared-session-password';
    const localEncrypted = await encryptSecret(JSON.stringify(localConfig), sharedKey);
    const neonEncrypted = await encryptSecret(JSON.stringify(neonConfig), sharedKey);
    store.set('obsiforge_oci_gui_config', localEncrypted);

    let migratedStore: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        migratedStore = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: migratedStore })
    };

    const neonAny = neonAuth as unknown as {
      api: (method: string, path: string, body?: unknown, auth?: boolean) => Promise<unknown>;
    };
    const origIsNeon = neonAuth.isNeonConfigured.bind(neonAuth);
    const origGetUser = neonAuth.getCurrentUser.bind(neonAuth);
    const origApi = neonAny.api.bind(neonAuth);

    neonAuth.isNeonConfigured = () => true;
    neonAuth.getCurrentUser = () => ({ id: 1, username: 'admin', email: 'a@b.c', role: 'owner', createdAt: '' });
    neonAny.api = async () => ({ ok: true, status: 200, data: { payload: neonEncrypted } });

    try {
      const migrated = await neonAuth.loadOciConfig(sharedKey);
      expect(migrated).toEqual(neonConfig);
      expect(migratedStore).toEqual(neonConfig);
      expect(store.get('obsiforge_oci_gui_config')).toBe(localEncrypted);
    } finally {
      neonAuth.isNeonConfigured = origIsNeon;
      neonAuth.getCurrentUser = origGetUser;
      neonAny.api = origApi;
    }
  });

  it('continues to localStorage migration when Neon safeStorage save fails', async () => {
    const localConfig: OciGuiConfig = { ...SAMPLE_CONFIG, region: 'eu-frankfurt-1', instanceIp: '10.0.0.1' };
    const neonConfig: OciGuiConfig = { ...SAMPLE_CONFIG, region: 'ap-mumbai-1', instanceIp: '129.154.1.2' };

    const sharedKey = 'shared-session-password';
    const localEncrypted = await encryptSecret(JSON.stringify(localConfig), sharedKey);
    const neonEncrypted = await encryptSecret(JSON.stringify(neonConfig), sharedKey);
    store.set('obsiforge_oci_gui_config', localEncrypted);

    let saveAttempts = 0;
    let migratedStore: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        saveAttempts += 1;
        if (saveAttempts === 1) {
          return { success: false, error: 'Simulated Neon save failure' };
        }
        migratedStore = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: migratedStore })
    };

    const neonAny = neonAuth as unknown as {
      api: (method: string, path: string, body?: unknown, auth?: boolean) => Promise<unknown>;
    };
    const origIsNeon = neonAuth.isNeonConfigured.bind(neonAuth);
    const origGetUser = neonAuth.getCurrentUser.bind(neonAuth);
    const origApi = neonAny.api.bind(neonAuth);

    neonAuth.isNeonConfigured = () => true;
    neonAuth.getCurrentUser = () => ({ id: 1, username: 'admin', email: 'a@b.c', role: 'owner', createdAt: '' });
    neonAny.api = async () => ({ ok: true, status: 200, data: { payload: neonEncrypted } });

    try {
      const migrated = await neonAuth.loadOciConfig(sharedKey);
      expect(saveAttempts).toBe(2);
      expect(migrated).toEqual(localConfig);
      expect(migratedStore).toEqual(localConfig);
      expect(store.get('obsiforge_oci_gui_config')).toBeUndefined();
    } finally {
      neonAuth.isNeonConfigured = origIsNeon;
      neonAuth.getCurrentUser = origGetUser;
      neonAny.api = origApi;
    }
  });

  it('reports local save success when optional Neon cloud synchronization fails', async () => {
    let persisted: Record<string, unknown> | null = null;
    (globalThis.window as unknown as Record<string, unknown>).mcServerAPI = {
      saveOciCredentials: async (cfg: Record<string, unknown>) => {
        persisted = cfg;
        return { success: true };
      },
      loadOciCredentials: async () => ({ success: true, config: persisted })
    };

    const neonAny = neonAuth as unknown as {
      api: (method: string, path: string, body?: unknown, auth?: boolean) => Promise<unknown>;
    };
    const origIsNeon = neonAuth.isNeonConfigured.bind(neonAuth);
    const origGetUser = neonAuth.getCurrentUser.bind(neonAuth);
    const origApi = neonAny.api.bind(neonAuth);

    neonAuth.isNeonConfigured = () => true;
    neonAuth.getCurrentUser = () => ({ id: 1, username: 'admin', email: 'a@b.c', role: 'owner', createdAt: '' });
    neonAny.api = async () => {
      throw new Error('Neon network timeout');
    };
    neonAuth.setSessionMasterKey('user-session-secret');

    try {
      const ok = await neonAuth.saveOciConfig(SAMPLE_CONFIG);
      expect(ok).toBe(true);
      expect(persisted).toEqual(SAMPLE_CONFIG);
      expect(neonAuth.getLastCloudSyncError()).toContain('Neon network timeout');
    } finally {
      neonAuth.logoutUser();
      neonAuth.isNeonConfigured = origIsNeon;
      neonAuth.getCurrentUser = origGetUser;
      neonAny.api = origApi;
    }
  });
});
