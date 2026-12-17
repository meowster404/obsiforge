import React, { useState, useEffect, useMemo } from 'react';
import { ServerConfig, ResourceStats, SystemInfo, ServerLog } from '../types/electron';
import { Cpu, HardDrive, Clock, Activity, RefreshCw } from 'lucide-react';

interface MetricsViewProps {
  server: ServerConfig | null;
  stats: ResourceStats | null;
  systemInfo: SystemInfo | null;
  logs?: ServerLog[];
  onSendCommand?: (cmd: string) => void;
}

export const MetricsView: React.FC<MetricsViewProps> = ({
  server,
  stats,
  systemInfo,
  logs = [],
  onSendCommand
}) => {
  const [history, setHistory] = useState<Array<{ time: string; cpu: number; mem: number }>>([]);

  useEffect(() => {
    if (!stats) return;
    const timer = setTimeout(() => {
      const now = new Date().toLocaleTimeString();
      setHistory(prev => {
        const next = [...prev, { time: now, cpu: stats.cpu, mem: stats.memoryMb }];
        return next.slice(-20);
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [stats]);

  const isOnline = server?.status === 'running';
  const maxRamMb = (server?.maxRam || 4) * 1024;
  const currentMemMb = isOnline ? (stats?.memoryMb || 0) : 0;
  const memPercent = Math.min(100, Math.round((currentMemMb / maxRamMb) * 100));
  const cpuPercent = isOnline ? (stats?.cpu || 0) : 0;

  // Dynamically parse TPS and tick-lag from server output logs
  const { currentTps, estimatedMspt, lagCount } = useMemo(() => {
    if (!isOnline) return { currentTps: 0.00, estimatedMspt: 0.0, lagCount: 0 };
    let tps = 20.00;
    let mspt = 12.0;
    let lags = 0;

    const serverLogs = logs.filter(l => !server || l.serverId === server.id);
    for (const entry of serverLogs) {
      const tpsMatch = entry.line.match(/TPS from last 1m, 5m, 15m:\s*\*?(\d+(?:\.\d+)?)/i);
      if (tpsMatch && tpsMatch[1]) {
        tps = Math.min(20, Math.max(0, parseFloat(tpsMatch[1])));
        mspt = tps > 0 ? Math.min(500, +(1000 / tps - 38).toFixed(1)) : 500;
      }
      const lagMatch = entry.line.match(/Can't keep up!.*?Running (\d+)ms/i);
      if (lagMatch && lagMatch[1]) {
        lags += 1;
        const behindMs = parseInt(lagMatch[1], 10);
        const drop = Math.min(15, behindMs / 1000);
        tps = Math.max(1, +(20 - drop).toFixed(2));
        mspt = +(50 + behindMs / 100).toFixed(1);
      }
    }
    return { currentTps: tps, estimatedMspt: Math.max(5, mspt), lagCount: lags };
  }, [isOnline, logs, server]);

  const tpsPercent = isOnline ? Math.min(100, Math.round((currentTps / 20) * 100)) : 0;

  const formatUptime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}h ${m}m ${s}s`;
  };

  return (
    <div style={{ padding: '24px', overflowY: 'auto', flex: 1, background: 'var(--bg-main)', display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Grid of Metric Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
        {/* CPU Card */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Cpu size={14} color="var(--primary)" /> CPU Load
            </span>
            <span className="text-amber">{cpuPercent}%</span>
          </div>
          <div style={{ padding: '14px' }}>
            <div style={{ fontSize: '24px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '10px', fontVariantNumeric: 'tabular-nums' }}>
              {cpuPercent}%
            </div>
            <div style={{ height: '6px', background: 'var(--bg-input)', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--border)' }}>
              <div style={{ width: `${cpuPercent}%`, height: '100%', background: cpuPercent > 80 ? 'var(--error)' : 'var(--primary)', transition: 'width 200ms ease-out' }} />
            </div>
            <div className="text-muted" style={{ fontSize: '11px', marginTop: '10px' }}>
              Host Cores: {systemInfo?.cpus || 4} · Scheduler: FIFO
            </div>
          </div>
        </div>

        {/* RAM Card */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <HardDrive size={14} color="var(--primary)" /> Memory Heap
            </span>
            <span className="text-amber">{memPercent}%</span>
          </div>
          <div style={{ padding: '14px' }}>
            <div style={{ fontSize: '24px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '10px', fontVariantNumeric: 'tabular-nums' }}>
              {currentMemMb} <span className="text-muted" style={{ fontSize: '13px', fontWeight: 500 }}>/ {maxRamMb} MB</span>
            </div>
            <div style={{ height: '6px', background: 'var(--bg-input)', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--border)' }}>
              <div style={{ width: `${memPercent}%`, height: '100%', background: memPercent > 85 ? 'var(--error)' : 'var(--cyan)', transition: 'width 200ms ease-out' }} />
            </div>
            <div className="text-muted" style={{ fontSize: '11px', marginTop: '10px' }}>
              Flags: -Xms{server?.minRam || 2}G -Xmx{server?.maxRam || 4}G {server?.useAikarFlags ? '(Aikar G1GC)' : ''}
            </div>
          </div>
        </div>

        {/* TPS & Engine Health */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Activity size={14} color="var(--primary)" /> Tick Rate (TPS)
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className={isOnline ? (currentTps < 18 ? 'text-amber' : 'text-cyan') : 'text-muted'}>
                {isOnline ? `${currentTps.toFixed(1)} TPS` : 'Offline'}
              </span>
              {isOnline && onSendCommand && (
                <button
                  type="button"
                  className="cli-btn cli-btn-muted"
                  style={{ padding: '2px 7px', fontSize: '10px' }}
                  onClick={() => onSendCommand('tps')}
                  title="Poll live TPS from server console"
                >
                  <RefreshCw size={10} /> Poll
                </button>
              )}
            </span>
          </div>
          <div style={{ padding: '14px' }}>
            <div style={{ fontSize: '24px', fontWeight: 700, color: isOnline ? (currentTps < 18 ? 'var(--secondary)' : 'var(--primary)') : 'var(--muted-text)', marginBottom: '10px', fontVariantNumeric: 'tabular-nums' }}>
              {currentTps.toFixed(2)} <span className="text-muted" style={{ fontSize: '13px', fontWeight: 500 }}>/ 20.00</span>
            </div>
            <div style={{ height: '6px', background: 'var(--bg-input)', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--border)' }}>
              <div style={{ width: `${tpsPercent}%`, height: '100%', background: currentTps < 18 ? 'var(--secondary)' : 'var(--primary)', transition: 'width 200ms ease-out' }} />
            </div>
            <div className="text-muted" style={{ fontSize: '11px', marginTop: '10px' }}>
              {isOnline ? `MSPT: ~${estimatedMspt.toFixed(1)}ms · Lag Events: ${lagCount}` : 'MSPT: 0.0ms (Offline)'} · {server?.engine ? server.engine.toUpperCase() : 'NONE'}
            </div>
          </div>
        </div>

        {/* Uptime & Process */}
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Clock size={14} color="var(--primary)" /> PROCESS LIFECYCLE
            </span>
            <span className="text-amber">[{server?.status?.toUpperCase() || 'STOPPED'}]</span>
          </div>
          <div style={{ padding: '12px' }}>
            <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--primary)', marginBottom: '8px' }}>
              {stats?.uptime ? formatUptime(stats.uptime) : '0h 0m 0s'}
            </div>
            <div className="text-muted" style={{ fontSize: '12px', lineHeight: '1.6' }}>
              WATCHDOG AUTO-REBOOT: {server?.autoRestart ? '[ACTIVE]' : '[DISABLED]'}<br />
              NETWORK PORT: {server?.port || 25565} (TCP/UDP)<br />
              ONLINE-MODE: {server?.onlineMode ? '[ENFORCED]' : '[OFFLINE / CRACKED]'}
            </div>
          </div>
        </div>
      </div>

      {/* Raw Telemetry Log Stream */}
      <div className="cli-pane" style={{ flex: 1, minHeight: '180px' }}>
        <div className="cli-pane-header">
          <span>&gt; RECENT PERFORMANCE TELEMETRY TICKS</span>
          <span className="text-muted">POLL_INTERVAL: 1500MS</span>
        </div>
        <div style={{ padding: '10px', overflowX: 'auto' }}>
          <table className="cli-table">
            <thead>
              <tr>
                <th>TIMESTAMP</th>
                <th>CPU USAGE</th>
                <th>ASCII CPU GAUGE</th>
                <th>RAM USAGE</th>
                <th>ASCII RAM GAUGE</th>
                <th>STATUS</th>
              </tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '20px' }}>
                    WAITING FOR METRIC SAMPLES FROM SPAWNED PROCESS...
                  </td>
                </tr>
              ) : (
                history.slice().reverse().map((h, i) => (
                  <tr key={i}>
                    <td className="text-muted">{h.time}</td>
                    <td>{h.cpu}%</td>
                    <td>
                      <div style={{ width: '90px', height: '5px', background: 'var(--bg-input)', borderRadius: '999px', overflow: 'hidden' }}>
                        <div style={{ width: `${Math.min(100, h.cpu)}%`, height: '100%', background: h.cpu > 80 ? 'var(--error)' : 'var(--primary)' }} />
                      </div>
                    </td>
                    <td>{h.mem} MB</td>
                    <td>
                      <div style={{ width: '90px', height: '5px', background: 'var(--bg-input)', borderRadius: '999px', overflow: 'hidden' }}>
                        <div style={{ width: `${Math.min(100, Math.round((h.mem / maxRamMb) * 100))}%`, height: '100%', background: 'var(--cyan)' }} />
                      </div>
                    </td>
                    <td><span className="status-badge status-online">OK</span></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
