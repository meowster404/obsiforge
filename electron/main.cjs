const { app, BrowserWindow, ipcMain, shell, Menu, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execSync, spawnSync } = require('child_process');
const os = require('os');
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const axios = require('axios');
const AdmZip = require('adm-zip');
const pidusage = require('pidusage');
const { isSecureOsStorageAvailable, validateIpcSender } = require('./credentialSecurity.cjs');
const {
  discoverWorldDirs,
  assertServerInactive,
  safeImportWorld,
  exportWorldArchive,
  createBackupArchiveSync: buildWorldBackupZipSync,
  safeRestoreBackup,
  resetWorldDirs
} = require('./worldBackupHelpers.cjs');

let mainWindow = null;

// Keep Electron & Chromium memory footprint lean (<100MB idle target)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('renderer-process-limit', '2');

// Paths
const DEFAULT_DATA_DIR = path.join(app.getPath('userData'), 'obsiforge-data');
const STORAGE_CONFIG_FILE = path.join(app.getPath('userData'), 'storage-location.json');
let DATA_DIR = DEFAULT_DATA_DIR;
try {
  const savedStorage = JSON.parse(fs.readFileSync(STORAGE_CONFIG_FILE, 'utf8'));
  if (savedStorage?.dataDir && path.isAbsolute(savedStorage.dataDir)) DATA_DIR = path.resolve(savedStorage.dataDir);
} catch {}
let SERVERS_DIR = path.join(DATA_DIR, 'servers');
let CONFIG_FILE = path.join(DATA_DIR, 'servers.json');
let OCI_CREDENTIALS_FILE = path.join(DATA_DIR, 'oci-credentials.enc');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(SERVERS_DIR)) fs.mkdirSync(SERVERS_DIR, { recursive: true });
if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ servers: [] }, null, 2));
}

// Active Server Sessions
// serverId -> { process, logs: [], status: 'stopped' | 'starting' | 'running' | 'stopping', statsTimer, watchdogRetries: 0 }
const activeSessions = new Map();
const serverLogBuffers = new Map();
const autoBackupTimers = new Map();
let activeCreateController = null;
let playitProcess = null;
let aternosWakeServer = null;
let aternosWakeConfig = null;
let lastAternosWakeAt = 0;

// =========================================================================
// SECURITY & INPUT SANITIZATION HELPERS
// =========================================================================

function sanitizeId(id) {
  if (typeof id !== 'string') throw new Error('Invalid identifier type');
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean || clean !== id) {
    throw new Error('Access denied: Malicious or illegal identifier');
  }
  return clean;
}

function resolveSafePath(baseDir, ...userSegments) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(baseDir, ...userSegments);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep) && resolvedTarget !== resolvedBase) {
    throw new Error('Access denied: Path traversal attempt detected');
  }
  return resolvedTarget;
}

function sanitizeStdinCommand(input) {
  if (typeof input !== 'string') return '';
  return input.replace(/[\r\n]+/g, ' ').trim();
}

function killProcessTree(pid) {
  if (!pid) return;
  if (os.platform() === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10000
      });
      return;
    } catch {}
  }
  try {
    // Children are spawned detached on POSIX so the whole process group can be killed.
    if (os.platform() !== 'win32') process.kill(-pid, 'SIGKILL');
    else process.kill(pid, 'SIGKILL');
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
}

let configLockPromise = Promise.resolve();
function withServersConfigLock(updater) {
  const run = configLockPromise.then(() => {
    const cfg = loadServersConfig();
    const result = updater(cfg);
    saveServersConfig(cfg);
    return result;
  });
  configLockPromise = run.catch(() => {});
  return run;
}

function loadServersConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error loading servers.json:', err);
    return { servers: [] };
  }
}

function saveServersConfig(data) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

function getRequiredJavaMajor(engine, mcVersion) {
  if (engine === 'bedrock') return 0;
  const raw = String(mcVersion || '').trim();
  const snapMatch = raw.match(/^(\d{2})w\d{2}[a-z]?$/i);
  if (snapMatch && Number(snapMatch[1]) >= 26) return 25;
  const match = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return 21;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] || 0);
  // Year-based Minecraft versions (26.x+) target Java 25.
  if (major >= 26) return 25;
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor === 17) return 16;
  if (minor >= 18) return 17;
  return 8;
}

function getJavaMajor(binPath) {
  if (!binPath || !fs.existsSync(binPath)) return null;
  try {
    const res = spawnSync(binPath, ['-version'], { encoding: 'utf-8', timeout: 3500, windowsHide: true });
    const out = (res.stdout || '') + (res.stderr || '');
    const versionMatch = out.match(/(?:version|openjdk version)\s+"?([0-9._]+)/i);
    if (!versionMatch) return null;
    const versionStr = versionMatch[1];
    if (versionStr.startsWith('1.')) return parseInt(versionStr.split('.')[1], 10);
    return parseInt(versionStr.split('.')[0], 10);
  } catch {
    return null;
  }
}

function findJavaBinInDir(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const target = os.platform() === 'win32' ? 'java.exe' : 'java';
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === target && path.basename(dir).toLowerCase() === 'bin') {
      return full;
    }
    if (entry.isDirectory()) {
      const found = findJavaBinInDir(full);
      if (found) return found;
    }
  }
  return null;
}

function removeServerRuntimeDir(serverId) {
  const runtimeDir = path.join(DATA_DIR, 'runtimes', 'servers', sanitizeId(serverId));
  if (fs.existsSync(runtimeDir)) {
    try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch {}
  }
}

async function resolveRequiredJavaMajor(engine, mcVersion) {
  const fallback = getRequiredJavaMajor(engine, mcVersion);
  if (engine === 'bedrock' || !mcVersion) return fallback;
  try {
    const manifestUrl = process.env.VITE_MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
    const manifestRes = await axios.get(manifestUrl, { timeout: 15000 });
    const targetId = /latest/i.test(String(mcVersion))
      ? (manifestRes.data?.latest?.release || mcVersion)
      : mcVersion;
    const versionEntry = (manifestRes.data?.versions || []).find(v => v.id === targetId);
    if (versionEntry?.url) {
      const detailRes = await axios.get(versionEntry.url, { timeout: 15000 });
      const major = Number(detailRes.data?.javaVersion?.majorVersion);
      if (Number.isFinite(major) && major > 0) return major;
    }
  } catch {
    // Offline or metadata unavailable: fall back to the built-in compatibility table.
  }
  return fallback;
}

function createSpeedTracker() {
  let lastTime = Date.now();
  let lastBytes = 0;
  let lastSpeed = 0;
  return (totalLoaded) => {
    const now = Date.now();
    const dt = (now - lastTime) / 1000;
    if (dt >= 0.25) {
      const deltaBytes = Math.max(0, totalLoaded - lastBytes);
      lastSpeed = Number(((deltaBytes / (1024 * 1024)) / dt).toFixed(2));
      lastTime = now;
      lastBytes = totalLoaded;
    }
    return lastSpeed;
  };
}

// Streamed multi-connection downloader (4 concurrent Range threads when supported, single-stream fallback).
// Streams directly to disk so large JDK/JAR downloads never spike Node/Electron RAM.
async function downloadFileFast(url, targetPath, options = {}) {
  const { signal, headers = {}, onProgress, concurrency = 4, timeout = 240000 } = options;
  if (signal?.aborted) throw new Error('Cancelled by user.');

  const tmpPath = `${targetPath}.part`;
  let totalBytes = 0;
  let supportsRanges = false;
  let finalUrl = url;

  try {
    const headRes = await axios.head(url, { headers, maxRedirects: 8, timeout: 15000, signal });
    finalUrl = headRes.request?.res?.responseUrl || url;
    totalBytes = parseInt(headRes.headers['content-length'] || '0', 10);
    supportsRanges = String(headRes.headers['accept-ranges'] || '').toLowerCase().includes('bytes') && totalBytes > 2 * 1024 * 1024;
  } catch {
    // HEAD may be blocked on some CDNs; fall back to single GET stream.
  }

  if (supportsRanges && concurrency > 1) {
    const fd = fs.openSync(tmpPath, 'w');
    fs.ftruncateSync(fd, totalBytes);
    fs.closeSync(fd);

    const chunkSize = Math.ceil(totalBytes / concurrency);
    let downloadedBytes = 0;
    let lastPercent = -1;
    let lastEmitAt = 0;
    const getSpeedMBps = createSpeedTracker();

    const tasks = Array.from({ length: concurrency }, (_, idx) => {
      const start = idx * chunkSize;
      const end = Math.min(totalBytes - 1, (idx + 1) * chunkSize - 1);
      if (start > end) return Promise.resolve();

      return (async () => {
        const res = await axios.get(finalUrl, {
          responseType: 'stream',
          timeout,
          signal,
          maxRedirects: 8,
          headers: { ...headers, Range: `bytes=${start}-${end}` }
        });
        let offset = start;
        await new Promise((resolve, reject) => {
          const writeStream = fs.createWriteStream(tmpPath, { flags: 'r+', start });
          res.data.on('data', (chunk) => {
            downloadedBytes += chunk.length;
            offset += chunk.length;
            if (onProgress) {
              const now = Date.now();
              const percent = Math.min(99, Math.round((downloadedBytes / totalBytes) * 100));
              if (percent !== lastPercent || now - lastEmitAt >= 300) {
                lastPercent = percent;
                lastEmitAt = now;
                onProgress(downloadedBytes, totalBytes, percent, getSpeedMBps(downloadedBytes));
              }
            }
          });
          res.data.on('error', reject);
          writeStream.on('error', reject);
          writeStream.on('finish', resolve);
          res.data.pipe(writeStream);
        });
      })();
    });

    try {
      await Promise.all(tasks);
      fs.renameSync(tmpPath, targetPath);
      return { totalBytes };
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch {}
      if (signal?.aborted || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
        throw new Error('Cancelled by user.');
      }
      // If range requests fail mid-flight, fall through to single-stream download.
    }
  }

  const res = await axios.get(url, {
    responseType: 'stream',
    maxRedirects: 8,
    timeout,
    signal,
    headers
  });
  const len = parseInt(res.headers['content-length'] || '0', 10);
  let loaded = 0;
  let lastPercent = -1;
  let lastBytesReport = 0;
  let lastEmitAt = 0;
  const getSpeedMBps = createSpeedTracker();

  try {
    await new Promise((resolve, reject) => {
      const writer = fs.createWriteStream(tmpPath);
      res.data.on('data', (chunk) => {
        loaded += chunk.length;
        if (onProgress) {
          const now = Date.now();
          if (len > 0) {
            const percent = Math.min(99, Math.round((loaded / len) * 100));
            if (percent !== lastPercent || now - lastEmitAt >= 300) {
              lastPercent = percent;
              lastEmitAt = now;
              onProgress(loaded, len, percent, getSpeedMBps(loaded));
            }
          } else if (loaded - lastBytesReport >= 512 * 1024 || now - lastEmitAt >= 300) {
            lastBytesReport = loaded;
            lastEmitAt = now;
            onProgress(loaded, 0, -1, getSpeedMBps(loaded));
          }
        }
      });
      res.data.on('error', reject);
      writer.on('error', reject);
      writer.on('finish', resolve);
      res.data.pipe(writer);
    });
    fs.renameSync(tmpPath, targetPath);
    return { totalBytes: len || loaded };
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    if (signal?.aborted || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
      throw new Error('Cancelled by user.');
    }
    throw err;
  }
}

// Async installer runner (avoids spawnSync ENOBUFS 1MB limit and keeps UI responsive)
function runCommandAsync(command, args, options = {}) {
  const { cwd, timeoutMs = 240000, signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled by user.'));
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const appendTail = (chunk) => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
    };
    child.stdout?.on('data', appendTail);
    child.stderr?.on('data', appendTail);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      reject(new Error(`Installer timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    const onAbort = () => {
      clearTimeout(timer);
      killProcessTree(child.pid);
      reject(new Error('Cancelled by user.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (timedOut || signal?.aborted) return;
      resolve({ status: code, tail });
    });
  });
}

async function installPortableJava(majorVersion = 21, options = {}) {
  const requested = Number(majorVersion);
  const ver = Number.isFinite(requested) && requested > 0 ? requested : 21;
  const perServer = Boolean(options.serverId);
  const signal = options.signal;
  const runtimesDir = perServer
    ? path.join(DATA_DIR, 'runtimes', 'servers', sanitizeId(options.serverId), `java-${ver}`)
    : path.join(DATA_DIR, 'runtimes', `java-${ver}`);
  fs.mkdirSync(runtimesDir, { recursive: true });

  const existingJava = findJavaBinInDir(runtimesDir);
  if (existingJava) {
    return {
      success: true,
      javaPath: existingJava,
      majorVersion: ver,
      message: `Java ${ver}${perServer ? ' (dedicated for this server)' : ''} is already installed at ${existingJava}`
    };
  }

  const arch = os.arch() === 'arm64' ? 'aarch64' : 'x64';
  const platform = os.platform() === 'win32' ? 'windows' : (os.platform() === 'darwin' ? 'mac' : 'linux');
  const ext = platform === 'windows' ? 'zip' : 'tar.gz';
  const fileName = `temurin-${ver}.${ext}`;
  const apiUrl = `https://api.adoptium.net/v3/binary/latest/${ver}/ga/${platform}/${arch}/jdk/hotspot/normal/eclipse`;

  // Shared archive cache avoids re-downloading 200MB+ JDK on retry or new server creation
  const cacheDir = path.join(DATA_DIR, 'runtimes', 'cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedArchive = path.join(cacheDir, `${platform}-${arch}-${fileName}`);

  const emitProgress = (status, extra = {}) => {
    mainWindow?.webContents.send('download:progress', {
      engine: `Java ${ver}`,
      mcVersion: perServer ? 'server runtime' : '',
      jarName: fileName,
      status,
      ...extra
    });
  };

  try {
    emitProgress('resolving', { percent: 0 });
    if (!fs.existsSync(cachedArchive) || fs.statSync(cachedArchive).size < 1024 * 1024) {
      await downloadFileFast(apiUrl, cachedArchive, {
        signal,
        concurrency: 4,
        onProgress: (downloadedBytes, totalBytes, percent, speedMBps) => {
          emitProgress('downloading', { downloadedBytes, totalBytes, percent, speedMBps });
        }
      });
    } else {
      const sz = fs.statSync(cachedArchive).size;
      emitProgress('downloading', { percent: 99, downloadedBytes: sz, totalBytes: sz });
    }

    if (ext === 'zip') {
      if (os.platform() === 'win32') {
        // Use native tar.exe (built into Windows 10/11) to extract without loading 200MB zip into Node RAM
        const extract = await runCommandAsync('tar', ['-xf', cachedArchive, '-C', runtimesDir], { timeoutMs: 120000, signal });
        if (extract.status !== 0) {
          const zip = new AdmZip(cachedArchive);
          zip.extractAllTo(runtimesDir, true);
        }
      } else {
        const zip = new AdmZip(cachedArchive);
        zip.extractAllTo(runtimesDir, true);
      }
    } else {
      await runCommandAsync('tar', ['-xzf', cachedArchive, '-C', runtimesDir], { timeoutMs: 120000, signal });
    }

    const javaPath = findJavaBinInDir(runtimesDir);
    if (!javaPath) {
      try { fs.unlinkSync(cachedArchive); } catch {}
      emitProgress('error', { percent: 0, error: `Java ${ver} was downloaded but the java executable could not be found.` });
      return { success: false, message: 'Portable JDK downloaded, but java executable could not be located.' };
    }
    emitProgress('completed', { percent: 100 });
    return {
      success: true,
      javaPath,
      majorVersion: ver,
      message: `Portable Adoptium Java ${ver}${perServer ? ' installed for this server only' : ''} at ${javaPath}`
    };
  } catch (err) {
    try { fs.rmSync(runtimesDir, { recursive: true, force: true }); } catch {}
    emitProgress('error', { percent: 0, error: `Failed installing Java ${ver}: ${err.message}` });
    return { success: false, message: `Failed installing portable Java ${ver}: ${err.message}` };
  }
}

function scanJavaRuntimes(requiredMajor) {
  const found = [];
  const checkedPaths = new Set();

  function testJava(binPath, label = '') {
    if (!binPath || checkedPaths.has(binPath)) return;
    checkedPaths.add(binPath);
    try {
      if (fs.existsSync(binPath)) {
        const res = spawnSync(binPath, ['-version'], { encoding: 'utf-8', timeout: 3000 });
        const out = (res.stdout || '') + (res.stderr || '');
        const versionMatch = out.match(/(?:version|openjdk version)\s+"?([0-9._]+)/i);
        const versionStr = versionMatch ? versionMatch[1] : 'Unknown';
        let major = 8;
        if (versionStr.startsWith('1.')) {
          major = parseInt(versionStr.split('.')[1], 10);
        } else {
          major = parseInt(versionStr.split('.')[0], 10);
        }
        found.push({
          path: binPath,
          version: versionStr,
          majorVersion: major,
          label: label || `Java ${major} (${versionStr})`
        });
      }
    } catch {
      // Ignored
    }
  }

  // Check system PATH java
  try {
    const lookup = os.platform() === 'win32' ? 'where java' : 'which -a java';
    const sysJava = execSync(lookup, { encoding: 'utf-8', timeout: 2000 })
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    sysJava.forEach(p => testJava(p, 'System PATH Java'));
  } catch {}

  // Check standard Program Files locations on Windows
  const searchDirs = os.platform() === 'win32' ? [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\BellSoft',
    'C:\\Program Files\\Amazon Corretto',
    'C:\\Program Files\\Microsoft\\jdk',
    'C:\\Program Files (x86)\\Java'
  ] : os.platform() === 'darwin' ? [
    '/Library/Java/JavaVirtualMachines', '/opt/homebrew/opt', '/usr/local/opt'
  ] : [
    '/usr/lib/jvm', '/usr/java', '/opt/java'
  ];

  for (const sDir of searchDirs) {
    if (fs.existsSync(sDir)) {
      try {
        const subdirs = fs.readdirSync(sDir);
        for (const sub of subdirs) {
          const candidate = path.join(sDir, sub, 'Contents', 'Home', 'bin', os.platform() === 'win32' ? 'java.exe' : 'java');
          const alternate = path.join(sDir, sub, 'bin', os.platform() === 'win32' ? 'java.exe' : 'java');
          testJava(candidate, `${sub}`);
          testJava(alternate, `${sub}`);
        }
      } catch {}
    }
  }

  const managedRuntimes = path.join(DATA_DIR, 'runtimes');
  if (fs.existsSync(managedRuntimes)) {
    const visit = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase() === (os.platform() === 'win32' ? 'java.exe' : 'java') && path.basename(dir).toLowerCase() === 'bin') testJava(full, 'ObsiForge managed runtime');
        else if (entry.isDirectory()) visit(full);
      }
    };
    try { visit(managedRuntimes); } catch {}
  }
  return requiredMajor ? found.filter(runtime => runtime.majorVersion === Number(requiredMajor)) : found;
}

function createWindow() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
  }

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0a0a0a',
    title: 'ObsiForge',
    icon: path.join(__dirname, '../public/obsiforge-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: true,
      spellcheck: false
    }
  });

  const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const menu = Menu.buildFromTemplate([
      ...(params.isEditable ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }] : [{ role: 'copy' }])
    ]);
    menu.popup({ window: mainWindow });
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[RENDERER_CONSOLE L${level}] ${message} (${sourceId}:${line})`);
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[DID_FAIL_LOAD] (${errorCode}) ${errorDescription} - ${validatedURL}`);
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[RENDER_PROCESS_GONE]', details);
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    if (process.env.OBSIFORGE_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools();
    }
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let isQuittingApp = false;

function cleanupAllBackgroundTimersAndProxies() {
  for (const timer of autoBackupTimers.values()) {
    try { clearInterval(timer); } catch {}
  }
  autoBackupTimers.clear();
  if (playitProcess) {
    try { killProcessTree(playitProcess.pid); } catch {}
    playitProcess = null;
  }
  if (aternosWakeServer) {
    try { aternosWakeServer.close(); } catch {}
    aternosWakeServer = null;
  }
}

function getLiveServerSessions() {
  const live = [];
  for (const [id, s] of activeSessions.entries()) {
    if (s && s.process && !s.process.killed && s.process.exitCode === null) {
      live.push({ id, session: s });
    }
  }
  return live;
}

app.on('before-quit', (event) => {
  if (isQuittingApp) return;
  const live = getLiveServerSessions();
  if (live.length === 0) {
    isQuittingApp = true;
    cleanupAllBackgroundTimersAndProxies();
    return;
  }

  // Gracefully stop all local Minecraft server processes so none remain orphaned using CPU/RAM.
  event.preventDefault();
  isQuittingApp = true;

  for (const { session } of live) {
    session.stopRequested = true;
    if (session.statsTimer) { clearInterval(session.statsTimer); session.statsTimer = null; }
    if (session.stopTimer) { clearTimeout(session.stopTimer); session.stopTimer = null; }
    if (session.watchdogTimer) { clearTimeout(session.watchdogTimer); session.watchdogTimer = null; }
    try {
      session.process.stdin?.write('stop\n');
    } catch {}
  }

  const exitPromises = live.map(({ session }) => new Promise((resolve) => {
    if (!session.process || session.process.exitCode !== null) return resolve();
    session.process.once('close', () => resolve());
    setTimeout(() => {
      if (session.process && session.process.exitCode === null) {
        killProcessTree(session.process.pid);
      }
      resolve();
    }, 3500);
  }));

  Promise.all(exitPromises).finally(() => {
    cleanupAllBackgroundTimersAndProxies();
    app.exit(0);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// =========================================================================
// IPC HANDLERS
// =========================================================================

// System
ipcMain.handle('storage:get-location', async () => ({ dataDir: DATA_DIR, defaultDataDir: DEFAULT_DATA_DIR }));
ipcMain.handle('storage:choose-location', async () => {
  const runningNames = [];
  for (const [id, s] of activeSessions.entries()) {
    if (s && s.process && !s.process.killed && s.process.exitCode === null && (s.status === 'running' || s.status === 'starting' || s.status === 'stopping')) {
      runningNames.push(id);
    }
  }
  if (runningNames.length > 0) {
    return { success: false, message: 'Stop all running servers before migrating storage. This prevents world corruption.' };
  }
  const targetWindow = BrowserWindow.getFocusedWindow() || mainWindow || undefined;
  const result = await dialog.showOpenDialog(targetWindow, {
    title: 'Choose drive or folder for ObsiForgeData',
    buttonLabel: 'Select Folder & Migrate',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) return { success: false, cancelled: true };
  const destination = path.resolve(result.filePaths[0]);
  if (destination === DATA_DIR || destination.startsWith(DATA_DIR + path.sep)) return { success: false, message: 'Choose a folder outside the current ObsiForge data directory.' };
  const nextDataDir = path.basename(destination).toLowerCase() === 'obsiforgedata'
    ? destination
    : path.join(destination, 'ObsiForgeData');
  const nextServersDir = path.join(nextDataDir, 'servers');
  const nextConfigFile = path.join(nextDataDir, 'servers.json');
  try {
    fs.mkdirSync(nextDataDir, { recursive: true });
    // Copy the complete ObsiForge data directory (servers, backups, runtimes and encrypted credentials).
    if (fs.existsSync(DATA_DIR)) fs.cpSync(DATA_DIR, nextDataDir, { recursive: true, force: true, errorOnExist: false });
    fs.mkdirSync(nextServersDir, { recursive: true });
    if (!fs.existsSync(nextConfigFile)) fs.writeFileSync(nextConfigFile, JSON.stringify({ servers: [] }, null, 2));
    const copiedConfig = JSON.parse(fs.readFileSync(nextConfigFile, 'utf8'));
    const legacyDirectories = [];
    for (const server of (copiedConfig.servers || [])) {
      const safeId = sanitizeId(server.id);
      const targetDir = path.join(nextServersDir, safeId);
      if (!fs.existsSync(targetDir) && server.serverDir && path.isAbsolute(server.serverDir) && fs.existsSync(server.serverDir)) {
        fs.cpSync(server.serverDir, targetDir, { recursive: true, force: true });
        legacyDirectories.push(server.serverDir);
      }
      if (!fs.existsSync(targetDir)) throw new Error('Migration verification failed for server ' + server.name);
      server.serverDir = targetDir;
      if (server.javaPath && path.isAbsolute(server.javaPath)) {
        const oldRuntimeRoot = path.join(DATA_DIR, 'runtimes') + path.sep;
        if (server.javaPath.startsWith(oldRuntimeRoot)) {
          server.javaPath = path.join(nextDataDir, path.relative(DATA_DIR, server.javaPath));
        }
      }
    }
    fs.writeFileSync(nextConfigFile, JSON.stringify(copiedConfig, null, 2));
    fs.writeFileSync(STORAGE_CONFIG_FILE, JSON.stringify({ dataDir: nextDataDir }, null, 2));
    const previousDataDir = DATA_DIR;
    DATA_DIR = nextDataDir; SERVERS_DIR = nextServersDir; CONFIG_FILE = nextConfigFile;
    OCI_CREDENTIALS_FILE = path.join(nextDataDir, 'oci-credentials.enc');
    if (previousDataDir !== nextDataDir) {
      try { fs.rmSync(previousDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
      catch (cleanupError) { console.warn('Old server data cleanup deferred:', cleanupError); }
    }
    for (const legacyDir of legacyDirectories) {
      if (legacyDir !== previousDataDir && legacyDir !== nextDataDir) {
        try { fs.rmSync(legacyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
        catch (cleanupError) { console.warn('Legacy server directory cleanup deferred:', cleanupError); }
      }
    }
    return { success: true, dataDir: DATA_DIR, migratedServers: (copiedConfig.servers || []).length, message: 'Server storage migrated and verified.' };
  } catch (err) {
    return { success: false, message: 'Storage migration failed. The previous data has been kept. ' + err.message };
  }
});

function isTcpPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '0.0.0.0');
  });
}

async function checkPortStatus(port, excludeServerId = '') {
  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort < 1024 || numPort > 65535) {
    return { available: false, inUseByProcess: false, reason: 'Port must be between 1024 and 65535.', suggestedPort: 25565 };
  }

  const cfg = loadServersConfig();
  const conflictServer = (cfg.servers || []).find(s => s.id !== excludeServerId && Number(s.port) === numPort);
  const conflictSession = conflictServer ? activeSessions.get(conflictServer.id) : null;
  const conflictRunning = Boolean(
    conflictSession && conflictSession.process && !conflictSession.process.killed && conflictSession.process.exitCode === null
  );

  const osPortFree = await isTcpPortFree(numPort);

  let suggestedPort = numPort;
  if (!osPortFree || conflictServer) {
    const usedPorts = new Set((cfg.servers || []).map(s => Number(s.port)));
    for (let p = Math.max(25565, numPort + 1); p <= 65535; p++) {
      if (!usedPorts.has(p) && await isTcpPortFree(p)) {
        suggestedPort = p;
        break;
      }
    }
  }

  if (!osPortFree) {
    return {
      available: false,
      inUseByProcess: true,
      conflictServerName: conflictServer?.name || null,
      reason: conflictRunning && conflictServer
        ? `Port ${numPort} is currently in use by running server "${conflictServer.name}".`
        : `Port ${numPort} is currently occupied by another running process on this PC.`,
      suggestedPort
    };
  }

  if (conflictServer) {
    return {
      available: false,
      inUseByProcess: false,
      conflictServerName: conflictServer.name,
      reason: `Port ${numPort} is already assigned to server "${conflictServer.name}" (currently stopped).`,
      suggestedPort
    };
  }

  return { available: true, inUseByProcess: false, conflictServerName: null, reason: '', suggestedPort: numPort };
}

ipcMain.handle('system:check-port', async (_e, port, excludeServerId) => {
  return await checkPortStatus(port, excludeServerId || '');
});

ipcMain.handle('system:get-info', async () => {
  return {
    platform: process.platform,
    arch: process.arch,
    totalMem: Math.round(os.totalmem() / (1024 * 1024 * 1024)),
    freeMem: Math.round(os.freemem() / (1024 * 1024 * 1024)),
    cpus: os.cpus().length,
    hostname: os.hostname(),
    dataDir: DATA_DIR
  };
});

function getTailscaleInstallCommand(platform = process.platform) {
  return platform === 'win32'
    ? 'winget install --id Tailscale.Tailscale -e'
    : platform === 'darwin'
      ? 'brew install --cask tailscale'
      : 'curl -fsSL https://tailscale.com/install.sh | sh';
}

function findTailscaleExecutable(platform = process.platform) {
  const candidates = platform === 'darwin'
    ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', path.join(os.homedir(), 'Applications', 'Tailscale.app', 'Contents', 'MacOS', 'Tailscale')]
    : platform === 'win32'
      ? ['tailscale.exe', 'tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
      : ['tailscale', '/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale'];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['version'], { encoding: 'utf8', timeout: 4000, windowsHide: true, shell: platform === 'win32' });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

function readTailscaleStatus() {
  const platform = process.platform;
  const installCommand = getTailscaleInstallCommand(platform);
  const executable = findTailscaleExecutable(platform);
  if (!executable) {
    return {
      installed: false,
      connected: false,
      ip: null,
      dnsName: null,
      tailnetName: null,
      peers: [],
      platform,
      installCommand,
      message: 'Tailscale is not installed or its CLI is unavailable.'
    };
  }
  const status = spawnSync(executable, ['status', '--json'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
  let payload = {};
  try { payload = JSON.parse(status.stdout || '{}'); } catch {}
  const ip = Array.isArray(payload.Self?.TailscaleIPs) ? payload.Self.TailscaleIPs.find(v => String(v).includes('.')) : null;
  const dnsName = payload.Self?.DNSName ? String(payload.Self.DNSName).replace(/\.$/, '') : null;
  const tailnetName = payload.CurrentTailnet?.Name ? String(payload.CurrentTailnet.Name) : null;
  const peers = payload.Peer && typeof payload.Peer === 'object'
    ? Object.values(payload.Peer).map((peer) => ({
        hostName: String(peer?.HostName || peer?.DNSName || 'Device').replace(/\.$/, ''),
        ip: Array.isArray(peer?.TailscaleIPs) ? (peer.TailscaleIPs.find(v => String(v).includes('.')) || null) : null,
        online: Boolean(peer?.Online),
        os: peer?.OS ? String(peer.OS) : undefined
      }))
    : [];
  const connected = status.status === 0 && payload.BackendState === 'Running';
  return {
    installed: true,
    connected,
    ip: ip || null,
    dnsName,
    tailnetName,
    peers,
    platform,
    installCommand,
    message: connected
      ? `Tailscale is connected${tailnetName ? ` (${tailnetName})` : ''}.`
      : 'Tailscale is installed but not connected. Click Connect Tailscale to sign in.'
  };
}

ipcMain.handle('system:get-tailscale-status', async () => {
  return readTailscaleStatus();
});

ipcMain.handle('system:connect-tailscale', async (_event, authKey) => {
  const platform = process.platform;
  const executable = findTailscaleExecutable(platform);
  if (!executable) {
    return {
      success: false,
      authUrl: null,
      status: readTailscaleStatus(),
      message: 'Tailscale is not installed yet. Install Tailscale first, then click Connect.'
    };
  }
  const cleanKey = typeof authKey === 'string' ? authKey.trim() : '';
  const args = cleanKey ? ['up', `--auth-key=${cleanKey}`] : ['up'];

  return await new Promise((resolve) => {
    let output = '';
    let authUrl = null;
    let settled = false;
    const child = spawn(executable, args, { windowsHide: true, shell: platform === 'win32' });

    const finish = (success, message) => {
      if (settled) return;
      settled = true;
      resolve({ success, authUrl, status: readTailscaleStatus(), message });
    };

    const handleChunk = (chunk) => {
      output += chunk.toString();
      const match = output.match(/https:\/\/login\.tailscale\.com\/[^\s\r\n]+/i);
      if (match && !authUrl) {
        authUrl = match[0];
        shell.openExternal(authUrl).catch(() => {});
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);
    child.on('error', (err) => finish(false, `Failed to start Tailscale login: ${err.message}`));
    child.on('close', (code) => {
      const latest = readTailscaleStatus();
      if (latest.connected || code === 0) {
        finish(true, latest.connected ? 'Tailscale connected! Your Tailnet IP is ready.' : 'Tailscale login started. Complete sign-in in your browser, then click Refresh.');
      } else {
        const cleanMsg = output.trim().split(/\r?\n/).slice(-2).join(' ') || `Tailscale exited with code ${code}.`;
        finish(false, authUrl ? 'Opened Tailscale sign-in in your browser. Complete login, then click Refresh.' : cleanMsg);
      }
    });

    setTimeout(() => {
      const latest = readTailscaleStatus();
      if (latest.connected) {
        finish(true, 'Tailscale connected!');
      } else if (authUrl) {
        finish(true, 'Opened Tailscale sign-in in your browser. Complete login, then click Refresh.');
      }
    }, 5000);
  });
});

ipcMain.handle('system:check-cloud-credentials', async (_event, provider) => {
  const checks = {
    aws: { command: 'aws', args: ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], label: 'AWS CLI' },
    gcp: { command: 'gcloud', args: ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], label: 'Google Cloud CLI' },
    azure: { command: 'az', args: ['account', 'show', '--query', 'id', '--output', 'tsv'], label: 'Azure CLI' }
  };
  const check = checks[provider];
  if (!check) return { success: false, message: 'Unsupported cloud provider.' };
  let savedCredentials = {};
  try {
    if (fs.existsSync(OCI_CREDENTIALS_FILE) && isSecureOsStorageAvailable(safeStorage).available) {
      const encoded = fs.readFileSync(OCI_CREDENTIALS_FILE, 'utf8').trim();
      if (encoded) savedCredentials = JSON.parse(safeStorage.decryptString(Buffer.from(encoded, 'base64')));
    }
  } catch (error) {
    return { success: false, message: 'Could not read encrypted provider credentials: ' + error.message };
  }
  const env = { ...process.env };
  if (provider === 'aws') {
    const accessKey = typeof savedCredentials.awsAccessKeyId === 'string' ? savedCredentials.awsAccessKeyId.trim() : '';
    const secretKey = typeof savedCredentials.awsSecretAccessKey === 'string' ? savedCredentials.awsSecretAccessKey.trim() : '';
    const awsRegion = typeof savedCredentials.region === 'string' ? savedCredentials.region.trim() : '';
    if ((accessKey && !secretKey) || (!accessKey && secretKey)) {
      return { success: false, message: 'Enter both AWS Access Key ID and AWS Secret Access Key, or leave both blank to use your AWS CLI profile.' };
    }
    if (accessKey && secretKey) {
      env.AWS_ACCESS_KEY_ID = accessKey;
      env.AWS_SECRET_ACCESS_KEY = secretKey;
    }
    if (awsRegion && awsRegion !== 'us-ashburn-1') {
      env.AWS_DEFAULT_REGION = awsRegion;
    }
  }
  if (provider === 'gcp') {
    if (!savedCredentials.gcpProjectId) return { success: false, message: 'Enter and save your GCP Project ID before continuing.' };
    env.CLOUDSDK_CORE_PROJECT = savedCredentials.gcpProjectId;
  }
  if (provider === 'azure' && !savedCredentials.azureResourceGroup) {
    return { success: false, message: 'Enter and save an Azure Resource Group before continuing.' };
  }
  let result = spawnSync(check.command, check.args, {
    encoding: 'utf8', timeout: 12000, windowsHide: true,
    shell: process.platform === 'win32', env
  });
  if (provider === 'aws' && process.platform === 'win32') {
    const winAwsExe = 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe';
    const stderrText = String(result.stderr || '');
    const missingFromPath = Boolean(result.error) || (result.status !== 0 && /not recognized|ENOENT/i.test(stderrText));
    if (missingFromPath && fs.existsSync(winAwsExe)) {
      result = spawnSync(winAwsExe, check.args, {
        encoding: 'utf8', timeout: 12000, windowsHide: true,
        shell: false, env
      });
    }
  }
  if (result.error) {
    return { success: false, message: `${check.label} is not installed or could not be started. Install it and sign in before creating a cloud server.` };
  }
  const account = String(result.stdout || '').trim();
  if (result.status !== 0 || !account) {
    const detail = String(result.stderr || '').trim().split(/\r?\n/).filter(Boolean)[0];
    return {
      success: false,
      message: detail
        ? `${check.label} check failed: ${detail}`
        : `No active ${provider.toUpperCase()} account found. Sign in with the provider CLI and retry.`
    };
  }
  return { success: true, account, message: `Authenticated with ${provider.toUpperCase()} account ${account}.` };
});

ipcMain.handle('system:select-pem-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select AWS EC2 SSH Private Key (.pem)',
    properties: ['openFile'],
    filters: [
      { name: 'PEM Private Key', extensions: ['pem', 'key'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { success: false, cancelled: true };
  }
  return { success: true, filePath: result.filePaths[0] };
});

ipcMain.handle('system:detect-java', async (_event, requiredMajor) => {
  return scanJavaRuntimes(Number(requiredMajor) || undefined);
});

ipcMain.handle('system:open-url', async (_e, url) => {
  shell.openExternal(url);
  return true;
});

ipcMain.handle('system:open-folder', async (_e, folderPath) => {
  shell.openPath(folderPath);
  return true;
});

ipcMain.handle('system:download-and-install-update', async (_e, downloadUrl) => {
  try {
    if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl) || !/\.(exe|dmg|zip)(\?.*)?$/i.test(downloadUrl)) {
      return { success: false, error: 'No valid installer binary URL (.exe, .dmg, or .zip) was found for this release.' };
    }
    const tempDir = app.getPath('temp');
    const urlExtMatch = downloadUrl.match(/\.(exe|dmg|zip)(?:\?.*)?$/i);
    const ext = urlExtMatch ? urlExtMatch[1].toLowerCase() : (os.platform() === 'win32' ? 'exe' : 'dmg');
    const installerFileName = `ObsiForge-Setup-${Date.now()}.${ext}`;
    const targetPath = path.join(tempDir, installerFileName);

    const writer = fs.createWriteStream(targetPath);
    const response = await axios({
      url: downloadUrl,
      method: 'GET',
      responseType: 'stream',
      maxRedirects: 10,
      headers: {
        'User-Agent': 'ObsiForge-Updater'
      }
    });

    const contentType = String(response.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html')) {
      writer.close();
      try { fs.unlinkSync(targetPath); } catch {}
      return { success: false, error: 'Release asset returned an HTML page instead of an installer binary.' };
    }

    const totalLength = parseInt(response.headers['content-length'] || '0', 10);
    let downloadedLength = 0;
    let lastEmitAt = 0;
    const getSpeedMBps = createSpeedTracker();

    response.data.on('data', (chunk) => {
      downloadedLength += chunk.length;
      const now = Date.now();
      if (mainWindow && !mainWindow.isDestroyed() && (now - lastEmitAt >= 250 || downloadedLength === totalLength)) {
        lastEmitAt = now;
        const percent = totalLength > 0 ? Math.round((downloadedLength / totalLength) * 100) : 0;
        mainWindow.webContents.send('update:download-progress', {
          percent,
          transferredMb: (downloadedLength / (1024 * 1024)).toFixed(1),
          totalMb: totalLength > 0 ? (totalLength / (1024 * 1024)).toFixed(1) : 'Unknown',
          speedMBps: getSpeedMBps(downloadedLength),
          status: 'downloading'
        });
      }
    });

    await new Promise((resolve, reject) => {
      response.data.pipe(writer);
      writer.on('finish', resolve);
      writer.on('error', reject);
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update:download-progress', {
        percent: 100,
        transferredMb: (downloadedLength / (1024 * 1024)).toFixed(1),
        totalMb: (downloadedLength / (1024 * 1024)).toFixed(1),
        status: 'installing'
      });
    }

    if (os.platform() === 'win32') {
      // Silent in-place update so user never has to click through an .exe wizard
      const child = spawn(targetPath, ['/S'], {
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
    } else {
      await shell.openPath(targetPath);
    }

    setTimeout(() => {
      app.isQuitting = true;
      app.quit();
    }, 1500);

    return { success: true };
  } catch (err) {
    console.error('Update download/install error:', err);
    return { success: false, error: err.message || String(err) };
  }
});

function generateObsiForgeAddress(serverName) {
  const clean = (serverName || 'server')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'node';
  const randCode = Math.random().toString(36).substring(2, 6);
  const baseDomain = process.env.VITE_BASE_TUNNEL_DOMAIN || 'obsiforge.ply.gg';
  return `${clean}.${randCode}.${baseDomain}`;
}

// Servers List & CRUD
ipcMain.handle('servers:get-all', async () => {
  const cfg = loadServersConfig();
  let updated = false;
  const enriched = cfg.servers.map(s => {
    const session = activeSessions.get(s.id);
    let tunnelAddress = s.tunnelAddress;
    if (!tunnelAddress && s.networkAccess === 'playit') {
      tunnelAddress = generateObsiForgeAddress(s.name);
      s.tunnelAddress = tunnelAddress;
      updated = true;
    }
    return {
      ...s,
      tunnelAddress,
      status: session ? session.status : 'stopped',
      serverDir: path.join(SERVERS_DIR, s.id)
    };
  });
  if (updated) {
    saveServersConfig(cfg);
  }
  return enriched;
});

function generateRandomSeed() {
  const sign = Math.random() > 0.5 ? '' : '-';
  const randPart = Math.floor(Math.random() * 8999999999999999 + 1000000000000000).toString();
  return `${sign}${randPart}`;
}

function applyAntiCheatAndHardening(serverDir, engine) {
  // 1. Enforce anti-cheat & exploit mitigations in server.properties
  const propFile = path.join(serverDir, 'server.properties');
  if (fs.existsSync(propFile)) {
    let raw = fs.readFileSync(propFile, 'utf-8');
    const hardenRules = [
      ['allow-flight', 'false'],
      ['rate-limit', '100'],
      ['network-compression-threshold', '256'],
      ['sync-chunk-writes', 'true'],
      ['spawn-protection', '16']
    ];
    for (const [key, val] of hardenRules) {
      const reg = new RegExp(`^${key}\\s*=.*$`, 'm');
      if (reg.test(raw)) {
        raw = raw.replace(reg, `${key}=${val}`);
      } else {
        raw += `\n${key}=${val}\n`;
      }
    }
    fs.writeFileSync(propFile, raw, 'utf-8');
  }

  // 2. Paper / Purpur native Engine Anti-Xray Mode 2 (Ore Obfuscator)
  // Obfuscates hidden ores, diamond ore, deepslate diamond ore, ancient debris, lapis, chests, spawners
  // from hacked client Xray texture packs, Freecam, and chest ESP
  if (['paper', 'purpur'].includes(engine)) {
    const configDir = path.join(serverDir, 'config');
    if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });

    const paperWorldConfig = path.join(configDir, 'paper-world-defaults.yml');
    const antiXrayYaml = [
      '# Paper World Defaults - Hardened Anti-Cheat & Anti-Xray generated by ObsiForge',
      'anticheat:',
      '  anti-xray:',
      '    enabled: true',
      '    engine-mode: 2',
      '    max-block-height: 64',
      '    update-radius: 2',
      '    use-permission: false',
      '    hidden-blocks:',
      '      - copper_ore',
      '      - deepslate_copper_ore',
      '      - raw_copper_block',
      '      - diamond_ore',
      '      - deepslate_diamond_ore',
      '      - emerald_ore',
      '      - deepslate_emerald_ore',
      '      - gold_ore',
      '      - deepslate_gold_ore',
      '      - iron_ore',
      '      - deepslate_iron_ore',
      '      - raw_iron_block',
      '      - lapis_ore',
      '      - deepslate_lapis_ore',
      '      - redstone_ore',
      '      - deepslate_redstone_ore',
      '      - ancient_debris',
      '      - chest',
      '      - trapped_chest',
      '      - spawner',
      '    replacement-blocks:',
      '      - stone',
      '      - deepslate',
      '      - netherrack',
      '      - dirt'
    ].join('\n');
    fs.writeFileSync(paperWorldConfig, antiXrayYaml, 'utf-8');
  }
}

ipcMain.handle('servers:create', async (_e, serverData) => {
  const cfg = loadServersConfig();
  const serverId = 'srv_' + Date.now();
  const serverDir = path.join(SERVERS_DIR, serverId);
  fs.mkdirSync(serverDir, { recursive: true });

  // Auto-accept EULA
  fs.writeFileSync(path.join(serverDir, 'eula.txt'), 'eula=true\n');

  // Random high-entropy seed if not provided
  const chosenSeed = serverData.seed && serverData.seed.trim() !== '' 
    ? serverData.seed.trim() 
    : generateRandomSeed();

  // Initial server.properties
  const defaultProps = [
    '# Minecraft server properties - Generated by ObsiForge Engine',
    `motd=${serverData.motd || 'OBSIFORGE // Cloud Minecraft Node'}`,
    `server-port=${serverData.port || 25565}`,
    `level-seed=${chosenSeed}`,
    `gamemode=${serverData.gamemode || 'survival'}`,
    `hardcore=${serverData.hardcore ? 'true' : 'false'}`,
    `difficulty=${serverData.difficulty || 'normal'}`,
    `max-players=${serverData.maxPlayers || 20}`,
    `online-mode=${serverData.onlineMode !== undefined ? serverData.onlineMode : true}`,
    'pvp=true',
    'enable-command-block=true',
    'spawn-protection=16',
    'view-distance=10',
    'simulation-distance=8',
    'white-list=false',
    'allow-flight=false',
    'prevent-proxy-connections=false',
    'rate-limit=100',
    'network-compression-threshold=256',
    'sync-chunk-writes=true',
    'level-name=world'
  ].join('\n');
  fs.writeFileSync(path.join(serverDir, 'server.properties'), defaultProps);

  // Subfolders
  fs.mkdirSync(path.join(serverDir, 'mods'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'crash-reports'), { recursive: true });

  const jarName = 'server.jar';
  const assignedTunnel = serverData.tunnelAddress || (serverData.networkAccess === 'playit' ? generateObsiForgeAddress(serverData.name) : '');
  const newServer = {
    id: serverId,
    name: serverData.name || 'TERMINAL_NODE_01',
    engine: serverData.engine || 'paper',
    mcVersion: serverData.mcVersion || '1.21.1',
    port: serverData.port || 25565,
    minRam: serverData.minRam || 2,
    maxRam: serverData.maxRam || 4,
    javaPath: serverData.javaPath || 'java',
    jarFile: jarName,
    tunnelAddress: assignedTunnel,
    onlineMode: serverData.onlineMode !== undefined ? serverData.onlineMode : true,
    gamemode: serverData.gamemode || 'survival',
    hardcore: Boolean(serverData.hardcore),
    hostService: serverData.hostService || 'local',
    networkAccess: serverData.networkAccess || 'none',
    hostRegion: serverData.hostRegion || '',
    autoRestart: serverData.autoRestart || false,
    useAikarFlags: serverData.useAikarFlags !== undefined ? serverData.useAikarFlags : true,
    created: Date.now()
  };

  const signal = activeCreateController?.signal;
  activeCreateController = new AbortController();
  const createSignal = activeCreateController.signal;
  if (signal && !signal.aborted) {
    // Cancel any stale creation before starting a new one
  }

  // Resolve "Latest Release (...)" to the concrete Minecraft version before choosing Java.
  if (newServer.engine !== 'bedrock') {
    if (!newServer.mcVersion || /latest/i.test(newServer.mcVersion)) {
      try {
        const manifestRes = await axios.get(process.env.VITE_MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', { signal: createSignal });
        newServer.mcVersion = manifestRes.data?.latest?.release || newServer.mcVersion;
      } catch {}
    }
    const requiredJava = await resolveRequiredJavaMajor(newServer.engine, newServer.mcVersion);
    const installedJava = await installPortableJava(requiredJava, { serverId, signal: createSignal });
    if (!installedJava.success || !installedJava.javaPath) {
      removeServerRuntimeDir(serverId);
      try { fs.rmSync(serverDir, { recursive: true, force: true }); } catch {}
      activeCreateController = null;
      throw new Error(`Could not install Java ${requiredJava} for ${newServer.engine} ${newServer.mcVersion}: ${installedJava.message || 'download failed'}`);
    }
    newServer.javaPath = installedJava.javaPath;
    newServer.javaMajor = requiredJava;
  }

  // Automatically apply anti-cheat & anti-xray defenses
  applyAntiCheatAndHardening(serverDir, newServer.engine);

  if (serverData.downloadEngine) {
    try {
      const installedEngine = await downloadEngineJar(
        serverDir,
        jarName,
        newServer.engine,
        newServer.mcVersion,
        newServer.javaPath,
        newServer.minRam,
        newServer.maxRam,
        createSignal
      );
      newServer.launchMode = installedEngine.launchMode;
      newServer.launchFile = installedEngine.launchFile;
    } catch (err) {
      if (createSignal.aborted || /cancelled by user/i.test(err.message || '')) {
        removeServerRuntimeDir(serverId);
        try { fs.rmSync(serverDir, { recursive: true, force: true }); } catch {}
      }
      activeCreateController = null;
      throw new Error(`Could not install ${newServer.engine} server software: ${err.message}`);
    }
  }

  activeCreateController = null;
  await withServersConfigLock((latestCfg) => {
    latestCfg.servers.push(newServer);
  });
  return { ...newServer, status: 'stopped', serverDir };
});

ipcMain.handle('servers:cancel-create', async () => {
  if (activeCreateController) {
    activeCreateController.abort();
    activeCreateController = null;
    mainWindow?.webContents.send('download:progress', { status: 'error', error: 'Server creation cancelled by user.', percent: 0 });
    return { success: true };
  }
  return { success: false };
});

ipcMain.handle('server:update-mc-version', async (_e, serverId, targetMcVersion) => {
  const safeId = sanitizeId(serverId);
  assertServerInactive(activeSessions, safeId);
  const cfg = loadServersConfig();
  const target = cfg.servers.find(s => s.id === safeId);
  if (!target) return { success: false, message: 'Server not found.' };

  let resolvedVersion = String(targetMcVersion || 'latest').trim();
  if (target.engine !== 'bedrock' && (!resolvedVersion || /latest/i.test(resolvedVersion))) {
    try {
      const manifestRes = await axios.get(process.env.VITE_MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', { timeout: 15000 });
      resolvedVersion = manifestRes.data?.latest?.release || resolvedVersion;
    } catch (err) {
      return { success: false, message: `Could not resolve latest Minecraft release: ${err.message}` };
    }
  }

  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  let nextJavaPath = target.javaPath;
  let nextJavaMajor = target.javaMajor;

  if (target.engine !== 'bedrock') {
    const requiredJava = await resolveRequiredJavaMajor(target.engine, resolvedVersion);
    const currentMajor = nextJavaPath && nextJavaPath !== 'java' ? getJavaMajor(nextJavaPath) : null;
    if (currentMajor !== requiredJava) {
      const installedJava = await installPortableJava(requiredJava, { serverId: safeId });
      if (!installedJava.success || !installedJava.javaPath) {
        return { success: false, message: `Could not install Java ${requiredJava}: ${installedJava.message || 'download failed'}` };
      }
      nextJavaPath = installedJava.javaPath;
    }
    nextJavaMajor = requiredJava;
  }

  const jarName = target.jarFile || 'server.jar';
  const installedEngine = await downloadEngineJar(
    serverDir,
    jarName,
    target.engine,
    resolvedVersion,
    nextJavaPath,
    target.minRam || 2,
    target.maxRam || 4
  );

  await withServersConfigLock((latestCfg) => {
    const t = latestCfg.servers.find(s => s.id === safeId);
    if (t) {
      t.mcVersion = resolvedVersion;
      t.javaPath = nextJavaPath;
      t.javaMajor = nextJavaMajor;
      t.launchMode = installedEngine.launchMode;
      t.launchFile = installedEngine.launchFile;
    }
  });

  return {
    success: true,
    mcVersion: resolvedVersion,
    javaPath: nextJavaPath,
    javaMajor: nextJavaMajor,
    message: `Updated ${target.name} (${target.engine}) to Minecraft ${resolvedVersion}.`
  };
});

ipcMain.handle('server:apply-anticheat-shield', async (_e, serverId) => {
  try {
    const safeId = sanitizeId(serverId);
    const serverDir = resolveSafePath(SERVERS_DIR, safeId);
    const cfg = loadServersConfig();
    const target = cfg.servers.find(s => s.id === safeId);
    applyAntiCheatAndHardening(serverDir, target?.engine || 'paper');
    return { success: true, message: 'Anti-cheat shield & Anti-Xray Mode 2 successfully injected.' };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

async function downloadEngineJar(serverDir, jarName, engine, mcVersion, javaPath = 'java', minRam = 2, maxRam = 4, signal = undefined) {
  const targetPath = path.join(serverDir, jarName);
  try {
    mainWindow?.webContents.send('download:progress', { status: 'resolving', engine, mcVersion, percent: 5 });

    const mojangManifestUrl = process.env.VITE_MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
    const paperApiUrl = process.env.VITE_PAPER_API_URL || 'https://fill.papermc.io/v3/projects/paper';
    const purpurApiUrl = process.env.VITE_PURPUR_API_URL || 'https://api.purpurmc.org/v2/purpur';
    const fabricMetaUrl = process.env.VITE_FABRIC_META_URL || 'https://meta.fabricmc.net/v2/versions';

    let resolvedVersion = mcVersion;
    if (engine !== 'bedrock' && (!resolvedVersion || resolvedVersion.toLowerCase().includes('latest'))) {
      try {
        const manifestRes = await axios.get(mojangManifestUrl);
        resolvedVersion = manifestRes.data?.latest?.release || '26.3';
      } catch (err) {
        throw new Error(`Could not resolve the latest Minecraft release: ${err.message}`);
      }
    }

    let downloadUrl = null;

    if (engine === 'paper') {
      const projRes = await axios.get(paperApiUrl);
      const versionGroups = projRes.data?.versions || {};
      const availableVersions = Array.isArray(versionGroups)
        ? versionGroups
        : Object.values(versionGroups).flat();
      let paperVersion = resolvedVersion;
      if (!availableVersions.includes(paperVersion)) {
        paperVersion = availableVersions.find(v => !/-pre|-rc/i.test(String(v))) || availableVersions[0];
      }
      if (!paperVersion) throw new Error('PaperMC did not return any available server versions.');
      const buildRes = await axios.get(`${paperApiUrl}/versions/${paperVersion}/builds/latest`);
      const downloads = buildRes.data?.downloads || {};
      const serverDownload = downloads['server:default'] || Object.values(downloads)[0];
      downloadUrl = serverDownload?.url;
      if (!downloadUrl) throw new Error(`PaperMC returned no server download for ${paperVersion}.`);
    } else if (engine === 'purpur') {
      downloadUrl = `${purpurApiUrl}/${resolvedVersion}/latest/download`;
    } else if (engine === 'fabric') {
      // Fetch latest loader & installer
      const loaderRes = await axios.get(`${fabricMetaUrl}/loader`);
      const latestLoader = loaderRes.data[0]?.version || '0.16.9';
      const installerRes = await axios.get(`${fabricMetaUrl}/installer`);
      const latestInstaller = installerRes.data[0]?.version || '1.0.1';
      downloadUrl = `${fabricMetaUrl}/loader/${resolvedVersion}/${latestLoader}/${latestInstaller}/server/jar`;
    } else if (engine === 'forge' || engine === 'neoforge') {
      let installerUrl = '';
      if (engine === 'forge') {
        const promotions = await axios.get('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json', { signal });
        const promo = promotions.data?.promos || {};
        const forgeVersion = promo[`${resolvedVersion}-recommended`] || promo[`${resolvedVersion}-latest`];
        if (!forgeVersion) throw new Error(`Forge has no published installer for Minecraft ${resolvedVersion}.`);
        installerUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${resolvedVersion}-${forgeVersion}/forge-${resolvedVersion}-${forgeVersion}-installer.jar`;
      } else {
        const mcMatch = resolvedVersion.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
        if (!mcMatch) throw new Error(`Invalid Minecraft version for NeoForge: ${resolvedVersion}`);
        const major = Number(mcMatch[1]);
        const minor = Number(mcMatch[2]);
        const patch = Number(mcMatch[3] || 0);
        // NeoForge drops the leading "1." for 1.20.2+ (e.g. 1.21.1 -> 21.1.x, 1.21 -> 21.0.x), while 26.x uses 26.x.
        const family = major >= 26 ? `${major}.${minor}` : `${minor}.${patch}`;
        const versionsRes = await axios.get('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge', { signal });
        const versionsList = Array.isArray(versionsRes.data) ? versionsRes.data : (versionsRes.data?.versions || []);
        const candidates = versionsList.filter(v => String(v).startsWith(family + '.')).sort((a, b) => {
          const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
          for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
          return 0;
        });
        const neoVersion = candidates[candidates.length - 1];
        if (!neoVersion) throw new Error(`NeoForge has no published installer for Minecraft ${resolvedVersion} (searched family ${family}.x).`);
        installerUrl = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoVersion}/neoforge-${neoVersion}-installer.jar`;
      }
      const installerPath = path.join(serverDir, `${engine}-installer.jar`);
      if (!fs.existsSync(installerPath) || fs.statSync(installerPath).size < 100 * 1024) {
        await downloadFileFast(installerUrl, installerPath, {
          signal,
          concurrency: 4,
          onProgress: (downloadedBytes, totalBytes, percent, speedMBps) => {
            mainWindow?.webContents.send('download:progress', {
              status: 'downloading',
              engine,
              mcVersion: resolvedVersion,
              jarName: `${engine}-installer.jar`,
              downloadedBytes,
              totalBytes,
              percent,
              speedMBps
            });
          }
        });
      }
      mainWindow?.webContents.send('download:progress', {
        status: 'downloading',
        engine,
        mcVersion: resolvedVersion,
        jarName: `${engine} installer (patching server)`,
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 95
      });
      const install = await runCommandAsync(javaPath || 'java', ['-jar', installerPath, '--installServer'], {
        cwd: serverDir,
        timeoutMs: 240000,
        signal
      });
      if (install.status !== 0) throw new Error(`${engine} installer failed: ${(install.tail || 'Unknown installer error').slice(-1200)}`);
      const scriptName = os.platform() === 'win32' ? 'run.bat' : 'run.sh';
      if (!fs.existsSync(path.join(serverDir, scriptName))) {
        throw new Error(`${engine} installer completed but did not create ${scriptName}. Check Java compatibility and installer output.`);
      }
      const jvmArgsPath = path.join(serverDir, 'user_jvm_args.txt');
      const jvmArgsText = `-Xms${minRam}G\n-Xmx${maxRam}G\n`;
      fs.writeFileSync(jvmArgsPath, jvmArgsText, 'utf8');
      try { fs.unlinkSync(installerPath); } catch {}
      mainWindow?.webContents.send('download:progress', { status: 'completed', engine, mcVersion: resolvedVersion, jarName: scriptName, percent: 100 });
      return { launchMode: 'script', launchFile: scriptName };
    } else if (engine === 'vanilla') {
      const manifestRes = await axios.get(mojangManifestUrl);
      const versionObj = manifestRes.data.versions.find(v => v.id === resolvedVersion) || manifestRes.data.versions[0];
      if (versionObj) {
        const detailRes = await axios.get(versionObj.url);
        downloadUrl = detailRes.data.downloads?.server?.url;
      }
    } else if (engine === 'bedrock') {
      const bdsVer = resolvedVersion && !resolvedVersion.toLowerCase().includes('latest') ? resolvedVersion : '1.21.51.02';
      downloadUrl = `https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-${bdsVer}.zip`;
      const bdsZipPath = path.join(serverDir, 'bedrock-server.zip');
      mainWindow?.webContents.send('download:progress', { status: 'downloading', engine, mcVersion: bdsVer, jarName: 'bedrock_server.exe', url: downloadUrl, downloadedBytes: 0, totalBytes: 0, percent: 25 });
      const bdsRes = await axios.get(downloadUrl, { responseType: 'arraybuffer', headers: { 'User-Agent': 'ObsiForge/2.2.0b' } });
      fs.writeFileSync(bdsZipPath, Buffer.from(bdsRes.data));
      const zip = new AdmZip(bdsZipPath);
      zip.extractAllTo(serverDir, true);
      try { fs.unlinkSync(bdsZipPath); } catch {}
      mainWindow?.webContents.send('download:progress', { status: 'completed', engine, mcVersion: bdsVer, jarName: 'bedrock_server.exe', percent: 100 });
      return { launchMode: 'native', launchFile: 'bedrock_server.exe' };
    }

    if (!downloadUrl) {
      throw new Error(`Could not resolve a download URL for ${engine} ${resolvedVersion}.`);
    }

    mainWindow?.webContents.send('download:progress', {
      status: 'downloading',
      engine,
      mcVersion: resolvedVersion,
      jarName,
      url: downloadUrl,
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 10
    });

    await downloadFileFast(downloadUrl, targetPath, {
      signal,
      concurrency: 4,
      onProgress: (downloadedBytes, totalBytes, percent, speedMBps) => {
        mainWindow?.webContents.send('download:progress', {
          status: 'downloading',
          engine,
          mcVersion: resolvedVersion,
          jarName,
          downloadedBytes,
          totalBytes,
          percent,
          speedMBps
        });
      }
    });

    const finalSize = fs.existsSync(targetPath) ? fs.statSync(targetPath).size : 0;
    if (finalSize === 0) {
      throw new Error('The downloaded server file is missing or empty.');
    }
    mainWindow?.webContents.send('download:progress', {
      status: 'completed', engine, mcVersion: resolvedVersion, jarName,
      downloadedBytes: finalSize, totalBytes: finalSize, percent: 100
    });
    return { launchMode: 'jar', launchFile: jarName };
  } catch (err) {
    console.error('Engine download failed:', err);
    mainWindow?.webContents.send('download:progress', { status: 'error', engine, error: err.message });
    throw err;
  }
}

ipcMain.handle('servers:update', async (_e, serverId, data) => {
  const safeId = sanitizeId(serverId);
  return await withServersConfigLock((cfg) => {
    const idx = cfg.servers.findIndex(s => s.id === safeId);
    if (idx !== -1) {
      cfg.servers[idx] = { ...cfg.servers[idx], ...data };
      scheduleAutoBackup(cfg.servers[idx]);
      return cfg.servers[idx];
    }
    return null;
  });
});

ipcMain.handle('servers:delete', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const session = activeSessions.get(safeId);
  const backupTimer = autoBackupTimers.get(safeId);
  if (backupTimer) { clearInterval(backupTimer); autoBackupTimers.delete(safeId); }
  if (session?.process) {
    session.stopRequested = true;
    session.status = 'stopping';
    try { session.process.stdin?.write('stop\n'); } catch {}
    await new Promise(resolve => {
      const child = session.process;
      if (!child || child.exitCode !== null) return resolve();
      const timeout = setTimeout(() => { killProcessTree(child.pid); resolve(); }, 12000);
      child.once('close', () => { clearTimeout(timeout); resolve(); });
    });
    activeSessions.delete(safeId);
  }
  try {
    if (fs.existsSync(serverDir)) {
      fs.rmSync(serverDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
      if (fs.existsSync(serverDir)) throw new Error('Server folder still exists after deletion attempt.');
    }
    // Remove the dedicated Java runtime for this server as well.
    const serverRuntimeDir = path.join(DATA_DIR, 'runtimes', 'servers', safeId);
    if (fs.existsSync(serverRuntimeDir)) {
      try { fs.rmSync(serverRuntimeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
    }
    const cfg = loadServersConfig();
    cfg.servers = cfg.servers.filter(s => s.id !== safeId);
    saveServersConfig(cfg);
    return true;
  } catch (err) {
    console.error('servers:delete failed:', err);
    return false;
  }
});

// SERVER PROCESS CONTROL
// =========================================================================

function buildJvmArgs(server) {
  const args = [
    `-Xms${server.minRam || 2}G`,
    `-Xmx${server.maxRam || 4}G`
  ];

  const reqMajor = server.javaMajor || getRequiredJavaMajor(server.engine, server.mcVersion);
  if (reqMajor >= 24) {
    args.push('--enable-native-access=ALL-UNNAMED');
  }
  if (os.platform() === 'win32') {
    args.push('-Dio.netty.transport.noNative=true');
  }

  if (server.useAikarFlags) {
    // Aikar's optimized G1GC flags for high-performance Minecraft servers
    args.push(
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:+AlwaysPreTouch',
      '-XX:G1NewSizePercent=30',
      '-XX:G1MaxNewSizePercent=40',
      '-XX:G1ReservePercent=20',
      '-XX:G1HeapWastePercent=5',
      '-XX:G1MixedGCCountTarget=4',
      '-XX:InitiatingHeapOccupancyPercent=15',
      '-XX:G1MixedGCLiveThresholdPercent=90',
      '-XX:G1RSetUpdatingPauseTimePercent=5',
      '-XX:SurvivorRatio=32',
      '-XX:+PerfDisableSharedMem',
      '-XX:MaxTenuringThreshold=1'
    );
  }

  args.push('-jar', path.basename(server.jarFile || 'server.jar'), 'nogui');
  return args;
}

function sendLog(serverId, line) {
  const safeId = sanitizeId(serverId);
  const payload = { serverId: safeId, line, timestamp: Date.now() };
  const buf = serverLogBuffers.get(safeId) || [];
  buf.push(payload);
  if (buf.length > 400) buf.splice(0, buf.length - 400);
  serverLogBuffers.set(safeId, buf);
  mainWindow?.webContents.send('server:log', payload);
}

ipcMain.handle('server:get-logs', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  return serverLogBuffers.get(safeId) || [];
});

function notifyStatus(serverId, status) {
  mainWindow?.webContents.send('server:status-changed', { serverId, status });
}

async function startAwsSshServer(safeId, server, session, releaseStartLock) {
  let savedCredentials = {};
  try {
    if (fs.existsSync(OCI_CREDENTIALS_FILE) && isSecureOsStorageAvailable(safeStorage).available) {
      const encoded = fs.readFileSync(OCI_CREDENTIALS_FILE, 'utf8').trim();
      if (encoded) savedCredentials = JSON.parse(safeStorage.decryptString(Buffer.from(encoded, 'base64')));
    }
  } catch (err) {
    releaseStartLock();
    return { success: false, message: `Could not read AWS credentials: ${err.message}` };
  }

  const hostIp = String(savedCredentials.instanceIp || '').trim();
  const sshUser = String(savedCredentials.awsSshUser || 'ubuntu').trim() || 'ubuntu';
  const pemSource = String(savedCredentials.awsSshKeyPath || '').trim();
  if (!hostIp) {
    releaseStartLock();
    return { success: false, message: 'EC2 Public IP / DNS is missing. Enter it in Cloud & Network -> AWS EC2 Setup and click Save AWS Config.' };
  }
  if (!pemSource || !fs.existsSync(pemSource)) {
    releaseStartLock();
    return { success: false, message: 'SSH Private Key (.pem) is missing or not found. Select your .pem file in Cloud & Network -> AWS EC2 Setup and click Save AWS Config.' };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(sshUser) || !/^[a-zA-Z0-9._:-]+$/.test(hostIp)) {
    releaseStartLock();
    return { success: false, message: 'Invalid EC2 host or SSH username format.' };
  }

  const lockedPemPath = path.join(DATA_DIR, 'aws-ssh.pem');
  try {
    const currentUser = os.userInfo().username;
    if (fs.existsSync(lockedPemPath)) {
      if (process.platform === 'win32') {
        spawnSync('icacls', [lockedPemPath, '/grant', `${currentUser}:F`], { windowsHide: true, encoding: 'utf8' });
      } else {
        try { fs.chmodSync(lockedPemPath, 0o666); } catch {}
      }
      fs.unlinkSync(lockedPemPath);
    }
    fs.copyFileSync(pemSource, lockedPemPath);
    if (process.platform === 'win32') {
      const icaclsRes = spawnSync('icacls', [
        lockedPemPath,
        '/inheritance:r',
        '/grant:r', `${currentUser}:(F)`,
        '/remove:g', '*S-1-5-11', '*S-1-5-32-545', '*S-1-1-0'
      ], { windowsHide: true, encoding: 'utf8' });
      if (icaclsRes.status !== 0) {
        sendLog(safeId, `[AWS WARN] icacls permission lock returned ${icaclsRes.status}: ${(icaclsRes.stderr || icaclsRes.stdout || '').trim()}`);
      }
    } else {
      fs.chmodSync(lockedPemPath, 0o600);
    }
  } catch (err) {
    releaseStartLock();
    return { success: false, message: `Failed preparing SSH key permissions: ${err.message}` };
  }

  const engine = String(server.engine || 'vanilla').toLowerCase();
  const mcVer = String(server.mcVersion || '1.21.1').match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || '1.21.1';
  const port = Number(server.port) || 25565;
  const maxRam = Math.max(1, Math.min(Number(server.maxRam) || 4, Number(savedCredentials.allocatedRamGb) || 8));
  const minRam = Math.max(1, Math.min(Number(server.minRam) || 2, maxRam));
  const onlineMode = (server.onlineMode === false || server.cracked) ? 'false' : 'true';
  const gamemode = String(server.gamemode || 'survival').toLowerCase();
  const maxPlayers = Number(server.maxPlayers) || 20;

  const remoteScript = `set -e
SERVER_DIR="$HOME/obsiforge-servers/${safeId}"
mkdir -p "$SERVER_DIR"
cd "$SERVER_DIR"

if ! command -v java >/dev/null 2>&1; then
  echo "[AWS] Installing Java 21 runtime..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y openjdk-21-jre-headless curl python3 >/dev/null
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y java-21-amazon-corretto-headless curl python3 >/dev/null
  fi
fi

echo "eula=true" > eula.txt
if [ ! -f server.properties ]; then
  cat > server.properties << 'PROPS'
server-port=${port}
online-mode=${onlineMode}
gamemode=${gamemode}
max-players=${maxPlayers}
motd=ObsiForge AWS Server
PROPS
else
  sed -i "s/^online-mode=.*/online-mode=${onlineMode}/" server.properties || true
  grep -q "^online-mode=" server.properties || echo "online-mode=${onlineMode}" >> server.properties
  sed -i "s/^server-port=.*/server-port=${port}/" server.properties || true
fi

if [ ! -f server.jar ] && [ ! -f run.sh ]; then
  echo "[AWS] Installing ${engine} ${mcVer}..."
  if [ "${engine}" = "paper" ]; then
    BUILD=$(curl -fsSL "https://api.papermc.io/v2/projects/paper/versions/${mcVer}/builds" | python3 -c "import sys,json; b=json.load(sys.stdin)['builds']; print(b[-1]['build'])")
    JAR_NAME="paper-${mcVer}-$BUILD.jar"
    curl -fsSL -o server.jar "https://api.papermc.io/v2/projects/paper/versions/${mcVer}/builds/$BUILD/downloads/$JAR_NAME"
  elif [ "${engine}" = "fabric" ]; then
    LOADER=$(curl -fsSL "https://meta.fabricmc.net/v2/versions/loader/${mcVer}" | python3 -c "import sys,json; print(json.load(sys.stdin)[0]['loader']['version'])")
    INSTALLER=$(curl -fsSL "https://meta.fabricmc.net/v2/versions/installer" | python3 -c "import sys,json; print(json.load(sys.stdin)[0]['version'])")
    curl -fsSL -o server.jar "https://meta.fabricmc.net/v2/versions/loader/${mcVer}/$LOADER/$INSTALLER/server/jar"
  elif [ "${engine}" = "neoforge" ]; then
    NF_VER=$(curl -fsSL "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge" | python3 -c "import sys,json; vs=[v for v in json.load(sys.stdin)['versions'] if v.startswith('${mcVer}'.replace('1.','',1)+'.')]; print(vs[-1])")
    curl -fsSL -o neoforge-installer.jar "https://maven.neoforged.net/releases/net/neoforged/neoforge/$NF_VER/neoforge-$NF_VER-installer.jar"
    java -jar neoforge-installer.jar --installServer
    rm -f neoforge-installer.jar
  else
    JAR_URL=$(curl -fsSL "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json" | python3 -c "import sys,json,urllib.request; v=[x['url'] for x in json.load(sys.stdin)['versions'] if x['id']=='${mcVer}'][0]; print(json.loads(urllib.request.urlopen(v).read())['downloads']['server']['url'])")
    curl -fsSL -o server.jar "$JAR_URL"
  fi
fi

if [ -f run.sh ]; then
  printf -- "-Xms${minRam}G\\n-Xmx${maxRam}G\\n" > user_jvm_args.txt
  chmod +x run.sh
  echo "[AWS] Starting ${engine} ${mcVer} on ${hostIp}:${port}..."
  exec ./run.sh nogui
else
  echo "[AWS] Starting ${engine} ${mcVer} on ${hostIp}:${port}..."
  exec java -Xms${minRam}G -Xmx${maxRam}G -jar server.jar nogui
fi
`;

  const encodedScript = Buffer.from(remoteScript, 'utf8').toString('base64');
  const remoteCmd = `bash -c "$(echo ${encodedScript} | base64 -d)"`;

  const localServerDir = resolveSafePath(SERVERS_DIR, safeId);
  const syncFolders = ['mods', 'plugins', 'config'].filter(folder => {
    const full = path.join(localServerDir, folder);
    try {
      return fs.existsSync(full) && fs.readdirSync(full).length > 0;
    } catch {
      return false;
    }
  });
  if (syncFolders.length > 0) {
    sendLog(safeId, `[AWS] Syncing ${syncFolders.join(', ')} to ${sshUser}@${hostIp}...`);
    spawnSync('ssh', [
      '-i', lockedPemPath,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=15',
      `${sshUser}@${hostIp}`,
      `mkdir -p "$HOME/obsiforge-servers/${safeId}"`
    ], { windowsHide: true, encoding: 'utf8' });
    for (const folder of syncFolders) {
      const localFolder = path.join(localServerDir, folder);
      const scpRes = spawnSync('scp', [
        '-i', lockedPemPath,
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'ConnectTimeout=15',
        '-r',
        localFolder,
        `${sshUser}@${hostIp}:~/obsiforge-servers/${safeId}/`
      ], { windowsHide: true, encoding: 'utf8' });
      if (scpRes.status !== 0) {
        sendLog(safeId, `[AWS WARN] Failed syncing ${folder}/: ${(scpRes.stderr || '').trim()}`);
      } else {
        sendLog(safeId, `[AWS] Synced ${folder}/ to EC2.`);
      }
    }
  }

  sendLog(safeId, `[AWS] Connecting via SSH to ${sshUser}@${hostIp}...`);
  try {
    const child = spawn('ssh', [
      '-i', lockedPemPath,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=15',
      '-o', 'ServerAliveInterval=30',
      `${sshUser}@${hostIp}`,
      remoteCmd
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    session.process = child;
    child.stdin?.on('error', () => {});

    child.stdout.on('data', (data) => {
      const lines = data.toString('utf-8').split(/\r?\n/).filter(Boolean);
      lines.forEach(line => {
        sendLog(safeId, line);
        const cleanLine = line.replace(/\x1b\[[0-9;]*m/g, '');
        if (/Done\s*\([^)]+\)!\s*For help,\s*type\s*"help"/i.test(cleanLine) || /For help,\s*type\s*"help"/i.test(cleanLine) || cleanLine.includes('Server started.')) {
          session.status = 'running';
          notifyStatus(safeId, 'running');
        }
      });
    });

    child.stderr.on('data', (data) => {
      const lines = data.toString('utf-8').split(/\r?\n/).filter(Boolean);
      lines.forEach(line => sendLog(safeId, `[AWS SSH] ${line}`));
    });

    child.on('close', (code) => {
      sendLog(safeId, `[AWS] SSH session exited with code ${code}.`);
      if (session.stopTimer) {
        clearTimeout(session.stopTimer);
        session.stopTimer = null;
      }
      session.status = 'stopped';
      session.process = null;
      if (activeSessions.get(safeId) === session) {
        notifyStatus(safeId, 'stopped');
      }
    });

    child.on('error', (err) => {
      sendLog(safeId, `[AWS ERROR] Failed to start SSH client: ${err.message}`);
      session.status = 'stopped';
      session.process = null;
      notifyStatus(safeId, 'stopped');
    });

    return { success: true, pid: child.pid };
  } catch (err) {
    releaseStartLock();
    return { success: false, message: err.message };
  }
}

async function startServerProcess(serverId, options = {}) {
  const safeId = sanitizeId(serverId);
  const cfg = loadServersConfig();
  const server = cfg.servers.find(s => s.id === safeId);
  if (!server) throw new Error('Server not found');

  const existingSession = activeSessions.get(safeId);
  if (existingSession && (
    existingSession.status === 'starting' ||
    (existingSession.process && !existingSession.process.killed && existingSession.process.exitCode === null)
  )) {
    const liveStatus = existingSession.status === 'stopping' ? 'stopping' : (existingSession.status === 'running' ? 'running' : 'starting');
    notifyStatus(safeId, liveStatus);
    return {
      success: false,
      message: liveStatus === 'running'
        ? 'Server is already running'
        : liveStatus === 'starting'
          ? 'Server is already starting up'
          : 'Server is still stopping. Wait for it to finish or force kill it.'
    };
  }

  // Reserve the session synchronously before any async checks so concurrent start clicks cannot spawn duplicate processes
  const session = {
    status: 'starting',
    process: null,
    logs: [],
    statsTimer: null,
    stopTimer: null,
    watchdogTimer: null,
    stableTimer: null,
    stopRequested: false,
    watchdogRetries: options.isWatchdogRestart ? ((existingSession?.watchdogRetries) || 0) : 0,
    javaAutoUpgraded: Boolean(options.javaAutoUpgraded),
    pendingJavaUpgradeMajor: null
  };
  activeSessions.set(safeId, session);
  notifyStatus(safeId, 'starting');

  const releaseStartLock = () => {
    if (activeSessions.get(safeId) === session && !session.process) {
      session.status = 'stopped';
      notifyStatus(safeId, 'stopped');
    }
  };

  if (server.hostService === 'aws') {
    return await startAwsSshServer(safeId, server, session, releaseStartLock);
  }

  const serverPort = Number(server.port) || 25565;
  const portCheck = await checkPortStatus(serverPort, safeId);
  if (portCheck.inUseByProcess) {
    releaseStartLock();
    return {
      success: false,
      message: `${portCheck.reason} Change the port in Config -> Server Properties (suggested free port: ${portCheck.suggestedPort}) or stop the conflicting process.`
    };
  }

  const previousSession = existingSession;
  if (previousSession) {
    if (previousSession.watchdogTimer) {
      clearTimeout(previousSession.watchdogTimer);
      previousSession.watchdogTimer = null;
    }
    if (previousSession.stopTimer) {
      clearTimeout(previousSession.stopTimer);
      previousSession.stopTimer = null;
    }
    if (previousSession.statsTimer) {
      clearInterval(previousSession.statsTimer);
      previousSession.statsTimer = null;
    }
    if (previousSession.stableTimer) {
      clearTimeout(previousSession.stableTimer);
      previousSession.stableTimer = null;
    }
  }

  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  // VPN/tailnet users must not be rejected by Mojang's ISP/AS proxy check.
  if (server.networkAccess === 'tailscale' || server.hostService === 'tailscale') {
    const propsPath = path.join(serverDir, 'server.properties');
    if (fs.existsSync(propsPath)) {
      const props = fs.readFileSync(propsPath, 'utf-8');
      const updated = /^prevent-proxy-connections\s*=.*$/m.test(props)
        ? props.replace(/^prevent-proxy-connections\s*=.*$/m, 'prevent-proxy-connections=false')
        : `${props}\nprevent-proxy-connections=false\n`;
      fs.writeFileSync(propsPath, updated, 'utf-8');
    }
  }
  const isBedrock = server.engine === 'bedrock';
  const launchMode = server.launchMode || (isBedrock ? 'native' : 'jar');
  const launchFile = path.basename(server.launchFile || (isBedrock ? 'bedrock_server.exe' : server.jarFile || 'server.jar'));
  const launchPath = resolveSafePath(serverDir, launchFile);
  if (!fs.existsSync(launchPath)) {
    releaseStartLock();
    return { success: false, message: `Server launch file "${launchFile}" is missing. Reinstall the server software from its configuration or restore the file.` };
  }

  // Ensure EULA is accepted
  if (!isBedrock) {
    fs.writeFileSync(path.join(serverDir, 'eula.txt'), 'eula=true\n');
  }

  if (launchMode === 'script') {
    const argsPath = path.join(serverDir, 'user_jvm_args.txt');
    const existingArgs = fs.existsSync(argsPath) ? fs.readFileSync(argsPath, 'utf8') : '';
    const preservedArgs = existingArgs
      .split(/\r?\n/)
      .filter(line => {
        const t = line.trim();
        return t && !/^-Xm[sx]/.test(t) && t !== '--enable-native-access=ALL-UNNAMED' && t !== '-Dio.netty.transport.noNative=true';
      });
    preservedArgs.push(`-Xms${server.minRam || 2}G`, `-Xmx${server.maxRam || 4}G`);
    const reqMajor = server.javaMajor || getRequiredJavaMajor(server.engine, server.mcVersion);
    if (reqMajor >= 24) {
      preservedArgs.push('--enable-native-access=ALL-UNNAMED');
    }
    if (os.platform() === 'win32') {
      preservedArgs.push('-Dio.netty.transport.noNative=true');
    }
    fs.writeFileSync(argsPath, preservedArgs.join('\n') + '\n', 'utf8');

    // Forge/NeoForge generate run.bat with a trailing "pause" which hangs waiting for "Press any key to continue..."
    if (os.platform() === 'win32' && launchFile.toLowerCase().endsWith('.bat') && fs.existsSync(launchPath)) {
      const batRaw = fs.readFileSync(launchPath, 'utf8');
      const cleanedBat = batRaw.replace(/^\s*pause\b.*$/gim, 'rem pause removed by ObsiForge');
      if (cleanedBat !== batRaw) {
        fs.writeFileSync(launchPath, cleanedBat, 'utf8');
      }
    }
  }
  const jvmArgs = isBedrock || launchMode === 'script' ? [] : buildJvmArgs(server);
  let javaExec = isBedrock ? launchPath : (server.javaPath || 'java');

  // Ensure this server runs on the Java major version required by its Minecraft version.
  // Runtimes are stored in a dedicated per-server folder, never installed system-wide.
  if (!isBedrock) {
    const requiredMajor = options.forcedJavaMajor || await resolveRequiredJavaMajor(server.engine, server.mcVersion);
    const configuredPath = server.javaPath && server.javaPath !== 'java' ? server.javaPath : null;
    const configuredMajor = configuredPath ? getJavaMajor(configuredPath) : null;
    if (configuredMajor !== requiredMajor) {
      notifyStatus(safeId, 'starting');
      sendLog(safeId, `[SYSTEM] Java ${requiredMajor} is required for ${server.engine} ${server.mcVersion}. Installing a dedicated Java ${requiredMajor} runtime for this server...`);
      const installed = await installPortableJava(requiredMajor, { serverId: safeId });
      if (!installed.success || !installed.javaPath) {
        releaseStartLock();
        return { success: false, message: installed.message || `Could not install Java ${requiredMajor} for this server.` };
      }
      javaExec = installed.javaPath;
      const cfgUpdate = loadServersConfig();
      const target = cfgUpdate.servers.find(s => s.id === safeId);
      if (target) {
        target.javaPath = javaExec;
        target.javaMajor = requiredMajor;
        saveServersConfig(cfgUpdate);
      }
      server.javaPath = javaExec;
      sendLog(safeId, `[SYSTEM] Dedicated Java ${requiredMajor} runtime ready: ${javaExec}`);
    } else {
      sendLog(safeId, `[SYSTEM] Using Java ${requiredMajor}: ${javaExec}`);
    }
  }

  try {
    let command = javaExec;
    let commandArgs = jvmArgs;
    if (launchMode === 'script') {
      // Forge/NeoForge own their classpath and JVM argument files; invoke the
      // generated platform launcher instead of assuming a server.jar exists.
      command = os.platform() === 'win32' ? 'cmd.exe' : '/bin/sh';
      commandArgs = os.platform() === 'win32'
        ? ['/d', '/s', '/c', `${launchFile} nogui`]
        : [launchFile, 'nogui'];
    }
    const child = spawn(command, commandArgs, {
      cwd: serverDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: os.platform() !== 'win32',
      env: launchMode === 'script' && !isBedrock
        ? {
            ...process.env,
            PATH: `${path.dirname(javaExec)}${path.delimiter}${process.env.PATH || ''}`,
            JAVA_HOME: path.dirname(path.dirname(javaExec))
          }
        : process.env
    });

    session.process = child;
    // Prevent unhandled EPIPE errors if the process exits while writing stdin.
    child.stdin?.on('error', () => {});

    // Push initial status log
    const startMsg = `[SYSTEM] Spawning Minecraft Server Process [PID: ${child.pid}] with ${jvmArgs.slice(0, 2).join(' ')}...`;
    sendLog(safeId, startMsg);

    child.stdout.on('data', (data) => {
      const text = data.toString('utf-8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      lines.forEach(line => {
        sendLog(safeId, line);
        const cleanLine = line.replace(/\x1b\[[0-9;]*m/g, '');
        if (
          /Done\s*\([^)]+\)!\s*For help,\s*type\s*"help"/i.test(cleanLine) ||
          /For help,\s*type\s*"help"/i.test(cleanLine) ||
          cleanLine.includes('Server started.')
        ) {
          session.status = 'running';
          notifyStatus(safeId, 'running');
          if (!session.stableTimer) {
            session.stableTimer = setTimeout(() => {
              if (activeSessions.get(safeId) === session && session.status === 'running') {
                session.watchdogRetries = 0;
              }
            }, 120000);
          }
        }
      });
    });

    child.stderr.on('data', (data) => {
      const text = data.toString('utf-8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      lines.forEach(line => {
        sendLog(safeId, `[STDERR] ${line}`);
        if (!session.javaAutoUpgraded) {
          const classVerMatch = line.match(/class file version (\d+)\.0/);
          if (classVerMatch) {
            const neededMajor = Number(classVerMatch[1]) - 44;
            if (Number.isFinite(neededMajor) && neededMajor >= 8 && neededMajor <= 35) {
              session.pendingJavaUpgradeMajor = neededMajor;
            }
          }
        }
      });
    });

    session.spawnFailed = false;

    child.on('close', (code) => {
      sendLog(safeId, `[SYSTEM] Server process exited with code ${code}.`);
      if (session.statsTimer) {
        clearInterval(session.statsTimer);
        session.statsTimer = null;
      }
      if (session.stopTimer) {
        clearTimeout(session.stopTimer);
        session.stopTimer = null;
      }
      if (session.watchdogTimer) {
        clearTimeout(session.watchdogTimer);
        session.watchdogTimer = null;
      }
      if (session.stableTimer) {
        clearTimeout(session.stableTimer);
        session.stableTimer = null;
      }
      session.status = 'stopped';
      session.process = null;
      if (activeSessions.get(safeId) === session) {
        notifyStatus(safeId, 'stopped');
      }

      if (session.pendingJavaUpgradeMajor && !session.stopRequested && code !== 0 && activeSessions.get(safeId) === session) {
        const upgradeMajor = session.pendingJavaUpgradeMajor;
        sendLog(safeId, `[SYSTEM] Detected class file version ${upgradeMajor + 44}.0 (requires Java ${upgradeMajor}). Auto-upgrading server runtime and restarting...`);
        startServerProcess(safeId, { javaAutoUpgraded: true, forcedJavaMajor: upgradeMajor }).catch(err => {
          sendLog(safeId, `[SYSTEM ERROR] Auto-upgrade to Java ${upgradeMajor} failed: ${err.message}`);
        });
        return;
      }

      // Watchdog Auto-Restart check (only if process spawned successfully, crashed unexpectedly,
      // was not manually stopped/killed, and this is still the active session).
      if (!session.stopRequested && !session.spawnFailed && code !== 0 && server.autoRestart && session.watchdogRetries < 3) {
        session.watchdogRetries++;
        sendLog(safeId, `[WATCHDOG] Abnormal crash detected! Automatic restart scheduled in 5 seconds (Attempt ${session.watchdogRetries}/3)...`);
        session.watchdogTimer = setTimeout(() => {
          session.watchdogTimer = null;
          if (activeSessions.get(safeId) === session) {
            startServerProcess(safeId, { isWatchdogRestart: true }).catch(err => {
              sendLog(safeId, `[WATCHDOG ERROR] Auto-restart failed: ${err.message}`);
            });
          }
        }, 5000);
      }
    });

    child.on('error', (err) => {
      session.spawnFailed = true;
      if (err.code === 'ENOENT' || err.message?.includes('ENOENT')) {
        sendLog(safeId, `[SYSTEM ERROR] Java runtime executable was not found: "${javaExec}" (ENOENT)`);
        sendLog(safeId, `[SYSTEM GUIDE] Minecraft servers require Java (JDK 21 or JDK 17). Please install Java on your PC or specify the custom java.exe path in Server Configuration.`);
      } else {
        sendLog(safeId, `[SYSTEM ERROR] Failed to start server process: ${err.message}`);
      }
      session.status = 'stopped';
      notifyStatus(safeId, 'stopped');
    });

    // Start resource monitoring timer (throttled to 10s & skipped when minimized to prevent Windows transient-process CPU spikes)
    session.statsTimer = setInterval(async () => {
      if (child.pid && session.process === child && session.status === 'running' && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
        try {
          const stats = await pidusage(child.pid);
          mainWindow.webContents.send('server:resource-stats', {
            serverId: safeId,
            cpu: Math.min(100, Math.round(stats.cpu)),
            memoryMb: Math.round(stats.memory / (1024 * 1024)),
            uptime: Math.round(stats.elapsed / 1000)
          });
        } catch {
          // Process might have terminated
        }
      }
    }, 10000);

    return { success: true, pid: child.pid };
  } catch (err) {
    session.status = 'stopped';
    notifyStatus(safeId, 'stopped');
    return { success: false, message: err.message };
  }
}

async function stopServerProcess(serverId) {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (!session || !session.process) {
    return { success: true, message: 'Server is already stopped' };
  }

  session.stopRequested = true;
  if (session.watchdogTimer) {
    clearTimeout(session.watchdogTimer);
    session.watchdogTimer = null;
  }
  if (session.stopTimer) {
    clearTimeout(session.stopTimer);
    session.stopTimer = null;
  }
  session.status = 'stopping';
  notifyStatus(safeId, 'stopping');
  sendLog(safeId, '[SYSTEM] Sending /stop command to Minecraft server...');

  try {
    if (session.process.stdin && !session.process.stdin.destroyed) {
      session.process.stdin.write('stop\n');
    }
  } catch {}

  // Force kill fallback if not closed within 12 seconds
  session.stopTimer = setTimeout(() => {
    session.stopTimer = null;
    if (session.process && session.status === 'stopping' && activeSessions.get(safeId) === session) {
      const pid = session.process.pid;
      sendLog(safeId, '[WATCHDOG] Graceful shutdown timeout reached. Terminating process tree...');
      killProcessTree(pid);
      // Final safety cleanup if the close event does not fire promptly.
      setTimeout(() => {
        if (session.process && activeSessions.get(safeId) === session) {
          session.process = null;
          session.status = 'stopped';
          if (session.statsTimer) {
            clearInterval(session.statsTimer);
            session.statsTimer = null;
          }
          sendLog(safeId, '[WATCHDOG] Process tree termination fallback completed.');
          notifyStatus(safeId, 'stopped');
        }
      }, 2000);
    }
  }, 12000);

  return { success: true };
}

ipcMain.handle('server:start', async (_e, serverId) => {
  return await startServerProcess(serverId);
});

ipcMain.handle('server:stop', async (_e, serverId) => {
  return await stopServerProcess(serverId);
});

ipcMain.handle('server:restart', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (session && session.process) {
    await stopServerProcess(safeId);
    const waitStart = Date.now();
    while (Date.now() - waitStart < 16000) {
      const current = activeSessions.get(safeId);
      if (!current || !current.process) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const stillRunning = activeSessions.get(safeId);
    if (stillRunning && stillRunning.process) {
      return { success: false, message: 'Could not stop the server process before restart. Use Force Kill and try again.' };
    }
  }
  return await startServerProcess(safeId);
});

ipcMain.handle('server:kill', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (!session || !session.process) {
    return { success: true, message: 'Server is already stopped' };
  }

  session.stopRequested = true;
  if (session.watchdogTimer) {
    clearTimeout(session.watchdogTimer);
    session.watchdogTimer = null;
  }
  if (session.stopTimer) {
    clearTimeout(session.stopTimer);
    session.stopTimer = null;
  }
  session.status = 'stopping';
  notifyStatus(safeId, 'stopping');

  const pid = session.process.pid;
  sendLog(safeId, `[SYSTEM] Force killing process tree (PID: ${pid})...`);
  killProcessTree(pid);

  // Wait briefly for the close event so the process is fully dead before reporting success.
  const waitStart = Date.now();
  while (Date.now() - waitStart < 4000 && session.process) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  if (session.process) {
    // The OS did not report the close event in time; clean up the session state anyway.
    if (session.statsTimer) {
      clearInterval(session.statsTimer);
      session.statsTimer = null;
    }
    session.process = null;
    session.status = 'stopped';
    notifyStatus(safeId, 'stopped');
    sendLog(safeId, '[SYSTEM] Force kill completed (session reset).');
  } else {
    sendLog(safeId, '[SYSTEM] Process terminated forcefully.');
  }
  return { success: true };
});

ipcMain.handle('server:send-command', async (_e, serverId, command) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (!session || !session.process || session.process.killed || !['running', 'starting'].includes(session.status)) {
    return { success: false, message: 'Server is not running' };
  }
  const cleanCmd = sanitizeStdinCommand(command.startsWith('/') ? command.slice(1) : command);
  if (!cleanCmd) return { success: false, message: 'Command is empty' };
  try {
    session.process.stdin.write(cleanCmd + '\n');
  } catch (err) {
    return { success: false, message: `Could not send command: ${err.message}` };
  }
  sendLog(safeId, `> ${cleanCmd}`);
  return { success: true };
});

ipcMain.handle('server:get-status', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  return {
    serverId: safeId,
    status: session ? session.status : 'stopped',
    pid: session && session.process ? session.process.pid : null
  };
});

// =========================================================================
// PROPERTIES & CONFIGURATION
// =========================================================================

ipcMain.handle('server:get-properties', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const propFile = resolveSafePath(serverDir, 'server.properties');
  if (!fs.existsSync(propFile)) return {};
  const content = fs.readFileSync(propFile, 'utf-8');
  const props = {};
  content.split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const idx = trimmed.indexOf('=');
      if (idx !== -1) {
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim();
        props[key] = val;
      }
    }
  });
  return props;
});

ipcMain.handle('server:save-properties', async (_e, serverId, newProps) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const propFile = resolveSafePath(serverDir, 'server.properties');
  const lines = [
    '# Minecraft server properties - Saved by Terminal CLI GUI',
    `# Updated: ${new Date().toISOString()}`
  ];
  for (const [key, value] of Object.entries(newProps || {})) {
    const safeKey = sanitizeStdinCommand(key);
    const safeValue = sanitizeStdinCommand(String(value));
    if (safeKey) {
      lines.push(`${safeKey}=${safeValue}`);
    }
  }
  fs.writeFileSync(propFile, lines.join('\n'), 'utf-8');
  return true;
});

// World & Map Management
ipcMain.handle('server:get-world-info', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const propFile = resolveSafePath(serverDir, 'server.properties');
  let levelName = 'world';
  let levelSeed = '';
  let levelType = 'minecraft:normal';

  if (fs.existsSync(propFile)) {
    const raw = fs.readFileSync(propFile, 'utf-8');
    const nameMatch = raw.match(/^level-name\s*=\s*(.+)$/m);
    if (nameMatch) levelName = nameMatch[1].trim();
    const seedMatch = raw.match(/^level-seed\s*=\s*(.*)$/m);
    if (seedMatch) levelSeed = seedMatch[1].trim();
    const typeMatch = raw.match(/^level-type\s*=\s*(.+)$/m);
    if (typeMatch) levelType = typeMatch[1].trim();
  }

  const { existing: worldCandidates } = discoverWorldDirs(serverDir);
  const dimensions = [];
  let totalSizeBytes = 0;

  for (const candidate of worldCandidates) {
    const safeCandidate = path.basename(candidate);
    const wPath = resolveSafePath(serverDir, safeCandidate);
    if (fs.existsSync(wPath) && fs.statSync(wPath).isDirectory()) {
      let dirSize = 0;
      try {
        function calcSize(d) {
          const entries = fs.readdirSync(d, { withFileTypes: true });
          for (const entry of entries) {
            const fullP = path.join(d, entry.name);
            if (entry.isDirectory()) {
              calcSize(fullP);
            } else if (entry.isFile()) {
              dirSize += fs.statSync(fullP).size;
            }
          }
        }
        calcSize(wPath);
      } catch {}
      totalSizeBytes += dirSize;
      dimensions.push({
        folderName: safeCandidate,
        sizeMb: (dirSize / (1024 * 1024)).toFixed(2),
        hasLevelDat: fs.existsSync(path.join(wPath, 'level.dat')),
        hasRegion: fs.existsSync(path.join(wPath, 'region'))
      });
    }
  }

  return {
    levelName,
    levelSeed,
    levelType,
    totalSizeMb: (totalSizeBytes / (1024 * 1024)).toFixed(2),
    dimensions
  };
});

ipcMain.handle('server:reset-world', async (_e, serverId, newSeed) => {
  const safeId = sanitizeId(serverId);
  assertServerInactive(activeSessions, safeId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const propFile = resolveSafePath(serverDir, 'server.properties');

  // If newSeed is empty or not provided, generate a random high-entropy seed
  const seedToUse = (newSeed && String(newSeed).trim() !== '')
    ? sanitizeStdinCommand(String(newSeed))
    : generateRandomSeed();

  if (fs.existsSync(propFile)) {
    let raw = fs.readFileSync(propFile, 'utf-8');
    if (raw.includes('level-seed=')) {
      raw = raw.replace(/^level-seed=.*$/m, `level-seed=${seedToUse}`);
    } else {
      raw += `\nlevel-seed=${seedToUse}\n`;
    }
    fs.writeFileSync(propFile, raw, 'utf-8');
  }

  resetWorldDirs(serverDir);
  return { success: true, newSeed: seedToUse };
});

ipcMain.handle('server:get-raw-file', async (_e, serverId, fileName) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFile = path.basename(fileName);
  const target = resolveSafePath(serverDir, safeFile);
  if (fs.existsSync(target)) {
    return fs.readFileSync(target, 'utf-8');
  }
  return '';
});

ipcMain.handle('server:save-raw-file', async (_e, serverId, fileName, content) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFile = path.basename(fileName);
  const target = resolveSafePath(serverDir, safeFile);
  fs.writeFileSync(target, content, 'utf-8');
  return true;
});

// =========================================================================
// PLAYERS & ACCESS CONTROL
// =========================================================================

ipcMain.handle('server:get-players-data', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  function readJson(file) {
    const safeFile = path.basename(file);
    const p = resolveSafePath(serverDir, safeFile);
    if (!fs.existsSync(p)) return [];
    try {
      return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch {
      return [];
    }
  }

  return {
    ops: readJson('ops.json'),
    whitelist: readJson('whitelist.json'),
    bannedPlayers: readJson('banned-players.json'),
    bannedIps: readJson('banned-ips.json')
  };
});

ipcMain.handle('server:save-players-data', async (_e, serverId, type, data) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const fileMap = {
    ops: 'ops.json',
    whitelist: 'whitelist.json',
    bannedPlayers: 'banned-players.json',
    bannedIps: 'banned-ips.json'
  };
  const fileName = fileMap[type];
  if (fileName) {
    const p = resolveSafePath(serverDir, fileName);
    fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  }
  return false;
});

ipcMain.handle('server:player-action', async (_e, serverId, action, payload) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  const isOnline = session && session.process && session.status === 'running';

  const safeName = sanitizeStdinCommand(payload?.name || '');
  const safeReason = sanitizeStdinCommand(payload?.reason || '');
  const safeIp = sanitizeStdinCommand(payload?.ip || safeName);

  if (!safeName && action !== 'ban_ip') return { success: false, message: 'Player name required' };

  // If server is online, execute via command line
  if (isOnline) {
    switch (action) {
      case 'op':
        session.process.stdin.write(`op ${safeName}\n`);
        break;
      case 'deop':
        session.process.stdin.write(`deop ${safeName}\n`);
        break;
      case 'whitelist_add':
        session.process.stdin.write(`whitelist add ${safeName}\n`);
        break;
      case 'whitelist_remove':
        session.process.stdin.write(`whitelist remove ${safeName}\n`);
        break;
      case 'kick':
        session.process.stdin.write(`kick ${safeName} ${safeReason || 'Kicked by Terminal Console'}\n`);
        break;
      case 'ban':
        session.process.stdin.write(`ban ${safeName} ${safeReason || 'Banned by Terminal Admin'}\n`);
        break;
      case 'pardon':
        session.process.stdin.write(`pardon ${safeName}\n`);
        break;
      case 'ban_ip':
        session.process.stdin.write(`ban-ip ${safeIp}\n`);
        break;
    }
  }
  return { success: true };
});

// =========================================================================
// MODS & PLUGINS MANAGER
// =========================================================================

ipcMain.handle('server:list-addons', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const addons = [];

  const dirs = [
    { type: 'mod', path: resolveSafePath(serverDir, 'mods') },
    { type: 'plugin', path: resolveSafePath(serverDir, 'plugins') }
  ];

  for (const d of dirs) {
    if (fs.existsSync(d.path)) {
      const files = fs.readdirSync(d.path);
      for (const f of files) {
        if (f.endsWith('.jar') || f.endsWith('.jar.disabled')) {
          const safeF = path.basename(f);
          const fullPath = resolveSafePath(d.path, safeF);
          const stat = fs.statSync(fullPath);
          addons.push({
            name: safeF.replace('.disabled', ''),
            fileName: safeF,
            type: d.type,
            enabled: !safeF.endsWith('.disabled'),
            sizeKb: Math.round(stat.size / 1024),
            modified: stat.mtimeMs
          });
        }
      }
    }
  }

  return addons;
});

ipcMain.handle('server:toggle-addon', async (_e, serverId, fileName, enable) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFileName = path.basename(fileName);
  const paths = [
    resolveSafePath(serverDir, 'mods', safeFileName),
    resolveSafePath(serverDir, 'plugins', safeFileName)
  ];

  for (const src of paths) {
    if (fs.existsSync(src)) {
      let target;
      if (enable && src.endsWith('.disabled')) {
        target = src.replace(/\.disabled$/, '');
      } else if (!enable && !src.endsWith('.disabled')) {
        target = src + '.disabled';
      }
      if (target) {
        fs.renameSync(src, target);
        return true;
      }
    }
  }
  return false;
});

ipcMain.handle('server:delete-addon', async (_e, serverId, fileName) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFileName = path.basename(fileName);
  const paths = [
    resolveSafePath(serverDir, 'mods', safeFileName),
    resolveSafePath(serverDir, 'plugins', safeFileName)
  ];
  for (const p of paths) {
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      return true;
    }
  }
  return false;
});

ipcMain.handle('server:install-modrinth-modpack', async (_e, serverId, downloadUrl) => {
  try {
    const safeId = sanitizeId(serverId);
    if (typeof downloadUrl !== 'string' || !/^https:\/\//i.test(downloadUrl)) throw new Error('Modpack download URL must use HTTPS.');
    const cfg = loadServersConfig();
    const server = cfg.servers.find(item => item.id === safeId);
    if (!server) throw new Error('Server not found.');
    const serverDir = resolveSafePath(SERVERS_DIR, safeId);
    const stagingDir = resolveSafePath(SERVERS_DIR, `${safeId}-modpack-staging`);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });
    const response = await axios.get(downloadUrl, { responseType: 'arraybuffer', timeout: 120000, maxContentLength: 1024 * 1024 * 1024 });
    const archive = new AdmZip(Buffer.from(response.data));
    const indexEntry = archive.getEntry('modrinth.index.json');
    if (!indexEntry) throw new Error('This is not a valid Modrinth .mrpack archive.');
    const manifest = JSON.parse(indexEntry.getData().toString('utf8'));
    if (manifest.formatVersion !== 1 || !Array.isArray(manifest.files)) throw new Error('Unsupported Modrinth modpack manifest.');
    const dependencies = manifest.dependencies || {};
    const cleanVersion = String(server.mcVersion || '').match(/(\d+\.\d+(?:\.\d+)?)/)?.[1];
    if (dependencies.minecraft && cleanVersion && dependencies.minecraft !== cleanVersion) {
      throw new Error(`This pack requires Minecraft ${dependencies.minecraft}, but this server uses ${cleanVersion}. Recreate the server with the pack's Minecraft version.`);
    }
    const loaderRequirements = Object.keys(dependencies).filter(key => key !== 'minecraft');
    const loaderKey = loaderRequirements.find(key => ['fabric-loader', 'forge', 'neoforge', 'quilt-loader'].includes(key));
    const engineForLoader = { 'fabric-loader': 'fabric', forge: 'forge', neoforge: 'neoforge' };
    if (loaderKey === 'quilt-loader') throw new Error('Quilt modpacks are not supported by this server build yet.');
    if (loaderKey && engineForLoader[loaderKey] !== server.engine) {
      throw new Error(`This pack requires ${loaderKey}, but the server uses ${server.engine}. Recreate it with the matching loader.`);
    }
    if (!['fabric', 'forge', 'neoforge'].includes(server.engine) && manifest.files.length) {
      throw new Error('Modpacks require a modded server engine (Fabric, Forge or NeoForge).');
    }
    const serverFiles = manifest.files.filter(file => file.env?.server !== 'unsupported');
    let completed = 0;
    let downloadedBytes = 0;
    const totalBytes = serverFiles.reduce((sum, file) => sum + (Number(file.fileSize) || 0), 0);
    for (const file of serverFiles) {
      if (!file.path || path.isAbsolute(file.path) || file.path.split(/[\\/]/).includes('..')) throw new Error('Modpack contains an unsafe file path.');
      const fileUrl = (file.downloads || []).find(url => /^https:\/\//i.test(url));
      if (!fileUrl) {
        if (file.env?.server === 'required') throw new Error(`Required modpack file has no download URL: ${file.path}`);
        continue;
      }
      const target = resolveSafePath(stagingDir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const downloaded = await axios.get(fileUrl, { responseType: 'arraybuffer', timeout: 90000 });
      const fileBuffer = Buffer.from(downloaded.data);
      fs.writeFileSync(target, fileBuffer);
      downloadedBytes += fileBuffer.length;
      completed++;
      mainWindow?.webContents.send('download:progress', {
        status: 'downloading', engine: 'Modpack', mcVersion: server.mcVersion,
        jarName: path.basename(file.path), downloadedBytes,
        totalBytes: totalBytes || serverFiles.length, percent: totalBytes ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : Math.round((completed / Math.max(1, serverFiles.length)) * 100)
      });
    }
    const hasServerOverrides = archive.getEntries().some(entry => entry.entryName.startsWith('server-overrides/'));
    const overridePrefix = hasServerOverrides ? 'server-overrides/' : 'overrides/';
    for (const entry of archive.getEntries()) {
      if (entry.isDirectory || !entry.entryName.startsWith(overridePrefix)) continue;
      const relative = entry.entryName.slice(overridePrefix.length);
      if (!relative || relative.split(/[\\/]/).includes('..') || path.isAbsolute(relative)) throw new Error('Modpack contains an unsafe override path.');
      const target = resolveSafePath(stagingDir, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.getData());
    }
    fs.cpSync(stagingDir, serverDir, { recursive: true, force: true });
    fs.rmSync(stagingDir, { recursive: true, force: true });
    mainWindow?.webContents.send('download:progress', {
      status: 'completed', engine: 'Modpack', mcVersion: server.mcVersion,
      jarName: manifest.name || 'Modrinth modpack', downloadedBytes,
      totalBytes: totalBytes || downloadedBytes, percent: 100
    });
    return { success: true, installedFiles: completed, name: manifest.name || 'Modrinth modpack' };
  } catch (err) {
    try {
      const failedId = sanitizeId(serverId);
      fs.rmSync(resolveSafePath(SERVERS_DIR, `${failedId}-modpack-staging`), { recursive: true, force: true });
    } catch {}
    mainWindow?.webContents.send('download:progress', { status: 'error', engine: 'Modpack', error: err.message });
    return { success: false, message: err.message };
  }
});

ipcMain.handle('server:install-addon-url', async (_e, serverId, downloadUrl, fileName) => {
  const safeId = sanitizeId(serverId);
  const cfg = loadServersConfig();
  const server = cfg.servers.find(s => s.id === safeId);
  if (!server) throw new Error('Server not found.');
  if (typeof downloadUrl !== 'string' || !/^https:\/\//i.test(downloadUrl)) throw new Error('Addon download URL must use HTTPS.');
  const isPluginEngine = ['paper', 'purpur', 'spigot'].includes(server.engine);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const targetDir = resolveSafePath(serverDir, isPluginEngine ? 'plugins' : 'mods');

  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

  const safeFileName = path.basename(fileName);
  const targetPath = resolveSafePath(targetDir, safeFileName);
  const response = await axios({
    method: 'GET',
    url: downloadUrl,
    responseType: 'stream',
    timeout: 90000,
    maxRedirects: 5
  });
  const totalBytes = Number(response.headers['content-length']) || 0;
  let downloadedBytes = 0;
  let lastEmitAt = 0;
  const getSpeedMBps = createSpeedTracker();
  const writer = fs.createWriteStream(targetPath);
  response.data.on('data', chunk => {
    downloadedBytes += chunk.length;
    const now = Date.now();
    if (now - lastEmitAt >= 200 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
      lastEmitAt = now;
      mainWindow?.webContents.send('download:progress', {
        status: 'downloading', engine: 'Addon', mcVersion: server.mcVersion,
        jarName: safeFileName, downloadedBytes, totalBytes,
        speedMBps: getSpeedMBps(downloadedBytes),
        percent: totalBytes ? Math.min(99, Math.round(downloadedBytes / totalBytes * 100)) : 0
      });
    }
  });
  response.data.on('error', err => writer.destroy(err));
  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on('finish', () => {
      mainWindow?.webContents.send('download:progress', {
        status: 'completed', engine: 'Addon', mcVersion: server.mcVersion,
        jarName: safeFileName, downloadedBytes, totalBytes: totalBytes || downloadedBytes, percent: 100
      });
      resolve({ success: true, fileName: safeFileName });
    });
    writer.on('error', err => {
      mainWindow?.webContents.send('download:progress', { status: 'error', engine: 'Addon', error: err.message });
      reject(err);
    });
  });
});

ipcMain.handle('server:install-addon-file', async (_e, serverId, sourcePath) => {
  const safeId = sanitizeId(serverId);
  const cfg = loadServersConfig();
  const server = cfg.servers.find(s => s.id === safeId);
  const isPluginEngine = ['paper', 'purpur', 'spigot'].includes(server?.engine || '');
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const targetDir = resolveSafePath(serverDir, isPluginEngine ? 'plugins' : 'mods');

  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

  const safeFileName = path.basename(sourcePath);
  const dest = resolveSafePath(targetDir, safeFileName);
  fs.copyFileSync(sourcePath, dest);
  return { success: true, fileName: safeFileName };
});

ipcMain.handle('server:inspect-jar', async (_e, jarFilePath) => {
  try {
    if (!fs.existsSync(jarFilePath)) return null;
    const zip = new AdmZip(jarFilePath);

    // 1. Check Fabric mod (fabric.mod.json)
    const fabricEntry = zip.getEntry('fabric.mod.json');
    if (fabricEntry) {
      const data = JSON.parse(zip.readAsText(fabricEntry));
      const requiredDeps = [];
      if (data.depends && typeof data.depends === 'object') {
        for (const [dep] of Object.entries(data.depends)) {
          if (!['minecraft', 'java', 'fabricloader', 'fabric-language-kotlin'].includes(dep)) {
            requiredDeps.push(dep);
          }
        }
      }
      return {
        type: 'fabric',
        id: data.id,
        name: data.name || data.id,
        version: data.version,
        requiredDeps
      };
    }

    // 2. Check Forge / NeoForge (mods.toml)
    const forgeEntry = zip.getEntry('META-INF/mods.toml') || zip.getEntry('META-INF/neoforge.mods.toml');
    if (forgeEntry) {
      const text = zip.readAsText(forgeEntry);
      const requiredDeps = [];
      const matches = text.matchAll(/modId\s*=\s*["']([^"']+)["']/g);
      for (const m of matches) {
        const id = m[1];
        if (!['minecraft', 'forge', 'neoforge'].includes(id) && !requiredDeps.includes(id)) {
          requiredDeps.push(id);
        }
      }
      return {
        type: 'forge',
        id: path.basename(jarFilePath, '.jar'),
        name: path.basename(jarFilePath, '.jar'),
        requiredDeps
      };
    }

    // 3. Check Paper/Spigot plugin (plugin.yml)
    const pluginEntry = zip.getEntry('plugin.yml');
    if (pluginEntry) {
      const text = zip.readAsText(pluginEntry);
      const matchName = text.match(/name:\s*([^\r\n]+)/);
      const name = matchName ? matchName[1].trim() : path.basename(jarFilePath, '.jar');
      const dependMatch = text.match(/depend:\s*\[([^\]]+)\]/);
      const requiredDeps = dependMatch 
        ? dependMatch[1].split(',').map(s => s.trim().replace(/['"]/g, '')).filter(Boolean)
        : [];
      return {
        type: 'plugin',
        id: name,
        name,
        requiredDeps
      };
    }

    return {
      type: 'unknown',
      id: path.basename(jarFilePath, '.jar'),
      name: path.basename(jarFilePath, '.jar'),
      requiredDeps: []
    };
  } catch (err) {
    console.error('Error inspecting jar file:', err);
    return null;
  }
});

// =========================================================================
// BACKUPS & SNAPSHOTS
// =========================================================================

ipcMain.handle('server:list-backups', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const backupDir = resolveSafePath(serverDir, 'backups');
  if (!fs.existsSync(backupDir)) return [];
  const files = fs.readdirSync(backupDir).filter(f => f.endsWith('.zip'));
  return files.map(f => {
    const safeF = path.basename(f);
    const stat = fs.statSync(resolveSafePath(backupDir, safeF));
    return {
      fileName: safeF,
      sizeMb: (stat.size / (1024 * 1024)).toFixed(2),
      createdAt: stat.birthtimeMs || stat.mtimeMs
    };
  }).sort((a, b) => b.createdAt - a.createdAt);
});

ipcMain.handle('server:create-backup', async (_e, serverId, name) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const fileName = buildWorldBackupZipSync(serverDir, name || 'snapshot');
  return { success: true, fileName };
});

ipcMain.handle('server:restore-backup', async (_e, serverId, fileName) => {
  const safeId = sanitizeId(serverId);
  assertServerInactive(activeSessions, safeId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFileName = path.basename(fileName);
  const zipPath = resolveSafePath(serverDir, 'backups', safeFileName);
  return safeRestoreBackup(serverDir, zipPath);
});

ipcMain.handle('server:delete-backup', async (_e, serverId, fileName) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFileName = path.basename(fileName);
  const zipPath = resolveSafePath(serverDir, 'backups', safeFileName);
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }
  return true;
});

// =========================================================================
// CRASH DIAGNOSTICS & WATCHDOG
// =========================================================================

ipcMain.handle('server:get-crash-reports', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const crashDir = resolveSafePath(serverDir, 'crash-reports');
  if (!fs.existsSync(crashDir)) return [];

  const files = fs.readdirSync(crashDir).filter(f => f.endsWith('.txt'));
  return files.map(f => {
    const safeF = path.basename(f);
    const fullPath = resolveSafePath(crashDir, safeF);
    const content = fs.readFileSync(fullPath, 'utf-8');
    const firstLines = content.split('\n').slice(0, 15).join('\n');
    return {
      fileName: safeF,
      date: fs.statSync(fullPath).mtimeMs,
      summary: firstLines,
      fullContent: content
    };
  }).sort((a, b) => b.date - a.date);
});

// =========================================================================
// TUNNELING & ORACLE CLOUD ASSISTANT
// =========================================================================

ipcMain.handle('server:get-tunnel-info', async (_e, serverId) => {
  const cfg = loadServersConfig();
  const server = cfg.servers.find(s => s.id === serverId);
  const port = server?.port || 25565;

  return {
    port,
    pinggyCommand: `ssh -p 443 -R0:localhost:${port} a.pinggy.io tcp`,
    oracleIptablesCommand: `sudo iptables -I INPUT 1 -p tcp --dport ${port} -j ACCEPT && sudo iptables -I INPUT 1 -p udp --dport ${port} -j ACCEPT`,
    oracleUfwCommand: `sudo ufw allow ${port}/tcp && sudo ufw allow ${port}/udp`,
    oracleFirewalldCommand: `sudo firewall-cmd --permanent --zone=public --add-port=${port}/tcp && sudo firewall-cmd --permanent --zone=public --add-port=${port}/udp && sudo firewall-cmd --reload`
  };
});

ipcMain.handle('tunnel:start-playit', async () => {
  if (playitProcess) return { success: true, message: 'Playit tunnel is already running.' };
  return await new Promise(resolve => {
    let settled = false;
    const child = spawn('playit', [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const finish = result => { if (!settled) { settled = true; resolve(result); } };
    child.once('spawn', () => {
      playitProcess = child;
      child.stdout.on('data', data => mainWindow?.webContents.send('tunnel:log', data.toString()));
      child.stderr.on('data', data => mainWindow?.webContents.send('tunnel:log', data.toString()));
      child.once('close', () => { if (playitProcess === child) playitProcess = null; });
      finish({ success: true });
    });
    child.once('error', err => {
      playitProcess = null;
      finish({ success: false, message: err.code === 'ENOENT' ? 'Playit CLI is not installed or not on PATH. Install the Playit agent and sign in first.' : err.message });
    });
  });
});

ipcMain.handle('tunnel:stop-playit', async () => {
  if (playitProcess) {
    try {
      playitProcess.kill();
      playitProcess = null;
    } catch {}
  }
  return { success: true };
});

// =========================================================================
// ATERNOS WAKE-ON-JOIN TCP PROXY
// =========================================================================
function sendAternosWakeLog(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  mainWindow?.webContents.send('aternos:wake-log', line);
}

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  while (true) {
    if ((v & ~0x7f) === 0) {
      bytes.push(v);
      break;
    }
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return Buffer.from(bytes);
}

function buildMcDisconnectPacket(reasonText) {
  const json = JSON.stringify({ text: reasonText });
  const strBuf = Buffer.from(json, 'utf8');
  const payload = Buffer.concat([writeVarInt(0x00), writeVarInt(strBuf.length), strBuf]);
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

ipcMain.handle('aternos:start-wake-proxy', async (_e, config) => {
  const listenPort = Number(config?.listenPort) || 25565;
  const serverId = config?.serverId ? sanitizeId(config.serverId) : '';
  const cfg = loadServersConfig();
  const linkedServer = serverId ? cfg.servers.find(s => s.id === serverId) : null;
  const rawHost = String(config?.aternosHost || '').trim();
  const aternosHost = rawHost || (linkedServer ? '127.0.0.1' : '');
  const aternosPort = Number(config?.aternosPort) || linkedServer?.port || 25565;
  const aternosUrl = String(config?.aternosUrl || 'https://aternos.org/server/').trim();
  const wakeWebhookUrl = String(config?.wakeWebhookUrl || '').trim();

  if (!aternosHost) {
    return { success: false, message: 'Enter an Aternos server address (e.g. myworld.aternos.me) or select a server first.' };
  }

  if (aternosWakeServer) {
    try { aternosWakeServer.close(); } catch {}
    aternosWakeServer = null;
  }

  aternosWakeConfig = { listenPort, serverId, aternosHost, aternosPort, aternosUrl, wakeWebhookUrl };

  return await new Promise((resolve) => {
    const server = net.createServer((clientSocket) => {
      const remoteAddr = clientSocket.remoteAddress || 'player';
      let settled = false;

      const upstream = net.createConnection({ host: aternosHost, port: aternosPort, timeout: 2200 }, () => {
        if (settled) return;
        settled = true;
        sendAternosWakeLog(`Player (${remoteAddr}) connected -> forwarding to ${aternosHost}:${aternosPort}.`);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      });

      const handleOffline = async () => {
        if (settled) return;
        settled = true;
        try { upstream.destroy(); } catch {}

        const now = Date.now();
        if (now - lastAternosWakeAt > 45000) {
          lastAternosWakeAt = now;
          sendAternosWakeLog(`Join attempt from ${remoteAddr} while server is offline -> starting server...`);

          const isLocalTarget = aternosHost === '127.0.0.1' || aternosHost === 'localhost';
          if (linkedServer) {
            const session = activeSessions.get(linkedServer.id);
            if (!session || session.status === 'stopped') {
              sendAternosWakeLog(`Starting local server "${linkedServer.name}" automatically...`);
              startServerProcess(linkedServer.id).catch((err) => {
                sendAternosWakeLog(`Auto-start failed: ${err.message}`);
              });
            }
          }

          if (wakeWebhookUrl && /^https?:\/\//i.test(wakeWebhookUrl)) {
            axios.post(wakeWebhookUrl, {
              event: 'aternos_wake',
              aternosHost,
              aternosPort,
              triggeredBy: remoteAddr,
              timestamp: new Date().toISOString()
            }, { timeout: 5000 }).then(() => {
              sendAternosWakeLog(`Wake webhook notified (${wakeWebhookUrl}).`);
            }).catch((err) => {
              sendAternosWakeLog(`Wake webhook error: ${err.message}`);
            });
          } else if (!isLocalTarget && /^https?:\/\//i.test(aternosUrl)) {
            shell.openExternal(aternosUrl).catch(() => {});
            sendAternosWakeLog(`Opened Aternos control panel (${aternosUrl}) to boot instance.`);
          }
        } else {
          sendAternosWakeLog(`Join attempt from ${remoteAddr} -> server is already booting, please wait...`);
        }

        try {
          clientSocket.write(buildMcDisconnectPacket('ObsiForge // Starting server... Please rejoin in ~30 seconds!'));
        } catch {}
        setTimeout(() => {
          try { clientSocket.end(); } catch {}
        }, 150);
      };

      upstream.on('timeout', handleOffline);
      upstream.on('error', handleOffline);
      clientSocket.on('error', () => {
        try { upstream.destroy(); } catch {}
      });
    });

    server.on('error', (err) => {
      aternosWakeServer = null;
      sendAternosWakeLog(`Proxy error on port ${listenPort}: ${err.message}`);
      resolve({ success: false, message: err.message });
    });

    server.listen(listenPort, '0.0.0.0', () => {
      aternosWakeServer = server;
      sendAternosWakeLog(`Aternos Wake-on-Join Proxy listening on :${listenPort} -> ${aternosHost}:${aternosPort}`);
      resolve({ success: true });
    });
  });
});

ipcMain.handle('aternos:stop-wake-proxy', async () => {
  if (aternosWakeServer) {
    try { aternosWakeServer.close(); } catch {}
    aternosWakeServer = null;
    sendAternosWakeLog('Aternos Wake-on-Join Proxy stopped.');
  }
  return { success: true };
});

ipcMain.handle('aternos:get-wake-status', async () => {
  return {
    running: Boolean(aternosWakeServer),
    ...(aternosWakeConfig || {})
  };
});

// =========================================================================
// AUTOMATED BACKGROUND BACKUP SCHEDULER
// =========================================================================
function createBackupArchiveSync(serverId, name) {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  return buildWorldBackupZipSync(serverDir, name || 'auto');
}

function scheduleAutoBackup(server) {
  if (!server?.id) return;
  const existing = autoBackupTimers.get(server.id);
  if (existing) {
    clearInterval(existing);
    autoBackupTimers.delete(server.id);
  }
  const intervalMap = {
    '2h': 2 * 60 * 60 * 1000,
    '6h': 6 * 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000
  };
  const ms = intervalMap[server.autoBackupInterval];
  if (!ms) return;

  const timer = setInterval(() => {
    try {
      const fileName = createBackupArchiveSync(server.id, 'scheduled');
      sendLog(server.id, `[AUTO-BACKUP] Scheduled snapshot created: ${fileName}`);
    } catch (err) {
      sendLog(server.id, `[AUTO-BACKUP ERROR] ${err.message}`);
    }
  }, ms);
  autoBackupTimers.set(server.id, timer);
}

// Initialize backup schedules on boot
try {
  const bootCfg = loadServersConfig();
  (bootCfg.servers || []).forEach(scheduleAutoBackup);
} catch {}

// =========================================================================
// JAVA RUNTIME MANAGEMENT (PORTABLE ADOPTIUM TEMURIN + WINGET)
// =========================================================================
ipcMain.handle('java:install-portable', async (_e, majorVersion = 21, serverId = null) => {
  return await installPortableJava(majorVersion, serverId ? { serverId } : {});
});

ipcMain.handle('java:install-winget', async () => {
  if (os.platform() === 'darwin') {
    return await new Promise((resolve) => {
      const child = spawn('brew', ['install', '--cask', 'temurin@21'], { stdio: 'ignore' });
      child.on('error', () => resolve({ success: false, message: 'Homebrew not found. Use Portable Java 21 above instead.' }));
      child.on('close', (code) => {
        if (code === 0) resolve({ success: true, message: 'System-wide Temurin Java 21 installed via Homebrew.' });
        else resolve({ success: false, message: `brew exited with code ${code}` });
      });
    });
  }
  if (os.platform() !== 'win32') {
    return { success: false, message: 'winget is only supported on Windows.' };
  }
  return await new Promise((resolve) => {
    const child = spawn('winget', ['install', '--id', 'EclipseAdoptium.Temurin.21.jdk', '-e', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'ignore' });
    child.on('error', (err) => resolve({ success: false, message: err.message }));
    child.on('close', (code) => {
      if (code === 0) resolve({ success: true, message: 'System-wide Temurin Java 21 installed via winget.' });
      else resolve({ success: false, message: `winget exited with code ${code}` });
    });
  });
});

// =========================================================================
// BEDROCK CROSSPLAY (GEYSERMC + FLOODGATE INSTALLER)
// =========================================================================
ipcMain.handle('server:install-crossplay', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const pluginsDir = resolveSafePath(serverDir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });

  const downloads = [
    { name: 'Geyser-Spigot.jar', url: 'https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot' },
    { name: 'floodgate-spigot.jar', url: 'https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot' }
  ];

  try {
    for (const item of downloads) {
      const res = await axios.get(item.url, { responseType: 'arraybuffer', maxRedirects: 5, timeout: 60000 });
      fs.writeFileSync(resolveSafePath(pluginsDir, item.name), Buffer.from(res.data));
    }
    return { success: true, message: 'GeyserMC + Floodgate installed in plugins/. Bedrock players can join on UDP 19132.' };
  } catch (err) {
    return { success: false, message: `Crossplay install failed: ${err.message}` };
  }
});

// =========================================================================
// WORLD SAVE IMPORTER & EXPORTER
// =========================================================================
ipcMain.handle('world:list-local-saves', async () => {
  const savesDir = os.platform() === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'minecraft', 'saves')
    : path.join(process.env.APPDATA || os.homedir(), '.minecraft', 'saves');
  if (!fs.existsSync(savesDir)) return [];
  const entries = fs.readdirSync(savesDir, { withFileTypes: true });
  return entries
    .filter(e => e.isDirectory())
    .map(e => {
      const full = path.join(savesDir, e.name);
      const stat = fs.statSync(full);
      return { name: e.name, path: full, modified: stat.mtimeMs };
    })
    .sort((a, b) => b.modified - a.modified);
});

ipcMain.handle('world:import-save', async (_e, serverId, sourcePath) => {
  const safeId = sanitizeId(serverId);
  assertServerInactive(activeSessions, safeId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  return safeImportWorld(serverDir, sourcePath);
});

ipcMain.handle('world:export-save', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const exportsDir = path.join(DATA_DIR, 'exports');
  const res = exportWorldArchive(serverDir, exportsDir, safeId);
  if (res.success && res.filePath) {
    shell.showItemInFolder(res.filePath);
  }
  return res;
});

// =========================================================================
// DIRECT ORACLE CLOUD (OCI) INSTANCE LAUNCH VIA REST API
// =========================================================================
ipcMain.handle('oci:launch-instance', async (_e, cfg) => {
  if (!cfg?.tenancyOcid || !cfg?.userOcid || !cfg?.compartmentOcid || !cfg?.fingerprint || !cfg?.privateKeyPem || !cfg?.region) {
    return { success: false, message: 'Missing required OCI credentials (Tenancy, User, Compartment, Fingerprint, Region, or Private Key PEM).' };
  }
  if (!cfg?.subnetId || !cfg?.imageId) {
    return { success: false, message: 'Subnet OCID and Image OCID are required to launch an OCI Compute instance.' };
  }

  try {
    const host = `iaas.${cfg.region}.oraclecloud.com`;
    const apiPath = '/20160918/instances';
    const bodyObj = {
      compartmentId: cfg.compartmentOcid,
      availabilityDomain: 'AD-1',
      displayName: cfg.displayName || 'obsiforge-mc-node',
      shape: cfg.shape || 'VM.Standard.A1.Flex',
      shapeConfig: { ocpus: cfg.ocpus || 4, memoryInGBs: cfg.memoryInGBs || 24 },
      sourceDetails: { sourceType: 'image', imageId: cfg.imageId },
      createVnicDetails: { subnetId: cfg.subnetId, assignPublicIp: true }
    };
    const bodyStr = JSON.stringify(bodyObj);
    const dateHeader = new Date().toUTCString();
    const contentSha256 = crypto.createHash('sha256').update(bodyStr).digest('base64');
    const contentLength = Buffer.byteLength(bodyStr).toString();

    const signingString = [
      `date: ${dateHeader}`,
      `(request-target): post ${apiPath}`,
      `host: ${host}`,
      `content-length: ${contentLength}`,
      `content-type: application/json`,
      `x-content-sha256: ${contentSha256}`
    ].join('\n');

    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingString);
    const signature = signer.sign(cfg.privateKeyPem, 'base64');
    const keyId = `${cfg.tenancyOcid}/${cfg.userOcid}/${cfg.fingerprint}`;
    const authHeader = `Signature version="1",keyId="${keyId}",algorithm="rsa-sha256",headers="date (request-target) host content-length content-type x-content-sha256",signature="${signature}"`;

    const res = await axios.post(`https://${host}${apiPath}`, bodyStr, {
      headers: {
        'date': dateHeader,
        'host': host,
        'content-type': 'application/json',
        'content-length': contentLength,
        'x-content-sha256': contentSha256,
        'authorization': authHeader
      },
      timeout: 20000
    });
    return { success: true, instanceId: res.data?.id, message: `OCI Instance launched: ${res.data?.id}` };
  } catch (err) {
    return { success: false, message: `OCI API error: ${err.response?.data?.message || err.message}` };
  }
});

// =========================================================================
// UPNP AUTOMATIC PORT FORWARDING (SSDP + IGD SOAP)
// =========================================================================
ipcMain.handle('network:upnp-forward', async (_e, port = 25565) => {
  const targetPort = Number(port) || 25565;
  const localIp = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!localIp) return { success: false, message: 'Could not determine local LAN IPv4 address.' };

  return await new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const msg = Buffer.from([
      'M-SEARCH * HTTP/1.1',
      'HOST: 239.255.255.250:1900',
      'MAN: "ssdp:discover"',
      'MX: 2',
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1',
      '', ''
    ].join('\r\n'));

    let resolved = false;
    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try { socket.close(); } catch {}
        resolve({ success: false, message: 'No UPnP Internet Gateway Device (router) responded on LAN.' });
      }
    }, 3500);

    socket.on('message', async (buf) => {
      if (resolved) return;
      const text = buf.toString();
      const locMatch = text.match(/LOCATION:\s*(.+)\r\n/i);
      if (!locMatch) return;
      resolved = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}

      try {
        const descUrl = locMatch[1].trim();
        const descRes = await axios.get(descUrl, { timeout: 3000 });
        const ctrlMatch = String(descRes.data).match(/<serviceType>urn:schemas-upnp-org:service:WANIPConnection:1<\/serviceType>[\s\S]*?<controlURL>([^<]+)<\/controlURL>/i);
        if (!ctrlMatch) {
          resolve({ success: false, message: 'Router found, but WANIPConnection controlURL not exposed.' });
          return;
        }
        const base = new URL(descUrl);
        const controlUrl = new URL(ctrlMatch[1].trim(), base.origin).toString();
        for (const proto of ['TCP', 'UDP']) {
          const soap = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:AddPortMapping xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1"><NewRemoteHost></NewRemoteHost><NewExternalPort>${targetPort}</NewExternalPort><NewProtocol>${proto}</NewProtocol><NewInternalPort>${targetPort}</NewInternalPort><NewInternalClient>${localIp}</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>ObsiForge</NewPortMappingDescription><NewLeaseDuration>0</NewLeaseDuration></u:AddPortMapping></s:Body></s:Envelope>`;
          await axios.post(controlUrl, soap, {
            headers: { 'Content-Type': 'text/xml; charset="utf-8"', 'SOAPAction': '"urn:schemas-upnp-org:service:WANIPConnection:1#AddPortMapping"' },
            timeout: 3000
          });
        }
        resolve({ success: true, message: `UPnP forwarded TCP/UDP port ${targetPort} to ${localIp}.` });
      } catch (err) {
        resolve({ success: false, message: `UPnP mapping failed: ${err.message}` });
      }
    });

    socket.send(msg, 0, msg.length, 1900, '239.255.255.250');
  });
});

// =========================================================================
// DISCORD RICH PRESENCE (LOCAL IPC NAMED PIPE)
// =========================================================================
ipcMain.handle('discord:update-rpc', async (_e, payload) => {
  const ipcPath = os.platform() === 'win32'
    ? '\\\\?\\pipe\discord-ipc-0'
    : path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'discord-ipc-0');
  return await new Promise((resolve) => {
    const client = net.connect(ipcPath, () => {
      const sendFrame = (op, data) => {
        const json = Buffer.from(JSON.stringify(data), 'utf8');
        const header = Buffer.alloc(8);
        header.writeInt32LE(op, 0);
        header.writeInt32LE(json.length, 4);
        client.write(Buffer.concat([header, json]));
      };
      sendFrame(0, { v: 1, client_id: '1300000000000000000' });
      if (payload?.active) {
        sendFrame(1, {
          cmd: 'SET_ACTIVITY',
          args: {
            pid: process.pid,
            activity: {
              details: payload.details || 'ObsiForge v2.2.0b',
              state: payload.state || 'Managing Minecraft Server'
            }
          },
          nonce: String(Date.now())
        });
      }
      setTimeout(() => { try { client.end(); } catch {} resolve({ success: true }); }, 200);
    });
    client.on('error', () => resolve({ success: false, message: 'Discord desktop client not running.' }));
  });
});

// =========================================================================
// GOOGLE DRIVE WORLD BACKUP
// =========================================================================
ipcMain.handle('backup:to-google-drive', async (_e, serverId, drivePath, webhookUrl) => {
  try {
    const fileName = createBackupArchiveSync(serverId, 'gdrive');
    const safeId = sanitizeId(serverId);
    const srcZip = resolveSafePath(SERVERS_DIR, safeId, 'backups', fileName);

    const trimmedPath = String(drivePath || '').trim();
    const trimmedHook = String(webhookUrl || '').trim();

    if (trimmedPath) {
      fs.mkdirSync(trimmedPath, { recursive: true });
      const destZip = path.join(trimmedPath, fileName);
      fs.copyFileSync(srcZip, destZip);
      return { success: true, fileName, message: `Backed up ${fileName} to Google Drive folder (${destZip}).` };
    }

    if (trimmedHook && /^https?:\/\//i.test(trimmedHook)) {
      const zipBase64 = fs.readFileSync(srcZip).toString('base64');
      await axios.post(trimmedHook, {
        fileName,
        serverId: safeId,
        mimeType: 'application/zip',
        dataBase64: zipBase64
      }, { timeout: 60000 });
      return { success: true, fileName, message: `Uploaded ${fileName} to Google Drive webhook.` };
    }

    return {
      success: false,
      message: 'Configure your Google Drive sync folder path or Apps Script webhook in App Settings or below.'
    };
  } catch (err) {
    return { success: false, message: `Google Drive backup failed: ${err.message}` };
  }
});

// =========================================================================
// OS-BACKED CREDENTIAL STORAGE (Electron safeStorage)
// =========================================================================
function assertTrustedCredentialSender(event) {
  const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;
  const prodIndexPath = path.join(__dirname, '../dist/index.html');
  validateIpcSender(event, mainWindow, { isDev, prodIndexPath });
}

ipcMain.handle('credentials:is-available', async (event) => {
  assertTrustedCredentialSender(event);
  return isSecureOsStorageAvailable(safeStorage).available;
});

ipcMain.handle('credentials:save-oci', async (event, config) => {
  try {
    assertTrustedCredentialSender(event);
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return { success: false, error: 'Invalid OCI credential payload.' };
    }
    const availability = isSecureOsStorageAvailable(safeStorage);
    if (!availability.available) {
      return { success: false, error: availability.reason };
    }
    const serialized = JSON.stringify(config);
    const encryptedBuf = safeStorage.encryptString(serialized);
    const tmpFile = `${OCI_CREDENTIALS_FILE}.tmp`;
    fs.writeFileSync(tmpFile, encryptedBuf.toString('base64'), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, OCI_CREDENTIALS_FILE);
    return { success: true };
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to save encrypted OCI credentials.' };
  }
});

ipcMain.handle('credentials:load-oci', async (event) => {
  try {
    assertTrustedCredentialSender(event);
    if (!fs.existsSync(OCI_CREDENTIALS_FILE)) {
      return { success: true, config: null };
    }
    const availability = isSecureOsStorageAvailable(safeStorage);
    if (!availability.available) {
      return { success: false, error: availability.reason };
    }
    const encoded = fs.readFileSync(OCI_CREDENTIALS_FILE, 'utf8').trim();
    if (!encoded) {
      return { success: true, config: null };
    }
    const decryptedJson = safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    const parsed = JSON.parse(decryptedJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { success: false, error: 'Decrypted OCI credential payload is invalid.' };
    }
    return { success: true, config: parsed };
  } catch (err) {
    return { success: false, error: err?.message || 'Failed to decrypt OCI credentials.' };
  }
});
