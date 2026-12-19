const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');

function resolveSafeChild(baseDir, targetPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Security violation: Path traversal detected (${targetPath})`);
  }
  return resolvedTarget;
}

function getServerLevelName(serverDir) {
  const propFile = resolveSafeChild(serverDir, 'server.properties');
  if (fs.existsSync(propFile)) {
    const raw = fs.readFileSync(propFile, 'utf-8');
    const match = raw.match(/^level-name\s*=\s*(.+)$/m);
    if (match && match[1].trim()) {
      return path.basename(match[1].trim()) || 'world';
    }
  }
  return 'world';
}

function discoverWorldDirs(serverDir) {
  const levelName = getServerLevelName(serverDir);
  const candidates = [
    levelName,
    `${levelName}_nether`,
    `${levelName}_the_end`,
    'world',
    'world_nether',
    'world_the_end'
  ];
  const existing = [];
  for (const name of Array.from(new Set(candidates))) {
    const safeName = path.basename(name);
    const full = resolveSafeChild(serverDir, safeName);
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
      existing.push(safeName);
    }
  }
  return { levelName, existing };
}

function assertServerInactive(activeSessions, serverId) {
  const session = activeSessions?.get?.(serverId);
  if (!session) return;
  const liveProc = session.process && !session.process.killed && session.process.exitCode === null;
  if (liveProc || ['running', 'starting', 'stopping'].includes(session.status)) {
    throw new Error('Stop the server and wait for it to finish shutting down before modifying world or backup files.');
  }
}

/**
 * Finds the directory containing level.dat inside an extracted/staged world folder.
 * Supports both direct level.dat at root and a single nested folder (such as world/level.dat from exports).
 */
function locateStagedWorldRoot(stagingDir) {
  if (fs.existsSync(path.join(stagingDir, 'level.dat'))) {
    return stagingDir;
  }
  const entries = fs.readdirSync(stagingDir, { withFileTypes: true }).filter(e => e.name !== '__MACOSX');
  if (entries.length === 1 && entries[0].isDirectory()) {
    const nested = path.join(stagingDir, entries[0].name);
    if (fs.existsSync(path.join(nested, 'level.dat'))) {
      return nested;
    }
  }
  return null;
}

function safeImportWorld(serverDir, sourcePath) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    return { success: false, message: 'Source world path does not exist.' };
  }

  const levelName = getServerLevelName(serverDir);
  const worldDir = resolveSafeChild(serverDir, levelName);
  const stagingDir = path.join(serverDir, `.world_import_stage_${Date.now()}`);
  const backupOldDir = path.join(serverDir, `.world_import_prev_${Date.now()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    if (sourcePath.toLowerCase().endsWith('.zip')) {
      const zip = new AdmZip(sourcePath);
      const entries = zip.getEntries();
      if (!entries || entries.length === 0) {
        throw new Error('World archive is empty.');
      }
      for (const entry of entries) {
        resolveSafeChild(stagingDir, entry.entryName);
      }
      zip.extractAllTo(stagingDir, true);
    } else {
      fs.cpSync(sourcePath, stagingDir, { recursive: true });
    }

    const validRoot = locateStagedWorldRoot(stagingDir);
    if (!validRoot) {
      throw new Error('Invalid world package: level.dat was not found inside the selected folder or ZIP.');
    }

    // Move existing world aside so it can be restored if the final swap fails
    let hadExisting = false;
    if (fs.existsSync(worldDir)) {
      fs.renameSync(worldDir, backupOldDir);
      hadExisting = true;
    }

    try {
      if (validRoot === stagingDir) {
        fs.renameSync(stagingDir, worldDir);
      } else {
        fs.renameSync(validRoot, worldDir);
        try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
      }
    } catch (swapErr) {
      if (hadExisting && fs.existsSync(backupOldDir) && !fs.existsSync(worldDir)) {
        try { fs.renameSync(backupOldDir, worldDir); } catch {}
      }
      throw swapErr;
    }

    if (hadExisting && fs.existsSync(backupOldDir)) {
      try { fs.rmSync(backupOldDir, { recursive: true, force: true }); } catch {}
    }

    return { success: true, message: `Imported world into ${worldDir}` };
  } catch (err) {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    return { success: false, message: `World import failed: ${err.message}` };
  }
}

function exportWorldArchive(serverDir, exportsDir, safeId) {
  const { levelName } = discoverWorldDirs(serverDir);
  const worldDir = resolveSafeChild(serverDir, levelName);
  if (!fs.existsSync(worldDir)) {
    return { success: false, message: 'World folder does not exist yet.' };
  }
  fs.mkdirSync(exportsDir, { recursive: true });
  const outPath = path.join(exportsDir, `${safeId}_world_${Date.now()}.zip`);
  const zip = new AdmZip();
  zip.addLocalFolder(worldDir, levelName);
  zip.writeZip(outPath);
  return { success: true, filePath: outPath };
}

function createBackupArchiveSync(serverDir, name = 'snapshot') {
  const backupDir = resolveSafeChild(serverDir, 'backups');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = (name || 'snapshot').replace(/[^a-zA-Z0-9_-]/g, '_');
  const zipPath = resolveSafeChild(backupDir, `backup_${safeName}_${timestamp}.zip`);

  const zip = new AdmZip();
  const { existing } = discoverWorldDirs(serverDir);
  for (const wf of existing) {
    const full = resolveSafeChild(serverDir, wf);
    if (fs.existsSync(full)) {
      zip.addLocalFolder(full, wf);
    }
  }

  ['server.properties', 'ops.json', 'whitelist.json', 'banned-players.json', 'banned-ips.json'].forEach(f => {
    const full = resolveSafeChild(serverDir, f);
    if (fs.existsSync(full)) {
      zip.addLocalFile(full);
    }
  });

  zip.writeZip(zipPath);
  return path.basename(zipPath);
}

function safeRestoreBackup(serverDir, zipPath) {
  if (!fs.existsSync(zipPath)) {
    throw new Error('Backup file does not exist');
  }

  const zip = new AdmZip(zipPath);
  const zipEntries = zip.getEntries();
  if (!zipEntries || zipEntries.length === 0) {
    throw new Error('Backup archive is empty.');
  }
  for (const entry of zipEntries) {
    resolveSafeChild(serverDir, entry.entryName);
  }

  const stagingDir = path.join(serverDir, `.restore_stage_${Date.now()}`);
  const movedAside = [];

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    zip.extractAllTo(stagingDir, true);

    const { existing: currentWorlds } = discoverWorldDirs(serverDir);
    const stagedItems = fs.readdirSync(stagingDir, { withFileTypes: true });
    const stagedDirs = stagedItems.filter(e => e.isDirectory()).map(e => e.name);

    // Replace complete world directories so post-snapshot region/player files do not linger
    const dirsToReplace = Array.from(new Set([...currentWorlds, ...stagedDirs]));
    for (const dirName of dirsToReplace) {
      const target = resolveSafeChild(serverDir, dirName);
      if (fs.existsSync(target)) {
        const backupTemp = path.join(serverDir, `.restore_prev_${dirName}_${Date.now()}`);
        fs.renameSync(target, backupTemp);
        movedAside.push({ target, backupTemp });
      }
    }

    try {
      for (const item of stagedItems) {
        const src = path.join(stagingDir, item.name);
        const dest = resolveSafeChild(serverDir, item.name);
        if (item.isDirectory()) {
          fs.renameSync(src, dest);
        } else {
          fs.copyFileSync(src, dest);
        }
      }
    } catch (swapErr) {
      // Roll back replaced directories if restore swap fails
      for (const { target, backupTemp } of movedAside) {
        try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
        if (fs.existsSync(backupTemp)) {
          try { fs.renameSync(backupTemp, target); } catch {}
        }
      }
      throw swapErr;
    }

    for (const { backupTemp } of movedAside) {
      try { fs.rmSync(backupTemp, { recursive: true, force: true }); } catch {}
    }

    return { success: true };
  } finally {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
  }
}

function resetWorldDirs(serverDir) {
  const { existing } = discoverWorldDirs(serverDir);
  const failed = [];
  for (const folder of existing) {
    const wPath = resolveSafeChild(serverDir, folder);
    try {
      fs.rmSync(wPath, { recursive: true, force: true });
      if (fs.existsSync(wPath)) {
        failed.push(folder);
      }
    } catch (err) {
      failed.push(`${folder} (${err.message})`);
    }
  }
  if (failed.length > 0) {
    throw new Error(`Could not remove world folder(s): ${failed.join(', ')}. Ensure the server is stopped and no files are locked.`);
  }
  return existing;
}

module.exports = {
  resolveSafeChild,
  getServerLevelName,
  discoverWorldDirs,
  assertServerInactive,
  locateStagedWorldRoot,
  safeImportWorld,
  exportWorldArchive,
  createBackupArchiveSync,
  safeRestoreBackup,
  resetWorldDirs
};
