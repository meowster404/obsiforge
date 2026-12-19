import React, { useState, useEffect, useCallback } from 'react';
import { ServerConfig, CrashReport } from '../types/electron';
import { RotateCw, CheckCircle, RefreshCw, ShieldOff } from 'lucide-react';

interface WatchdogViewProps {
  server: ServerConfig | null;
  onUpdateServerConfig: (updated: Partial<ServerConfig>) => void;
}

export const WatchdogView: React.FC<WatchdogViewProps> = ({ server, onUpdateServerConfig }) => {
  const [crashReports, setCrashReports] = useState<CrashReport[]>([]);
  const [selectedReport, setSelectedReport] = useState<CrashReport | null>(null);
  const [disabledMods, setDisabledMods] = useState<Record<string, boolean>>({});
  const [disablingMod, setDisablingMod] = useState<string | null>(null);

  const loadCrashReports = useCallback(async () => {
    if (!server) return;
    try {
      const reports = await window.mcServerAPI.getCrashReports(server.id);
      setCrashReports(reports);
      setSelectedReport(prev => prev || (reports.length > 0 ? reports[0] : null));
    } catch (e) {
      console.error('Error loading crash reports:', e);
    }
  }, [server]);

  useEffect(() => {
    if (!server) return;
    let isCancelled = false;
    window.mcServerAPI.getCrashReports(server.id)
      .then(reports => {
        if (!isCancelled) {
          setCrashReports(reports);
          setSelectedReport(prev => prev || (reports.length > 0 ? reports[0] : null));
        }
      })
      .catch(e => {
        console.error('Error loading crash reports:', e);
      });
    return () => {
      isCancelled = true;
    };
  }, [server]);

  // Automated Crash Root Cause Diagnoser
  const analyzeCrash = (content: string) => {
    if (content.includes('java.lang.OutOfMemoryError')) {
      return {
        cause: 'HEAP_MEMORY_EXHAUSTED (OutOfMemoryError)',
        recommendation: 'Increase maximum RAM allocation (-Xmx) in Config -> Java & Crossplay from 4GB to 6GB or 8GB.',
        severity: 'HIGH'
      };
    }
    if (content.includes('java.net.BindException') || content.includes('Address already in use')) {
      return {
        cause: 'PORT_CONFLICT (BindException)',
        recommendation: 'Another server or application is already using port 25565. Change server-port in Config or kill the conflicting process.',
        severity: 'CRITICAL'
      };
    }
    if (content.includes('UnsupportedClassVersionError')) {
      return {
        cause: 'JAVA_RUNTIME_MISMATCH',
        recommendation: 'This Minecraft version requires a newer Java runtime (e.g., Java 21 for MC 1.20.5+). Select Java 21 in [CONFIG] -> [JAVA & RAM].',
        severity: 'CRITICAL'
      };
    }
    if (content.includes('DEDICATED_SERVER') || content.includes('Negative index in crash report handler') || content.includes('net.minecraft.client') || content.includes('net/minecraft/client')) {
      const modFileMatches = Array.from(content.matchAll(/Mod file:\s*[^\r\n]*[\\/]mods[\\/]([^\\/\r\n]+\.jar)/gi)).map(m => m[1]);
      const uniqueMods = Array.from(new Set(modFileMatches));
      return {
        cause: uniqueMods.length > 0
          ? `CLIENT_ONLY_MOD_ON_SERVER (${uniqueMods.join(', ')})`
          : 'CLIENT_ONLY_MOD_ON_SERVER',
        recommendation: uniqueMods.length > 0
          ? `Client-side-only mod(s) crashed on dedicated server: ${uniqueMods.join(', ')}. Disable or delete them in Mods & Addons and restart.`
          : 'A client-side-only mod (e.g. Status Effect Bars, Sodium, Iris, or a rendering/HUD mod) is installed in /mods. Disable or delete client-only mods in Mods & Addons and restart.',
        severity: 'CRITICAL',
        offendingMods: uniqueMods
      };
    }
    if (content.includes('MixinApplyError') || content.includes('MixinException')) {
      const match = content.match(/([a-zA-Z0-9_-]+\.jar)/i);
      const modName = match ? match[1] : 'Unknown Mod';
      return {
        cause: `MOD_CONFLICT_OR_CORRUPTION (${modName})`,
        recommendation: `Mod "${modName}" failed to inject mixins. Try updating or disabling this mod in [ADDONS].`,
        severity: 'HIGH'
      };
    }
    return {
      cause: 'GENERAL_ENGINE_CRASH',
      recommendation: 'Review full stack trace below for the offending plugin, mod, or corrupted world chunk.',
      severity: 'MEDIUM'
    };
  };

  const diagnosis = selectedReport ? analyzeCrash(selectedReport.fullContent) : null;

  return (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)', gap: '16px', overflowY: 'auto' }}>
      {/* Watchdog Status Card */}
      <div className="cli-pane" style={{ padding: '14px' }}>
        <div className="cli-pane-header" style={{ margin: '-14px -14px 14px -14px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <RotateCw size={14} color="var(--amethyst)" /> Automatic Watchdog
          </span>
          <span className="status-badge status-online">Daemon Active</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--text-primary)' }}>
              Automatic Crash Reboot Watchdog
            </div>
            <div className="text-muted" style={{ fontSize: '12px', marginTop: '2px' }}>
              Monitors server exit codes and automatically reboots within 5s on crash (up to 3 retries).
            </div>
          </div>

          <button
            className={`cli-btn ${server?.autoRestart ? '' : 'cli-btn-muted'}`}
            onClick={() => onUpdateServerConfig({ autoRestart: !server?.autoRestart })}
          >
            {server?.autoRestart ? 'Watchdog: Active' : 'Watchdog: Disabled'}
          </button>
        </div>
      </div>

      {/* Crash Reports & Automated Diagnostics Pane */}
      <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: '14px', flex: 1 }}>
        {/* Left: Reports List */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span>&gt; CRASH REPORTS LOG</span>
            <button className="cli-btn cli-btn-muted" style={{ padding: '3px 9px', fontSize: '11px' }} onClick={loadCrashReports}>
              <RefreshCw size={11} /> Rescan
            </button>
          </div>
          <div style={{ padding: '6px', overflowY: 'auto', maxHeight: '420px' }}>
            {crashReports.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '24px', color: 'var(--muted-text)', fontSize: '11px' }}>
                <CheckCircle size={20} color="var(--primary)" style={{ margin: '0 auto 6px auto', display: 'block' }} />
                NO CRASH REPORTS DETECTED. SERVER STABILITY IS NOMINAL.
              </div>
            ) : (
              crashReports.map((r, i) => (
                <div
                  key={i}
                  onClick={() => setSelectedReport(r)}
                  style={{
                    padding: '8px',
                    border: '1px solid',
                    borderRadius: 'var(--radius-sm)',
                    borderColor: selectedReport?.fileName === r.fileName ? 'var(--accent-border)' : 'var(--border)',
                    background: selectedReport?.fileName === r.fileName ? 'var(--accent-soft)' : 'transparent',
                    marginBottom: '6px',
                    cursor: 'pointer',
                    fontSize: '11px'
                  }}
                >
                  <div style={{ fontWeight: 700, color: 'var(--error)' }}>{r.fileName}</div>
                  <div className="text-muted">{new Date(r.date).toLocaleString()}</div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Right: Detailed Analysis & Stack Trace */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span>&gt; AUTOMATED ROOT CAUSE DIAGNOSTIC ENGINE</span>
            {diagnosis && <span className="text-amber">[{diagnosis.severity}]</span>}
          </div>

          <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', flex: 1, gap: '12px', overflowY: 'auto' }}>
            {selectedReport && diagnosis ? (
              <>
                <div style={{ background: 'var(--secondary-soft)', border: '1px solid var(--secondary-border)', borderRadius: 'var(--radius-sm)', padding: '10px' }}>
                  <div style={{ fontWeight: 800, fontSize: '12px', color: 'var(--secondary)', marginBottom: '4px' }}>
                    DIAGNOSED ROOT CAUSE: {diagnosis.cause}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-primary)' }}>
                    <strong>ACTIONABLE FIX:</strong> {diagnosis.recommendation}
                  </div>
                  {'offendingMods' in diagnosis && Array.isArray(diagnosis.offendingMods) && diagnosis.offendingMods.length > 0 && server && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                      {diagnosis.offendingMods.map((modFile) => {
                        const isDone = Boolean(disabledMods[modFile]);
                        const isBusy = disablingMod === modFile;
                        return (
                          <button
                            key={modFile}
                            disabled={isDone || isBusy}
                            className={`cli-btn ${isDone ? 'cli-btn-muted' : ''}`}
                            style={{ padding: '4px 10px', fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                            onClick={async () => {
                              setDisablingMod(modFile);
                              try {
                                const ok = await window.mcServerAPI.toggleAddon(server.id, modFile, false);
                                if (ok) setDisabledMods(prev => ({ ...prev, [modFile]: true }));
                              } finally {
                                setDisablingMod(null);
                              }
                            }}
                          >
                            <ShieldOff size={12} />
                            {isDone ? `Disabled ${modFile}` : isBusy ? `Disabling ${modFile}...` : `Disable ${modFile}`}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                  <div className="text-muted" style={{ fontSize: '11px', marginBottom: '4px' }}>
                    RAW CRASH REPORT LOG ({selectedReport.fileName}):
                  </div>
                  <pre style={{
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '10px',
                    fontSize: '11px',
                    color: 'var(--text-primary)',
                    overflowY: 'auto',
                    maxHeight: '320px',
                    margin: 0,
                    lineHeight: '1.4'
                  }}>
                    {selectedReport.fullContent}
                  </pre>
                </div>
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: '40px', color: 'var(--muted-text)', fontSize: '12px' }}>
                SELECT A CRASH REPORT ON THE LEFT TO RUN AUTOMATED DIAGNOSTICS.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
