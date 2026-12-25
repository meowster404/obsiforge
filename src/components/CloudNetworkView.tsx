import React, { useState, useEffect } from 'react';
import { ServerConfig } from '../types/electron';
import { neonAuth, OciGuiConfig, CloudProvider, cleanMinecraftAddress } from '../services/neonAuth';
import { getRequiredJavaMajor } from '../utils/javaVersion';
import {
  Copy,
  Check,
  Terminal,
  ExternalLink,
  ShieldCheck,
  Play,
  Square,
  Save,
  Download,
  Eye,
  EyeOff,
  Globe,
  Zap,
  Network,
  Power
} from 'lucide-react';
import { OciApiKeyRequiredModal } from './OciApiKeyRequiredModal';
import { ProviderIcon } from './ProviderIcons';
import { notifyError } from '../utils/toast';
import { customPrompt } from '../utils/dialog';

interface CloudNetworkViewProps {
  server: ServerConfig | null;
  onConfigUpdated?: (config: OciGuiConfig) => void;
  onServerUpdated?: (updated: Partial<ServerConfig>) => void | Promise<void>;
}

type HostTab = 'local' | CloudProvider | 'aternos';

export const CloudNetworkView: React.FC<CloudNetworkViewProps> = ({ server, onConfigUpdated, onServerUpdated }) => {
  const [selectedHost, setSelectedHost] = useState<HostTab>(
    (server?.hostService === 'tailscale' ? 'local' : server?.hostService as HostTab) || 'local'
  );
  const [selectedNetworkAccess, setSelectedNetworkAccess] = useState<'none' | 'tailscale' | 'playit'>(server?.networkAccess || (server?.hostService === 'tailscale' ? 'tailscale' : 'none'));
  const [tailscaleStatus, setTailscaleStatus] = useState<{ installed: boolean; connected: boolean; ip: string | null; dnsName?: string | null; tailnetName?: string | null; peers?: Array<{ hostName: string; ip: string | null; online: boolean; os?: string }>; platform: string; installCommand: string; message: string } | null>(null);
  const [connectingTailscale, setConnectingTailscale] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);

  // Guided environment migration state
  const currentServerHost: HostTab = (server?.hostService === 'tailscale' ? 'local' : server?.hostService as HostTab) || 'local';
  const [migrationStep, setMigrationStep] = useState<1 | 2 | 3 | 4>(1);
  const [migrationExportedPath, setMigrationExportedPath] = useState<string | null>(null);
  const [exportingWorld, setExportingWorld] = useState(false);
  const [deleteLocalAfterMigrate, setDeleteLocalAfterMigrate] = useState(false);
  const [completingMigration, setCompletingMigration] = useState(false);

  const [ociConfig, setOciConfig] = useState<OciGuiConfig>({
    provider: 'oci',
    tenancyOcid: '',
    userOcid: '',
    compartmentOcid: '',
    fingerprint: '',
    region: 'us-ashburn-1',
    privateKeyPem: '',
    instanceIp: '',
    instancePort: server?.port || 25565,
    tunnelAddress: '',
    securityListOcid: '',
    cloudTier: 'ampere_a1',
    allocatedRamGb: 24,
    allocatedCpus: 4,
    awsAccessKeyId: '',
    awsInstanceType: 't3.large',
    awsSshUser: 'ubuntu',
    awsSshKeyPath: '',
    gcpProjectId: '',
    gcpZone: 'us-central1-a',
    gcpMachineType: 'e2-standard-2',
    azureResourceGroup: 'obsiforge-rg',
    azureLocation: 'eastus',
    azureVmSize: 'Standard_D2s_v5',
    tailscaleIp: '',
    tailscaleHostname: '',
    tailscaleAuthKey: '',
    aternosAddress: '',
    aternosServerUrl: 'https://aternos.org/server/',
    aternosWakePort: server?.port || 25565,
    aternosWakeWebhook: '',
    aternosAutoWakeEnabled: false
  });

  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showScript, setShowScript] = useState(false);

  // Playit state
  const [playitLogs, setPlayitLogs] = useState<string[]>([]);
  const [playitRunning, setPlayitRunning] = useState(false);

  // Aternos Wake-on-Join state
  const [aternosLogs, setAternosLogs] = useState<string[]>([]);
  const [aternosRunning, setAternosRunning] = useState(false);

  useEffect(() => {
    setSelectedHost((server?.hostService === 'tailscale' ? 'local' : server?.hostService as HostTab) || 'local');
    setSelectedNetworkAccess(server?.networkAccess || (server?.hostService === 'tailscale' ? 'tailscale' : 'none'));
  }, [server?.id, server?.hostService, server?.networkAccess]);

  useEffect(() => {
    window.mcServerAPI?.getTailscaleStatus?.().then((st) => {
      setTailscaleStatus(st);
      if (st?.connected) {
        setOciConfig(prev => ({
          ...prev,
          tailscaleIp: prev.tailscaleIp || st.ip || '',
          tailscaleHostname: prev.tailscaleHostname || st.dnsName || ''
        }));
      }
    }).catch(() => setTailscaleStatus(null));
    if (window.mcServerAPI) {
      window.mcServerAPI.getAternosWakeStatus?.().then((st) => {
        if (st?.running) setAternosRunning(true);
      }).catch(() => { });

      const unsubAternos = window.mcServerAPI.onAternosWakeLog?.((log) => {
        setAternosLogs(prev => [...prev.slice(-40), log]);
      });

      const unsub = window.mcServerAPI.onTunnelLog((log) => {
        setPlayitLogs(prev => [...prev.slice(-30), log]);
        const match = log.match(/([a-zA-Z0-9-]+\.(?:tun\.)?ply\.gg(?::\d+)?)/i);
        if (match && match[1]) {
          const detected = cleanMinecraftAddress(match[1]);
          setOciConfig(prev => (!prev.tunnelAddress ? { ...prev, tunnelAddress: detected } : prev));
        }
      });
      return () => {
        unsub();
        if (unsubAternos) unsubAternos();
      };
    }
  }, []);

  const onConfigUpdatedRef = React.useRef(onConfigUpdated);
  onConfigUpdatedRef.current = onConfigUpdated;

  useEffect(() => {
    neonAuth.loadOciConfig().then(loaded => {
      if (loaded) {
        setOciConfig(prev => ({ ...prev, ...loaded }));
        if (onConfigUpdatedRef.current) onConfigUpdatedRef.current(loaded);
      }
    });
  }, []);

  const updateServerFields = async (patch: Partial<ServerConfig>) => {
    if (!server) return;
    if (onServerUpdated) await onServerUpdated(patch);
    else await window.mcServerAPI.updateServer(server.id, patch);
  };

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSaveOciConfig = async () => {
    setStatusMsg({ type: 'info', text: 'Saving and encrypting cloud & network configuration...' });
    const success = await neonAuth.saveOciConfig(ociConfig);
    if (success) {
      if (onConfigUpdated) onConfigUpdated(ociConfig);
      if (server) {
        const svc = selectedHost === 'local' ? 'local' : selectedHost;
        await updateServerFields({
          hostService: svc as any,
          networkAccess: selectedHost === 'local' ? selectedNetworkAccess : server.networkAccess,
          tunnelAddress: ociConfig.tunnelAddress || server.tunnelAddress
        });
      }
      setStatusMsg({ type: 'success', text: 'Cloud & network configuration saved.' });
    } else {
      setStatusMsg({ type: 'error', text: 'Failed saving configuration.' });
    }
  };

  const handleStartPlayit = async () => {
    setPlayitRunning(true);
    const res = await window.mcServerAPI.startPlayitTunnel();
    if (!res.success) {
      notifyError(res.message || 'Failed to start Playit tunnel.');
      setPlayitRunning(false);
    }
  };

  const handleStopPlayit = async () => {
    await window.mcServerAPI.stopPlayitTunnel();
    setPlayitRunning(false);
  };

  const handleStartAternosProxy = async () => {
    const rawAddr = cleanMinecraftAddress(ociConfig.aternosAddress);
    if (!rawAddr && !server?.id) {
      setStatusMsg({ type: 'error', text: 'Enter your Aternos server address (e.g. myworld.aternos.me) or select a local server first.' });
      return;
    }
    const [host, portStr] = rawAddr ? rawAddr.split(':') : ['127.0.0.1', String(server?.port || 25565)];
    const aternosPort = portStr ? parseInt(portStr, 10) || 25565 : (server?.port || 25565);
    const listenPort = ociConfig.aternosWakePort || currentPort;

    const res = await window.mcServerAPI.startAternosWakeProxy({
      listenPort,
      serverId: server?.id,
      aternosHost: host,
      aternosPort,
      aternosUrl: 'https://aternos.org/server/',
      wakeWebhookUrl: ociConfig.aternosWakeWebhook || ''
    });

    if (res.success) {
      setAternosRunning(true);
      setOciConfig(prev => ({ ...prev, aternosAutoWakeEnabled: true }));
      setStatusMsg({ type: 'success', text: `Wake-on-Join proxy active on :${listenPort} -> ${host}:${aternosPort}` });
    } else {
      setStatusMsg({ type: 'error', text: res.message || 'Failed to start Wake-on-Join proxy.' });
    }
  };

  const handleStopAternosProxy = async () => {
    await window.mcServerAPI.stopAternosWakeProxy();
    setAternosRunning(false);
    setOciConfig(prev => ({ ...prev, aternosAutoWakeEnabled: false }));
    setStatusMsg({ type: 'info', text: 'Aternos Wake-on-Join proxy stopped.' });
  };

  const regions = [
    'us-ashburn-1', 'us-phoenix-1', 'us-sanjose-1', 'us-chicago-1',
    'eu-frankfurt-1', 'eu-amsterdam-1', 'uk-london-1',
    'ap-mumbai-1', 'ap-hyderabad-1', 'ap-tokyo-1', 'ap-seoul-1', 'ap-sydney-1',
    'sa-saopaulo-1', 'me-dubai-1'
  ];

  const currentPort = ociConfig.instancePort || server?.port || 25565;
  const requiredJavaMajor = server && server.engine !== 'bedrock'
    ? getRequiredJavaMajor(server.mcVersion)
    : 21;
  const generatedIptablesCommand = `sudo iptables -I INPUT 1 -p tcp --dport ${currentPort} -j ACCEPT && sudo iptables -I INPUT 1 -p udp --dport ${currentPort} -j ACCEPT && sudo netfilter-persistent save`;
  const awsSgCommand = `aws ec2 authorize-security-group-ingress --group-id <SG_ID> --protocol tcp --port ${currentPort} --cidr 0.0.0.0/0; aws ec2 authorize-security-group-ingress --group-id <SG_ID> --protocol udp --port ${currentPort} --cidr 0.0.0.0/0`;
  const gcpFirewallCommand = `gcloud compute firewall-rules create obsiforge-mc-${currentPort} --project=${ociConfig.gcpProjectId || 'YOUR_PROJECT_ID'} --allow=tcp:${currentPort},udp:${currentPort} --direction=INGRESS --source-ranges=0.0.0.0/0`;
  const azureNsgCommand = `az network nsg rule create --resource-group ${ociConfig.azureResourceGroup || 'obsiforge-rg'} --nsg-name <NSG_NAME> --name AllowMinecraft${currentPort} --priority 1000 --protocol '*' --destination-port-ranges ${currentPort} --access Allow`;

  const generatedFullBashScript = `#!/bin/bash
set -e
echo "Initiating ObsiForge 24/7 Minecraft Node setup (Port ${currentPort}, Java ${requiredJavaMajor})..."
sudo apt update && sudo apt install -y wget curl gnupg iptables-persistent ufw
REQUIRED_JAVA=${requiredJavaMajor}
CURRENT_JAVA=$(java -version 2>&1 | awk -F '"' '/version/ {print $2}' | awk -F. '{print ($1=="1"?$2:$1)}' || echo "0")
if ! command -v java &> /dev/null || [ "\${CURRENT_JAVA:-0}" -ne "$REQUIRED_JAVA" ]; then
  sudo mkdir -p /etc/apt/keyrings
  wget -O - https://packages.adoptium.net/artifactory/api/gpg/key/public | sudo tee /etc/apt/keyrings/adoptium.asc > /dev/null
  echo "deb [signed-by=/etc/apt/keyrings/adoptium.asc] https://packages.adoptium.net/artifactory/deb $(awk -F= '/^VERSION_CODENAME/{print$2}' /etc/os-release) main" | sudo tee /etc/apt/sources.list.d/adoptium.list > /dev/null
  sudo apt update && sudo apt install -y temurin-\${REQUIRED_JAVA}-jdk
fi
JAVA_BIN="/usr/lib/jvm/temurin-\${REQUIRED_JAVA}-jdk-$(dpkg --print-architecture)/bin/java"
if [ ! -x "$JAVA_BIN" ]; then
  JAVA_BIN=$(command -v java)
fi
${generatedIptablesCommand}
sudo mkdir -p /home/ubuntu/obsiforge/servers/active
sudo tee /etc/systemd/system/obsiforge-minecraft.service > /dev/null <<EOF
[Unit]
Description=ObsiForge 24/7 Minecraft Node
After=network.target
[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/obsiforge/servers/active
ExecStart=\${JAVA_BIN} -Xms${ociConfig.allocatedRamGb && ociConfig.allocatedRamGb > 4 ? Math.floor(ociConfig.allocatedRamGb / 2) : 2}G -Xmx${ociConfig.allocatedRamGb || 20}G -XX:+UseG1GC -jar server.jar nogui
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable obsiforge-minecraft
`;

  const handleDownloadSetupScript = () => {
    const blob = new Blob([generatedFullBashScript], { type: 'text/x-shellscript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `obsiforge_setup_${currentPort}.sh`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const getResolvedAddress = () => {
    if (ociConfig.tunnelAddress && ociConfig.tunnelAddress.trim()) {
      return cleanMinecraftAddress(ociConfig.tunnelAddress);
    }
    if (ociConfig.instanceIp && ociConfig.instanceIp.trim()) {
      const cleanIp = cleanMinecraftAddress(ociConfig.instanceIp);
      return currentPort === 25565 ? cleanIp : `${cleanIp}:${currentPort}`;
    }
    return `127.0.0.1:${currentPort}`;
  };

  const tailscaleCmd = `tailscale ip -4`;

  return (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)', gap: '16px', overflowY: 'auto' }}>
      {/* Unified Join Address Card */}
      <div className="cli-pane" style={{ padding: '16px 20px', gap: '12px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{
              background: 'var(--accent-soft)',
              border: '1px solid var(--accent-border)',
              padding: '10px',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <Globe size={22} color="var(--amethyst)" />
            </div>
            <div>
              <div className="text-muted" style={{ fontSize: '11px', fontWeight: 500 }}>
                Minecraft Join Address
              </div>
              <div style={{ fontSize: '20px', fontWeight: 600, color: 'var(--amethyst)', fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
                {getResolvedAddress()}
              </div>
            </div>
          </div>

          <button
            className="cli-btn"
            onClick={() => copyToClipboard(getResolvedAddress(), 'server_ip')}
          >
            {copiedKey === 'server_ip' ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedKey === 'server_ip' ? 'Copied' : 'Copy Address'}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '10px', flexWrap: 'wrap' }}>
          <span className="text-muted" style={{ fontSize: '12px', whiteSpace: 'nowrap' }}>
            Custom Domain / Tunnel:
          </span>
          <input
            type="text"
            className="cli-input"
            style={{ flex: 1, minWidth: '240px' }}
            placeholder="e.g. survival-node.a8f2.obsiforge.ply.gg or mc.mydomain.com"
            value={ociConfig.tunnelAddress || ''}
            onChange={(e) => setOciConfig(prev => ({ ...prev, tunnelAddress: cleanMinecraftAddress(e.target.value) }))}
          />
          <button type="button" className="cli-btn cli-btn-muted" onClick={handleSaveOciConfig}>
            <Save size={13} /> Save Address
          </button>
        </div>
      </div>

      {statusMsg && (
        <div style={{
          padding: '10px 14px',
          borderRadius: 'var(--radius-sm)',
          background: statusMsg.type === 'error' ? 'var(--error-soft)' : statusMsg.type === 'success' ? 'var(--primary-soft)' : 'var(--accent-soft)',
          border: '1px solid var(--border)',
          color: statusMsg.type === 'error' ? 'var(--error)' : statusMsg.type === 'success' ? 'var(--primary)' : 'var(--amethyst)',
          fontSize: '12px',
          flexShrink: 0
        }}>
          {statusMsg.text}
        </div>
      )}

      {/* Visual Hosting Environment Selector */}
      <div className="cli-pane" style={{ padding: '14px 16px', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Hosting Environment &amp; Migration
            </div>
            <div className="text-muted" style={{ fontSize: '11.5px' }}>
              Select where this server runs. Choosing a different environment opens the guided migration steps below.
            </div>
          </div>
          {server && (
            <span className="status-badge status-online">
              Current: {
                currentServerHost === 'oci' ? 'Oracle OCI' :
                  currentServerHost === 'aws' ? 'AWS EC2' :
                    currentServerHost === 'gcp' ? 'Google GCP' :
                      currentServerHost === 'azure' ? 'Azure VM' :
                        currentServerHost === 'aternos' ? 'Aternos' : 'Local Host'
              }
            </span>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
          {([
            { id: 'local', label: 'Local Host', hint: 'Run on this PC' },
            { id: 'oci', label: 'Oracle OCI', hint: 'Free 24/7 ARM VM' },
            { id: 'aws', label: 'AWS EC2', hint: 'Amazon Cloud VM' },
            { id: 'gcp', label: 'Google GCP', hint: 'Google Cloud VM' },
            { id: 'azure', label: 'Azure VM', hint: 'Microsoft Azure' },
            { id: 'aternos', label: 'Aternos', hint: 'Auto-Wake Proxy' }
          ] as Array<{ id: HostTab; label: string; hint: string }>).map((env) => {
            const isSelected = selectedHost === env.id;
            const isCurrent = Boolean(server) && currentServerHost === env.id;
            return (
              <button
                key={env.id}
                type="button"
                onClick={() => {
                  setSelectedHost(env.id);
                  setMigrationStep(1);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: isSelected ? '1px solid var(--accent-border)' : '1px solid var(--border)',
                  background: isSelected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'border-color 150ms ease, background 150ms ease'
                }}
              >
                <ProviderIcon provider={env.id} size={18} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{env.label}</span>
                    {isCurrent && (
                      <span style={{ fontSize: '9px', color: 'var(--primary)', fontWeight: 700 }}>ACTIVE</span>
                    )}
                  </div>
                  <div className="text-muted" style={{ fontSize: '10.5px' }}>{env.hint}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Guided 4-Step Migration Workflow when target differs from server's current host */}
      {server && selectedHost !== currentServerHost && (
        <div className="cli-pane" style={{ borderColor: 'var(--accent-border)', flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ color: 'var(--text-primary)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Zap size={14} color="var(--accent-light)" />
              Guided Migration: {currentServerHost.toUpperCase()} → {selectedHost.toUpperCase()}
            </span>
            <button
              type="button"
              className="cli-btn cli-btn-muted"
              style={{ padding: '2px 8px', fontSize: '10.5px' }}
              onClick={() => {
                setSelectedHost(currentServerHost);
                setMigrationStep(1);
              }}
            >
              Cancel Migration
            </button>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {/* Step Indicator */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
              {[
                { step: 1 as const, title: '1. Configure Target' },
                { step: 2 as const, title: '2. Export & Transfer' },
                { step: 3 as const, title: '3. Provision & Setup' },
                { step: 4 as const, title: '4. Switch & Cleanup' }
              ].map((s) => (
                <button
                  key={s.step}
                  type="button"
                  onClick={() => setMigrationStep(s.step)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    border: migrationStep === s.step ? '1px solid var(--accent-border)' : '1px solid var(--border)',
                    background: migrationStep === s.step ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    color: migrationStep === s.step ? 'var(--text-primary)' : 'var(--muted-text)',
                    fontSize: '11.5px',
                    fontWeight: migrationStep === s.step ? 700 : 500,
                    cursor: 'pointer',
                    textAlign: 'left'
                  }}
                >
                  {s.title}
                </button>
              ))}
            </div>

            {migrationStep === 1 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', background: 'var(--bg-elevated)', padding: '12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted-text)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Step 1:</strong> Fill in your {selectedHost.toUpperCase()} settings in the panel below, then continue.
                </div>
                <button type="button" className="cli-btn" onClick={async () => { await handleSaveOciConfig(); setMigrationStep(2); }}>
                  Save &amp; Next: Export Files →
                </button>
              </div>
            )}

            {migrationStep === 2 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'var(--bg-elevated)', padding: '12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted-text)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Step 2:</strong> Export a world &amp; server snapshot before switching environments so your progress is safe.
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="cli-btn cli-btn-secondary"
                    disabled={exportingWorld}
                    onClick={async () => {
                      if (!server) return;
                      setExportingWorld(true);
                      try {
                        const res = await window.mcServerAPI.exportWorldSave(server.id);
                        if (res.success && res.filePath) {
                          setMigrationExportedPath(res.filePath);
                          setStatusMsg({ type: 'success', text: `World backup exported to: ${res.filePath}` });
                        } else {
                          const bk = await window.mcServerAPI.createBackup(server.id, 'pre-migration');
                          if (bk.success) {
                            setMigrationExportedPath(bk.fileName);
                            setStatusMsg({ type: 'success', text: `Backup created: ${bk.fileName}` });
                          }
                        }
                      } finally {
                        setExportingWorld(false);
                      }
                    }}
                  >
                    <Download size={13} /> {exportingWorld ? 'Exporting...' : 'Export World Backup (.zip)'}
                  </button>
                  <button type="button" className="cli-btn" onClick={() => setMigrationStep(3)}>
                    Next: Setup Target →
                  </button>
                </div>
                {migrationExportedPath && (
                  <div className="text-primary" style={{ fontSize: '11.5px' }}>
                    Exported: <code>{migrationExportedPath}</code>
                  </div>
                )}
              </div>
            )}

            {migrationStep === 3 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'var(--bg-elevated)', padding: '12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted-text)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Step 3:</strong> Provision your {selectedHost.toUpperCase()} environment (installs Java {requiredJavaMajor}, opens port {currentPort}, and configures the server).
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {['oci', 'aws', 'gcp', 'azure'].includes(selectedHost) && (
                    <button type="button" className="cli-btn cli-btn-secondary" onClick={handleDownloadSetupScript}>
                      <Download size={13} /> Download Setup Script (Java {requiredJavaMajor})
                    </button>
                  )}
                  {selectedHost === 'aternos' && (
                    <button type="button" className="cli-btn cli-btn-secondary" onClick={() => window.mcServerAPI.openExternalUrl('https://aternos.org/create/')}>
                      <ExternalLink size={13} /> Open Aternos Server Setup
                    </button>
                  )}
                  <button type="button" className="cli-btn" onClick={() => setMigrationStep(4)}>
                    Next: Switch &amp; Cleanup →
                  </button>
                </div>
              </div>
            )}

            {migrationStep === 4 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', background: 'var(--bg-elevated)', padding: '12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted-text)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Step 4:</strong> Switch this server to <strong>{selectedHost.toUpperCase()}</strong> and optionally remove the old local server files.
                </div>
                {currentServerHost === 'local' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-primary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={deleteLocalAfterMigrate}
                      onChange={(e) => setDeleteLocalAfterMigrate(e.target.checked)}
                    />
                    <span>Delete local server files from this PC after migration (recommended once backed up)</span>
                  </label>
                )}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="cli-btn"
                    disabled={completingMigration}
                    onClick={async () => {
                      if (!server) return;
                      setCompletingMigration(true);
                      try {
                        await handleSaveOciConfig();
                        if (deleteLocalAfterMigrate && currentServerHost === 'local') {
                          await window.mcServerAPI.deleteServer(server.id);
                          setStatusMsg({ type: 'success', text: `Migrated to ${selectedHost.toUpperCase()} and removed local server files.` });
                        } else {
                          await updateServerFields({
                            hostService: selectedHost as any,
                            ...(ociConfig.tunnelAddress ? { tunnelAddress: cleanMinecraftAddress(ociConfig.tunnelAddress) } : {})
                          });
                          setStatusMsg({ type: 'success', text: `Server switched to ${selectedHost.toUpperCase()} successfully.` });
                        }
                        setMigrationStep(1);
                      } catch (err: any) {
                        notifyError(`Migration error: ${err.message || err}`);
                      } finally {
                        setCompletingMigration(false);
                      }
                    }}
                  >
                    <Check size={13} /> {completingMigration ? 'Applying...' : `Complete Migration to ${selectedHost.toUpperCase()}`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {selectedHost === 'local' && (
        <div className="cli-pane" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0 }}>
          <div style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
            How players connect to this Local Server
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px' }}>
            {([
              { id: 'none', label: 'Local Network Only', desc: 'Same Wi-Fi / LAN or localhost' },
              { id: 'tailscale', label: 'Tailscale VPN', desc: 'Private encrypted mesh for friends' },
              { id: 'playit', label: 'Playit.gg Public Tunnel', desc: 'Public domain without port forwarding' }
            ] as const).map((opt) => {
              const active = selectedNetworkAccess === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setSelectedNetworkAccess(opt.id);
                    updateServerFields({ networkAccess: opt.id, hostService: 'local' });
                  }}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: active ? '1px solid var(--accent-border)' : '1px solid var(--border)',
                    background: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    textAlign: 'left',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ fontSize: '12px', fontWeight: 700 }}>{opt.label}</div>
                  <div className="text-muted" style={{ fontSize: '11px', marginTop: '2px' }}>{opt.desc}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Local network only: show only local hosting details */}
      {selectedHost === 'local' && selectedNetworkAccess === 'none' && (
        <div className="cli-pane" style={{ padding: '14px 16px', gap: '10px', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 600 }}>Local Network Hosting</div>
              <div className="text-muted" style={{ fontSize: '12px' }}>
                Players on this PC or the same local network can connect with <code>localhost:{currentPort}</code> or this PC's LAN IP. Use UPnP only if you want to open the router port for players outside your network.
              </div>
            </div>
            <button
              type="button"
              className="cli-btn cli-btn-muted"
              onClick={async () => {
                setStatusMsg({ type: 'info', text: `Attempting UPnP router port forward for TCP/UDP ${currentPort}...` });
                const res = await window.mcServerAPI.forwardPortUpnp(currentPort);
                setStatusMsg({ type: res.success ? 'success' : 'error', text: res.message || 'UPnP finished.' });
              }}
            >
              <Zap size={13} /> UPnP Auto-Forward :{currentPort}
            </button>
          </div>
        </div>
      )}

      {/* Tailscale-only Server View */}
      {selectedHost === 'local' && selectedNetworkAccess === 'tailscale' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ProviderIcon provider="tailscale" size={14} /> Tailscale Mesh VPN
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <p className="text-muted" style={{ fontSize: '12px', margin: 0 }}>
              Connect friends over your encrypted WireGuard Tailnet without opening public router ports.
            </p>
            <div style={{ padding: '10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-input)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: tailscaleStatus?.connected ? 'var(--primary)' : 'var(--text-primary)' }}>
                    {tailscaleStatus?.message || 'Checking whether Tailscale is installed…'}
                  </div>
                  {tailscaleStatus?.ip && (
                    <div className="text-muted" style={{ fontSize: '11px', marginTop: '4px' }}>
                      Tailnet IP: <strong>{tailscaleStatus.ip}</strong>
                      {tailscaleStatus.dnsName ? ` · MagicDNS: ${tailscaleStatus.dnsName}` : ''}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  {tailscaleStatus?.installed && !tailscaleStatus?.connected && (
                    <button
                      type="button"
                      className="cli-btn"
                      disabled={connectingTailscale}
                      onClick={async () => {
                        setConnectingTailscale(true);
                        try {
                          const res = await window.mcServerAPI.connectTailscale(ociConfig.tailscaleAuthKey || undefined);
                          if (res.status) {
                            setTailscaleStatus(res.status);
                            if (res.status.connected) {
                              setOciConfig(prev => ({
                                ...prev,
                                tailscaleIp: prev.tailscaleIp || res.status?.ip || '',
                                tailscaleHostname: prev.tailscaleHostname || res.status?.dnsName || ''
                              }));
                            }
                          }
                          setStatusMsg({ type: res.success ? 'success' : 'error', text: res.message });
                        } finally {
                          setConnectingTailscale(false);
                        }
                      }}
                    >
                      {connectingTailscale ? 'Connecting…' : 'Connect Tailscale'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="cli-btn cli-btn-muted"
                    onClick={() => window.mcServerAPI.getTailscaleStatus().then((st) => {
                      setTailscaleStatus(st);
                      if (st?.connected) {
                        setOciConfig(prev => ({
                          ...prev,
                          tailscaleIp: prev.tailscaleIp || st.ip || '',
                          tailscaleHostname: prev.tailscaleHostname || st.dnsName || ''
                        }));
                      }
                    })}
                  >
                    Refresh
                  </button>
                </div>
              </div>

              {tailscaleStatus && !tailscaleStatus.installed && <div style={{ marginTop: '8px' }}>
                <div className="text-muted" style={{ fontSize: '11px', marginBottom: '5px' }}>Install command for {tailscaleStatus.platform === 'darwin' ? 'macOS' : tailscaleStatus.platform === 'win32' ? 'Windows' : 'Linux'}:</div>
                <code style={{ display: 'block', padding: '8px', overflowWrap: 'anywhere' }}>{tailscaleStatus.installCommand}</code>
                {tailscaleStatus.platform === 'darwin' && <div className="text-muted" style={{ fontSize: '11px', marginTop: '5px' }}>After installation, open the Tailscale app and click Connect Tailscale above.</div>}
              </div>}

              {tailscaleStatus?.installed && !tailscaleStatus.connected && (
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div className="text-muted" style={{ fontSize: '11px' }}>
                    Click <strong>Connect Tailscale</strong> to sign in directly, or paste an optional Tailscale Auth Key below for instant headless join:
                  </div>
                  <input
                    type="password"
                    className="cli-input"
                    placeholder="Optional Auth Key (tskey-auth-...)"
                    value={ociConfig.tailscaleAuthKey || ''}
                    onChange={(e) => setOciConfig({ ...ociConfig, tailscaleAuthKey: e.target.value.trim() })}
                  />
                </div>
              )}

              {tailscaleStatus?.connected && tailscaleStatus.peers && tailscaleStatus.peers.length > 0 && (
                <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                  <div className="text-muted" style={{ fontSize: '11px', marginBottom: '4px' }}>
                    Connected Tailnet Devices ({tailscaleStatus.peers.filter(p => p.online).length} online / {tailscaleStatus.peers.length} total):
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {tailscaleStatus.peers.slice(0, 8).map((peer, idx) => (
                      <span
                        key={`${peer.hostName}-${idx}`}
                        style={{
                          fontSize: '11px',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          border: '1px solid var(--border)',
                          background: peer.online ? 'var(--primary-soft)' : 'transparent',
                          color: peer.online ? 'var(--primary)' : 'var(--text-muted)'
                        }}
                      >
                        {peer.online ? '● ' : '○ '}{peer.hostName}{peer.ip ? ` (${peer.ip})` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              <strong>How friends join:</strong> Devices signed into the <strong>same Tailscale account / Auth Key</strong> connect automatically with no admin panel needed. If your friends use their <strong>own separate Tailscale accounts</strong>, Tailscale requires sharing this machine once in{' '}
              <a
                href="https://login.tailscale.com/admin/machines"
                onClick={(e) => { e.preventDefault(); window.mcServerAPI.openExternalUrl?.('https://login.tailscale.com/admin/machines'); }}
                style={{ color: 'var(--accent)', textDecoration: 'underline' }}
              >
                Tailscale Machines
              </a>
              {' '}— or switch to <strong>Playit.gg</strong> above if you want friends to join without Tailscale or invites.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <input type="text" className="cli-input" placeholder="Tailscale IP (100.x.y.z)" value={ociConfig.tailscaleIp || ''} onChange={(e) => setOciConfig({ ...ociConfig, tailscaleIp: e.target.value.trim() })} />
              <input type="text" className="cli-input" placeholder="MagicDNS (mc.tailnet.ts.net)" value={ociConfig.tailscaleHostname || ''} onChange={(e) => setOciConfig({ ...ociConfig, tailscaleHostname: cleanMinecraftAddress(e.target.value) })} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '7px 10px', gap: '8px' }}>
              <code style={{ flex: 1, fontSize: '11px', overflowX: 'auto', whiteSpace: 'nowrap' }}>{tailscaleCmd}</code>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '3px 8px', fontSize: '11px' }} onClick={() => copyToClipboard(tailscaleCmd, 'ts_cmd')}>
                {copiedKey === 'ts_cmd' ? <Check size={12} /> : <Copy size={12} />} Copy
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="cli-btn"
                onClick={() => {
                  const addr = ociConfig.tailscaleHostname || ociConfig.tailscaleIp;
                  if (!addr) {
                    setStatusMsg({ type: 'error', text: 'Enter a Tailscale IP or MagicDNS hostname first.' });
                    return;
                  }
                  const finalAddr = currentPort === 25565 ? addr : `${addr}:${currentPort}`;
                  const updated = { ...ociConfig, tunnelAddress: finalAddr };
                  setOciConfig(updated);
                  neonAuth.saveOciConfig(updated).then((ok) => {
                    if (ok && onConfigUpdated) onConfigUpdated(updated);
                    if (ok) updateServerFields({ hostService: 'local', networkAccess: 'tailscale', tunnelAddress: finalAddr });
                    setStatusMsg({ type: ok ? 'success' : 'error', text: ok ? `Tailscale address ${finalAddr} set as active server IP.` : 'Failed saving Tailscale address.' });
                  });
                }}
              >
                <Network size={13} /> Use Tailscale as Server IP
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Playit.gg-only Server View */}
      {selectedHost === 'local' && selectedNetworkAccess === 'playit' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ShieldCheck size={14} color="var(--amethyst)" /> Playit.gg Tunnel
            </span>
            <span className={`status-badge ${playitRunning ? 'status-online' : 'status-stopped'}`}>
              {playitRunning ? 'Active' : 'Standby'}
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <p className="text-muted" style={{ fontSize: '12px', margin: 0 }}>
              Creates a public tunnel to your local Minecraft server on port {currentPort} without router port forwarding.
            </p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {!playitRunning ? (
                <button type="button" className="cli-btn" onClick={handleStartPlayit}>
                  <Play size={13} /> Start Playit Agent
                </button>
              ) : (
                <button type="button" className="cli-btn cli-btn-danger" onClick={handleStopPlayit}>
                  <Square size={13} /> Stop Agent
                </button>
              )}
              <a href="https://playit.gg/download" target="_blank" rel="noreferrer" className="cli-btn cli-btn-muted">
                <ExternalLink size={13} /> Download CLI
              </a>
            </div>
            <div className="text-muted" style={{ fontSize: '11.5px' }}>
              For Bedrock / Crossplay, also map UDP port 19132 in Playit.gg.
            </div>
            {playitLogs.length > 0 && (
              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px', maxHeight: '90px', overflowY: 'auto', fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--muted-text)' }}>
                {playitLogs.map((l, i) => <div key={i}>{l}</div>)}
              </div>
            )}
          </div>
        </div>
      )}

      {selectedHost === 'aternos' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <Power size={14} color={aternosRunning ? 'var(--primary)' : 'var(--amethyst)'} />
              Aternos Auto-Wake Proxy
            </span>
            <span className={`status-badge ${aternosRunning ? 'status-online' : 'status-stopped'}`}>
              {aternosRunning ? 'Listening' : 'Standby'}
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p className="text-muted" style={{ fontSize: '12px', margin: 0 }}>
              When a player tries to join, ObsiForge checks if your server is online, forwards them if reachable, or automatically starts your server / triggers your wake webhook if sleeping.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>
                  Aternos Address (leave blank for local server)
                </label>
                <input type="text" className="cli-input" placeholder="e.g. myworld.aternos.me" value={ociConfig.aternosAddress || ''} onChange={(e) => setOciConfig({ ...ociConfig, aternosAddress: cleanMinecraftAddress(e.target.value) })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Proxy Listen Port</label>
                <input type="number" className="cli-input" value={ociConfig.aternosWakePort || currentPort} onChange={(e) => setOciConfig({ ...ociConfig, aternosWakePort: parseInt(e.target.value, 10) || 25565 })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Wake Webhook URL (Optional)</label>
                <input type="text" className="cli-input" placeholder="https://..." value={ociConfig.aternosWakeWebhook || ''} onChange={(e) => setOciConfig({ ...ociConfig, aternosWakeWebhook: e.target.value.trim() })} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {!aternosRunning ? (
                <button type="button" className="cli-btn" onClick={handleStartAternosProxy}>
                  <Play size={13} /> Arm Wake-on-Join
                </button>
              ) : (
                <button type="button" className="cli-btn cli-btn-danger" onClick={handleStopAternosProxy}>
                  <Square size={13} /> Stop Wake Proxy
                </button>
              )}
              <button
                type="button"
                className="cli-btn cli-btn-secondary"
                onClick={() => window.mcServerAPI.openExternalUrl('https://aternos.org/create/')}
              >
                <ExternalLink size={13} /> Create Aternos Server
              </button>
              <button type="button" className="cli-btn cli-btn-muted" onClick={handleSaveOciConfig}>
                <Save size={13} /> Save Settings
              </button>
            </div>
            {aternosLogs.length > 0 && (
              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px', maxHeight: '120px', overflowY: 'auto', fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--muted-text)' }}>
                {aternosLogs.map((l, i) => <div key={i}>{l}</div>)}
              </div>
            )}
          </div>
        </div>
      )}

      {selectedHost === 'aws' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ProviderIcon provider="aws" size={14} /> AWS EC2 Setup
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>EC2 Public IP / DNS</label>
                <input type="text" className="cli-input" placeholder="e.g. 54.120.42.19" value={ociConfig.instanceIp} onChange={(e) => setOciConfig({ ...ociConfig, instanceIp: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>AWS Region</label>
                <input type="text" className="cli-input" placeholder="us-east-1" value={ociConfig.region} onChange={(e) => setOciConfig({ ...ociConfig, region: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Instance Type</label>
                <select className="cli-select" style={{ width: '100%' }} value={ociConfig.awsInstanceType || 't3.large'} onChange={(e) => setOciConfig({ ...ociConfig, awsInstanceType: e.target.value })}>
                  <option value="t3.medium">t3.medium (4 GB RAM)</option>
                  <option value="t3.large">t3.large (8 GB RAM)</option>
                  <option value="m7i-flex.large">m7i-flex.large (8 GB RAM)</option>
                  <option value="m6i.large">m6i.large (8 GB RAM)</option>
                  <option value="m7i.large">m7i.large (8 GB RAM)</option>
                  <option value="c6g.xlarge">c6g.xlarge Graviton (8 GB RAM)</option>
                  <option value="c7i.large">c7i.large (4 GB RAM)</option>
                  <option value="r6i.large">r6i.large (16 GB RAM)</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Allocated RAM (GB)</label>
                <input type="number" className="cli-input" min={1} max={128} value={ociConfig.allocatedRamGb || 8} onChange={(e) => setOciConfig({ ...ociConfig, allocatedRamGb: parseInt(e.target.value, 10) || 8 })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>SSH Username</label>
                <input type="text" className="cli-input" placeholder="ubuntu (or ec2-user)" value={ociConfig.awsSshUser ?? 'ubuntu'} onChange={(e) => setOciConfig({ ...ociConfig, awsSshUser: e.target.value })} />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>SSH Private Key (.pem)</label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input type="text" className="cli-input" style={{ flex: 1 }} placeholder="Path to minecraft.pem" value={ociConfig.awsSshKeyPath || ''} onChange={(e) => setOciConfig({ ...ociConfig, awsSshKeyPath: e.target.value })} />
                  <button
                    type="button"
                    className="cli-btn cli-btn-muted"
                    onClick={async () => {
                      const res = await window.mcServerAPI?.selectPemFile?.();
                      if (res?.success && res.filePath) {
                        setOciConfig(prev => ({ ...prev, awsSshKeyPath: res.filePath }));
                      }
                    }}
                  >
                    Browse .pem
                  </button>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px', gap: '8px' }}>
              <code style={{ flex: 1, fontSize: '11px', color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'nowrap' }}>{awsSgCommand}</code>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 9px', fontSize: '11px' }} onClick={() => copyToClipboard(awsSgCommand, 'aws_sg')}>
                {copiedKey === 'aws_sg' ? <Check size={12} /> : <Copy size={12} />} Copy
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="cli-btn" onClick={handleSaveOciConfig}><Save size={13} /> Save AWS Config</button>
            </div>
          </div>
        </div>
      )}

      {selectedHost === 'gcp' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ProviderIcon provider="gcp" size={14} /> Google Cloud Compute Engine Setup
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>GCP Project ID</label>
                <input type="text" className="cli-input" placeholder="my-minecraft-project" value={ociConfig.gcpProjectId || ''} onChange={(e) => setOciConfig({ ...ociConfig, gcpProjectId: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Zone</label>
                <input type="text" className="cli-input" placeholder="us-central1-a" value={ociConfig.gcpZone || 'us-central1-a'} onChange={(e) => setOciConfig({ ...ociConfig, gcpZone: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>External VM IP</label>
                <input type="text" className="cli-input" placeholder="e.g. 34.118.22.10" value={ociConfig.instanceIp} onChange={(e) => setOciConfig({ ...ociConfig, instanceIp: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Machine Type</label>
                <select className="cli-select" style={{ width: '100%' }} value={ociConfig.gcpMachineType || 'e2-standard-2'} onChange={(e) => setOciConfig({ ...ociConfig, gcpMachineType: e.target.value })}>
                  <option value="e2-medium">e2-medium (4 GB RAM)</option>
                  <option value="e2-standard-2">e2-standard-2 (8 GB RAM)</option>
                  <option value="e2-standard-4">e2-standard-4 (16 GB RAM)</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px', gap: '8px' }}>
              <code style={{ flex: 1, fontSize: '11px', color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'nowrap' }}>{gcpFirewallCommand}</code>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 9px', fontSize: '11px' }} onClick={() => copyToClipboard(gcpFirewallCommand, 'gcp_fw')}>
                {copiedKey === 'gcp_fw' ? <Check size={12} /> : <Copy size={12} />} Copy
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="cli-btn" onClick={handleSaveOciConfig}><Save size={13} /> Save GCP Config</button>
            </div>
          </div>
        </div>
      )}

      {selectedHost === 'azure' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ProviderIcon provider="azure" size={14} /> Microsoft Azure VM Setup
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Resource Group</label>
                <input type="text" className="cli-input" placeholder="obsiforge-rg" value={ociConfig.azureResourceGroup || ''} onChange={(e) => setOciConfig({ ...ociConfig, azureResourceGroup: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Location</label>
                <input type="text" className="cli-input" placeholder="eastus" value={ociConfig.azureLocation || 'eastus'} onChange={(e) => setOciConfig({ ...ociConfig, azureLocation: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Public IP</label>
                <input type="text" className="cli-input" placeholder="e.g. 20.84.110.5" value={ociConfig.instanceIp} onChange={(e) => setOciConfig({ ...ociConfig, instanceIp: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>VM Size</label>
                <select className="cli-select" style={{ width: '100%' }} value={ociConfig.azureVmSize || 'Standard_D2s_v5'} onChange={(e) => setOciConfig({ ...ociConfig, azureVmSize: e.target.value })}>
                  <option value="Standard_B2s">Standard_B2s (4 GB RAM)</option>
                  <option value="Standard_B2ms">Standard_B2ms (8 GB RAM)</option>
                  <option value="Standard_D2s_v5">Standard_D2s_v5 (8 GB RAM)</option>
                  <option value="Standard_D4s_v5">Standard_D4s_v5 (16 GB RAM)</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px', gap: '8px' }}>
              <code style={{ flex: 1, fontSize: '11px', color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'nowrap' }}>{azureNsgCommand}</code>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 9px', fontSize: '11px' }} onClick={() => copyToClipboard(azureNsgCommand, 'azure_nsg')}>
                {copiedKey === 'azure_nsg' ? <Check size={12} /> : <Copy size={12} />} Copy
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="cli-btn" onClick={handleSaveOciConfig}><Save size={13} /> Save Azure Config</button>
            </div>
          </div>
        </div>
      )}

      {selectedHost === 'oci' && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <ProviderIcon provider="oci" size={14} /> Oracle Cloud Infrastructure (OCI)
            </span>
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Instance Tier</label>
                <select
                  className="cli-select"
                  style={{ width: '100%' }}
                  value={ociConfig.cloudTier || 'ampere_a1'}
                  onChange={(e) => {
                    const tier = e.target.value;
                    if (tier === 'ampere_a1') setOciConfig({ ...ociConfig, cloudTier: tier, allocatedRamGb: 24, allocatedCpus: 4 });
                    else if (tier === 'amd_micro') setOciConfig({ ...ociConfig, cloudTier: tier, allocatedRamGb: 1, allocatedCpus: 1 });
                    else setOciConfig({ ...ociConfig, cloudTier: tier });
                  }}
                >
                  <option value="ampere_a1">Always Free Ampere A1 (4 OCPUs / 24 GB)</option>
                  <option value="amd_micro">Always Free AMD Micro (1 OCPU / 1 GB)</option>
                  <option value="custom">Custom Compute Instance</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Region</label>
                <select className="cli-select" style={{ width: '100%' }} value={ociConfig.region} onChange={(e) => setOciConfig({ ...ociConfig, region: e.target.value })}>
                  {regions.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Public IPv4</label>
                <input type="text" className="cli-input" placeholder="e.g. 129.153.44.12" value={ociConfig.instanceIp} onChange={(e) => setOciConfig({ ...ociConfig, instanceIp: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Tenancy OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.tenancy.oc1..." value={ociConfig.tenancyOcid} onChange={(e) => setOciConfig({ ...ociConfig, tenancyOcid: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>User OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.user.oc1..." value={ociConfig.userOcid} onChange={(e) => setOciConfig({ ...ociConfig, userOcid: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Compartment OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.compartment.oc1..." value={ociConfig.compartmentOcid} onChange={(e) => setOciConfig({ ...ociConfig, compartmentOcid: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>API Key Fingerprint</label>
                <input type="text" className="cli-input" placeholder="20:3b:97:13..." value={ociConfig.fingerprint} onChange={(e) => setOciConfig({ ...ociConfig, fingerprint: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Private Key (PEM)</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input type={showPrivateKey ? 'text' : 'password'} className="cli-input" placeholder="-----BEGIN RSA PRIVATE KEY-----" value={ociConfig.privateKeyPem} onChange={(e) => setOciConfig({ ...ociConfig, privateKeyPem: e.target.value })} />
                  <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '0 10px' }} onClick={() => setShowPrivateKey(!showPrivateKey)} aria-label="Toggle Private Key">
                    {showPrivateKey ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cli-btn cli-btn-muted"
                onClick={async () => {
                  const subnetId = await customPrompt('Enter OCI Subnet OCID:', { title: 'Launch OCI Instance', placeholder: 'ocid1.subnet.oc1...' });
                  if (!subnetId) return;
                  const imageId = await customPrompt('Enter OCI Ubuntu Image OCID:', { title: 'Launch OCI Instance', placeholder: 'ocid1.image.oc1...' });
                  if (!imageId) return;
                  setStatusMsg({ type: 'info', text: 'Signing OCI REST request & launching Compute Instance...' });
                  const res = await window.mcServerAPI.launchOciInstance({
                    tenancyOcid: ociConfig.tenancyOcid,
                    userOcid: ociConfig.userOcid,
                    compartmentOcid: ociConfig.compartmentOcid,
                    fingerprint: ociConfig.fingerprint,
                    region: ociConfig.region,
                    privateKeyPem: ociConfig.privateKeyPem,
                    ocpus: ociConfig.allocatedCpus || 4,
                    memoryInGBs: ociConfig.allocatedRamGb || 24,
                    subnetId,
                    imageId
                  });
                  setStatusMsg({ type: res.success ? 'success' : 'error', text: res.message || 'Done.' });
                }}
              >
                <Zap size={13} /> Launch OCI Instance
              </button>
              <button type="button" className="cli-btn" onClick={handleSaveOciConfig}>
                <Save size={13} /> Save OCI Config
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Linux 24/7 Systemd & Firewall Script (Cloud VMs only) */}
      {['oci', 'aws', 'gcp', 'azure'].includes(selectedHost) && (
        <div className="cli-pane" style={{ flexShrink: 0 }}>
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
              <Terminal size={14} color="var(--amethyst)" /> Linux 24/7 Systemd &amp; Firewall Script
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '3px 9px', fontSize: '11px' }} onClick={handleDownloadSetupScript}>
                <Download size={12} /> Download .sh
              </button>
              <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '3px 9px', fontSize: '11px' }} onClick={() => setShowScript(!showScript)}>
                {showScript ? 'Hide Script' : 'View Script'}
              </button>
            </div>
          </div>
          {showScript && (
            <div style={{ padding: '12px 16px' }}>
              <textarea className="cli-input" style={{ minHeight: '140px', fontFamily: 'var(--font-mono)', fontSize: '11px' }} readOnly value={generatedFullBashScript} />
            </div>
          )}
        </div>
      )}

      <OciApiKeyRequiredModal
        isOpen={showApiKeyModal}
        onClose={() => setShowApiKeyModal(false)}
        functionName="Oracle Cloud Configuration"
      />
    </div>
  );
};
