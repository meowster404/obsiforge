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

let mainWindow = null;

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
const autoBackupTimers = new Map();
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
      sandbox: false
    }
  });

  const isDev = process.env.NODE_ENV !== 'production' && !app.isPackaged;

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
    mainWindow.webContents.openDevTools();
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

app.on('window-all-closed', () => {
  // Cloud Daemon Mode: Do NOT kill running servers when the desktop application window closes.
  // The Minecraft server continues running 24/7 in the cloud / background daemon.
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
  if (activeSessions.size > 0) return { success: false, message: 'Stop all running servers before migrating storage. This prevents world corruption.' };
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose ObsiForge server storage folder', properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled || !result.filePaths?.[0]) return { success: false, cancelled: true };
  const destination = path.resolve(result.filePaths[0]);
  if (destination === DATA_DIR || destination.startsWith(DATA_DIR + path.sep)) return { success: false, message: 'Choose a folder outside the current ObsiForge data directory.' };
  const nextDataDir = path.join(destination, 'ObsiForgeData');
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

ipcMain.handle('system:get-tailscale-status', async () => {
  const platform = process.platform;
  const candidates = platform === 'darwin'
    ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', path.join(os.homedir(), 'Applications', 'Tailscale.app', 'Contents', 'MacOS', 'Tailscale')]
    : platform === 'win32'
      ? ['tailscale.exe', 'tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
      : ['tailscale', '/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale'];
  let executable = null;
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['version'], { encoding: 'utf8', timeout: 4000, windowsHide: true, shell: platform === 'win32' });
    if (!probe.error && probe.status === 0) { executable = candidate; break; }
  }
  const installCommand = platform === 'win32' ? 'winget install --id Tailscale.Tailscale -e'
    : platform === 'darwin' ? 'brew install --cask tailscale'
    : 'curl -fsSL https://tailscale.com/install.sh | sh';
  if (!executable) return { installed: false, connected: false, ip: null, platform, installCommand, message: 'Tailscale is not installed or its CLI is unavailable.' };
  const status = spawnSync(executable, ['status', '--json'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
  let payload = {};
  try { payload = JSON.parse(status.stdout || '{}'); } catch {}
  const ip = Array.isArray(payload.Self?.TailscaleIPs) ? payload.Self.TailscaleIPs.find(v => String(v).includes('.')) : null;
  const connected = status.status === 0 && payload.BackendState === 'Running';
  return { installed: true, connected, ip: ip || null, platform, installCommand, message: connected ? 'Tailscale is installed and connected.' : 'Tailscale is installed but not connected. Sign in or bring this device online.' };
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
    if (savedCredentials.awsAccessKeyId) env.AWS_ACCESS_KEY_ID = savedCredentials.awsAccessKeyId;
    if (savedCredentials.awsSecretAccessKey) env.AWS_SECRET_ACCESS_KEY = savedCredentials.awsSecretAccessKey;
    if (savedCredentials.region) env.AWS_DEFAULT_REGION = savedCredentials.region;
  }
  if (provider === 'gcp') {
    if (!savedCredentials.gcpProjectId) return { success: false, message: 'Enter and save your GCP Project ID before continuing.' };
    env.CLOUDSDK_CORE_PROJECT = savedCredentials.gcpProjectId;
  }
  if (provider === 'azure' && !savedCredentials.azureResourceGroup) {
    return { success: false, message: 'Enter and save an Azure Resource Group before continuing.' };
  }
  const result = spawnSync(check.command, check.args, {
    encoding: 'utf8', timeout: 12000, windowsHide: true,
    shell: process.platform === 'win32', env
  });
  if (result.error) {
    return { success: false, message: `${check.label} is not installed or could not be started. Install it and sign in before creating a cloud server.` };
  }
  const account = String(result.stdout || '').trim();
  if (result.status !== 0 || !account) {
    return { success: false, message: `No active ${provider.toUpperCase()} account found. Sign in with the provider CLI and retry.` };
  }
  return { success: true, account, message: `Authenticated with ${provider.toUpperCase()} account ${account}.` };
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
    const tempDir = app.getPath('temp');
    const installerFileName = `ObsiForge-Setup-${Date.now()}.exe`;
    const targetPath = path.join(tempDir, installerFileName);

    const writer = fs.createWriteStream(targetPath);
    const response = await axios({
      url: downloadUrl,
      method: 'GET',
      responseType: 'stream',
      headers: {
        'User-Agent': 'ObsiForge-Updater'
      }
    });

    const totalLength = parseInt(response.headers['content-length'] || '0', 10);
    let downloadedLength = 0;

    response.data.on('data', (chunk) => {
      downloadedLength += chunk.length;
      if (mainWindow && !mainWindow.isDestroyed()) {
        const percent = totalLength > 0 ? Math.round((downloadedLength / totalLength) * 100) : 0;
        mainWindow.webContents.send('update:download-progress', {
          percent,
          transferredMb: (downloadedLength / (1024 * 1024)).toFixed(1),
          totalMb: totalLength > 0 ? (totalLength / (1024 * 1024)).toFixed(1) : 'Unknown',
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
    if (!tunnelAddress) {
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
  const assignedTunnel = serverData.tunnelAddress || generateObsiForgeAddress(serverData.name);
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

  // Automatically apply anti-cheat & anti-xray defenses
  applyAntiCheatAndHardening(serverDir, newServer.engine);

  // Wait for the server software to finish downloading before exposing the server in the UI.
  // Previously this ran in the background, so users could start a server before server.jar existed.
  if (serverData.downloadEngine) {
    try {
      const installedEngine = await downloadEngineJar(serverDir, jarName, newServer.engine, newServer.mcVersion, newServer.javaPath, newServer.minRam, newServer.maxRam);
      newServer.launchMode = installedEngine.launchMode;
      newServer.launchFile = installedEngine.launchFile;
    } catch (err) {
      try { fs.rmSync(serverDir, { recursive: true, force: true }); } catch {}
      throw new Error(`Could not install ${newServer.engine} server software: ${err.message}`);
    }
  }

  cfg.servers.push(newServer);
  saveServersConfig(cfg);
  return { ...newServer, status: 'stopped', serverDir };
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

async function downloadEngineJar(serverDir, jarName, engine, mcVersion, javaPath = 'java', minRam = 2, maxRam = 4) {
  const targetPath = path.join(serverDir, jarName);
  try {
    mainWindow?.webContents.send('download:progress', { status: 'resolving', engine, mcVersion, percent: 5 });

    const mojangManifestUrl = process.env.VITE_MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
    const paperApiUrl = process.env.VITE_PAPER_API_URL || 'https://api.papermc.io/v2/projects/paper';
    const purpurApiUrl = process.env.VITE_PURPUR_API_URL || 'https://api.purpurmc.org/v2/purpur';
    const fabricMetaUrl = process.env.VITE_FABRIC_META_URL || 'https://meta.fabricmc.net/v2/versions';

    let resolvedVersion = mcVersion;
    if (!resolvedVersion || resolvedVersion.toLowerCase().includes('latest')) {
      try {
        const manifestRes = await axios.get(mojangManifestUrl);
        resolvedVersion = manifestRes.data?.latest?.release || '26.3';
      } catch (err) {
        throw new Error(`Could not resolve the latest Minecraft release: ${err.message}`);
      }
    }

    let downloadUrl = null;

    if (engine === 'paper') {
      let paperVersion = resolvedVersion;
      try {
        const projRes = await axios.get(paperApiUrl);
        if (!projRes.data.versions.includes(paperVersion)) {
          paperVersion = projRes.data.versions[projRes.data.versions.length - 1];
        }
      } catch {}
      const buildsRes = await axios.get(`${paperApiUrl}/versions/${paperVersion}`);
      const latestBuild = buildsRes.data.builds[buildsRes.data.builds.length - 1];
      downloadUrl = `${paperApiUrl}/versions/${paperVersion}/builds/${latestBuild}/downloads/paper-${paperVersion}-${latestBuild}.jar`;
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
        const promotions = await axios.get('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
        const promo = promotions.data?.promos || {};
        const forgeVersion = promo[`${resolvedVersion}-recommended`] || promo[`${resolvedVersion}-latest`];
        if (!forgeVersion) throw new Error(`Forge has no published installer for Minecraft ${resolvedVersion}.`);
        installerUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${resolvedVersion}-${forgeVersion}/forge-${resolvedVersion}-${forgeVersion}-installer.jar`;
      } else {
        const mcMatch = resolvedVersion.match(/^(\d+)\.(\d+)/);
        if (!mcMatch) throw new Error(`Invalid Minecraft version for NeoForge: ${resolvedVersion}`);
        const family = `${mcMatch[1]}.${mcMatch[2]}`;
        const versionsRes = await axios.get('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge');
        const versionsList = Array.isArray(versionsRes.data) ? versionsRes.data : (versionsRes.data?.versions || []);
        const candidates = versionsList.filter(v => String(v).startsWith(family + '.')).sort((a, b) => {
          const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
          for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
          return 0;
        });
        const neoVersion = candidates[candidates.length - 1];
        if (!neoVersion) throw new Error(`NeoForge has no published installer for Minecraft ${resolvedVersion}.`);
        installerUrl = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoVersion}/neoforge-${neoVersion}-installer.jar`;
      }
      const installerPath = path.join(serverDir, `${engine}-installer.jar`);
      const installerRes = await axios.get(installerUrl, { responseType: 'arraybuffer', timeout: 120000 });
      fs.writeFileSync(installerPath, Buffer.from(installerRes.data));
      const install = spawnSync(javaPath || 'java', ['-jar', installerPath, '--installServer'], {
        cwd: serverDir, encoding: 'utf8', timeout: 180000, windowsHide: true
      });
      if (install.error) throw new Error(`Could not run the ${engine} installer: ${install.error.message}. Install a compatible Java runtime and retry.`);
      if (install.status !== 0) throw new Error(`${engine} installer failed: ${(install.stderr || install.stdout || 'Unknown installer error').slice(-1200)}`);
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
      const bdsRes = await axios.get(downloadUrl, { responseType: 'arraybuffer', headers: { 'User-Agent': 'ObsiForge/2.0.0b' } });
      fs.writeFileSync(bdsZipPath, Buffer.from(bdsRes.data));
      const zip = new AdmZip(bdsZipPath);
      zip.extractAllTo(serverDir, true);
      try { fs.unlinkSync(bdsZipPath); } catch {}
      mainWindow?.webContents.send('download:progress', { status: 'completed', engine, mcVersion: bdsVer, jarName: 'bedrock_server.exe', percent: 100 });
      return { launchMode: 'native', launchFile: 'bedrock_server.exe' };
    }

    if (!downloadUrl) {
      // Fallback to Paper latest 1.21.1
      downloadUrl = 'https://api.papermc.io/v2/projects/paper/versions/1.21.1/builds/118/downloads/paper-1.21.1-118.jar';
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

    const response = await axios({
      method: 'GET',
      url: downloadUrl,
      responseType: 'stream'
    });

    const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
    let downloadedBytes = 0;
    let lastPercent = 10;

    const writer = fs.createWriteStream(targetPath);
    response.data.on('data', (chunk) => {
      downloadedBytes += chunk.length;
      if (totalBytes > 0) {
        const percent = Math.min(99, Math.max(10, Math.round((downloadedBytes / totalBytes) * 100)));
        if (percent !== lastPercent) {
          lastPercent = percent;
          mainWindow?.webContents.send('download:progress', {
            status: 'downloading',
            engine,
            mcVersion: resolvedVersion,
            jarName,
            downloadedBytes,
            totalBytes,
            percent
          });
        }
      } else {
        mainWindow?.webContents.send('download:progress', {
          status: 'downloading',
          engine,
          mcVersion: resolvedVersion,
          jarName,
          downloadedBytes,
          totalBytes: 0,
          percent: -1
        });
      }
    });

    await new Promise((resolve, reject) => {
      response.data.on('error', reject);
      writer.on('finish', resolve);
      writer.on('error', reject);
      response.data.pipe(writer);
    });

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
      throw new Error('The downloaded server file is missing or empty.');
    }
    mainWindow?.webContents.send('download:progress', {
      status: 'completed', engine, mcVersion: resolvedVersion, jarName,
      downloadedBytes, totalBytes: downloadedBytes, percent: 100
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
  const cfg = loadServersConfig();
  const idx = cfg.servers.findIndex(s => s.id === safeId);
  if (idx !== -1) {
    cfg.servers[idx] = { ...cfg.servers[idx], ...data };
    saveServersConfig(cfg);
    scheduleAutoBackup(cfg.servers[idx]);
    return cfg.servers[idx];
  }
  return null;
});

ipcMain.handle('servers:delete', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const session = activeSessions.get(safeId);
  const backupTimer = autoBackupTimers.get(safeId);
  if (backupTimer) { clearInterval(backupTimer); autoBackupTimers.delete(safeId); }
  if (session?.process) {
    session.status = 'stopping';
    try { session.process.stdin?.write('stop\n'); } catch {}
    await new Promise(resolve => {
      const child = session.process;
      if (!child || child.exitCode !== null) return resolve();
      const timeout = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 12000);
      child.once('close', () => { clearTimeout(timeout); resolve(); });
    });
    activeSessions.delete(safeId);
  }
  try {
    if (fs.existsSync(serverDir)) {
      fs.rmSync(serverDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
      if (fs.existsSync(serverDir)) throw new Error('Server folder still exists after deletion attempt.');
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
  const payload = { serverId, line, timestamp: Date.now() };
  mainWindow?.webContents.send('server:log', payload);
}

function notifyStatus(serverId, status) {
  mainWindow?.webContents.send('server:status-changed', { serverId, status });
}

async function startServerProcess(serverId) {
  const safeId = sanitizeId(serverId);
  const cfg = loadServersConfig();
  const server = cfg.servers.find(s => s.id === safeId);
  if (!server) throw new Error('Server not found');

  if (activeSessions.has(safeId) && activeSessions.get(safeId).status === 'running') {
    return { success: false, message: 'Server is already running' };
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
    return { success: false, message: `Server launch file "${launchFile}" is missing. Reinstall the server software from its configuration or restore the file.` };
  }

  // Ensure EULA is accepted
  if (!isBedrock) {
    fs.writeFileSync(path.join(serverDir, 'eula.txt'), 'eula=true\n');
  }

  if (launchMode === 'script') {
    const argsPath = path.join(serverDir, 'user_jvm_args.txt');
    const existingArgs = fs.existsSync(argsPath) ? fs.readFileSync(argsPath, 'utf8') : '';
    const preservedArgs = existingArgs.split(/\r?\n/).filter(line => line.trim() && !/^-Xm[sx]/.test(line.trim()));
    preservedArgs.push(`-Xms${server.minRam || 2}G`, `-Xmx${server.maxRam || 4}G`);
    fs.writeFileSync(argsPath, preservedArgs.join('\n') + '\n', 'utf8');
  }
  const jvmArgs = isBedrock || launchMode === 'script' ? [] : buildJvmArgs(server);
  let javaExec = isBedrock ? launchPath : (server.javaPath || 'java');

  // Java is selected per server during creation. Do not silently substitute a
  // different globally detected runtime for an older server's configured version.
  if (!isBedrock && server.javaPath && server.javaPath !== 'java' && !fs.existsSync(server.javaPath)) {
    return { success: false, message: `The configured Java runtime for this server is missing: ${server.javaPath}. Reinstall or select the correct Java version in server settings.` };
  }

  const session = {
    status: 'starting',
    process: null,
    logs: [],
    statsTimer: null,
    watchdogRetries: (activeSessions.get(safeId)?.watchdogRetries) || 0
  };
  activeSessions.set(safeId, session);
  notifyStatus(safeId, 'starting');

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
      env: launchMode === 'script' && !isBedrock
        ? { ...process.env, PATH: `${path.dirname(javaExec)}${path.delimiter}${process.env.PATH || ''}` }
        : process.env
    });

    session.process = child;

    // Push initial status log
    const startMsg = `[SYSTEM] Spawning Minecraft Server Process [PID: ${child.pid}] with ${jvmArgs.slice(0, 2).join(' ')}...`;
    sendLog(safeId, startMsg);

    child.stdout.on('data', (data) => {
      const text = data.toString('utf-8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      lines.forEach(line => {
        sendLog(safeId, line);
        if ((line.includes('Done (') && line.includes(')! For help, type "help"')) || line.includes('Server started.')) {
          session.status = 'running';
          notifyStatus(safeId, 'running');
        }
      });
    });

    child.stderr.on('data', (data) => {
      const text = data.toString('utf-8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      lines.forEach(line => {
        sendLog(safeId, `[STDERR] ${line}`);
      });
    });

    session.spawnFailed = false;

    child.on('close', (code) => {
      sendLog(safeId, `[SYSTEM] Server process exited with code ${code}.`);
      if (session.statsTimer) clearInterval(session.statsTimer);
      session.status = 'stopped';
      session.process = null;
      notifyStatus(safeId, 'stopped');

      // Watchdog Auto-Restart check (only if process spawned successfully and crashed unexpectedly)
      if (!session.spawnFailed && code !== 0 && server.autoRestart && session.watchdogRetries < 3) {
        session.watchdogRetries++;
        sendLog(safeId, `[WATCHDOG] Abnormal crash detected! Automatic restart scheduled in 5 seconds (Attempt ${session.watchdogRetries}/3)...`);
        setTimeout(() => {
          startServerProcess(safeId).catch(err => {
            sendLog(safeId, `[WATCHDOG ERROR] Auto-restart failed: ${err.message}`);
          });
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

    // Start resource monitoring timer
    session.statsTimer = setInterval(async () => {
      if (child.pid && session.status === 'running') {
        try {
          const stats = await pidusage(child.pid);
          mainWindow?.webContents.send('server:resource-stats', {
            serverId: safeId,
            cpu: Math.min(100, Math.round(stats.cpu)),
            memoryMb: Math.round(stats.memory / (1024 * 1024)),
            uptime: Math.round(stats.elapsed / 1000)
          });
        } catch {
          // Process might have terminated
        }
      }
    }, 1500);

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

  session.status = 'stopping';
  notifyStatus(safeId, 'stopping');
  sendLog(safeId, '[SYSTEM] Sending /stop command to Minecraft server...');

  try {
    session.process.stdin.write('stop\n');
  } catch {}

  // Force kill fallback if not closed within 12 seconds
  setTimeout(() => {
    if (session.process && session.status === 'stopping') {
      sendLog(safeId, '[WATCHDOG] Graceful shutdown timeout reached. Terminating process...');
      try {
        session.process.kill('SIGKILL');
      } catch {}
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
  await stopServerProcess(serverId);
  setTimeout(async () => {
    await startServerProcess(serverId);
  }, 4000);
  return { success: true };
});

ipcMain.handle('server:kill', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (session && session.process) {
    try {
      session.process.kill('SIGKILL');
      session.status = 'stopped';
      notifyStatus(safeId, 'stopped');
      sendLog(safeId, '[SYSTEM] Process terminated with SIGKILL.');
    } catch {}
  }
  return { success: true };
});

ipcMain.handle('server:send-command', async (_e, serverId, command) => {
  const safeId = sanitizeId(serverId);
  const session = activeSessions.get(safeId);
  if (!session || !session.process || session.status !== 'running') {
    return { success: false, message: 'Server is not running' };
  }
  const cleanCmd = sanitizeStdinCommand(command.startsWith('/') ? command.slice(1) : command);
  if (!cleanCmd) return { success: false, message: 'Command is empty' };
  session.process.stdin.write(cleanCmd + '\n');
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

  const worldCandidates = [levelName, `${levelName}_nether`, `${levelName}_the_end`, 'world', 'world_nether', 'world_the_end'];
  const dimensions = [];
  let totalSizeBytes = 0;

  for (const candidate of Array.from(new Set(worldCandidates))) {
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
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const propFile = resolveSafePath(serverDir, 'server.properties');
  let levelName = 'world';

  // If newSeed is empty or not provided, generate a random high-entropy seed
  const seedToUse = (newSeed && String(newSeed).trim() !== '') 
    ? sanitizeStdinCommand(String(newSeed)) 
    : generateRandomSeed();

  if (fs.existsSync(propFile)) {
    let raw = fs.readFileSync(propFile, 'utf-8');
    const nameMatch = raw.match(/^level-name\s*=\s*(.+)$/m);
    if (nameMatch) levelName = nameMatch[1].trim();

    if (raw.includes('level-seed=')) {
      raw = raw.replace(/^level-seed=.*$/m, `level-seed=${seedToUse}`);
    } else {
      raw += `\nlevel-seed=${seedToUse}\n`;
    }
    fs.writeFileSync(propFile, raw, 'utf-8');
  }

  const worldCandidates = [levelName, `${levelName}_nether`, `${levelName}_the_end`, 'world', 'world_nether', 'world_the_end'];
  for (const candidate of Array.from(new Set(worldCandidates))) {
    const safeCandidate = path.basename(candidate);
    const wPath = resolveSafePath(serverDir, safeCandidate);
    if (fs.existsSync(wPath)) {
      try {
        fs.rmSync(wPath, { recursive: true, force: true });
      } catch {}
    }
  }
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
  const writer = fs.createWriteStream(targetPath);
  response.data.on('data', chunk => {
    downloadedBytes += chunk.length;
    mainWindow?.webContents.send('download:progress', {
      status: 'downloading', engine: 'Addon', mcVersion: server.mcVersion,
      jarName: safeFileName, downloadedBytes, totalBytes,
      percent: totalBytes ? Math.min(99, Math.round(downloadedBytes / totalBytes * 100)) : 0
    });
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
  const backupDir = resolveSafePath(serverDir, 'backups');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = (name || 'snapshot').replace(/[^a-zA-Z0-9_-]/g, '_');
  const zipPath = resolveSafePath(backupDir, `backup_${safeName}_${timestamp}.zip`);

  const zip = new AdmZip();

  // Add world folder(s)
  const worldFolders = ['world', 'world_nether', 'world_the_end'];
  worldFolders.forEach(wf => {
    const full = resolveSafePath(serverDir, wf);
    if (fs.existsSync(full)) {
      zip.addLocalFolder(full, wf);
    }
  });

  // Add configuration files
  ['server.properties', 'ops.json', 'whitelist.json'].forEach(f => {
    const full = resolveSafePath(serverDir, f);
    if (fs.existsSync(full)) {
      zip.addLocalFile(full);
    }
  });

  zip.writeZip(zipPath);
  return { success: true, fileName: path.basename(zipPath) };
});

ipcMain.handle('server:restore-backup', async (_e, serverId, fileName) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const safeFileName = path.basename(fileName);
  const zipPath = resolveSafePath(serverDir, 'backups', safeFileName);

  if (!fs.existsSync(zipPath)) throw new Error('Backup file does not exist');

  const zip = new AdmZip(zipPath);
  // Zip Slip vulnerability protection: verify every entry resolves within serverDir
  const zipEntries = zip.getEntries();
  for (const entry of zipEntries) {
    resolveSafePath(serverDir, entry.entryName);
  }

  zip.extractAllTo(serverDir, true);
  return { success: true };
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
  const aternosHost = String(config?.aternosHost || '').trim();
  const aternosPort = Number(config?.aternosPort) || 25565;
  const aternosUrl = String(config?.aternosUrl || 'https://aternos.org/server/').trim();
  const wakeWebhookUrl = String(config?.wakeWebhookUrl || '').trim();

  if (!aternosHost) {
    return { success: false, message: 'Aternos server host is required (e.g. myworld.aternos.me).' };
  }

  if (aternosWakeServer) {
    try { aternosWakeServer.close(); } catch {}
    aternosWakeServer = null;
  }

  aternosWakeConfig = { listenPort, aternosHost, aternosPort, aternosUrl, wakeWebhookUrl };

  return await new Promise((resolve) => {
    const server = net.createServer((clientSocket) => {
      const remoteAddr = clientSocket.remoteAddress || 'player';
      let settled = false;

      const upstream = net.createConnection({ host: aternosHost, port: aternosPort, timeout: 2200 }, () => {
        if (settled) return;
        settled = true;
        sendAternosWakeLog(`Player (${remoteAddr}) connected -> Aternos instance ${aternosHost}:${aternosPort} is ONLINE, forwarding.`);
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
          sendAternosWakeLog(`Join attempt from ${remoteAddr} while Aternos is offline -> triggering auto-wake!`);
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
          } else if (/^https?:\/\//i.test(aternosUrl)) {
            shell.openExternal(aternosUrl).catch(() => {});
            sendAternosWakeLog(`Opened Aternos control panel (${aternosUrl}) to boot instance.`);
          }
        } else {
          sendAternosWakeLog(`Join attempt from ${remoteAddr} -> Aternos wake already triggered recently, waiting for boot...`);
        }

        try {
          clientSocket.write(buildMcDisconnectPacket('ObsiForge // Waking Aternos world... Please rejoin in ~30 seconds!'));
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
  const backupDir = resolveSafePath(serverDir, 'backups');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = (name || 'auto').replace(/[^a-zA-Z0-9_-]/g, '_');
  const zipPath = resolveSafePath(backupDir, `backup_${safeName}_${timestamp}.zip`);

  const zip = new AdmZip();
  ['world', 'world_nether', 'world_the_end'].forEach(wf => {
    const full = resolveSafePath(serverDir, wf);
    if (fs.existsSync(full)) zip.addLocalFolder(full, wf);
  });
  ['server.properties', 'ops.json', 'whitelist.json'].forEach(f => {
    const full = resolveSafePath(serverDir, f);
    if (fs.existsSync(full)) zip.addLocalFile(full);
  });
  zip.writeZip(zipPath);
  return path.basename(zipPath);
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
ipcMain.handle('java:install-portable', async (_e, majorVersion = 21) => {
  const ver = [8, 11, 16, 17, 21].includes(Number(majorVersion)) ? Number(majorVersion) : 21;
  const runtimesDir = path.join(DATA_DIR, 'runtimes', `java-${ver}`);
  fs.mkdirSync(runtimesDir, { recursive: true });

  const arch = os.arch() === 'arm64' ? 'aarch64' : 'x64';
  const platform = os.platform() === 'win32' ? 'windows' : (os.platform() === 'darwin' ? 'mac' : 'linux');
  const ext = platform === 'windows' ? 'zip' : 'tar.gz';
  const apiUrl = `https://api.adoptium.net/v3/binary/latest/${ver}/ga/${platform}/${arch}/jdk/hotspot/normal/eclipse`;

  try {
    const zipPath = path.join(runtimesDir, `temurin-${ver}.${ext}`);
    const res = await axios.get(apiUrl, { responseType: 'arraybuffer', maxRedirects: 5, timeout: 120000 });
    fs.writeFileSync(zipPath, Buffer.from(res.data));

    if (ext === 'zip') {
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(runtimesDir, true);
      try { fs.unlinkSync(zipPath); } catch {}
    } else {
      spawnSync('tar', ['-xzf', zipPath, '-C', runtimesDir], { stdio: 'ignore' });
      try { fs.unlinkSync(zipPath); } catch {}
    }

    // Locate bin/java.exe or bin/java inside extracted folder
    const findJavaBin = (dir) => {
      const target = os.platform() === 'win32' ? 'java.exe' : 'java';
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase() === target && path.basename(dir).toLowerCase() === 'bin') {
          return full;
        }
        if (entry.isDirectory()) {
          const found = findJavaBin(full);
          if (found) return found;
        }
      }
      return null;
    };

    const javaPath = findJavaBin(runtimesDir);
    if (!javaPath) {
      return { success: false, message: 'Portable JDK downloaded, but java executable could not be located.' };
    }
    return { success: true, javaPath, message: `Portable Adoptium Java ${ver} installed at ${javaPath}` };
  } catch (err) {
    return { success: false, message: `Failed installing portable Java ${ver}: ${err.message}` };
  }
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
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const worldDir = resolveSafePath(serverDir, 'world');

  if (!sourcePath || !fs.existsSync(sourcePath)) {
    return { success: false, message: 'Source world path does not exist.' };
  }

  try {
    if (fs.existsSync(worldDir)) {
      fs.rmSync(worldDir, { recursive: true, force: true });
    }
    if (sourcePath.toLowerCase().endsWith('.zip')) {
      fs.mkdirSync(worldDir, { recursive: true });
      const zip = new AdmZip(sourcePath);
      zip.extractAllTo(worldDir, true);
    } else {
      fs.cpSync(sourcePath, worldDir, { recursive: true });
    }
    return { success: true, message: `Imported world into ${worldDir}` };
  } catch (err) {
    return { success: false, message: `World import failed: ${err.message}` };
  }
});

ipcMain.handle('world:export-save', async (_e, serverId) => {
  const safeId = sanitizeId(serverId);
  const serverDir = resolveSafePath(SERVERS_DIR, safeId);
  const worldDir = resolveSafePath(serverDir, 'world');
  if (!fs.existsSync(worldDir)) {
    return { success: false, message: 'World folder does not exist yet.' };
  }
  const exportsDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(exportsDir, { recursive: true });
  const outPath = path.join(exportsDir, `${safeId}_world_${Date.now()}.zip`);
  const zip = new AdmZip();
  zip.addLocalFolder(worldDir, 'world');
  zip.writeZip(outPath);
  shell.showItemInFolder(outPath);
  return { success: true, filePath: outPath };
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
              details: payload.details || 'ObsiForge v2.0.0b',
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
