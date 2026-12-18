import React, { useState, useEffect } from 'react';
import { X, Download } from 'lucide-react';
import { ENDPOINTS } from '../config/endpoints';
import { ProviderIcon } from './ProviderIcons';
import { notifyError } from '../utils/toast';
import { neonAuth } from '../services/neonAuth';

interface CreateServerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (config: any) => Promise<void>;
  onRequestCredentials: (provider: string) => void;
  maxCloudRam?: number;
  initialHostService?: 'local' | 'oci' | 'aws' | 'gcp' | 'azure' | 'aternos' | 'tailscale';
}

export const CreateServerModal: React.FC<CreateServerModalProps> = ({
  isOpen,
  onClose,
  onCreate,
  onRequestCredentials,
  maxCloudRam = 24,
  initialHostService = 'local'
}) => {
  const [name, setName] = useState('NODE_SURVIVAL_01');
  const [engine, setEngine] = useState<'paper' | 'purpur' | 'fabric' | 'vanilla' | 'forge' | 'neoforge' | 'bedrock'>('paper');
  const [mcVersion, setMcVersion] = useState('Latest Release (Auto-Detect: 1.21.4)');
  const [versions, setVersions] = useState<string[]>([
    'Latest Release (Auto-Detect: 1.21.4)',
    '1.21.4',
    '1.21.1',
    '1.20.4',
    '1.20.1',
    '1.19.4',
    '1.18.2',
    '1.16.5',
    '1.12.2'
  ]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [port, setPort] = useState(25565);
  const [minRam, setMinRam] = useState(2);
  const [maxRam, setMaxRam] = useState(Math.min(8, maxCloudRam));
  const [onlineMode, setOnlineMode] = useState(false);
  const [serverMode, setServerMode] = useState<'survival' | 'creative' | 'adventure' | 'hardcore' | 'spectator'>('survival');
  const [hostService, setHostService] = useState<'local' | 'oci' | 'aws' | 'gcp' | 'azure' | 'aternos'>(initialHostService === 'tailscale' ? 'local' : initialHostService);
  const [networkAccess, setNetworkAccess] = useState<'none' | 'tailscale' | 'playit'>('none');
  const [tailscaleCreateStatus, setTailscaleCreateStatus] = useState<{ installed: boolean; connected: boolean; ip: string | null; platform: string; installCommand: string; message: string } | null>(null);
  const [selectedStarterMods, setSelectedStarterMods] = useState<string[]>([]);
  const [modpackUrl, setModpackUrl] = useState('');
  const [downloadEngine, setDownloadEngine] = useState(true);
  const [seed, setSeed] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [javaStatus, setJavaStatus] = useState('Java runtime will be checked for this Minecraft version during setup.');
  const [localRamLimit, setLocalRamLimit] = useState(2);
  const [localMemoryInfo, setLocalMemoryInfo] = useState<{ totalMem: number; freeMem: number; cpus: number } | null>(null);
  const effectiveRamLimit = hostService === 'local' ? localRamLimit : maxCloudRam;

  useEffect(() => { if (isOpen) setWizardStep(0); }, [isOpen]);

  useEffect(() => {
    if (!isOpen || hostService !== 'local' || networkAccess !== 'tailscale') return;
    window.mcServerAPI.getTailscaleStatus().then(setTailscaleCreateStatus).catch(() => setTailscaleCreateStatus(null));
  }, [isOpen, hostService, networkAccess]);

  useEffect(() => {
    if (!isOpen || hostService !== 'local' || !window.mcServerAPI?.getSystemInfo) return;
    let cancelled = false;
    window.mcServerAPI.getSystemInfo().then(info => {
      if (cancelled) return;
      setLocalMemoryInfo({ totalMem: info.totalMem, freeMem: info.freeMem, cpus: info.cpus });
      // Leave memory for Windows, ObsiForge, Java overhead and background apps.
      const safeCap = Math.max(1, Math.min(info.totalMem - 2, info.freeMem - 1));
      setLocalRamLimit(safeCap);
      setMaxRam(current => Math.min(Math.max(1, current), safeCap));
      setMinRam(current => Math.min(current, Math.max(1, safeCap)));
    }).catch(error => console.warn('Unable to inspect local memory:', error));
    return () => { cancelled = true; };
  }, [isOpen, hostService]);

  const handleGenerateRandomSeed = () => {
    const sign = Math.random() > 0.5 ? '' : '-';
    const randPart = Math.floor(Math.random() * 8999999999999999 + 1000000000000000).toString();
    setSeed(`${sign}${randPart}`);
  };

  // Fetch live versions dynamically from official APIs whenever the engine changes
  useEffect(() => {
    let isCancelled = false;

    async function fetchLiveVersions() {
      setLoadingVersions(true);
      try {
        if (engine === 'paper') {
          const res = await fetch(ENDPOINTS.PAPER_API);
          const data = await res.json();
          if (!isCancelled && data.versions && Array.isArray(data.versions)) {
            const list = [...data.versions].reverse();
            setVersions([`Latest Release (Auto-Detect: ${list[0]})`, ...list]);
          }
        } else if (engine === 'purpur') {
          const res = await fetch(ENDPOINTS.PURPUR_API);
          const data = await res.json();
          if (!isCancelled && data.versions && Array.isArray(data.versions)) {
            const list = [...data.versions].reverse();
            setVersions([`Latest Release (Auto-Detect: ${list[0]})`, ...list]);
          }
        } else if (engine === 'fabric') {
          const res = await fetch(`${ENDPOINTS.FABRIC_META}/game`);
          const data = await res.json();
          if (!isCancelled && Array.isArray(data)) {
            const stable = data.filter((v: any) => v.stable).map((v: any) => v.version);
            setVersions([`Latest Release (Auto-Detect: ${stable[0]})`, ...stable]);
          }
        } else if (engine === 'bedrock') {
          if (!isCancelled) {
            const bedrockVersions = ['Latest Release (Auto-Detect: 1.21.51.02)', '1.21.51.02', '1.21.44.01', '1.21.31.04'];
            setVersions(bedrockVersions);
            setMcVersion(bedrockVersions[0]);
          }
        } else {
          // Vanilla / Mojang manifest
          const res = await fetch(ENDPOINTS.MOJANG_MANIFEST);
          const data = await res.json();
          if (!isCancelled && data.versions) {
            const releases = data.versions
              .filter((v: any) => v.type === 'release')
              .map((v: any) => v.id);
            setVersions([`Latest Release (Auto-Detect: ${data.latest?.release || releases[0]})`, ...releases.slice(0, 35)]);
          }
        }
      } catch (e) {
        console.warn('Failed fetching live versions from engine API, using fallback cache:', e);
      } finally {
        if (!isCancelled) setLoadingVersions(false);
      }
    }

    fetchLiveVersions();
    return () => {
      isCancelled = true;
    };
  }, [engine]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      if (networkAccess === 'tailscale') {
        const status = await window.mcServerAPI.getTailscaleStatus();
        if (!status.installed) throw new Error(`Tailscale is not installed. Run: ${status.installCommand}`);
        if (!status.connected) throw new Error('Tailscale is installed but not connected. Sign in to Tailscale, then retry.');
      }
      if (['oci', 'aws', 'gcp', 'azure'].includes(hostService)) {
        if (hostService === 'oci') {
          const credentials = await neonAuth.loadOciConfig();
          const complete = Boolean(credentials?.tenancyOcid && credentials?.userOcid &&
            credentials?.compartmentOcid && credentials?.fingerprint && credentials?.privateKeyPem);
          if (!complete) throw new Error('Oracle Cloud credentials are missing. Open the Cloud Network settings, enter your OCI tenancy/user/compartment IDs, fingerprint and private key, then save securely before creating an OCI server.');
        } else {
          const auth = await window.mcServerAPI.checkCloudCredentials(hostService as 'aws' | 'gcp' | 'azure');
          if (!auth.success) throw new Error(auth.message);
        }
      }
      let javaPath = 'java';
      if (hostService === 'local' && engine !== 'bedrock') {
        const versionText = mcVersion.match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || '1.21.4';
        const [, minor, patch = 0] = versionText.split('.').map(Number);
        const requiredJavaMajor = minor > 20 || (minor === 20 && patch >= 5) ? 21 : minor === 17 ? 16 : minor >= 18 ? 17 : 8;
        setJavaStatus(`Checking Java ${requiredJavaMajor} for Minecraft ${versionText}...`);
        let runtimes = await window.mcServerAPI.detectJavaRuntimes(requiredJavaMajor);
        if (!runtimes.length) {
          setJavaStatus(`Downloading Java ${requiredJavaMajor} for this server...`);
          const installed = await window.mcServerAPI.installPortableJava(requiredJavaMajor);
          if (!installed.success || !installed.javaPath) throw new Error(installed.message || `Could not install Java ${requiredJavaMajor}.`);
          javaPath = installed.javaPath;
        } else {
          javaPath = runtimes[0].path;
        }
        setJavaStatus(`Java ${requiredJavaMajor} ready for this server.`);
      }
      await onCreate({
        name,
        engine,
        mcVersion,
        javaPath,
        port,
        minRam,
        maxRam,
        onlineMode,
        gamemode: serverMode === 'hardcore' ? 'survival' : serverMode,
        hardcore: serverMode === 'hardcore',
        hostService,
        networkAccess,
        modpackUrl: modpackUrl.trim(),
        starterMods: selectedStarterMods,
        downloadEngine,
        seed: seed.trim(),
        autoRestart: true,
        useAikarFlags: true
      });
      onClose();
    } catch (err: any) {
      notifyError('Error creating server: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      width: '100vw',
      height: '100vh',
      background: 'rgba(6, 7, 10, 0.82)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10000,
      padding: '16px'
    }}>
      <div className="cli-pane" style={{ width: '620px', maxWidth: '95vw', boxShadow: 'var(--shadow-md)', maxHeight: '88dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div className="cli-pane-header" style={{ padding: '12px 16px', flexShrink: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', fontSize: '13px', fontWeight: 700 }}>
            <img src="./obsiforge-icon.svg" alt="ObsiForge" style={{ width: '18px', height: '18px', objectFit: 'contain' }} />
            <span>Create New Minecraft Server</span>
          </span>
          <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 7px' }} onClick={onClose} aria-label="Close">
            <X size={13} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <div style={{ display: 'flex', gap: '8px', padding: '0 16px 10px', flexShrink: 0 }}>
            {['Provider & credentials', 'Version & Java', 'Mods & addons'].map((label, index) => (
              <div key={label} style={{ flex: 1, padding: '7px 5px', textAlign: 'center', borderBottom: wizardStep === index ? '2px solid var(--accent)' : '2px solid var(--border)', color: wizardStep === index ? 'var(--text-primary)' : 'var(--muted-text)', fontSize: '10.5px', fontWeight: wizardStep === index ? 700 : 500 }}>{index + 1}. {label}</div>
            ))}
          </div>
          <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto', flex: 1 }}>
            {/* Node Name & Port */}
            <div style={{ display: wizardStep === 1 ? 'grid' : 'none', gridTemplateColumns: '2fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  SERVER NODE NAME:
                </label>
                <input
                  type="text"
                  className="cli-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                <span className="text-muted" style={{ fontSize: '10px', marginTop: '4px', display: 'block' }}>
                  Join Address: <strong className="text-cyan">{(name || 'node').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'node'}.[code].obsiforge.ply.gg</strong>
                </span>
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  PORT:
                </label>
                <input
                  type="number"
                  className="cli-input"
                  value={port}
                  onChange={(e) => setPort(parseInt(e.target.value, 10))}
                  required
                />
              </div>
            </div>

            {/* Engine & MC Version */}
            <div style={{ display: wizardStep === 1 ? 'grid' : 'none', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  SERVER ENGINE:
                </label>
                <select
                  className="cli-select"
                  style={{ width: '100%' }}
                  value={engine}
                  onChange={(e) => {
                    const nextEng = e.target.value as any;
                    setEngine(nextEng);
                    if (nextEng === 'fabric') setSelectedStarterMods(['fabric-api', 'lithium', 'ferrite-core']);
                    else if (nextEng === 'forge') setSelectedStarterMods(['ferrite-core', 'spark']);
                    else if (nextEng === 'paper' || nextEng === 'purpur') setSelectedStarterMods(['spark']);
                    else setSelectedStarterMods([]);
                  }}
                >
                  <option value="paper">Paper (Fast, Plugins) · Recommended</option>
                  <option value="purpur">Purpur (High Performance)</option>
                  <option value="fabric">Fabric (Modern Mods)</option>
                  <option value="vanilla">Vanilla (Official Mojang)</option>
                  <option value="forge">Forge (Classic Modpacks)</option>
                  <option value="neoforge">NeoForge (Modern Forge Mods)</option>
                  <option value="bedrock">Bedrock Dedicated Server (MCPE)</option>
                </select>
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <label style={{ fontSize: '11px', fontWeight: 700 }}>
                    MINECRAFT VERSION:
                  </label>
                  <span className="text-cyan" style={{ fontSize: '10px', fontWeight: 600 }}>
                    {loadingVersions ? '▲ [FETCHING LIVE API...]' : '● [OFFICIAL API SYNCED]'}
                  </span>
                </div>
                <select
                  className="cli-select"
                  style={{ width: '100%' }}
                  value={mcVersion}
                  onChange={(e) => setMcVersion(e.target.value)}
                >
                  {versions.map(v => (
                    <option key={v} value={v}>{v.replace('Latest Release (Auto-Detect: ', 'Latest (').replace(')', ')')}</option>
                  ))}
                </select>
              </div>
            </div>

            {wizardStep === 1 && hostService === 'local' && engine !== 'bedrock' && (
              <div className="text-muted" style={{ fontSize: '10.5px', padding: '7px 9px', background: 'var(--bg-input)', borderRadius: 'var(--radius-sm)' }}>{javaStatus}</div>
            )}

            {/* World Seed (Auto-random if blank) */}
            <div style={{ display: wizardStep === 1 ? 'block' : 'none' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <label style={{ fontSize: '11px', fontWeight: 700 }}>
                  WORLD SEED: <span className="text-muted" style={{ fontWeight: 400 }}>(Auto-generates random seed if left blank)</span>
                </label>
                <button
                  type="button"
                  className="cli-btn cli-btn-secondary"
                  style={{ fontSize: '11px', padding: '3px 9px' }}
                  onClick={handleGenerateRandomSeed}
                >
                  Random Seed
                </button>
              </div>
              <input
                type="text"
                className="cli-input"
                style={{ fontSize: '12px', fontFamily: 'monospace' }}
                placeholder="e.g. -4829104810294821 or leave blank for auto-random..."
                value={seed}
                onChange={(e) => setSeed(e.target.value)}
              />
            </div>

            {/* RAM Allocation based on detected host capacity */}
            {wizardStep === 1 && hostService === 'local' && (
              <div style={{ padding: '9px 11px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', fontSize: '11px', color: 'var(--muted-text)' }}>
                {localMemoryInfo ? `This PC: ${localMemoryInfo.totalMem} GB RAM · ${localMemoryInfo.freeMem} GB currently free · ${localMemoryInfo.cpus} CPU threads. Up to ${localRamLimit} GB is offered to the server, keeping memory reserved for Windows and other apps.` : 'Detecting this PC’s memory and CPU capacity…'}
              </div>
            )}
            <div style={{ display: wizardStep === 1 ? 'grid' : 'none', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <label style={{ fontSize: '11px', fontWeight: 600 }}>MIN RAM (-Xms):</label>
                  <span className="text-amethyst" style={{ fontSize: '11px', fontWeight: 700 }}>{minRam} GB</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max={Math.max(1, effectiveRamLimit)}
                  value={minRam}
                  onChange={(e) => setMinRam(Math.min(parseInt(e.target.value, 10), maxRam))}
                  style={{ width: '100%', accentColor: 'var(--amethyst)' }}
                />
              </div>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                  <label style={{ fontSize: '11px', fontWeight: 600 }}>MAX RAM (-Xmx):</label>
                  <span className="text-amethyst" style={{ fontSize: '11px', fontWeight: 700 }}>{Math.min(maxRam, effectiveRamLimit)} GB / {effectiveRamLimit} GB</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max={Math.max(1, effectiveRamLimit)}
                  value={Math.min(maxRam, effectiveRamLimit)}
                  onChange={(e) => { const next = Math.max(1, parseInt(e.target.value, 10)); setMaxRam(next); setMinRam(current => Math.min(current, next)); }}
                  style={{ width: '100%', accentColor: 'var(--amethyst)' }}
                />
              </div>
            </div>

            {/* Hosting Service Selector */}
            <div style={{ display: wizardStep === 0 ? 'block' : 'none', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <label style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-primary)' }}>
                  HOSTING SERVICE:
                </label>
                <span className="text-accent" style={{ fontSize: '10px', fontWeight: 700 }}>
                  {hostService.toUpperCase()}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px' }}>
                {([
                  { id: 'local', label: 'Local' },
                  { id: 'oci', label: 'Oracle OCI' },
                  { id: 'aws', label: 'AWS EC2' },
                  { id: 'gcp', label: 'Google GCP' },
                  { id: 'azure', label: 'Azure VM' },
                  { id: 'aternos', label: 'Aternos' }
                ] as const).map((svc) => {
                  const active = hostService === svc.id;
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => setHostService(svc.id)}
                      className="cli-btn"
                      style={{
                        padding: '6px 4px',
                        fontSize: '11px',
                        fontWeight: active ? 600 : 500,
                        justifyContent: 'center',
                        borderColor: active ? 'var(--accent)' : 'var(--border)',
                        color: active ? '#ffffff' : 'var(--muted-text)',
                        background: active ? 'var(--accent)' : 'var(--bg-pane)'
                      }}
                    >
                      <ProviderIcon provider={svc.id} size={14} />
                      <span>{svc.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {wizardStep === 0 && hostService === 'local' && networkAccess === 'tailscale' && (
              <div style={{ padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-input)', fontSize: '11px' }}>
                <div>{tailscaleCreateStatus?.message || 'Checking Tailscale installation…'}</div>
                {tailscaleCreateStatus && !tailscaleCreateStatus.installed && <code style={{ display: 'block', marginTop: '6px', overflowWrap: 'anywhere' }}>{tailscaleCreateStatus.installCommand}</code>}
              </div>
            )}
            {wizardStep === 0 && hostService === 'local' && (
              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px' }}>
                <label style={{ fontSize: '11px', fontWeight: 700, display: 'block', marginBottom: '7px' }}>OPTIONAL NETWORK ACCESS</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                  {([{ id: 'none', label: 'Local only' }, { id: 'tailscale', label: 'Tailscale' }, { id: 'playit', label: 'Playit.gg' }] as const).map(option => (
                    <button key={option.id} type="button" className="cli-btn" onClick={() => setNetworkAccess(option.id)} style={{ justifyContent: 'center', borderColor: networkAccess === option.id ? 'var(--accent)' : 'var(--border)', background: networkAccess === option.id ? 'var(--accent)' : 'var(--bg-pane)', color: networkAccess === option.id ? '#fff' : 'var(--muted-text)' }}>{option.label}</button>
                  ))}
                </div>
                <div className="text-muted" style={{ fontSize: '10.5px', marginTop: '7px' }}>Choose at most one. This controls how players connect; it does not change where the server runs.</div>
              </div>
            )}

            {wizardStep === 0 && ['oci', 'aws', 'gcp', 'azure'].includes(hostService) && (
              <div style={{ padding: '10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-input)' }}>
                <div style={{ fontSize: '11px', fontWeight: 700, marginBottom: '5px' }}>PROVIDER CREDENTIALS</div>
                <div className="text-muted" style={{ fontSize: '10.5px', marginBottom: '8px' }}>Configure and save credentials for {hostService.toUpperCase()} before continuing. They are reused for future servers.</div>
                <button type="button" className="cli-btn cli-btn-muted" onClick={() => onRequestCredentials(hostService)}>Configure {hostService.toUpperCase()} credentials</button>
              </div>
            )}

            {/* Server Mode Section */}
            <div style={{ display: wizardStep === 1 ? 'block' : 'none', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <label style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-primary)' }}>
                  SERVER MODE (DEFAULT GAMEMODE):
                </label>
                <span className="text-amethyst" style={{ fontSize: '10px', fontWeight: 700 }}>
                  {serverMode.toUpperCase()}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '6px' }}>
                {([
                  { id: 'survival', label: 'Survival' },
                  { id: 'creative', label: 'Creative' },
                  { id: 'adventure', label: 'Adventure' },
                  { id: 'hardcore', label: 'Hardcore' },
                  { id: 'spectator', label: 'Spectator' }
                ] as const).map((mode) => {
                  const active = serverMode === mode.id;
                  const isHardcore = mode.id === 'hardcore';
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setServerMode(mode.id)}
                      className="cli-btn"
                      style={{
                        padding: '6px 4px',
                        fontSize: '11px',
                        fontWeight: active ? 600 : 500,
                        justifyContent: 'center',
                        borderColor: active ? (isHardcore ? 'var(--error)' : 'var(--accent)') : 'var(--border)',
                        color: active ? '#ffffff' : (isHardcore ? 'var(--error)' : 'var(--muted-text)'),
                        background: active ? (isHardcore ? 'var(--error)' : 'var(--accent)') : 'var(--bg-pane)'
                      }}
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Cracked Client Support Toggle */}
            <div style={{
              display: wizardStep === 1 ? 'block' : 'none',
              background: 'var(--bg-input)',
              border: `1px solid ${!onlineMode ? 'var(--accent-border)' : 'var(--border)'}`,
              borderRadius: 'var(--radius-sm)',
              padding: '10px 12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '12px', color: !onlineMode ? 'var(--accent)' : 'var(--text-primary)' }}>
                    Allow Cracked / Offline Clients (online-mode=false)
                  </div>
                  <div className="text-muted" style={{ fontSize: '11px' }}>
                    Allows friends with non-premium launchers to join your server.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={!onlineMode}
                  onChange={(e) => setOnlineMode(!e.target.checked)}
                  style={{ width: '17px', height: '17px', accentColor: 'var(--accent)', cursor: 'pointer' }}
                />
              </div>
            </div>

            {wizardStep === 2 && ['fabric', 'forge', 'neoforge'].includes(engine) && (
              <div style={{ padding: '10px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                <label style={{ fontSize: '11.5px', fontWeight: 600, display: 'block', marginBottom: '5px' }}>OPTIONAL MODRINTH MODPACK (.mrpack)</label>
                <input className="cli-input" type="url" placeholder="Paste a Modrinth .mrpack download URL" value={modpackUrl} onChange={e => setModpackUrl(e.target.value)} />
                <div className="text-muted" style={{ fontSize: '10.5px', marginTop: '5px' }}>The pack's Minecraft version and loader must match this server. Modpack files are installed before the server starts.</div>
              </div>
            )}

            {/* Starter Mods / Plugins for Modded & Plugin Servers */}
            {wizardStep === 2 && (engine === 'fabric' || engine === 'forge' || engine === 'neoforge' || engine === 'paper' || engine === 'purpur') && (
              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 500, color: 'var(--text-primary)' }}>
                    Starter {engine === 'fabric' || engine === 'forge' ? 'Mods' : 'Plugins'} (Optional)
                  </label>
                  <span className="text-muted" style={{ fontSize: '11px' }}>
                    {selectedStarterMods.length} selected
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {(engine === 'fabric' || engine === 'forge'
                    ? [
                      { slug: 'fabric-api', label: 'Fabric API' },
                      { slug: 'lithium', label: 'Lithium' },
                      { slug: 'ferrite-core', label: 'FerriteCore' },
                      { slug: 'spark', label: 'Spark Profiler' },
                      { slug: 'simple-voice-chat', label: 'Simple Voice Chat' }
                    ]
                    : [
                      { slug: 'spark', label: 'Spark Profiler' },
                      { slug: 'viaversion', label: 'ViaVersion' },
                      { slug: 'luckperms', label: 'LuckPerms' },
                      { slug: 'worldedit', label: 'WorldEdit' },
                      { slug: 'geyser', label: 'GeyserMC' }
                    ]
                  ).map(mod => {
                    const active = selectedStarterMods.includes(mod.slug);
                    return (
                      <button
                        key={mod.slug}
                        type="button"
                        className={`pill-chip ${active ? 'active' : ''}`}
                        style={active ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' } : undefined}
                        onClick={() => setSelectedStarterMods(prev =>
                          prev.includes(mod.slug) ? prev.filter(s => s !== mod.slug) : [...prev, mod.slug]
                        )}
                      >
                        {mod.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}



          </div>

          {/* Sticky Footer Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', flexShrink: 0 }}>
            <button type="button" className="cli-btn cli-btn-muted" onClick={wizardStep === 0 ? onClose : () => setWizardStep(step => Math.max(0, step - 1))} disabled={isSubmitting}>
              {wizardStep === 0 ? 'Cancel' : 'Back'}
            </button>
            {wizardStep < 2 ? (
              <button type="button" className="cli-btn" disabled={isSubmitting} onClick={async () => {
                try {
                  if (wizardStep === 0 && ['oci', 'aws', 'gcp', 'azure'].includes(hostService)) {
                    if (hostService === 'oci') {
                      const saved = await neonAuth.loadOciConfig();
                      if (!saved?.tenancyOcid || !saved?.userOcid || !saved?.compartmentOcid || !saved?.fingerprint || !saved?.privateKeyPem) throw new Error('Save your OCI credentials before continuing.');
                    } else {
                      const auth = await window.mcServerAPI.checkCloudCredentials(hostService as 'aws' | 'gcp' | 'azure');
                      if (!auth.success) throw new Error(auth.message);
                    }
                  }
                  if (wizardStep === 0 && networkAccess === 'tailscale') {
                    const status = await window.mcServerAPI.getTailscaleStatus();
                    if (!status.installed) throw new Error(`Install Tailscale first: ${status.installCommand}`);
                    if (!status.connected) throw new Error('Sign in to Tailscale before continuing.');
                  }
                  setWizardStep(step => Math.min(2, step + 1));
                } catch (error: any) { notifyError(error.message || 'Please complete this step first.'); }
              }}>Continue <span aria-hidden="true">→</span></button>
            ) : (
              <button type="submit" className="cli-btn" disabled={isSubmitting}>
                <Download size={13} /> {isSubmitting ? 'Creating...' : 'Create & Install Server'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
