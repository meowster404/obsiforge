export interface ServerConfig {
  id: string;
  name: string;
  engine: 'paper' | 'purpur' | 'fabric' | 'vanilla' | 'forge' | 'neoforge' | 'bedrock';
  mcVersion: string;
  port: number;
  minRam: number;
  maxRam: number;
  javaPath: string;
  javaMajor?: number;
  jarFile: string;
  launchMode?: 'jar' | 'script' | 'native';
  launchFile?: string;
  onlineMode: boolean;
  gamemode?: 'survival' | 'creative' | 'adventure' | 'spectator';
  hardcore?: boolean;
  hostService?: 'local' | 'oci' | 'aws' | 'gcp' | 'azure' | 'aternos' | 'tailscale'; // tailscale retained for legacy server records
  networkAccess?: 'none' | 'tailscale' | 'playit';
  hostRegion?: string;
  autoRestart: boolean;
  autoBackupInterval?: 'off' | '2h' | '6h' | '24h';
  useAikarFlags: boolean;
  created: number;
  status?: 'stopped' | 'starting' | 'running' | 'stopping';
  serverDir?: string;
  tunnelAddress?: string;
}

export interface JavaRuntime {
  path: string;
  version: string;
  majorVersion: number;
  label: string;
}

export interface SystemInfo {
  platform: string;
  arch: string;
  totalMem: number;
  freeMem: number;
  cpus: number;
  hostname: string;
  dataDir: string;
}

export interface ResourceStats {
  serverId: string;
  cpu: number;
  memoryMb: number;
  uptime: number;
}

export interface ServerLog {
  serverId: string;
  line: string;
  timestamp: number;
}

export interface AddonItem {
  name: string;
  fileName: string;
  type: 'mod' | 'plugin';
  enabled: boolean;
  sizeKb: number;
  modified: number;
}

export interface BackupItem {
  fileName: string;
  sizeMb: string;
  createdAt: number;
}

export interface PlayersData {
  ops: Array<{ uuid: string; name: string; level: number; bypassesPlayerLimit: boolean }>;
  whitelist: Array<{ uuid: string; name: string }>;
  bannedPlayers: Array<{ uuid: string; name: string; created: string; source: string; expires: string; reason: string }>;
  bannedIps: Array<{ ip: string; created: string; source: string; expires: string; reason: string }>;
}

export interface TunnelInfo {
  port: number;
  pinggyCommand: string;
  oracleIptablesCommand: string;
  oracleUfwCommand: string;
  oracleFirewalldCommand: string;
}

export interface CrashReport {
  fileName: string;
  date: number;
  summary: string;
  fullContent: string;
}

export interface WorldDimension {
  folderName: string;
  sizeMb: string;
  hasLevelDat: boolean;
  hasRegion: boolean;
}

export interface WorldInfo {
  levelName: string;
  levelSeed: string;
  levelType: string;
  totalSizeMb: string;
  dimensions: WorldDimension[];
}

export interface McServerAPI {
  getSystemInfo: () => Promise<SystemInfo>;
  checkPort: (port: number, excludeServerId?: string) => Promise<{ available: boolean; inUseByProcess: boolean; conflictServerName: string | null; reason: string; suggestedPort: number }>;
  getTailscaleStatus: () => Promise<{ installed: boolean; connected: boolean; ip: string | null; dnsName?: string | null; tailnetName?: string | null; peers?: Array<{ hostName: string; ip: string | null; online: boolean; os?: string }>; platform: string; installCommand: string; message: string }>;
  connectTailscale: (authKey?: string) => Promise<{ success: boolean; authUrl?: string | null; status?: { installed: boolean; connected: boolean; ip: string | null; dnsName?: string | null; tailnetName?: string | null; peers?: Array<{ hostName: string; ip: string | null; online: boolean; os?: string }>; platform: string; installCommand: string; message: string }; message: string }>;
  getStorageLocation: () => Promise<{ dataDir: string; defaultDataDir: string }>;
  chooseStorageLocation: () => Promise<{ success: boolean; cancelled?: boolean; dataDir?: string; migratedServers?: number; message?: string }>;
  checkCloudCredentials: (provider: 'aws' | 'gcp' | 'azure') => Promise<{ success: boolean; account?: string; message: string }>;
  selectPemFile: () => Promise<{ success: boolean; cancelled?: boolean; filePath?: string }>;
  detectJavaRuntimes: (requiredMajor?: number) => Promise<JavaRuntime[]>;
  openExternalUrl: (url: string) => Promise<boolean>;
  openFolder: (path: string) => Promise<boolean>;

  getServers: () => Promise<ServerConfig[]>;
  createServer: (config: Partial<ServerConfig> & { downloadEngine?: boolean; gamemode?: string; hardcore?: boolean; difficulty?: string; maxPlayers?: number; motd?: string; seed?: string }) => Promise<ServerConfig>;
  cancelServerCreation: () => Promise<{ success: boolean }>;
  updateServer: (serverId: string, data: Partial<ServerConfig>) => Promise<ServerConfig | null>;
  deleteServer: (serverId: string) => Promise<boolean>;
  updateServerMcVersion: (serverId: string, targetMcVersion: string) => Promise<{ success: boolean; mcVersion?: string; javaPath?: string; javaMajor?: number; message?: string }>;

  startServer: (serverId: string) => Promise<{ success: boolean; pid?: number; message?: string }>;
  stopServer: (serverId: string) => Promise<{ success: boolean; message?: string }>;
  restartServer: (serverId: string) => Promise<{ success: boolean; message?: string; pid?: number }>;
  killServer: (serverId: string) => Promise<{ success: boolean; message?: string }>;
  getServerLogs: (serverId: string) => Promise<ServerLog[]>;
  sendCommand: (serverId: string, command: string) => Promise<{ success: boolean; message?: string }>;
  getServerStatus: (serverId: string) => Promise<{ serverId: string; status: string; pid: number | null }>;

  getProperties: (serverId: string) => Promise<Record<string, string>>;
  saveProperties: (serverId: string, properties: Record<string, string>) => Promise<boolean>;
  getWorldInfo: (serverId: string) => Promise<WorldInfo>;
  resetWorld: (serverId: string, newSeed?: string) => Promise<{ success: boolean; newSeed?: string }>;
  getRawFile: (serverId: string, fileName: string) => Promise<string>;
  saveRawFile: (serverId: string, fileName: string, content: string) => Promise<boolean>;

  getPlayersData: (serverId: string) => Promise<PlayersData>;
  savePlayersData: (serverId: string, type: 'ops' | 'whitelist' | 'bannedPlayers' | 'bannedIps', data: any) => Promise<boolean>;
  executePlayerAction: (serverId: string, action: string, payload: any) => Promise<{ success: boolean }>;
  applyAntiCheatShield: (serverId: string) => Promise<{ success: boolean; message?: string }>;

  listAddons: (serverId: string) => Promise<AddonItem[]>;
  toggleAddon: (serverId: string, fileName: string, enable: boolean) => Promise<boolean>;
  deleteAddon: (serverId: string, fileName: string) => Promise<boolean>;
  installAddonFromUrl: (serverId: string, downloadUrl: string, fileName: string) => Promise<{ success: boolean; fileName: string }>;
  installModrinthModpack: (serverId: string, downloadUrl: string) => Promise<{ success: boolean; installedFiles?: number; name?: string; message?: string }>;
  installAddonFromFile: (serverId: string, sourcePath: string) => Promise<{ success: boolean; fileName: string }>;
  inspectJar: (filePath: string) => Promise<{ type: string; id: string; name: string; version?: string; requiredDeps: string[] } | null>;

  listBackups: (serverId: string) => Promise<BackupItem[]>;
  createBackup: (serverId: string, name?: string) => Promise<{ success: boolean; fileName: string }>;
  restoreBackup: (serverId: string, fileName: string) => Promise<{ success: boolean }>;
  deleteBackup: (serverId: string, fileName: string) => Promise<boolean>;
  backupToGoogleDrive: (serverId: string, drivePath: string, webhookUrl?: string) => Promise<{ success: boolean; fileName?: string; message?: string }>;

  getCrashReports: (serverId: string) => Promise<CrashReport[]>;

  getTunnelInfo: (serverId: string) => Promise<TunnelInfo>;
  startPlayitTunnel: () => Promise<{ success: boolean; message?: string }>;
  stopPlayitTunnel: () => Promise<{ success: boolean }>;

  // Aternos Wake-on-Join Proxy
  startAternosWakeProxy: (config: { listenPort: number; serverId?: string; aternosHost: string; aternosPort: number; aternosUrl?: string; wakeWebhookUrl?: string }) => Promise<{ success: boolean; message?: string }>;
  stopAternosWakeProxy: () => Promise<{ success: boolean }>;
  getAternosWakeStatus: () => Promise<{ running: boolean; listenPort?: number; aternosHost?: string; aternosPort?: number }>;
  onAternosWakeLog: (callback: (data: string) => void) => () => void;

  // Java Runtime Manager
  installPortableJava: (majorVersion: number, serverId?: string) => Promise<{ success: boolean; javaPath?: string; message?: string }>;
  installSystemJavaWinget: () => Promise<{ success: boolean; message?: string }>;

  // Crossplay (GeyserMC + Floodgate)
  installCrossplay: (serverId: string) => Promise<{ success: boolean; message?: string }>;

  // World Save Importer & Exporter
  listLocalMinecraftSaves: () => Promise<Array<{ name: string; path: string; modified: number }>>;
  importWorldSave: (serverId: string, sourcePath: string) => Promise<{ success: boolean; message?: string }>;
  exportWorldSave: (serverId: string) => Promise<{ success: boolean; filePath?: string; message?: string }>;

  // Direct OCI Launch, UPnP & Discord RPC
  launchOciInstance: (config: { tenancyOcid: string; userOcid: string; compartmentOcid: string; fingerprint: string; region: string; privateKeyPem: string; displayName?: string; shape?: string; ocpus?: number; memoryInGBs?: number; subnetId?: string; imageId?: string }) => Promise<{ success: boolean; instanceId?: string; message?: string }>;
  forwardPortUpnp: (port: number) => Promise<{ success: boolean; message?: string }>;
  updateDiscordRpc: (payload: { details: string; state: string; active: boolean }) => Promise<{ success: boolean; message?: string }>;

  // OS-Backed Credential Storage (safeStorage)
  isSecureStorageAvailable: () => Promise<boolean>;
  saveOciCredentials: (config: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>;
  loadOciCredentials: () => Promise<{ success: boolean; config?: Record<string, unknown> | null; error?: string }>;

  onServerLog: (callback: (data: ServerLog) => void) => () => void;
  onServerStatusChanged: (callback: (data: { serverId: string; status: string }) => void) => () => void;
  onResourceStats: (callback: (data: ResourceStats) => void) => () => void;
  onTunnelLog: (callback: (data: string) => void) => () => void;
  onDownloadProgress: (callback: (data: any) => void) => () => void;
  downloadAndInstallUpdate: (url: string) => Promise<{ success: boolean; error?: string }>;
  onUpdateDownloadProgress: (callback: (data: { percent: number; transferredMb: string; totalMb: string; speedMBps?: number; status?: string }) => void) => () => void;
}

declare global {
  interface Window {
    mcServerAPI: McServerAPI;
  }
}
