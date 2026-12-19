import React, { useState, useMemo } from 'react';
import { ServerConfig } from '../types/electron';
import { OciGuiConfig, cleanMinecraftAddress } from '../services/neonAuth';
import {
  Plus,
  Play,
  Square,
  Trash2,
  Copy,
  Check,
  Search,
  Server,
  Cloud,
  Sparkles,
  ArrowRight
} from 'lucide-react';
import { ProviderIcon } from './ProviderIcons';

interface ServersHubViewProps {
  servers: ServerConfig[];
  ociConfig?: OciGuiConfig | null;
  onSelectServer: (server: ServerConfig) => void;
  onOpenCreateModal: () => void;
  onStartServer: (serverId: string) => void;
  onStopServer: (serverId: string) => void;
  onDeleteServer: (serverId: string) => void;
  onOpenServiceSetup?: (service: string) => void;
}

type FilterKey = 'all' | 'online' | 'cloud' | 'aternos' | 'tailscale' | 'local';

const SERVICE_META: Record<string, { label: string; color: string; bg: string }> = {
  oci: { label: 'Oracle OCI', color: '#F80000', bg: 'rgba(248, 0, 0, 0.10)' },
  aws: { label: 'AWS EC2', color: '#FF9900', bg: 'rgba(255, 153, 0, 0.12)' },
  gcp: { label: 'Google GCP', color: '#4285F4', bg: 'rgba(66, 133, 244, 0.12)' },
  azure: { label: 'Azure VM', color: '#0078D4', bg: 'rgba(0, 120, 212, 0.14)' },
  aternos: { label: 'Aternos Wake', color: '#2B87D3', bg: 'rgba(43, 135, 211, 0.14)' },
  tailscale: { label: 'Tailscale', color: '#B58CFF', bg: 'rgba(181, 140, 255, 0.12)' },
  local: { label: 'Local Host', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.12)' }
};

export const ServersHubView: React.FC<ServersHubViewProps> = ({
  servers,
  ociConfig,
  onSelectServer,
  onOpenCreateModal,
  onStartServer,
  onStopServer,
  onDeleteServer,
  onOpenServiceSetup
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all');

  const getMinecraftAddress = (server: ServerConfig) => {
    const isLocal = !server.hostService || server.hostService === 'local';
    if (isLocal && server.networkAccess !== 'playit') {
      return server.port === 25565 ? 'localhost' : `localhost:${server.port}`;
    }
    if (server.tunnelAddress) {
      return cleanMinecraftAddress(server.tunnelAddress);
    }
    if (!isLocal && ociConfig?.tunnelAddress) {
      return cleanMinecraftAddress(ociConfig.tunnelAddress);
    }
    const rawIp = !isLocal ? cleanMinecraftAddress(ociConfig?.instanceIp) : '';
    const ip = rawIp && rawIp.length > 0 ? rawIp : 'localhost';
    return server.port === 25565 ? ip : `${ip}:${server.port}`;
  };

  const handleCopy = (serverId: string, address: string) => {
    navigator.clipboard.writeText(address);
    setCopiedId(serverId);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const filteredServers = useMemo(() => {
    return servers.filter(s => {
      const svc = (s.hostService || 'local').toLowerCase();
      if (activeFilter === 'online' && s.status !== 'running' && s.status !== 'starting') return false;
      if (activeFilter === 'cloud' && !['oci', 'aws', 'gcp', 'azure'].includes(svc)) return false;
      if (activeFilter === 'aternos' && svc !== 'aternos') return false;
      if (activeFilter === 'tailscale' && svc !== 'tailscale') return false;
      if (activeFilter === 'local' && svc !== 'local') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          s.name.toLowerCase().includes(q) ||
          s.engine.toLowerCase().includes(q) ||
          s.mcVersion.toLowerCase().includes(q) ||
          svc.includes(q) ||
          String(s.port).includes(q)
        );
      }
      return true;
    });
  }, [servers, activeFilter, searchQuery]);

  const providersOverview = [
    { id: 'oci', name: 'Oracle Cloud (OCI)', desc: 'Always-Free Ampere A1 ARM & 1-Click REST Launch', badge: '24/7 Cloud' },
    { id: 'aws', name: 'AWS EC2', desc: 'Elastic Compute instances with automated Security Group CLI', badge: 'Cloud VM' },
    { id: 'gcp', name: 'Google Cloud (GCP)', desc: 'Compute Engine VMs with VPC firewall rules', badge: 'Cloud VM' },
    { id: 'azure', name: 'Microsoft Azure', desc: 'Azure VMs with NSG inbound port rules', badge: 'Cloud VM' },
    { id: 'tailscale', name: 'Tailscale Mesh VPN', desc: 'Zero-port-forward encrypted WireGuard Tailnet', badge: 'Mesh VPN' },
    { id: 'aternos', name: 'Aternos Auto-Wake', desc: 'Automatically wakes your Aternos instance on player join', badge: 'Wake Proxy' }
  ];

  return (
    <div style={{
      padding: '24px 32px',
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      flex: 1,
      background: 'var(--bg-main)',
      gap: '22px',
      overflowY: 'auto'
    }}>
      <div style={{ maxWidth: '1280px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
        {/* Search & Primary CTA Row (matching reference UI) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: '1 1 320px', maxWidth: '460px' }}>
              <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--muted-text)' }} />
              <input
                type="text"
                className="cli-input"
                style={{ paddingLeft: '36px', borderRadius: '8px', height: '38px' }}
                placeholder="Search servers, engines, ports, or hosting services..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <button className="cli-btn" style={{ height: '38px', padding: '0 16px', fontSize: '13px' }} onClick={onOpenCreateModal}>
              <Plus size={15} /> New Server
            </button>
          </div>

          {/* Filter Pills Row */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {([
              { id: 'all', label: 'All Nodes', icon: <Sparkles size={12} color="var(--amethyst)" /> },
              { id: 'online', label: 'Online', icon: <span style={{ width: '6px', height: '6px', borderRadius: '999px', background: 'var(--primary)' }} /> },
              { id: 'cloud', label: 'Cloud VMs', icon: <Cloud size={12} color="var(--cyan)" /> },
              { id: 'aternos', label: 'Aternos Wake', icon: <ProviderIcon provider="aternos" size={13} /> },
              { id: 'tailscale', label: 'Tailscale', icon: <ProviderIcon provider="tailscale" size={13} /> },
              { id: 'local', label: 'Local', icon: <ProviderIcon provider="local" size={13} /> }
            ] as const).map(pill => (
              <button
                key={pill.id}
                type="button"
                className={`pill-chip ${activeFilter === pill.id ? 'active' : ''}`}
                onClick={() => setActiveFilter(pill.id)}
              >
                {pill.icon}
                <span>{pill.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Section 1: SERVER FLEET TABLE */}
        <div>
          <div style={{ marginBottom: '12px' }}>
            <h2 style={{ fontSize: '13px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-primary)', textTransform: 'uppercase' }}>
              Server Fleet
            </h2>
            <p className="text-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
              Active Minecraft instances, hosting services, and live join addresses.
            </p>
          </div>

          <div className="cli-pane">
            <div style={{ overflowX: 'auto' }}>
              <table className="cli-table">
                <thead>
                  <tr>
                    <th style={{ width: '56px' }}>Service</th>
                    <th>Server</th>
                    <th>Action</th>
                    <th>Resources</th>
                    <th>Host &amp; Address</th>
                    <th>Mode</th>
                    <th style={{ textAlign: 'right' }}>Manage</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredServers.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '40px 16px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                          <div style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '999px',
                            background: 'var(--amethyst-soft)',
                            border: '1px solid var(--amethyst-border)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--amethyst)'
                          }}>
                            <Server size={18} />
                          </div>
                          <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                            {servers.length === 0 ? 'No Minecraft servers yet' : 'No servers match your filter'}
                          </div>
                          <div className="text-muted" style={{ fontSize: '12px' }}>
                            {servers.length === 0
                              ? 'Create your first local, cloud, Tailscale, or Aternos server node.'
                              : 'Try clearing your search or switching filter pills.'}
                          </div>
                          {servers.length === 0 && (
                            <button className="cli-btn" style={{ marginTop: '4px' }} onClick={onOpenCreateModal}>
                              <Plus size={14} /> Create First Server
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredServers.map((s) => {
                      const isOnline = s.status === 'running';
                      const isStarting = s.status === 'starting';
                      const svcKey = (s.hostService || 'local').toLowerCase();
                      const svc = SERVICE_META[svcKey] || SERVICE_META.local;
                      const address = getMinecraftAddress(s);

                      return (
                        <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => onSelectServer(s)}>
                          <td>
                            <div
                              title={svc.label}
                              style={{
                                width: '30px',
                                height: '30px',
                                borderRadius: '999px',
                                background: svc.bg,
                                border: `1px solid ${svc.color}44`,
                                color: svc.color,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                              }}
                            >
                              <ProviderIcon provider={svcKey} size={16} />
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{s.name}</span>
                              <span className={`status-badge ${isOnline ? 'status-online' : isStarting || s.status === 'stopping' ? 'status-starting' : 'status-stopped'}`} style={{ fontSize: '9.5px', padding: '1px 7px' }}>
                                {isOnline ? 'RUNNING' : isStarting ? 'STARTING' : s.status === 'stopping' ? 'STOPPING' : 'STOPPED'}
                              </span>
                            </div>
                            <div className="text-muted" style={{ fontSize: '11px' }}>
                              {s.engine.toUpperCase()} · {s.mcVersion} {!s.onlineMode ? '· Cracked' : ''}
                            </div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            {isOnline || isStarting || s.status === 'stopping' ? (
                              <button
                                type="button"
                                className="cli-btn cli-btn-danger"
                                style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '999px' }}
                                onClick={() => onStopServer(s.id)}
                                disabled={s.status === 'stopping'}
                              >
                                <Square size={10} /> {s.status === 'stopping' ? 'Stopping' : 'Stop'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="cli-btn cli-btn-success"
                                style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '999px' }}
                                onClick={() => onStartServer(s.id)}
                              >
                                <Play size={10} /> Start
                              </button>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 500 }}>{s.maxRam} GB RAM</div>
                            <div className="text-muted" style={{ fontSize: '11px', fontFamily: 'var(--font-mono)' }}>Port :{s.port}</div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ width: '7px', height: '7px', borderRadius: '999px', background: isOnline ? 'var(--primary)' : isStarting ? 'var(--secondary)' : '#4b5563' }} />
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}>{address}</span>
                              <button
                                type="button"
                                className="cli-btn cli-btn-muted"
                                style={{ padding: '2px 6px', fontSize: '10px' }}
                                onClick={() => handleCopy(s.id, address)}
                                aria-label="Copy address"
                              >
                                {copiedId === s.id ? <Check size={11} color="var(--primary)" /> : <Copy size={11} />}
                              </button>
                            </div>
                            <div className="text-muted" style={{ fontSize: '11px' }}>{svc.label}</div>
                          </td>
                          <td>
                            <span style={{ color: s.hardcore ? 'var(--error)' : 'var(--text-primary)', fontWeight: 500 }}>
                              {s.hardcore ? 'Hardcore' : (s.gamemode || 'survival').charAt(0).toUpperCase() + (s.gamemode || 'survival').slice(1)}
                            </span>
                            <div className="text-muted" style={{ fontSize: '11px' }}>
                              {s.autoRestart ? 'Watchdog On' : 'Manual'}
                            </div>
                          </td>
                          <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                              <button
                                type="button"
                                className="cli-btn cli-btn-muted"
                                style={{ padding: '5px 10px', fontSize: '11px' }}
                                onClick={() => onSelectServer(s)}
                              >
                                Open <ArrowRight size={11} />
                              </button>
                              <button
                                type="button"
                                className="cli-btn cli-btn-danger"
                                style={{ padding: '5px 8px' }}
                                aria-label={`Delete ${s.name}`}
                                onClick={() => onDeleteServer(s.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Section 2: HOSTING SERVICES & INFRASTRUCTURE */}
        <div>
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: '12px' }}>
            <div>
              <h2 style={{ fontSize: '13px', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--text-primary)', textTransform: 'uppercase' }}>
                Hosting Services &amp; Infrastructure
              </h2>
              <p className="text-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
                Configure multi-cloud hosts, Tailscale mesh tunnels, and Aternos Wake-on-Join proxies.
              </p>
            </div>
          </div>

          <div className="cli-pane">
            <div style={{ overflowX: 'auto' }}>
              <table className="cli-table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Capabilities</th>
                    <th>Active Nodes</th>
                    <th>Type</th>
                    <th style={{ textAlign: 'right' }}>Setup</th>
                  </tr>
                </thead>
                <tbody>
                  {providersOverview.map(p => {
                    const meta = SERVICE_META[p.id];
                    const count = servers.filter(s => (s.hostService || 'local') === p.id).length;
                    return (
                      <tr key={p.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <div style={{
                              width: '28px',
                              height: '28px',
                              borderRadius: '999px',
                              background: meta.bg,
                              color: meta.color,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center'
                            }}>
                              <ProviderIcon provider={p.id} size={16} />
                            </div>
                            <span style={{ fontWeight: 600 }}>{p.name}</span>
                          </div>
                        </td>
                        <td className="text-muted">{p.desc}</td>
                        <td>
                          <span style={{ color: count > 0 ? 'var(--primary)' : 'var(--muted-text)', fontWeight: 600 }}>
                            {count} {count === 1 ? 'node' : 'nodes'}
                          </span>
                        </td>
                        <td>
                          <span className="status-badge status-stopped">{p.badge}</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className="cli-btn cli-btn-muted"
                            style={{ padding: '4px 10px', fontSize: '11px' }}
                            onClick={() => onOpenServiceSetup ? onOpenServiceSetup(p.id) : onOpenCreateModal()}
                          >
                            Configure <ArrowRight size={11} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
