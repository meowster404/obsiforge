import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import AdmZip from 'adm-zip';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  discoverWorldDirs,
  assertServerInactive,
  safeImportWorld,
  exportWorldArchive,
  createBackupArchiveSync,
  safeRestoreBackup,
  resetWorldDirs
} = require('../worldBackupHelpers.cjs');

describe('worldBackupHelpers', () => {
  let tmpRoot;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsiforge-world-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('preserves existing world when importing an invalid/corrupted ZIP', () => {
    const worldDir = path.join(tmpRoot, 'world');
    fs.mkdirSync(worldDir, { recursive: true });
    fs.writeFileSync(path.join(worldDir, 'level.dat'), 'original-world');

    const badZip = path.join(tmpRoot, 'corrupt.zip');
    fs.writeFileSync(badZip, 'not-a-valid-zip-file');

    const res = safeImportWorld(tmpRoot, badZip);
    expect(res.success).toBe(false);
    expect(fs.readFileSync(path.join(worldDir, 'level.dat'), 'utf8')).toBe('original-world');
  });

  it('rejects ZIPs missing level.dat without deleting existing world', () => {
    const worldDir = path.join(tmpRoot, 'world');
    fs.mkdirSync(worldDir, { recursive: true });
    fs.writeFileSync(path.join(worldDir, 'level.dat'), 'keep-me');

    const emptyZipPath = path.join(tmpRoot, 'no-level.zip');
    const zip = new AdmZip();
    zip.addFile('readme.txt', Buffer.from('hello'));
    zip.writeZip(emptyZipPath);

    const res = safeImportWorld(tmpRoot, emptyZipPath);
    expect(res.success).toBe(false);
    expect(fs.readFileSync(path.join(worldDir, 'level.dat'), 'utf8')).toBe('keep-me');
  });

  it('discovers and backs up custom level-name worlds and roundtrips export -> import', () => {
    fs.writeFileSync(path.join(tmpRoot, 'server.properties'), 'level-name=custom_realm\n');
    const customDir = path.join(tmpRoot, 'custom_realm');
    const customNether = path.join(tmpRoot, 'custom_realm_nether');
    fs.mkdirSync(path.join(customDir, 'region'), { recursive: true });
    fs.mkdirSync(customNether, { recursive: true });
    fs.writeFileSync(path.join(customDir, 'level.dat'), 'custom-data');
    fs.writeFileSync(path.join(customDir, 'region', 'r.0.0.mca'), 'snap-region');
    fs.writeFileSync(path.join(customNether, 'dim.dat'), 'nether');

    const discovered = discoverWorldDirs(tmpRoot);
    expect(discovered.levelName).toBe('custom_realm');
    expect(discovered.existing).toContain('custom_realm');
    expect(discovered.existing).toContain('custom_realm_nether');

    const backupName = createBackupArchiveSync(tmpRoot, 'customtest');
    const backupZip = new AdmZip(path.join(tmpRoot, 'backups', backupName));
    const entryNames = backupZip.getEntries().map(e => e.entryName);
    expect(entryNames.some(n => n.startsWith('custom_realm/'))).toBe(true);
    expect(entryNames.some(n => n.startsWith('custom_realm_nether/'))).toBe(true);

    // Export and import back without double-nesting world/world/level.dat
    const exportsDir = path.join(tmpRoot, 'exports');
    const exp = exportWorldArchive(tmpRoot, exportsDir, 'srv_1');
    expect(exp.success).toBe(true);
    fs.rmSync(customDir, { recursive: true, force: true });

    const imp = safeImportWorld(tmpRoot, exp.filePath);
    expect(imp.success).toBe(true);
    expect(fs.existsSync(path.join(customDir, 'level.dat'))).toBe(true);
    expect(fs.existsSync(path.join(customDir, 'custom_realm', 'level.dat'))).toBe(false);
  });

  it('removes post-snapshot region files when restoring an earlier backup', () => {
    const worldRegion = path.join(tmpRoot, 'world', 'region');
    fs.mkdirSync(worldRegion, { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'world', 'level.dat'), 'v1');
    fs.writeFileSync(path.join(worldRegion, 'r.0.0.mca'), 'old-region');

    const backupName = createBackupArchiveSync(tmpRoot, 'snap1');
    // Create a post-snapshot file that should NOT survive restore
    fs.writeFileSync(path.join(worldRegion, 'r.9.9.mca'), 'newer-region');

    safeRestoreBackup(tmpRoot, path.join(tmpRoot, 'backups', backupName));
    expect(fs.existsSync(path.join(worldRegion, 'r.0.0.mca'))).toBe(true);
    expect(fs.existsSync(path.join(worldRegion, 'r.9.9.mca'))).toBe(false);
  });

  it('blocks modifications while server is starting, running, or stopping and resets custom worlds', () => {
    const sessions = new Map([['srv_1', { status: 'starting', process: null }]]);
    expect(() => assertServerInactive(sessions, 'srv_1')).toThrow();

    fs.writeFileSync(path.join(tmpRoot, 'server.properties'), 'level-name=myworld\n');
    fs.mkdirSync(path.join(tmpRoot, 'myworld'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'myworld', 'level.dat'), 'x');
    const removed = resetWorldDirs(tmpRoot);
    expect(removed).toContain('myworld');
    expect(fs.existsSync(path.join(tmpRoot, 'myworld'))).toBe(false);
  });
});
