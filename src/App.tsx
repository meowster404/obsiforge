import React, { useState, useEffect } from 'react';
import { ServerConfig, SystemInfo, ServerLog } from './types/electron';
import { Header } from './components/Header';
import { Navigation, NavTab } from './components/Navigation';
import { AddonsView } from './components/AddonsView';
import { PlayersView } from './components/PlayersView';
import { ConfigView } from './components/ConfigView';
import { BackupsView } from './components/BackupsView';
import { CloudNetworkView } from './components/CloudNetworkView';
import { WatchdogView } from './components/WatchdogView';
import { CreateServerModal } from './components/CreateServerModal';
import { AuthModal } from './components/AuthModal';
import { AuthGate } from './components/AuthGate';
import { ServersHubView } from './components/ServersHubView';
import { CloudServerDirModal } from './components/CloudServerDirModal';
import { DownloadProgressModal, DownloadProgressState } from './components/DownloadProgressModal';
import { UpdateModal } from './components/UpdateModal';
import { OciApiKeyRequiredModal } from './components/OciApiKeyRequiredModal';
import { SetupWizardModal } from './components/SetupWizardModal';
import { ProviderCredentialsModal } from './components/ProviderCredentialsModal';
import { AppSettingsModal } from './components/AppSettingsModal';
import { CustomDialogModal } from './components/CustomDialogModal';
import { AppPreferences, loadAppPreferences, applyAppPreferences } from './utils/appPreferences';
import { ToastItem, subscribeToasts, dismissToast, notifyError, notifySuccess, notifyInfo } from './utils/toast';
import { customConfirm } from './utils/dialog';
import { gitHubUpdater, UpdateInfo } from './services/updater';
import { neonAuth, ObsiUser, OciGuiConfig } from './services/neonAuth';

export const App: React.FC = () => {
  const [servers, setServers] = useState<ServerConfig[]>([]);
  const [currentServer, setCurrentServer] = useState<ServerConfig | null>(null);
  const [isManagingServer, setIsManagingServer] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('config');
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [logs, setLogs] = useState<ServerLog[]>([]);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [createInitialService, setCreateInitialService] = useState<'local' | 'oci' | 'aws' | 'gcp' | 'azure' | 'aternos' | 'tailscale'>('local');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isCloudDirModalOpen, setIsCloudDirModalOpen] = useState(false);
  const [isOciKeyRequiredModalOpen, setIsOciKeyRequiredModalOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<ObsiUser | null>(neonAuth.getCurrentUser());
  const [ociConfig, setOciConfig] = useState<OciGuiConfig | null>(null);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isSetupWizardOpen, setIsSetupWizardOpen] = useState(false);
  const [isAppSettingsOpen, setIsAppSettingsOpen] = useState(false);
  const [credentialsProvider, setCredentialsProvider] = useState<string | null>(null);
  const [dismissedUpdateToast, setDismissedUpdateToast] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => subscribeToasts(setToasts), []);
  const [appPrefs, setAppPrefs] = useState<AppPreferences>(() => {
    const loaded = loadAppPreferences();
    applyAppPreferences(loaded);
    return loaded;
  });
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadProgressState>({
    isOpen: false,
    status: 'idle',
    engine: 'paper',
    mcVersion: '',
    percent: 0
  });

  // Initial Load
  useEffect(() => {
    if (window.mcServerAPI) {
      window.mcServerAPI.getServers().then(async (list) => {
        setServers(list);
        // Never overwrite a non-empty cloud registry with an empty local list on a fresh install
        const remote = await neonAuth.loadServersFromCloud().catch(() => null);
        if (list.length > 0 || !remote || remote.length === 0) {
          neonAuth.syncServersToCloud(list).catch(() => { });
        }
      }).catch(e => console.error('Error fetching servers:', e));
    }

    // Auto check for software updates from GitHub Releases on application boot (non-intrusive toast)
    gitHubUpdater.checkForUpdates().then(info => {
      setUpdateInfo(info);
    });

    neonAuth.loadOciConfig().then(cfg => {
      if (cfg) {
        setOciConfig(cfg);
      }
    });

    if (window.mcServerAPI) {
      window.mcServerAPI.getSystemInfo().then(setSystemInfo);

      // Event Listeners
      const unsubLog = window.mcServerAPI.onServerLog((logData) => {
        setLogs(prev => [...prev.slice(-400), logData]);
      });

      const unsubStatus = window.mcServerAPI.onServerStatusChanged(({ serverId, status }) => {
        setServers(prev => prev.map(s => s.id === serverId ? { ...s, status: status as any } : s));
        setCurrentServer(prev => {
          const updated = prev && prev.id === serverId ? { ...prev, status: status as any } : prev;
          if (updated && window.mcServerAPI?.updateDiscordRpc) {
            window.mcServerAPI.updateDiscordRpc({
              active: status === 'running',
              details: `ObsiForge v2.1.9b // ${updated.name}`,
              state: `${updated.engine.toUpperCase()} ${updated.mcVersion} (${status.toUpperCase()})`
            }).catch(() => { });
          }
          return updated;
        });
      });

      const unsubStats = window.mcServerAPI.onResourceStats(() => { });

      const unsubDownload = window.mcServerAPI.onDownloadProgress((data) => {
        setDownloadState({
          isOpen: true,
          status: data.status || 'downloading',
          engine: data.engine || 'Engine',
          mcVersion: data.mcVersion || '',
          jarName: data.jarName || 'server.jar',
          downloadedBytes: data.downloadedBytes || 0,
          totalBytes: data.totalBytes || 0,
          speedMBps: data.speedMBps,
          percent: data.percent !== undefined ? data.percent : (data.status === 'completed' ? 100 : 50),
          error: data.error
        });
      });

      return () => {
        unsubLog();
        unsubStatus();
        unsubStats();
        unsubDownload();
      };
    }
  }, [currentUser]);

  // Keyboard shortcut listener for tabs (1 to 8)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const tabMap: Record<string, NavTab> = {
        '1': 'config',
        '2': 'addons',
        '3': 'players',
        '4': 'backups',
        '5': 'cloud',
        '6': 'watchdog'
      };
      if (tabMap[e.key]) {
        setActiveTab(tabMap[e.key]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Keep console logs synced with the active server's buffered history
  useEffect(() => {
    if (!currentServer || !window.mcServerAPI?.getServerLogs) return;
    let cancelled = false;
    window.mcServerAPI.getServerLogs(currentServer.id)
      .then((buffered) => {
        if (!cancelled && Array.isArray(buffered)) {
          setLogs(buffered);
        }
      })
      .catch(() => { });
    return () => {
      cancelled = true;
    };
  }, [currentServer?.id]);

  // Actions
  const handleStartServer = async () => {
    if (!currentServer) return;
    try {
      const res = await window.mcServerAPI.startServer(currentServer.id);
      if (!res.success) {
        notifyError(res.message || 'Failed to start server.');
      }
    } catch (err: any) {
      notifyError(err.message || 'Unexpected error starting server.');
    }
  };

  const handleStopServer = async () => {
    if (!currentServer) return;
    try {
      const res = await window.mcServerAPI.stopServer(currentServer.id);
      if (!res.success) notifyError(res.message || 'Failed to stop server.');
    } catch (err: any) {
      notifyError(err.message || 'Unexpected error stopping server.');
    }
  };

  const handleRestartServer = async () => {
    if (!currentServer) return;
    try {
      const res = await window.mcServerAPI.restartServer(currentServer.id);
      if (!res.success) notifyError(res.message || 'Failed to restart server.');
    } catch (err: any) {
      notifyError(err.message || 'Unexpected error restarting server.');
    }
  };

  const handleKillServer = async () => {
    if (!currentServer) return;
    const ok = await customConfirm('Force killing may corrupt unsaved world chunks. Continue?', {
      title: 'Force Kill Server',
      confirmLabel: 'Force Kill',
      danger: true
    });
    if (ok) {
      try {
        const res = await window.mcServerAPI.killServer(currentServer.id);
        if (!res.success) notifyError(res.message || 'Failed to kill server.');
      } catch (err: any) {
        notifyError(err.message || 'Unexpected error killing server.');
      }
    }
  };

  const handleSendCommand = async (command: string) => {
    if (!currentServer) return;
    await window.mcServerAPI.sendCommand(currentServer.id, command);
  };

  const handleCreateServer = async (config: any) => {
    const starterMods: string[] = Array.isArray(config.starterMods) ? config.starterMods : [];
    const isLocalHost = !config.hostService || config.hostService === 'local' || config.hostService === 'tailscale';
    const created = await window.mcServerAPI.createServer({
      ...config,
      downloadEngine: isLocalHost ? config.downloadEngine : false
    });
    setServers(prev => {
      const updated = [...prev, created];
      neonAuth.syncServersToCloud(updated).catch(() => { });
      return updated;
    });
    setCurrentServer(created);
    setIsManagingServer(true);
    setActiveTab(isLocalHost ? 'config' : 'cloud');

    if (config.modpackUrl && window.mcServerAPI?.installModrinthModpack) {
      const packResult = await window.mcServerAPI.installModrinthModpack(created.id, config.modpackUrl);
      if (!packResult.success) {
        notifyError(packResult.message || 'Modpack installation failed. The server was created but has not been started.');
        return;
      }
      notifySuccess(`Installed modpack: ${packResult.name || 'Modrinth pack'}.`);
    }

    // Install selected starter mods/plugins before starting the server.
    // The server stays stopped if any core install step fails.
    // Auto-install compatible starter mods/plugins & required dependencies from Modrinth/CurseForge if selected
    if (!config.modpackUrl && starterMods.length > 0 && window.mcServerAPI?.installAddonFromUrl) {
      const verMatch = (created.mcVersion || '').match(/(\d+\.\d+(?:\.\d+)?)/);
      const cleanVer = verMatch ? verMatch[1] : '';
      const queue = [...starterMods];
      const processed = new Set<string>();
      let installedCount = 0;
      const failedMods: string[] = [];
      const cfConfig = queue.some(s => s.startsWith('cf:')) ? await neonAuth.loadOciConfig().catch(() => null) : null;
      const cfKey = cfConfig?.curseForgeApiKey?.trim() || '';

      while (queue.length > 0) {
        const slugOrId = queue.shift()!;
        if (processed.has(slugOrId)) continue;
        processed.add(slugOrId);
        try {
          if (slugOrId.startsWith('cf:')) {
            const modId = Number(slugOrId.slice(3));
            if (!cfKey || !Number.isFinite(modId)) {
              failedMods.push(slugOrId);
              continue;
            }
            const loaderMap: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
            const filesUrl = new URL(`https://api.curseforge.com/v1/mods/${modId}/files`);
            filesUrl.searchParams.set('pageSize', '25');
            if (cleanVer) filesUrl.searchParams.set('gameVersion', cleanVer);
            if (loaderMap[created.engine]) filesUrl.searchParams.set('modLoaderType', String(loaderMap[created.engine]));
            const cfRes = await fetch(filesUrl.toString(), {
              headers: { 'x-api-key': cfKey, Accept: 'application/json' }
            });
            const cfData = await cfRes.json();
            const file = (cfData?.data || []).find((f: any) => f.isAvailable !== false && f.downloadUrl && f.fileName);
            if (file) {
              notifyInfo(`Downloading ${file.fileName}...`);
              await window.mcServerAPI.installAddonFromUrl(created.id, file.downloadUrl, file.fileName);
              installedCount++;
              const reqDeps = (file.dependencies || []).filter((d: any) => d.relationType === 3 && d.modId);
              for (const dep of reqDeps) {
                const depKey = `cf:${dep.modId}`;
                if (!processed.has(depKey)) queue.push(depKey);
              }
            } else {
              failedMods.push(slugOrId);
            }
            continue;
          }

          const res = await fetch(`https://api.modrinth.com/v2/project/${slugOrId}/version`);
          const versions = await res.json();
          if (!Array.isArray(versions)) {
            failedMods.push(slugOrId);
            continue;
          }
          const match = versions.find((v: any) => {
            const hasLoader =
              v.loaders?.includes(created.engine) ||
              (['paper', 'purpur'].includes(created.engine) && (v.loaders?.includes('spigot') || v.loaders?.includes('bukkit')));
            const hasVersion = !cleanVer || v.game_versions?.includes(cleanVer);
            return hasLoader && hasVersion && v.files?.[0]?.url;
          }) || versions.find((v: any) => v.loaders?.includes(created.engine) && v.files?.[0]?.url);
          if (match?.files?.[0]) {
            const primary = match.files.find((f: any) => f.primary) || match.files[0];
            notifyInfo(`Downloading ${primary.filename}...`);
            await window.mcServerAPI.installAddonFromUrl(created.id, primary.url, primary.filename);
            installedCount++;

            // Enqueue required dependencies automatically
            const reqDeps = (match.dependencies || []).filter((d: any) => d.dependency_type === 'required' && d.project_id);
            for (const dep of reqDeps) {
              if (!processed.has(dep.project_id)) {
                queue.push(dep.project_id);
              }
            }
          } else {
            failedMods.push(slugOrId);
          }
        } catch {
          failedMods.push(slugOrId);
        }
      }
      if (installedCount > 0) notifySuccess(`Installed ${installedCount} mod(s) & dependencies for ${created.name}.`);
      if (failedMods.length > 0) notifyError(`Could not install mod(s): ${failedMods.join(', ')}`);
    }

    if (!isLocalHost) {
      setActiveTab('cloud');
      notifySuccess(`${created.name} registered for ${String(config.hostService).toUpperCase()}. Complete provisioning in Cloud & Network (no local server process was started).`);
      return;
    }

    const startResult = await window.mcServerAPI.startServer(created.id);
    if (!startResult.success) notifyError(startResult.message || 'Server was created, but automatic startup failed. You can start it from the server dashboard.');
    else {
      notifySuccess(`${created.name} is installed and starting.`);
      if (created.networkAccess === 'playit') {
        const tunnel = await window.mcServerAPI.startPlayitTunnel();
        if (!tunnel.success) notifyError(tunnel.message || 'Server started, but Playit tunnel could not be started.');
      }
    }
  };

  const handleDeleteServer = async (serverId: string) => {
    const target = servers.find(s => s.id === serverId);
    const ok = await customConfirm(`Delete server "${target?.name || serverId}" and all its world files permanently?`, {
      title: 'Delete Server',
      confirmLabel: 'Delete Server',
      danger: true
    });
    if (!ok) return;
    try {
      const deleted = await window.mcServerAPI.deleteServer(serverId);
      if (!deleted) {
        notifyError('Server files could not be fully deleted. The server remains in your list so you can retry.');
        return;
      }
    } catch (err: any) {
      notifyError(err.message || 'Server deletion failed. Your server remains in the list.');
      return;
    }
    setServers(prev => {
      const updated = prev.filter(s => s.id !== serverId);
      neonAuth.syncServersToCloud(updated).catch(() => { });
      return updated;
    });
    if (currentServer?.id === serverId) {
      setCurrentServer(null);
      setIsManagingServer(false);
    }
  };

  const handleUpdateServerConfig = async (updated: Partial<ServerConfig>) => {
    if (!currentServer) return;
    const res = await window.mcServerAPI.updateServer(currentServer.id, updated);
    if (res) {
      const merged: ServerConfig = {
        ...currentServer,
        ...res,
        status: currentServer.status,
        serverDir: currentServer.serverDir || res.serverDir
      };
      setCurrentServer(merged);
      setServers(prev => {
        const next = prev.map(s => s.id === merged.id ? { ...s, ...merged, status: s.status } : s);
        neonAuth.syncServersToCloud(next).catch(() => { });
        return next;
      });
    }
  };

  const handleOpenFolder = () => {
    /*
     * ============================================================================
     * [TESTING HOOK] ORACLE CLOUD API KEY REQUIREMENT SCREEN
     * To enforce API key insertion before using this Oracle Cloud function,
     * uncomment the block below. Currently commented out for testing.
     * ============================================================================
     * if (!ociConfig || !ociConfig.instanceIp || !ociConfig.privateKeyPem) {
     *   setIsOciKeyRequiredModalOpen(true);
     *   return;
     * }
     */

    const hasOci = Boolean(ociConfig && ociConfig.instanceIp && ociConfig.instanceIp.trim());
    if (hasOci) {
      setIsCloudDirModalOpen(true);
    } else if (currentServer?.serverDir && window.mcServerAPI) {
      window.mcServerAPI.openFolder(currentServer.serverDir);
    } else {
      setIsCloudDirModalOpen(true);
    }
  };

  // If user is not authenticated, render full-screen AuthGate
  if (!currentUser) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw', overflow: 'hidden', background: '#0a0a0a' }}>
        <div className="crt-overlay" />
        <AuthGate
          onAuthenticated={(user) => {
            setCurrentUser(user);
            neonAuth.loadOciConfig().then(cfg => { if (cfg) setOciConfig(cfg); });
          }}
        />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', height: '100dvh', width: '100vw', overflow: 'hidden', background: 'var(--bg-main)' }}>
      {/* Left Navigation Sidebar */}
      <Navigation
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        servers={servers}
        currentServer={currentServer}
        isManagingServer={isManagingServer}
        onBackToHub={() => setIsManagingServer(false)}
        onOpenGlobalCloud={() => {
          if (!currentServer && servers.length > 0) setCurrentServer(servers[0]);
          setIsManagingServer(true);
          setActiveTab('cloud');
        }}
        onSelectServer={(s) => {
          setCurrentServer(s);
          setIsManagingServer(true);
          setActiveTab('config');
        }}
        onOpenCreateModal={() => setIsCreateModalOpen(true)}
        onOpenAuthModal={() => setIsAuthModalOpen(true)}
        onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
        onOpenAppSettings={() => setIsAppSettingsOpen(true)}
        currentUser={currentUser}
        ociConfig={ociConfig}
        hasUpdate={updateInfo?.hasUpdate}
      />

      {/* Right Workspace Column */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
        <Header
          servers={servers}
          currentServer={currentServer}
          systemInfo={systemInfo}
          currentUser={currentUser}
          ociConfig={ociConfig}
          isManagingServer={isManagingServer}
          onBackToHub={() => setIsManagingServer(false)}
          onOpenAuthModal={() => setIsAuthModalOpen(true)}
          onSelectServer={(s) => {
            setCurrentServer(s);
            setIsManagingServer(true);
          }}
          onOpenCreateModal={() => setIsCreateModalOpen(true)}
          onStartServer={handleStartServer}
          onStopServer={handleStopServer}
          onRestartServer={handleRestartServer}
          onKillServer={handleKillServer}
          onOpenFolder={handleOpenFolder}
          onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
          hasUpdate={updateInfo?.hasUpdate}
        />

        {/* Server-Scoped Workspace Tabs (only when managing an actual created server) */}
        {isManagingServer && currentServer && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            padding: '0 24px',
            background: 'var(--bg-pane)',
            borderBottom: '1px solid var(--border)',
            overflowX: 'auto'
          }}>
            {([
              { id: 'config', label: 'Settings & Console' },
              { id: 'addons', label: 'Mods & Addons' },
              { id: 'players', label: 'Players & Security' },
              { id: 'backups', label: 'Backups & Google Drive' },
              { id: 'cloud', label: 'Cloud & Network' },
              { id: 'watchdog', label: 'Watchdog' }
            ] as const).map(t => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  style={{
                    padding: '10px 14px',
                    border: 'none',
                    borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
                    background: 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--muted-text)',
                    fontSize: '12.5px',
                    fontWeight: active ? 600 : 400,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Main Content Workspace Panes */}
        <main style={{ flex: 1, display: 'flex', overflow: 'hidden', position: 'relative', background: 'var(--bg-main)' }}>
          {!isManagingServer || !currentServer ? (
            <ServersHubView
              servers={servers}
              ociConfig={ociConfig}
              onSelectServer={(s) => {
                setCurrentServer(s);
                setIsManagingServer(true);
                setActiveTab('config');
              }}
              onOpenCreateModal={() => { setCreateInitialService('local'); setIsCreateModalOpen(true); }}
              onStartServer={async (id) => {
                try {
                  const res = await window.mcServerAPI.startServer(id);
                  if (!res.success) notifyError(res.message || 'Failed to start server.');
                } catch (err: any) {
                  notifyError(err.message || 'Failed to start server.');
                }
              }}
              onStopServer={async (id) => {
                await window.mcServerAPI.stopServer(id);
              }}
              onDeleteServer={handleDeleteServer}
              onOpenServiceSetup={(svc) => {
                setCredentialsProvider(svc);
              }}
            />
          ) : (
            <>
              {activeTab === 'addons' && (
                <AddonsView server={currentServer} />
              )}

              {activeTab === 'players' && (
                <PlayersView
                  server={currentServer}
                  onSendCommand={handleSendCommand}
                />
              )}

              {activeTab === 'config' && (
                <ConfigView
                  server={currentServer}
                  logs={logs}
                  onSendCommand={handleSendCommand}
                  onClearLogs={() => setLogs([])}
                  onUpdateServerConfig={handleUpdateServerConfig}
                  onDeleteServer={handleDeleteServer}
                />
              )}

              {activeTab === 'backups' && (
                <BackupsView
                  server={currentServer}
                  googleDrivePath={appPrefs.googleDrivePath}
                  googleDriveWebhook={appPrefs.googleDriveWebhook}
                />
              )}

              {activeTab === 'cloud' && (
                <CloudNetworkView
                  server={currentServer}
                  onConfigUpdated={(cfg) => setOciConfig(cfg)}
                  onServerUpdated={handleUpdateServerConfig}
                />
              )}

              {activeTab === 'watchdog' && (
                <WatchdogView
                  server={currentServer}
                  onUpdateServerConfig={handleUpdateServerConfig}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Server Creation Modal */}
      <CreateServerModal
        key={`${createInitialService}-${isCreateModalOpen}`}
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onCreate={handleCreateServer}
        onRequestCredentials={(provider) => setCredentialsProvider(provider)}
        maxCloudRam={ociConfig?.allocatedRamGb || 24}
        initialHostService={createInitialService}
      />

      {/* Neon DB & User Authentication Modal / Settings */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        currentUser={currentUser}
        onUserChanged={setCurrentUser}
      />

      {/* Oracle Cloud Remote Server Directory Explorer Modal */}
      <CloudServerDirModal
        isOpen={isCloudDirModalOpen}
        onClose={() => setIsCloudDirModalOpen(false)}
        server={currentServer}
        ociConfig={ociConfig}
      />

      {/*
       * ============================================================================
       * [TESTING HOOK] ORACLE CLOUD API KEY REQUIRED MODAL
       * Triggered when testing or enforcing mandatory OCI API key check before cloud usage.
       * ============================================================================
       */}
      <OciApiKeyRequiredModal
        isOpen={isOciKeyRequiredModalOpen}
        onClose={() => setIsOciKeyRequiredModalOpen(false)}
        onConfigureKeys={() => {
          setIsManagingServer(true);
          setActiveTab('cloud');
        }}
        functionName="Oracle Cloud Remote Directory Explorer & 24/7 Engine"
      />

      {/* Engine Jar Download Progress Modal */}
      <DownloadProgressModal
        state={downloadState}
        onClose={() => setDownloadState(prev => ({ ...prev, isOpen: false }))}
      />

      {/* GitHub Releases & Software Update Modal */}
      <UpdateModal
        isOpen={isUpdateModalOpen}
        onClose={() => setIsUpdateModalOpen(false)}
        updateInfo={updateInfo}
        onRefreshCheck={async () => {
          const info = await gitHubUpdater.checkForUpdates();
          setUpdateInfo(info);
        }}
      />

      {/* Custom ObsiForge Setup & Runtime Installer Wizard */}
      <SetupWizardModal
        isOpen={isSetupWizardOpen}
        onClose={() => setIsSetupWizardOpen(false)}
        onOpenCloudSetup={() => {
          if (!currentServer && servers.length > 0) setCurrentServer(servers[0]);
          setIsManagingServer(true);
          setActiveTab('cloud');
        }}
        onOpenCreateServer={() => setIsCreateModalOpen(true)}
      />

      {/* App Settings (Theme, Typography, Google Drive) */}
      <AppSettingsModal
        isOpen={isAppSettingsOpen}
        onClose={() => setIsAppSettingsOpen(false)}
        prefs={appPrefs}
        onSavePrefs={setAppPrefs}
        onOpenSetupWizard={() => setIsSetupWizardOpen(true)}
        onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
      />

      {/* One-Time Provider Credentials Modal */}
      <ProviderCredentialsModal
        isOpen={Boolean(credentialsProvider)}
        providerId={credentialsProvider || 'oci'}
        onClose={() => setCredentialsProvider(null)}
        onSaved={(cfg) => setOciConfig(cfg)}
      />

      {/* Non-Intrusive Update Notification Toast */}
      {updateInfo?.hasUpdate && !dismissedUpdateToast && !isUpdateModalOpen && (
        <div className="cli-pane" style={{
          position: 'fixed',
          bottom: '20px',
          right: '20px',
          zIndex: 9998,
          width: '340px',
          padding: '14px 16px',
          boxShadow: 'var(--shadow-md)',
          borderColor: 'var(--accent-border)',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
              Update v{updateInfo.latestVersion} available
            </span>
            <button
              type="button"
              onClick={() => setDismissedUpdateToast(true)}
              style={{ background: 'none', border: 'none', color: 'var(--muted-text)', cursor: 'pointer', fontSize: '12px' }}
            >
              Dismiss
            </button>
          </div>
          <div className="text-muted" style={{ fontSize: '12px' }}>
            Installs silently in the background and relaunches automatically.
          </div>
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
            <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '5px 10px', fontSize: '11.5px' }} onClick={() => setIsUpdateModalOpen(true)}>
              Release Notes
            </button>
            <button
              type="button"
              className="cli-btn"
              style={{ padding: '5px 12px', fontSize: '11.5px' }}
              onClick={() => {
                if (updateInfo.downloadUrl && window.mcServerAPI?.downloadAndInstallUpdate) {
                  window.mcServerAPI.downloadAndInstallUpdate(updateInfo.downloadUrl);
                } else {
                  setIsUpdateModalOpen(true);
                }
              }}
            >
              Update &amp; Restart
            </button>
          </div>
        </div>
      )}
      {/* Custom Confirm / Prompt Dialog */}
      <CustomDialogModal />

      {/* Global Non-Blocking Error & Status Toasts */}
      {toasts.length > 0 && (
        <div style={{
          position: 'fixed',
          bottom: updateInfo?.hasUpdate && !dismissedUpdateToast ? '140px' : '20px',
          right: '20px',
          zIndex: 10010,
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          width: '340px',
          maxWidth: '90vw'
        }}>
          {toasts.map(t => (
            <div
              key={t.id}
              className="cli-pane"
              style={{
                padding: '10px 14px',
                borderColor: t.type === 'error' ? 'var(--error-border)' : t.type === 'success' ? 'var(--primary-border)' : 'var(--accent-border)',
                background: 'var(--bg-elevated)',
                boxShadow: 'var(--shadow-md)',
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px'
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-primary)' }}>
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    flexShrink: 0,
                    background: t.type === 'error' ? 'var(--error)' : t.type === 'success' ? 'var(--primary)' : 'var(--accent-light)'
                  }}
                />
                <span>{t.message}</span>
              </span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                style={{ background: 'none', border: 'none', color: 'var(--muted-text)', cursor: 'pointer', fontSize: '12px', flexShrink: 0 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
