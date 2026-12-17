import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');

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
  });
});
