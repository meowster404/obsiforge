import React, { useState, useEffect } from 'react';
import { X, Download } from 'lucide-react';
import { ENDPOINTS } from '../config/endpoints';
import { ProviderIcon } from './ProviderIcons';
import { ModrinthBrowser, ModpackSelection } from './ModrinthBrowser';
import { notifyError } from '../utils/toast';
import { neonAuth } from '../services/neonAuth';
import { getRequiredJavaMajor } from '../utils/javaVersion';

async function resolveModpackDownloadUrl(pack: ModpackSelection, engine: string, mcVersion: string): Promise<string> {
  const res = await fetch(`https://api.modrinth.com/v2/project/${pack.projectId}/version`);
  if (!res.ok) throw new Error(`Could not fetch versions for modpack "${pack.title}" (HTTP ${res.status}).`);
  const versions = await res.json();
  if (!Array.isArray(versions)) throw new Error('Invalid response from Modrinth while resolving the modpack.');
  const cleanVersion = mcVersion.match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || '';
  const compatible = versions.find((version: any) =>
    (!cleanVersion || version.game_versions?.includes(cleanVersion)) &&
    (!version.loaders?.length || version.loaders.includes(engine)) &&
    version.files?.some((file: any) => file.filename?.endsWith('.mrpack'))
  );
  if (!compatible) {
    throw new Error(`No ${engine.toUpperCase()} .mrpack release of "${pack.title}" matches Minecraft ${cleanVersion || 'any'}.`);
  }
  const packFile = compatible.files.find((file: any) => file.primary && file.filename?.endsWith('.mrpack'))
    || compatible.files.find((file: any) => file.filename?.endsWith('.mrpack'));
  if (!packFile?.url) throw new Error(`Modpack "${pack.title}" has no downloadable .mrpack file.`);
  return packFile.url;
}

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
  const [selectedModpack, setSelectedModpack] = useState<ModpackSelection | null>(null);
  const [quickAddonSearch, setQuickAddonSearch] = useState<{ query: string; type?: 'mod' | 'plugin' | 'modpack'; nonce: number } | null>(null);
  const [downloadEngine, setDownloadEngine] = useState(true);
  const [seed, setSeed] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [javaStatus, setJavaStatus] = useState('Java runtime will be checked for this Minecraft version during setup.');
  const [localRamLimit, setLocalRamLimit] = useState(2);
  const [localMemoryInfo, setLocalMemoryInfo] = useState<{ totalMem: number; freeMem: number; cpus: number } | null>(null);
  const [portStatus, setPortStatus] = useState<{ available: boolean; inUseByProcess: boolean; conflictServerName: string | null; reason: string; suggestedPort: number } | null>(null);
  const effectiveRamLimit = hostService === 'local' ? localRamLimit : maxCloudRam;

  useEffect(() => { if (isOpen) setWizardStep(0); }, [isOpen]);

  useEffect(() => {
    if (!isOpen || engine === 'bedrock') return;
    const versionText = mcVersion.match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || mcVersion;
    const requiredJava = getRequiredJavaMajor(mcVersion);
    setJavaStatus(
      `Compatible runtime: Java ${requiredJava} for Minecraft ${versionText}. ` +
      `A dedicated Java ${requiredJava} runtime will be installed for this server only ` +
      `(ObsiForge data folder), not system-wide.`
    );
  }, [isOpen, engine, mcVersion]);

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
      const totalCap = Math.max(2, info.totalMem);
      setLocalRamLimit(totalCap);
      setMaxRam(current => Math.min(Math.max(2, current), totalCap));
      setMinRam(current => Math.min(current, Math.max(1, totalCap)));
    }).catch(error => console.warn('Unable to inspect local memory:', error));
    return () => { cancelled = true; };
  }, [isOpen, hostService]);

  useEffect(() => {
    if (!isOpen || hostService !== 'local' || !window.mcServerAPI?.checkPort) {
      setPortStatus(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      window.mcServerAPI.checkPort(port).then((res) => {
        if (!cancelled) setPortStatus(res);
      }).catch(() => {});
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, hostService, port]);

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
      const applyVersions = (nextVersions: string[]) => {
        if (isCancelled || nextVersions.length === 0) return;
        setVersions(nextVersions);
        setMcVersion(current => (current && nextVersions.includes(current)) ? current : nextVersions[0]);
      };
      try {
        if (engine === 'paper') {
          const res = await fetch(ENDPOINTS.PAPER_API);
          if (!res.ok) throw new Error(`PaperMC API returned HTTP ${res.status}`);
          const data = await res.json();
          const rawVersions = data.versions && !Array.isArray(data.versions)
            ? (Object.values(data.versions) as string[][]).flat()
            : (Array.isArray(data.versions) ? data.versions : []);
          const stable = rawVersions.filter((v: string) => !/-pre|-rc/i.test(v));
          if (stable.length > 0) {
            applyVersions([`Latest Release (Auto-Detect: ${stable[0]})`, ...stable.slice(0, 40)]);
          }
        } else if (engine === 'purpur') {
          const res = await fetch(ENDPOINTS.PURPUR_API);
          const data = await res.json();
          if (data.versions && Array.isArray(data.versions)) {
            const list = [...data.versions].reverse();
            applyVersions([`Latest Release (Auto-Detect: ${list[0]})`, ...list]);
          }
        } else if (engine === 'fabric') {
          const res = await fetch(`${ENDPOINTS.FABRIC_META}/game`);
          const data = await res.json();
          if (Array.isArray(data)) {
            const stable = data.filter((v: any) => v.stable).map((v: any) => v.version);
            applyVersions([`Latest Release (Auto-Detect: ${stable[0]})`, ...stable]);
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
          if (data.versions) {
            const releases = data.versions
              .filter((v: any) => v.type === 'release')
              .map((v: any) => v.id);
            applyVersions([`Latest Release (Auto-Detect: ${data.latest?.release || releases[0]})`, ...releases.slice(0, 35)]);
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

  const handleContinue = async () => {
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
      if (wizardStep === 1 && hostService === 'local' && portStatus && !portStatus.available) {
        throw new Error(`${portStatus.reason} Switch to port ${portStatus.suggestedPort} before continuing.`);
      }
      setWizardStep(step => Math.min(2, step + 1));
    } catch (error: any) {
      notifyError(error.message || 'Please complete this step first.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wizardStep < 2) {
      await handleContinue();
      return;
    }
    // Ignore implicit Enter submits from search/filter inputs on the Modrinth step.
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    if (activeTag === 'input') {
      return;
    }
    await handleCreateNow();
  };

  const handleCreateNow = async () => {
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
      let javaMajor: number | undefined;
      if (engine !== 'bedrock') {
        const versionText = mcVersion.match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || mcVersion;
        javaMajor = getRequiredJavaMajor(mcVersion);
        setJavaStatus(`Installing dedicated Java ${javaMajor} for Minecraft ${versionText} into this server's runtime folder...`);
      }
      let resolvedModpackUrl = '';
      if (selectedModpack) {
        setJavaStatus(`Resolving modpack "${selectedModpack.title}"...`);
        resolvedModpackUrl = await resolveModpackDownloadUrl(selectedModpack, engine, mcVersion);
      }

      await onCreate({
        name,
        engine,
        mcVersion,
        javaPath,
        javaMajor,
        port,
        minRam,
        maxRam,
        onlineMode,
        gamemode: serverMode === 'hardcore' ? 'survival' : serverMode,
        hardcore: serverMode === 'hardcore',
        hostService,
        networkAccess,
        modpackUrl: resolvedModpackUrl,
        starterMods: selectedModpack ? [] : selectedStarterMods,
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
                  Join Address: <strong className="text-cyan">
                    {hostService === 'local' && networkAccess !== 'playit'
                      ? `localhost:${port}`
                      : `${(name || 'node').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'node'}.obsiforge.ply.gg`}
                  </strong>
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
                  onChange={(e) => setPort(parseInt(e.target.value, 10) || 25565)}
                  min={1024}
                  max={65535}
                />
                {hostService === 'local' && portStatus && !portStatus.available && (
                  <div style={{ marginTop: '4px', fontSize: '10.5px', color: 'var(--error)' }}>
                    {portStatus.reason}{' '}
                    <button
                      type="button"
                      onClick={() => setPort(portStatus.suggestedPort)}
                      style={{ background: 'none', border: 'none', color: 'var(--accent-light)', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: '10.5px' }}
                    >
                      Use {portStatus.suggestedPort}
                    </button>
                  </div>
                )}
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
                    setSelectedModpack(null);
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

            {wizardStep === 1 && engine !== 'bedrock' && (
              <div style={{ fontSize: '10.5px', padding: '7px 9px', background: 'var(--bg-input)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', color: 'var(--cyan)' }}>
                {javaStatus}
              </div>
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
            {wizardStep === 1 && hostService === 'local' && (() => {
              const recommendedMax = localMemoryInfo
                ? Math.max(2, Math.min(localRamLimit, Math.floor(localMemoryInfo.totalMem * 0.5)))
                : 4;
              const recommendedMin = Math.max(1, Math.min(2, recommendedMax));
              return (
                <div style={{ padding: '10px 12px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', fontSize: '11px', color: 'var(--muted-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div>
                    {localMemoryInfo ? (
                      <>
                        <div>
                          <strong style={{ color: 'var(--text-primary)' }}>Available Resources:</strong> {localMemoryInfo.totalMem} GB total RAM ({localMemoryInfo.freeMem} GB currently free) · {localMemoryInfo.cpus} CPU threads
                        </div>
                        <div style={{ marginTop: '2px' }}>
                          <strong style={{ color: 'var(--primary)' }}>Recommended for {engine.toUpperCase()}:</strong> {recommendedMin} GB min / {recommendedMax} GB max (slider max: {localRamLimit} GB)
                        </div>
                      </>
                    ) : 'Detecting this PC’s memory and CPU capacity…'}
                  </div>
                  {localMemoryInfo && (
                    <button
                      type="button"
                      className="cli-btn cli-btn-secondary"
                      style={{ padding: '4px 10px', fontSize: '10.5px' }}
                      onClick={() => {
                        setMinRam(recommendedMin);
                        setMaxRam(recommendedMax);
                      }}
                    >
                      Use Recommended ({recommendedMax} GB)
                    </button>
                  )}
                </div>
              );
            })()}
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
              <div style={{ marginTop: '8px', fontSize: '10.5px', color: 'var(--muted-text)' }}>
                {hostService === 'local'
                  ? 'Runs locally on this PC. Choose Local Network, Tailscale VPN, or Playit.gg tunnel below.'
                  : `Registers a ${hostService.toUpperCase()} node and opens Cloud & Network setup after creation — no local server process will be started on this PC.`}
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

            {wizardStep === 2 && (
              <>
                {engine !== 'vanilla' && engine !== 'bedrock' && (
                  <div style={{
                    background: 'var(--bg-input)',
                    border: `1px solid ${!onlineMode ? 'var(--accent-border)' : 'var(--border)'}`,
                    borderRadius: 'var(--radius-sm)',
                    padding: '9px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap'
                  }}>
                    <div style={{ fontSize: '11px', color: 'var(--text-primary)' }}>
                      {!onlineMode ? (
                        <>
                          <strong>Cracked mode enabled:</strong> Add a compatible{' '}
                          <code>/register</code> &amp; <code>/login</code> auth {['paper', 'purpur', 'spigot'].includes(engine) ? 'plugin (e.g. AuthMe)' : `mod for ${engine.toUpperCase()} ${mcVersion}`}?
                        </>
                      ) : (
                        <>
                          <strong>Compatible Addons:</strong> Search Modrinth for {engine.toUpperCase()} {mcVersion} {['paper', 'purpur', 'spigot'].includes(engine) ? 'plugins' : 'mods'} &amp; modpacks below.
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      className="cli-btn cli-btn-muted"
                      style={{ fontSize: '11px', padding: '5px 9px' }}
                      onClick={() => setQuickAddonSearch({
                        query: !onlineMode ? 'auth' : '',
                        type: ['paper', 'purpur', 'spigot'].includes(engine) ? 'plugin' : 'mod',
                        nonce: Date.now()
                      })}
                    >
                      {!onlineMode ? 'Find Compatible Auth Addon' : 'Browse Compatible Addons'}
                    </button>
                  </div>
                )}
                <ModrinthBrowser
                  engine={engine}
                  mcVersion={mcVersion}
                  selectedSlugs={selectedStarterMods}
                  onToggleSlug={(slug) => {
                    setSelectedModpack(null);
                    setSelectedStarterMods(prev =>
                      prev.includes(slug) ? prev.filter(s => s !== slug) : [...prev, slug]
                    );
                  }}
                  selectedModpack={selectedModpack}
                  onSelectModpack={(pack) => {
                    setSelectedModpack(pack);
                    if (pack) setSelectedStarterMods([]);
                  }}
                  quickSearch={quickAddonSearch}
                />
              </>
            )}



          </div>

          {/* Sticky Footer Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', flexShrink: 0 }}>
            {isSubmitting ? (
              <button
                type="button"
                className="cli-btn cli-btn-danger"
                onClick={() => {
                  window.mcServerAPI?.cancelServerCreation?.();
                }}
              >
                Cancel Creation
              </button>
            ) : (
              <button type="button" className="cli-btn cli-btn-muted" onClick={wizardStep === 0 ? onClose : () => setWizardStep(step => Math.max(0, step - 1))}>
                {wizardStep === 0 ? 'Cancel' : 'Back'}
              </button>
            )}
            {wizardStep < 2 ? (
              <button type="button" className="cli-btn" disabled={isSubmitting} onClick={handleContinue}>Continue <span aria-hidden="true">→</span></button>
            ) : (
              <button type="button" className="cli-btn" disabled={isSubmitting} onClick={handleCreateNow}>
                <Download size={13} /> {isSubmitting ? 'Creating...' : 'Create & Install Server'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
