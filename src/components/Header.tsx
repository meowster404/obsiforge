import React from 'react';
import { ServerConfig, SystemInfo } from '../types/electron';
import { ObsiUser, OciGuiConfig, cleanMinecraftAddress } from '../services/neonAuth';
import { Play, Square, RotateCw, Skull, Folder, Copy, Check, ChevronLeft } from 'lucide-react';

interface HeaderProps {
  servers: ServerConfig[];
  currentServer: ServerConfig | null;
  systemInfo: SystemInfo | null;
  currentUser: ObsiUser | null;
  ociConfig?: OciGuiConfig | null;
  isManagingServer: boolean;
  onBackToHub: () => void;
  onOpenAuthModal: () => void;
  onSelectServer: (server: ServerConfig) => void;
  onOpenCreateModal: () => void;
  onStartServer: () => void;
  onStopServer: () => void;
  onRestartServer: () => void;
  onKillServer: () => void;
  onOpenFolder: () => void;
  onOpenUpdateModal?: () => void;
  hasUpdate?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  currentServer,
  ociConfig,
  isManagingServer,
  onBackToHub,
  onStartServer,
  onStopServer,
  onRestartServer,
  onKillServer,
  onOpenFolder
}) => {
  const [copiedIp, setCopiedIp] = React.useState(false);
  const status = currentServer?.status || 'stopped';

  const getMinecraftAddress = () => {
    const port = currentServer?.port || 25565;
    const isLocal = !currentServer?.hostService || currentServer.hostService === 'local';
    if (isLocal && currentServer?.networkAccess !== 'playit') {
      return port === 25565 ? 'localhost' : `localhost:${port}`;
    }
    if (currentServer?.tunnelAddress) {
      return cleanMinecraftAddress(currentServer.tunnelAddress);
    }
    if (!isLocal && ociConfig?.tunnelAddress) {
      return cleanMinecraftAddress(ociConfig.tunnelAddress);
    }
    const rawIp = !isLocal ? cleanMinecraftAddress(ociConfig?.instanceIp) : '';
    const ip = rawIp && rawIp.length > 0 ? rawIp : 'localhost';
    return port === 25565 ? ip : `${ip}:${port}`;
  };

  const handleCopyIp = () => {
    navigator.clipboard.writeText(getMinecraftAddress());
    setCopiedIp(true);
    setTimeout(() => setCopiedIp(false), 2000);
  };

  const getStatusBadge = () => {
    switch (status) {
      case 'running':
        return <span className="status-badge status-online">● Online</span>;
      case 'starting':
        return <span className="status-badge status-starting">▲ Starting</span>;
      case 'stopping':
        return <span className="status-badge status-starting">▼ Stopping</span>;
      default:
        return <span className="status-badge status-stopped">■ Offline</span>;
    }
  };

  if (!isManagingServer || !currentServer) {
    return null;
  }

  return (
    <header style={{
      background: 'var(--bg-pane)',
      borderBottom: '1px solid var(--border)',
      display: 'flex',
      flexDirection: 'column'
    }}>
      {/* Active Server Context Bar */}
      <div style={{
        height: '52px',
        padding: '0 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        background: 'var(--bg-pane)'
      }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <button
              type="button"
              className="cli-btn cli-btn-muted"
              style={{ padding: '4px 9px', fontSize: '11px' }}
              onClick={onBackToHub}
            >
              <ChevronLeft size={13} /> Fleet
            </button>
            <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
              {currentServer.name}
            </span>
            {getStatusBadge()}
            <span className="status-badge status-stopped" style={{ color: 'var(--amethyst)', borderColor: 'var(--amethyst-border)', background: 'var(--amethyst-soft)' }}>
              {(currentServer.hostService || 'local').toUpperCase()}
            </span>
            <span className="status-badge status-stopped">
              {currentServer.engine.toUpperCase()} {currentServer.mcVersion}
            </span>
            <span className="status-badge status-stopped" style={{ color: currentServer.hardcore ? 'var(--error)' : 'var(--muted-text)' }}>
              {currentServer.hardcore ? 'Hardcore' : (currentServer.gamemode || 'survival').charAt(0).toUpperCase() + (currentServer.gamemode || 'survival').slice(1)}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className="cli-btn cli-btn-muted"
              onClick={handleCopyIp}
              title="Copy Minecraft Server Address"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '11px' }}
            >
              {copiedIp ? <Check size={13} color="var(--primary)" /> : <Copy size={13} color="var(--amethyst)" />}
              <span>{copiedIp ? 'Copied!' : getMinecraftAddress()}</span>
            </button>

            {status === 'stopped' ? (
              <button type="button" className="cli-btn cli-btn-success" onClick={onStartServer}>
                <Play size={13} /> Start
              </button>
            ) : (
              <button type="button" className="cli-btn cli-btn-secondary" onClick={onStopServer}>
                <Square size={13} /> Stop
              </button>
            )}

            <button
              type="button"
              className="cli-btn cli-btn-muted"
              onClick={onRestartServer}
              disabled={status === 'stopped'}
              aria-label="Restart server"
              title="Restart Server"
            >
              <RotateCw size={13} />
            </button>

            <button
              type="button"
              className="cli-btn cli-btn-danger"
              onClick={onKillServer}
              disabled={status === 'stopped'}
              aria-label="Force kill server"
              title="Force Kill Process"
            >
              <Skull size={13} />
            </button>

            <button
              type="button"
              className="cli-btn cli-btn-muted"
              onClick={onOpenFolder}
              aria-label="Open server folder"
              title="Open Server Directory"
            >
              <Folder size={13} />
            </button>
          </div>
        </div>
    </header>
  );
};
