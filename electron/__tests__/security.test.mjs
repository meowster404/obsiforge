import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const { isSecureOsStorageAvailable, validateIpcSender } = require(path.join(root, 'electron', 'credentialSecurity.cjs'));

describe('Electron security boundaries', () => {
  it('enforces contextIsolation and disables nodeIntegration in main.cjs', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
    expect(mainSrc).toMatch(/nodeIntegration:\s*false/);
    expect(mainSrc).toMatch(/contextIsolation:\s*true/);
  });

  it('exposes mcServerAPI via contextBridge without raw ipcRenderer in preload.cjs', () => {
    const preloadSrc = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
    expect(preloadSrc).toContain("contextBridge.exposeInMainWorld('mcServerAPI'");
    expect(preloadSrc).not.toMatch(/exposeInMainWorld\([^,]+,\s*ipcRenderer\b/);
    expect(preloadSrc).not.toContain('ipcRenderer.sendSync');
    expect(preloadSrc).toContain('ipcRenderer.removeListener');
    expect(preloadSrc).toContain('saveOciCredentials');
    expect(preloadSrc).toContain('loadOciCredentials');
  });

  it('guards safeStorage credential IPC handlers with sender and availability checks', () => {
    const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
    expect(mainSrc).toContain('isSecureOsStorageAvailable(safeStorage)');
    expect(mainSrc).toContain('safeStorage.encryptString');
    expect(mainSrc).toContain('safeStorage.decryptString');
    expect(mainSrc).toContain('assertTrustedCredentialSender(event)');
  });

  it('rejects insecure Linux safeStorage backends and accepts DPAPI, Keychain, and libsecret/kwallet', () => {
    expect(
      isSecureOsStorageAvailable({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' }, 'linux')
    ).toEqual({
      available: false,
      reason: expect.stringContaining('basic_text')
    });

    expect(
      isSecureOsStorageAvailable({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'unknown' }, 'linux').available
    ).toBe(false);

    expect(
      isSecureOsStorageAvailable({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret' }, 'linux').available
    ).toBe(true);

    expect(isSecureOsStorageAvailable({ isEncryptionAvailable: () => true }, 'win32').available).toBe(true);
    expect(isSecureOsStorageAvailable({ isEncryptionAvailable: () => true }, 'darwin').available).toBe(true);
    expect(isSecureOsStorageAvailable({ isEncryptionAvailable: () => false }, 'win32').available).toBe(false);
  });

  it('validates IPC sender webContents, mainFrame, and trusted origin', () => {
    const mainFrame = { routingId: 1, processId: 10, url: 'http://localhost:5173/' };
    const subFrame = { routingId: 2, processId: 10, url: 'https://evil.example/' };
    const mockWindow = {
      isDestroyed: () => false,
      webContents: { id: 42, mainFrame }
    };

    expect(() =>
      validateIpcSender({ sender: { id: 42 }, senderFrame: mainFrame }, mockWindow, { isDev: true })
    ).not.toThrow();

    expect(() =>
      validateIpcSender({ sender: { id: 99 }, senderFrame: mainFrame }, mockWindow, { isDev: true })
    ).toThrow(/Unauthorized IPC sender/);

    expect(() =>
      validateIpcSender({ sender: { id: 42 }, senderFrame: subFrame }, mockWindow, { isDev: true })
    ).toThrow(/Unauthorized IPC frame/);

    const badOriginFrame = { routingId: 1, processId: 10, url: 'http://evil.example:5173/' };
    expect(() =>
      validateIpcSender(
        { sender: { id: 42 }, senderFrame: badOriginFrame },
        { isDestroyed: () => false, webContents: { id: 42, mainFrame: badOriginFrame } },
        { isDev: true }
      )
    ).toThrow(/Unauthorized IPC dev origin/);

    const prodIndexPath = path.join(root, 'dist', 'index.html');
    const prodFrame = { routingId: 1, processId: 10, url: pathToFileURL(prodIndexPath).href };
    expect(() =>
      validateIpcSender(
        { sender: { id: 42 }, senderFrame: prodFrame },
        { isDestroyed: () => false, webContents: { id: 42, mainFrame: prodFrame } },
        { isDev: false, prodIndexPath }
      )
    ).not.toThrow();
  });
});
