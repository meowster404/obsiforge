import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { ServerConfig, PlayersData, AddonItem } from '../types/electron';
import { Users, Shield, UserX, AlertTriangle, UserCheck, ShieldAlert, Plus, Trash2, Ban, ShieldCheck, EyeOff, Lock, CheckCircle, Save, Download, Upload, Power, Sliders } from 'lucide-react';

import { notifyError, notifySuccess } from '../utils/toast';

interface PlayersViewProps {
  server: ServerConfig | null;
  onSendCommand: (cmd: string) => void;
}

export const PlayersView: React.FC<PlayersViewProps> = ({ server, onSendCommand }) => {
  const [subTab, setSubTab] = useState<'online' | 'ops' | 'whitelist' | 'bans' | 'security'>('online');
  const [playersData, setPlayersData] = useState<PlayersData>({
    ops: [],
    whitelist: [],
    bannedPlayers: [],
    bannedIps: []
  });

  // Dynamic online players populated via server logs & queries
  const [onlinePlayers, setOnlinePlayers] = useState<Array<{ name: string; ip: string; ping: number | null; isOp: boolean; warnings: number }>>([]);

  const [inputName, setInputName] = useState('');
  const [banReason, setBanReason] = useState('Violating server rules');
  const [applyingShield, setApplyingShield] = useState(false);
  const [shieldSuccessMsg, setShieldSuccessMsg] = useState<string | null>(null);

  // User-customizable security settings (backed by server.properties)
  const [securityProps, setSecurityProps] = useState<Record<string, string>>({});
  const [savingSecurityProps, setSavingSecurityProps] = useState(false);
  const [customSecurityEnabled, setCustomSecurityEnabled] = useState(true);

  // Custom security mods / plugins state
  const [installedAddons, setInstalledAddons] = useState<AddonItem[]>([]);
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [customModUrl, setCustomModUrl] = useState('');
  const [customModFilename, setCustomModFilename] = useState('');
  const [installingCustomMod, setInstallingCustomMod] = useState(false);
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});

  const loadData = useCallback(async () => {
    if (!server) return;
    try {
      const data = await window.mcServerAPI.getPlayersData(server.id);
      setPlayersData(data);
    } catch (e) {
      console.error('Failed reading players data:', e);
    }
  }, [server]);

  const loadSecurityData = useCallback(async () => {
    if (!server) return;
    try {
      const [props, addons] = await Promise.all([
        window.mcServerAPI.getProperties(server.id).catch(() => ({} as Record<string, string>)),
        window.mcServerAPI.listAddons(server.id).catch(() => [] as AddonItem[])
      ]);
      setSecurityProps(props || {});
      setInstalledAddons(addons || []);
    } catch (e) {
      console.error('Failed loading security settings:', e);
    }
  }, [server]);

  useEffect(() => {
    if (server && subTab === 'security') {
      loadSecurityData();
    }
  }, [server, subTab, loadSecurityData]);

  useEffect(() => {
    if (!server) return;
    let isCancelled = false;

    const parseLogLine = (
      prev: Array<{ name: string; ip: string; ping: number | null; isOp: boolean; warnings: number }>,
      rawLine: string
    ) => {
      const line = String(rawLine || '').replace(/\x1b\[[0-9;]*m/g, '');
      if (/Server process exited with code/i.test(line)) {
        return [];
      }
      let next = prev;

      // Match player join or login with IP
      const joinMatch = line.match(/(?:INFO\]:\s*|^)([a-zA-Z0-9_]{2,16})(?:\[\/([^\]:]+)(?::\d+)?\])?\s+(?:joined the game|logged in with entity id)/i);
      if (joinMatch) {
        const pName = joinMatch[1];
        const pIp = joinMatch[2] || '';
        const existingIdx = next.findIndex(p => p.name.toLowerCase() === pName.toLowerCase());
        if (existingIdx === -1) {
          next = [...next, { name: pName, ip: pIp || 'Connected', ping: null, isOp: false, warnings: 0 }];
        } else if (pIp && (next[existingIdx].ip === 'Connected' || !next[existingIdx].ip)) {
          next = next.map((p, i) => i === existingIdx ? { ...p, ip: pIp } : p);
        }
      }

      // Match ping output
      const pingMatch = line.match(/([a-zA-Z0-9_]{2,16})(?:'s)?\s+(?:ping|latency)(?:\s+is)?[:\s]+(\d+)\s*ms/i);
      if (pingMatch) {
        const pName = pingMatch[1];
        const pingVal = parseInt(pingMatch[2], 10);
        next = next.map(p => p.name.toLowerCase() === pName.toLowerCase() ? { ...p, ping: pingVal } : p);
      }

      // Match warning / violation log lines
      const warnMatch = line.match(/(?:WARN|VIOLATION|ANTI-?CHEAT).*?\b([a-zA-Z0-9_]{2,16})\b/i);
      if (warnMatch) {
        const pName = warnMatch[1];
        next = next.map(p => p.name.toLowerCase() === pName.toLowerCase() ? { ...p, warnings: p.warnings + 1 } : p);
      }

      // Match player leave / disconnect
      const leaveMatch = line.match(/(?:INFO\]:\s*|^)([a-zA-Z0-9_]{2,16})\s+(?:left the game|lost connection:)/i);
      if (leaveMatch) {
        const pName = leaveMatch[1];
        next = next.filter(p => p.name.toLowerCase() !== pName.toLowerCase());
      }

      return next;
    };

    window.mcServerAPI.getPlayersData(server.id)
      .then(data => {
        if (!isCancelled) setPlayersData(data);
      })
      .catch(e => {
        console.error('Failed reading players data:', e);
      });

    // Replay buffered logs so players who joined before opening this tab are shown immediately.
    if (window.mcServerAPI?.getServerLogs) {
      window.mcServerAPI.getServerLogs(server.id)
        .then(buffered => {
          if (isCancelled || !Array.isArray(buffered)) return;
          let replayed: Array<{ name: string; ip: string; ping: number | null; isOp: boolean; warnings: number }> = [];
          for (const entry of buffered) {
            replayed = parseLogLine(replayed, entry.line);
          }
          setOnlinePlayers(replayed);
        })
        .catch(() => {});
    }

    if (window.mcServerAPI) {
      const unsub = window.mcServerAPI.onServerLog((logData) => {
        if (logData.serverId && logData.serverId !== server.id) return;
        setOnlinePlayers(prev => parseLogLine(prev, logData.line));
      });
      return () => {
        isCancelled = true;
        unsub();
      };
    }
    return () => {
      isCancelled = true;
    };
  }, [server?.id]);

  // Actions
  const handleOpPlayer = async (name: string) => {
    if (!server) return;
    await window.mcServerAPI.executePlayerAction(server.id, 'op', { name });
    setTimeout(loadData, 1000);
  };

  const handleDeopPlayer = async (name: string) => {
    if (!server) return;
    await window.mcServerAPI.executePlayerAction(server.id, 'deop', { name });
    setTimeout(loadData, 1000);
  };

  const handleWhitelistAdd = async (name: string) => {
    if (!server || !name) return;
    await window.mcServerAPI.executePlayerAction(server.id, 'whitelist_add', { name });
    setInputName('');
    setTimeout(loadData, 1000);
  };

  const handleWhitelistRemove = async (name: string) => {
    if (!server) return;
    await window.mcServerAPI.executePlayerAction(server.id, 'whitelist_remove', { name });
    setTimeout(loadData, 1000);
  };

  const handleKickPlayer = (name: string) => {
    onSendCommand(`kick ${name} Kicked by console operator`);
    setOnlinePlayers(prev => prev.filter(p => p.name !== name));
  };

  const handleBanPlayer = (name: string) => {
    onSendCommand(`ban ${name} ${banReason}`);
    setOnlinePlayers(prev => prev.filter(p => p.name !== name));
    setTimeout(loadData, 1000);
  };

  const handlePardonPlayer = (name: string) => {
    onSendCommand(`pardon ${name}`);
    setTimeout(loadData, 1000);
  };

  const handleWarnPlayer = (name: string) => {
    setOnlinePlayers(prev => prev.map(p => {
      if (p.name === name) {
        const nextWarnings = p.warnings + 1;
        onSendCommand(`say [WARN] ${p.name} has received warning ${nextWarnings}/3: ${banReason}`);
        if (nextWarnings >= 3) {
          onSendCommand(`kick ${p.name} Maximum warning limit reached (3/3)`);
        }
        return { ...p, warnings: nextWarnings };
      }
      return p;
    }));
  };

  const handleApplyAntiCheatShield = async () => {
    if (!server) return;
    setApplyingShield(true);
    setShieldSuccessMsg(null);
    try {
      const res = await window.mcServerAPI.applyAntiCheatShield(server.id);
      if (res && res.success) {
        setShieldSuccessMsg(res.message || 'Anti-Cheat & Exploit Hardening Shield successfully enforced!');
        notifySuccess('Anti-Cheat Shield deployed.');
        await loadSecurityData();
        setTimeout(() => setShieldSuccessMsg(null), 5000);
      } else {
        notifyError('Failed applying anti-cheat shield: ' + (res?.message || 'Unknown error'));
      }
    } catch (e: any) {
      notifyError('Error applying anti-cheat shield: ' + (e.message || e));
    } finally {
      setApplyingShield(false);
    }
  };

  const handleSaveSecuritySettings = async () => {
    if (!server) return;
    setSavingSecurityProps(true);
    try {
      const latest = await window.mcServerAPI.getProperties(server.id).catch(() => ({}));
      const merged = {
        ...latest,
        'white-list': securityProps['white-list'] ?? 'false',
        'enforce-whitelist': securityProps['enforce-whitelist'] ?? (securityProps['white-list'] ?? 'false'),
        'online-mode': securityProps['online-mode'] ?? String(server.onlineMode ?? true),
        'allow-flight': securityProps['allow-flight'] ?? 'false',
        'prevent-proxy-connections': securityProps['prevent-proxy-connections'] ?? 'true',
        'sync-chunk-writes': securityProps['sync-chunk-writes'] ?? 'true',
        'rate-limit': securityProps['rate-limit'] ?? '100',
        'spawn-protection': securityProps['spawn-protection'] ?? '16'
      };
      const ok = await window.mcServerAPI.saveProperties(server.id, merged);
      if (ok) {
        setSecurityProps(merged);
        notifySuccess('Security settings saved to server.properties. Restart server to apply network changes.');
      } else {
        notifyError('Failed to save security settings.');
      }
    } catch (e: any) {
      notifyError('Error saving security settings: ' + (e.message || e));
    } finally {
      setSavingSecurityProps(false);
    }
  };

  const handleInstallSecurityMod = async (slug: string, title: string) => {
    if (!server) return;
    if (server.engine === 'vanilla' || server.engine === 'bedrock') {
      notifyError(`${server.engine.toUpperCase()} does not support mods or plugins. Switch to Paper, Purpur, Fabric, Forge, or NeoForge.`);
      return;
    }
    setInstallingSlug(slug);
    try {
      const cleanMc = (server.mcVersion || '').match(/(\d+\.\d+(?:\.\d+)?)/)?.[1] || '';
      const versionsRes = await axios.get(`https://api.modrinth.com/v2/project/${slug}/version`, { timeout: 15000 });
      const versions = Array.isArray(versionsRes.data) ? versionsRes.data : [];
      const loaderAliases = ['paper', 'purpur', 'spigot'].includes(server.engine)
        ? ['paper', 'purpur', 'spigot', 'bukkit']
        : [server.engine];
      const match = versions.find((v: any) => {
        const loaderOk = !v.loaders?.length || v.loaders.some((l: string) => loaderAliases.includes(l));
        const mcOk = !cleanMc || v.game_versions?.includes(cleanMc);
        return loaderOk && mcOk && v.files?.length > 0;
      }) || versions.find((v: any) => {
        const loaderOk = !v.loaders?.length || v.loaders.some((l: string) => loaderAliases.includes(l));
        return loaderOk && v.files?.length > 0;
      });
      if (!match) {
        notifyError(`No compatible ${server.engine} release found on Modrinth for ${title}.`);
        return;
      }
      const primaryFile = match.files.find((f: any) => f.primary) || match.files[0];
      const res = await window.mcServerAPI.installAddonFromUrl(server.id, primaryFile.url, primaryFile.filename);
      if (res && res.success) {
        notifySuccess(`Installed ${title} (${primaryFile.filename})`);
        await loadSecurityData();
      } else {
        notifyError(`Failed to install ${title}.`);
      }
    } catch (e: any) {
      notifyError(`Modrinth install failed for ${title}: ${e.message || e}`);
    } finally {
      setInstallingSlug(null);
    }
  };

  const handleInstallCustomModUrl = async () => {
    if (!server || !customModUrl.trim()) return;
    setInstallingCustomMod(true);
    try {
      const url = customModUrl.trim();
      const inferredName = customModFilename.trim() || url.split('/').pop()?.split('?')[0] || `custom-security-${Date.now()}.jar`;
      const finalName = inferredName.endsWith('.jar') ? inferredName : `${inferredName}.jar`;
      const res = await window.mcServerAPI.installAddonFromUrl(server.id, url, finalName);
      if (res && res.success) {
        notifySuccess(`Installed custom security module: ${finalName}`);
        setCustomModUrl('');
        setCustomModFilename('');
        await loadSecurityData();
      } else {
        notifyError('Failed to install custom module.');
      }
    } catch (e: any) {
      notifyError(`Error installing custom module: ${e.message || e}`);
    } finally {
      setInstallingCustomMod(false);
    }
  };

  const handleUploadCustomModFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !server) return;
    const filePath = (file as any).path;
    if (!filePath) {
      notifyError('Direct file path is only available in the desktop app. Use the Custom URL installer instead.');
      return;
    }
    setInstallingCustomMod(true);
    try {
      const res = await window.mcServerAPI.installAddonFromFile(server.id, filePath);
      if (res && res.success) {
        notifySuccess(`Installed custom security jar: ${res.fileName}`);
        await loadSecurityData();
      } else {
        notifyError('Failed to install local .jar file.');
      }
    } catch (err: any) {
      notifyError('Error installing local .jar: ' + (err.message || err));
    } finally {
      setInstallingCustomMod(false);
      e.target.value = '';
    }
  };

  const handleToggleAddon = async (addon: AddonItem) => {
    if (!server) return;
    const ok = await window.mcServerAPI.toggleAddon(server.id, addon.fileName, !addon.enabled);
    if (ok) {
      notifySuccess(`${addon.name} ${addon.enabled ? 'disabled' : 'enabled'}.`);
      await loadSecurityData();
    }
  };

  const handleDeleteAddon = async (addon: AddonItem) => {
    if (!server) return;
    const ok = await window.mcServerAPI.deleteAddon(server.id, addon.fileName);
    if (ok) {
      notifySuccess(`Removed ${addon.name}.`);
      await loadSecurityData();
    }
  };

  return (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)', gap: '16px', overflowY: 'auto' }}>
      {/* Subtabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', flexShrink: 0, gap: '8px', borderBottom: '1px solid var(--border)', paddingBottom: '12px' }}>
        <button className={`cli-btn ${subTab === 'online' ? '' : 'cli-btn-muted'}`} onClick={() => setSubTab('online')}>
          <Users size={13} /> Online ({onlinePlayers.length})
        </button>
        <button className={`cli-btn ${subTab === 'ops' ? '' : 'cli-btn-muted'}`} onClick={() => setSubTab('ops')}>
          <Shield size={13} /> Ops ({playersData.ops.length})
        </button>
        <button className={`cli-btn ${subTab === 'whitelist' ? '' : 'cli-btn-muted'}`} onClick={() => setSubTab('whitelist')}>
          <UserCheck size={13} /> Whitelist ({playersData.whitelist.length})
        </button>
        <button className={`cli-btn ${subTab === 'bans' ? 'cli-btn-danger' : 'cli-btn-muted'}`} onClick={() => setSubTab('bans')}>
          <UserX size={13} /> Bans ({playersData.bannedPlayers.length})
        </button>
        <button className={`cli-btn ${subTab === 'security' ? '' : 'cli-btn-muted'}`} onClick={() => setSubTab('security')}>
          <ShieldAlert size={13} /> IP Guardian &amp; Cracked Security
        </button>
      </div>

      {/* ========================================================================= */}
      {/* ONLINE PLAYERS                                                            */}
      {/* ========================================================================= */}
      {subTab === 'online' && (
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span>&gt; CURRENTLY CONNECTED SESSIONS</span>
            <span className="text-muted">COUNT: {onlinePlayers.length}</span>
          </div>
          <div style={{ padding: '10px' }}>
            <table className="cli-table">
              <thead>
                <tr>
                  <th>AVATAR</th>
                  <th>USERNAME</th>
                  <th>IP ADDRESS</th>
                  <th>PING</th>
                  <th>ROLE</th>
                  <th>WARNS</th>
                  <th style={{ textAlign: 'right' }}>ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {onlinePlayers.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '24px' }}>
                      NO PLAYERS CONNECTED AT THIS TIME.
                    </td>
                  </tr>
                ) : (
                  onlinePlayers.map((player, idx) => {
                    const isOpPlayer = player.isOp || playersData.ops.some(op => op.name.toLowerCase() === player.name.toLowerCase());
                    return (
                    <tr key={idx}>
                      <td style={{ width: '40px' }}>
                        <div style={{ width: '28px', height: '28px', borderRadius: 'var(--radius-sm)', background: 'var(--accent-soft)', border: '1px solid var(--accent-border)', color: 'var(--accent-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 700 }}>
                          {player.name.slice(0, 2).toUpperCase()}
                        </div>
                      </td>
                      <td style={{ fontWeight: 700 }}>{player.name}</td>
                      <td className="text-muted">{player.ip}</td>
                      <td className="text-cyan">{player.ping !== null ? `${player.ping}ms` : '—'}</td>
                      <td>
                        {isOpPlayer ? (
                          <span className="status-badge status-online">OP</span>
                        ) : (
                          <span className="status-badge status-stopped">PLAYER</span>
                        )}
                      </td>
                      <td style={{ color: player.warnings > 0 ? 'var(--secondary)' : 'var(--muted-text)' }}>
                        {player.warnings}/3
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          className="cli-btn cli-btn-muted"
                          style={{ padding: '2px 6px', fontSize: '10px', marginRight: '4px' }}
                          onClick={() => isOpPlayer ? handleDeopPlayer(player.name) : handleOpPlayer(player.name)}
                        >
                          {isOpPlayer ? 'De-Op' : 'Op'}
                        </button>
                        <button
                          className="cli-btn cli-btn-secondary"
                          style={{ padding: '2px 6px', fontSize: '10px', marginRight: '4px' }}
                          onClick={() => handleWarnPlayer(player.name)}
                        >
                          Warn
                        </button>
                        <button
                          className="cli-btn cli-btn-danger"
                          style={{ padding: '2px 6px', fontSize: '10px', marginRight: '4px' }}
                          onClick={() => handleKickPlayer(player.name)}
                        >
                          Kick
                        </button>
                        <button
                          className="cli-btn cli-btn-danger"
                          style={{ padding: '2px 6px', fontSize: '10px' }}
                          onClick={() => handleBanPlayer(player.name)}
                        >
                          Ban
                        </button>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* OPERATORS                                                                 */}
      {/* ========================================================================= */}
      {subTab === 'ops' && (
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span>&gt; SERVER OPERATORS // OPS.JSON</span>
            <span className="text-muted">TOTAL: {playersData.ops.length}</span>
          </div>
          <div style={{ padding: '12px' }}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
              <input
                type="text"
                className="cli-input"
                placeholder="Minecraft username to OP..."
                value={inputName}
                onChange={(e) => setInputName(e.target.value)}
              />
              <button className="cli-btn" onClick={() => { handleOpPlayer(inputName); setInputName(''); }}>
                <Plus size={13} /> Grant Op
              </button>
            </div>

            <table className="cli-table">
              <thead>
                <tr>
                  <th>USERNAME</th>
                  <th>UUID</th>
                  <th>LEVEL</th>
                  <th>BYPASS LIMIT</th>
                  <th style={{ textAlign: 'right' }}>ACTION</th>
                </tr>
              </thead>
              <tbody>
                {playersData.ops.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '20px' }}>
                      NO OPS REGISTERED YET. GRANT OP USING THE INPUT ABOVE OR VIA CONSOLE.
                    </td>
                  </tr>
                ) : (
                  playersData.ops.map((op, i) => (
                    <tr key={i}>
                      <td style={{ fontWeight: 700 }}>{op.name}</td>
                      <td className="text-muted" style={{ fontSize: '11px' }}>{op.uuid || 'N/A'}</td>
                      <td className="text-amber">LVL {op.level || 4}</td>
                      <td>{op.bypassesPlayerLimit ? 'YES' : 'NO'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button className="cli-btn cli-btn-danger" style={{ padding: '2px 6px', fontSize: '10px' }} onClick={() => handleDeopPlayer(op.name)}>
                          <Trash2 size={10} /> Revoke
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* WHITELIST                                                                 */}
      {/* ========================================================================= */}
      {subTab === 'whitelist' && (
        <div className="cli-pane">
          <div className="cli-pane-header">
            <span>&gt; ACCESS CONTROL // WHITELIST.JSON</span>
            <span className="text-muted">TOTAL: {playersData.whitelist.length}</span>
          </div>
          <div style={{ padding: '12px' }}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
              <input
                type="text"
                className="cli-input"
                placeholder="Minecraft username to whitelist..."
                value={inputName}
                onChange={(e) => setInputName(e.target.value)}
              />
              <button className="cli-btn" onClick={() => handleWhitelistAdd(inputName)}>
                <Plus size={13} /> Add to Whitelist
              </button>
              <button className="cli-btn cli-btn-secondary" onClick={() => onSendCommand('whitelist reload')}>
                Reload Whitelist
              </button>
            </div>

            <table className="cli-table">
              <thead>
                <tr>
                  <th>AVATAR</th>
                  <th>USERNAME</th>
                  <th>UUID</th>
                  <th>ROLE</th>
                  <th style={{ textAlign: 'right' }}>ACTION</th>
                </tr>
              </thead>
              <tbody>
                {playersData.whitelist.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '20px' }}>
                      WHITELIST IS EMPTY. ANYONE CAN JOIN UNLESS WHITELIST IS ENFORCED.
                    </td>
                  </tr>
                ) : (
                  playersData.whitelist.map((w, i) => {
                    const opEntry = playersData.ops.find(
                      (op) => op.name.toLowerCase() === w.name.toLowerCase()
                    );
                    const isOnline = onlinePlayers.some(
                      (p) => p.name.toLowerCase() === w.name.toLowerCase()
                    );
                    return (
                      <tr key={i}>
                        <td style={{ width: '44px' }}>
                          {!failedAvatars[w.name] ? (
                            <img
                              src={`https://mc-heads.net/avatar/${encodeURIComponent(w.name)}/28`}
                              alt={w.name}
                              width={28}
                              height={28}
                              style={{
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid var(--border)',
                                display: 'block',
                                background: 'var(--bg-elevated)'
                              }}
                              onError={() => setFailedAvatars((prev) => ({ ...prev, [w.name]: true }))}
                            />
                          ) : (
                            <div
                              style={{
                                width: '28px',
                                height: '28px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--accent-soft)',
                                border: '1px solid var(--accent-border)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '11px',
                                fontWeight: 700,
                                color: 'var(--accent-light)'
                              }}
                            >
                              {w.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            {w.name}
                            {isOnline && (
                              <span
                                title="Online"
                                style={{
                                  width: '7px',
                                  height: '7px',
                                  borderRadius: '50%',
                                  background: 'var(--primary)',
                                  display: 'inline-block'
                                }}
                              />
                            )}
                          </span>
                        </td>
                        <td className="text-muted" style={{ fontSize: '11px', fontFamily: 'var(--font-mono)' }}>{w.uuid || 'N/A'}</td>
                        <td>
                          {opEntry ? (
                            <span className="status-badge status-online">OP · LVL {opEntry.level || 4}</span>
                          ) : (
                            <span className="status-badge status-stopped">PLAYER</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            className="cli-btn cli-btn-muted"
                            style={{ padding: '2px 6px', fontSize: '10px', marginRight: '4px' }}
                            onClick={() => (opEntry ? handleDeopPlayer(w.name) : handleOpPlayer(w.name))}
                          >
                            {opEntry ? 'De-Op' : 'Op'}
                          </button>
                          <button className="cli-btn cli-btn-danger" style={{ padding: '2px 6px', fontSize: '10px' }} onClick={() => handleWhitelistRemove(w.name)}>
                            <Trash2 size={10} /> Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* BANS                                                                      */}
      {/* ========================================================================= */}
      {subTab === 'bans' && (
        <div className="cli-pane">
          <div className="cli-pane-header" style={{ borderBottomColor: 'var(--error)' }}>
            <span className="text-red">&gt; SECURITY EXCLUSION LIST // BANNED PLAYERS &amp; IPS</span>
            <span className="text-muted">COUNT: {playersData.bannedPlayers.length}</span>
          </div>
          <div style={{ padding: '12px' }}>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
              <input
                type="text"
                className="cli-input"
                placeholder="Username or IP to ban..."
                value={inputName}
                onChange={(e) => setInputName(e.target.value)}
              />
              <input
                type="text"
                className="cli-input"
                placeholder="Reason..."
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
              />
              <button className="cli-btn cli-btn-danger" onClick={() => { handleBanPlayer(inputName); setInputName(''); }}>
                <Ban size={13} /> Ban Target
              </button>
            </div>

            <table className="cli-table">
              <thead>
                <tr>
                  <th>NAME / IP</th>
                  <th>REASON</th>
                  <th>SOURCE</th>
                  <th>DATE</th>
                  <th style={{ textAlign: 'right' }}>ACTION</th>
                </tr>
              </thead>
              <tbody>
                {playersData.bannedPlayers.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--muted-text)', padding: '20px' }}>
                      NO BANNED PLAYERS ON RECORD.
                    </td>
                  </tr>
                ) : (
                  playersData.bannedPlayers.map((b, i) => (
                    <tr key={i}>
                      <td className="text-red" style={{ fontWeight: 700 }}>{b.name}</td>
                      <td>{b.reason || 'None specified'}</td>
                      <td className="text-muted">{b.source || 'Console'}</td>
                      <td className="text-muted">{b.created || 'N/A'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button className="cli-btn cli-btn-muted" style={{ padding: '2px 6px', fontSize: '10px' }} onClick={() => handlePardonPlayer(b.name)}>
                          Pardon
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SECURITY GUARDIAN & CUSTOM SECURITY SETTINGS                              */}
      {/* ========================================================================= */}
      {subTab === 'security' && (() => {
        const isPaperFamily = Boolean(server && ['paper', 'purpur'].includes(server.engine));
        const supportsAddons = Boolean(server && !['vanilla', 'bedrock'].includes(server.engine));
        const whitelistEnabled = securityProps['white-list'] === 'true';
        const onlineModeEnabled = (securityProps['online-mode'] ?? String(server?.onlineMode ?? true)) !== 'false';
        const rejectFlight = securityProps['allow-flight'] !== 'true';
        const blockProxies = securityProps['prevent-proxy-connections'] === 'true';
        const syncChunkWrites = securityProps['sync-chunk-writes'] !== 'false';
        const rateLimit = securityProps['rate-limit'] ?? '100';
        const spawnProtection = securityProps['spawn-protection'] ?? '16';

        const curatedSecurityCatalog = [
          {
            slug: 'grimac',
            name: 'GrimAC Anti-Cheat',
            category: 'Combat & Movement',
            description: 'Predictive packet anti-cheat for Killaura, Reach, Speed, Jesus & Elytra exploits.',
            engines: ['paper', 'purpur', 'spigot', 'fabric']
          },
          {
            slug: isPaperFamily ? 'loginsecurity' : 'easyauth',
            name: isPaperFamily ? 'LoginSecurity' : 'EasyAuth',
            category: 'Offline / Cracked Auth',
            description: 'In-game password login & session protection to prevent username spoofing.',
            engines: ['paper', 'purpur', 'spigot', 'fabric']
          },
          {
            slug: 'skinsrestorer',
            name: 'SkinsRestorer',
            category: 'Identity & Skins',
            description: 'Restores player skins on offline/cracked and proxy-connected servers.',
            engines: ['paper', 'purpur', 'spigot', 'fabric']
          },
          {
            slug: isPaperFamily ? 'coreprotect' : 'ledger',
            name: isPaperFamily ? 'CoreProtect' : 'Ledger',
            category: 'Anti-Grief & Rollback',
            description: 'Logs block breaks, container access, and explosions with instant rollback.',
            engines: ['paper', 'purpur', 'spigot', 'fabric']
          }
        ];

        const toggleProp = (key: string, nextVal: boolean) => {
          setSecurityProps((prev) => ({
            ...prev,
            [key]: nextVal ? 'true' : 'false',
            ...(key === 'white-list' ? { 'enforce-whitelist': nextVal ? 'true' : 'false' } : {})
          }));
        };

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* 1. User-Enabled Customizable Security Settings */}
            <div className="cli-pane">
              <div className="cli-pane-header">
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <ShieldCheck size={15} color="var(--accent-light)" />
                  <span>&gt; SECURITY &amp; EXPLOIT HARDENING // USER SETTINGS</span>
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    className={`cli-btn ${customSecurityEnabled ? '' : 'cli-btn-muted'}`}
                    style={{ fontSize: '11px', padding: '4px 10px' }}
                    onClick={() => setCustomSecurityEnabled((v) => !v)}
                    title="Enable or disable custom security customization"
                  >
                    <Sliders size={12} />
                    <span>{customSecurityEnabled ? 'Custom Settings: Enabled' : 'Custom Settings: Locked'}</span>
                  </button>
                  <button
                    className="cli-btn cli-btn-secondary"
                    style={{ fontSize: '11px', padding: '4px 10px' }}
                    onClick={handleApplyAntiCheatShield}
                    disabled={applyingShield}
                    title="Enforce recommended hardening defaults and Paper/Purpur Anti-Xray Mode 2"
                  >
                    <Lock size={12} />
                    <span>{applyingShield ? 'Hardening...' : 'Enforce Recommended Defaults'}</span>
                  </button>
                </div>
              </div>

              <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {shieldSuccessMsg && (
                  <div
                    style={{
                      padding: '8px 12px',
                      background: 'var(--primary-soft)',
                      border: '1px solid var(--primary)',
                      borderRadius: 'var(--radius-sm)',
                      color: 'var(--primary)',
                      fontSize: '12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    <CheckCircle size={14} />
                    <span>{shieldSuccessMsg}</span>
                  </div>
                )}

                <div className="text-muted" style={{ fontSize: '12px', lineHeight: '1.5' }}>
                  Customize server-side security rules directly for <strong style={{ color: 'var(--text-primary)' }}>{server?.name || 'this node'}</strong>. Toggle protections below and save to update <code>server.properties</code>, or click <em>Enforce Recommended Defaults</em>.
                </div>

                {/* Interactive Settings Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: '10px', opacity: customSecurityEnabled ? 1 : 0.65 }}>
                  {/* Whitelist Enforcement */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <UserCheck size={14} color="var(--accent-light)" /> Whitelist Enforcement
                      </span>
                      <button
                        className={`cli-btn ${whitelistEnabled ? '' : 'cli-btn-muted'}`}
                        style={{ padding: '2px 8px', fontSize: '10px' }}
                        disabled={!customSecurityEnabled}
                        onClick={() => toggleProp('white-list', !whitelistEnabled)}
                      >
                        {whitelistEnabled ? 'ENABLED' : 'DISABLED'}
                      </button>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      <code>white-list</code> &amp; <code>enforce-whitelist</code> restrict joins strictly to approved players.
                    </div>
                  </div>

                  {/* Online / Mojang Auth */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Shield size={14} color={onlineModeEnabled ? 'var(--primary)' : 'var(--secondary)'} /> Mojang Online Auth
                      </span>
                      <button
                        className={`cli-btn ${onlineModeEnabled ? 'cli-btn-success' : ''}`}
                        style={{
                          padding: '2px 8px',
                          fontSize: '10px',
                          ...(onlineModeEnabled
                            ? {}
                            : { background: 'var(--secondary-soft)', borderColor: 'var(--secondary-border)', color: 'var(--secondary)' })
                        }}
                        disabled={!customSecurityEnabled}
                        onClick={() => toggleProp('online-mode', !onlineModeEnabled)}
                      >
                        {onlineModeEnabled ? 'ONLINE-MODE' : 'CRACKED / OFFLINE'}
                      </button>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      <code>online-mode={String(onlineModeEnabled)}</code> verifies player UUIDs with Mojang session servers.
                    </div>
                  </div>

                  {/* Flight Hack Rejection */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Lock size={14} color="var(--primary)" /> Flight Hack Rejection
                      </span>
                      <button
                        className={`cli-btn ${rejectFlight ? '' : 'cli-btn-muted'}`}
                        style={{ padding: '2px 8px', fontSize: '10px' }}
                        disabled={!customSecurityEnabled}
                        onClick={() => toggleProp('allow-flight', rejectFlight)}
                      >
                        {rejectFlight ? 'ENFORCED' : 'ALLOWED'}
                      </button>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      <code>allow-flight={String(!rejectFlight)}</code> kicks survival clients attempting air-walk or fly hacks.
                    </div>
                  </div>

                  {/* Proxy & Botnet Defense */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <ShieldAlert size={14} color="var(--accent-light)" /> Proxy &amp; Botnet Defense
                      </span>
                      <button
                        className={`cli-btn ${blockProxies ? '' : 'cli-btn-muted'}`}
                        style={{ padding: '2px 8px', fontSize: '10px' }}
                        disabled={!customSecurityEnabled}
                        onClick={() => toggleProp('prevent-proxy-connections', !blockProxies)}
                      >
                        {blockProxies ? 'BLOCKING' : 'DISABLED'}
                      </button>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      <code>prevent-proxy-connections={String(blockProxies)}</code> blocks anonymous VPNs, TOR, and bot floods.
                    </div>
                  </div>

                  {/* Chunk Dupe Resistance */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <EyeOff size={14} color="var(--primary)" /> Chunk Dupe Resistance
                      </span>
                      <button
                        className={`cli-btn ${syncChunkWrites ? '' : 'cli-btn-muted'}`}
                        style={{ padding: '2px 8px', fontSize: '10px' }}
                        disabled={!customSecurityEnabled}
                        onClick={() => toggleProp('sync-chunk-writes', !syncChunkWrites)}
                      >
                        {syncChunkWrites ? 'SYNC WRITES' : 'ASYNC'}
                      </button>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      <code>sync-chunk-writes={String(syncChunkWrites)}</code> prevents crash-induced chunk duplication glitches.
                    </div>
                  </div>

                  {/* Anti-Xray Status */}
                  <div style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <EyeOff size={14} color="var(--accent-light)" /> Anti-Xray Ore Obfuscation
                      </span>
                      <span className={`status-badge ${isPaperFamily ? 'status-online' : 'status-stopped'}`}>
                        {isPaperFamily ? 'MODE 2 READY' : server?.engine?.toUpperCase() || 'MODDED'}
                      </span>
                    </div>
                    <div className="text-muted" style={{ fontSize: '11px' }}>
                      {isPaperFamily
                        ? 'Paper/Purpur native Engine Mode 2 scrambles hidden ores & chests from X-Ray clients.'
                        : 'Use a Fabric/Forge anti-xray mod below for ore obfuscation on modded engines.'}
                    </div>
                  </div>
                </div>

                {/* Numeric Thresholds + Save */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px' }}>
                  <div style={{ flex: '1 1 180px' }}>
                    <label className="text-muted" style={{ display: 'block', fontSize: '11px', marginBottom: '4px' }}>
                      PACKET RATE LIMIT (pkts/s, 0 = unlimited)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      className="cli-input"
                      disabled={!customSecurityEnabled}
                      value={rateLimit}
                      onChange={(e) => setSecurityProps((prev) => ({ ...prev, 'rate-limit': e.target.value }))}
                    />
                  </div>
                  <div style={{ flex: '1 1 180px' }}>
                    <label className="text-muted" style={{ display: 'block', fontSize: '11px', marginBottom: '4px' }}>
                      SPAWN PROTECTION RADIUS (blocks)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={256}
                      className="cli-input"
                      disabled={!customSecurityEnabled}
                      value={spawnProtection}
                      onChange={(e) => setSecurityProps((prev) => ({ ...prev, 'spawn-protection': e.target.value }))}
                    />
                  </div>
                  <button
                    className="cli-btn"
                    disabled={!customSecurityEnabled || savingSecurityProps}
                    onClick={handleSaveSecuritySettings}
                    style={{ height: '34px' }}
                  >
                    <Save size={13} />
                    <span>{savingSecurityProps ? 'Saving...' : 'Save Security Settings'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 2. Cracked / Offline Mode Warning Card (when online-mode is false) */}
            {(!onlineModeEnabled || (server && !server.onlineMode)) && (
              <div className="cli-pane">
                <div className="cli-pane-header">
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-primary)' }}>
                    <AlertTriangle size={15} color="var(--secondary)" /> Offline / Cracked Mode Security Notice
                  </span>
                  <span className="status-badge status-starting">
                    ONLINE-MODE = FALSE
                  </span>
                </div>
                <div style={{ padding: '14px', fontSize: '12px', lineHeight: '1.6', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <p style={{ color: 'var(--muted-text)', margin: 0 }}>
                    In offline mode, the server does not authenticate with Mojang servers. Any player can connect using <strong style={{ color: 'var(--text-primary)' }}>any username</strong> (including server operators).
                  </p>
                  <div style={{ background: 'var(--bg-elevated)', padding: '12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginBottom: '6px', fontSize: '11px' }}>
                      RECOMMENDED MITIGATION MEASURES
                    </div>
                    <ol style={{ paddingLeft: '18px', color: 'var(--muted-text)', fontSize: '12px' }}>
                      <li>Install an in-game password authentication mod/plugin (<strong>LoginSecurity</strong> or <strong>EasyAuth</strong>) below.</li>
                      <li>Install <strong>SkinsRestorer</strong> so offline/cracked players can load custom skins.</li>
                      <li>Enable <strong>Whitelist Enforcement</strong> above and never leave OP accounts unprotected.</li>
                    </ol>
                  </div>
                </div>
              </div>
            )}

            {/* 3. Custom Security Through Mods & Plugins */}
            <div className="cli-pane">
              <div className="cli-pane-header">
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Shield size={15} color="var(--accent-light)" />
                  <span>&gt; CUSTOM SECURITY MODULES // MODS &amp; PLUGINS</span>
                </span>
                <span className="text-muted">ENGINE: {server?.engine?.toUpperCase() || 'UNKNOWN'}</span>
              </div>
              <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {!supportsAddons && (
                  <div className="text-amber" style={{ fontSize: '12px', background: 'var(--bg-elevated)', padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                    {server?.engine?.toUpperCase()} servers do not load Java mods or plugins. Switch to Paper, Purpur, Fabric, Forge, or NeoForge to install security mods/plugins.
                  </div>
                )}

                {/* Curated 1-Click Security Mods/Plugins */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '10px' }}>
                  {curatedSecurityCatalog.map((item) => {
                    const isCompatible = server ? item.engines.includes(server.engine) : false;
                    const alreadyInstalled = installedAddons.some((a) =>
                      a.name.toLowerCase().includes(item.slug.toLowerCase()) ||
                      a.name.toLowerCase().includes(item.name.split(' ')[0].toLowerCase())
                    );
                    return (
                      <div
                        key={item.slug}
                        style={{
                          background: 'var(--bg-elevated)',
                          border: '1px solid var(--border)',
                          borderRadius: 'var(--radius-sm)',
                          padding: '12px',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: '8px'
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                            <span style={{ fontWeight: 700, fontSize: '12px', color: 'var(--text-primary)' }}>{item.name}</span>
                            <span className="text-cyan" style={{ fontSize: '10px', fontWeight: 600 }}>{item.category}</span>
                          </div>
                          <div className="text-muted" style={{ fontSize: '11px', lineHeight: '1.4' }}>
                            {item.description}
                          </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                          <span className="text-muted" style={{ fontSize: '10px' }}>
                            {alreadyInstalled ? 'Installed' : isCompatible ? 'Compatible' : `For ${item.engines.join('/')}`}
                          </span>
                          <button
                            className={`cli-btn ${alreadyInstalled ? 'cli-btn-muted' : ''}`}
                            style={{ padding: '3px 10px', fontSize: '11px' }}
                            disabled={!supportsAddons || !isCompatible || installingSlug === item.slug}
                            onClick={() => handleInstallSecurityMod(item.slug, item.name)}
                          >
                            <Download size={11} />
                            <span>{installingSlug === item.slug ? 'Installing...' : alreadyInstalled ? 'Reinstall' : 'Install'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Custom URL or Local .jar Upload */}
                <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-primary)' }}>
                    ADD CUSTOM SECURITY MOD / PLUGIN (.JAR URL OR LOCAL FILE)
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    <input
                      type="text"
                      className="cli-input"
                      style={{ flex: '2 1 240px' }}
                      placeholder="Direct .jar download URL (e.g. Modrinth/GitHub release)..."
                      value={customModUrl}
                      disabled={!supportsAddons || installingCustomMod}
                      onChange={(e) => setCustomModUrl(e.target.value)}
                    />
                    <input
                      type="text"
                      className="cli-input"
                      style={{ flex: '1 1 140px' }}
                      placeholder="Optional filename.jar"
                      value={customModFilename}
                      disabled={!supportsAddons || installingCustomMod}
                      onChange={(e) => setCustomModFilename(e.target.value)}
                    />
                    <button
                      className="cli-btn"
                      disabled={!supportsAddons || !customModUrl.trim() || installingCustomMod}
                      onClick={handleInstallCustomModUrl}
                    >
                      <Plus size={13} />
                      <span>{installingCustomMod ? 'Installing...' : 'Install URL'}</span>
                    </button>
                    <label
                      className={`cli-btn cli-btn-secondary ${!supportsAddons ? 'cli-btn-muted' : ''}`}
                      style={{ cursor: supportsAddons ? 'pointer' : 'not-allowed', opacity: supportsAddons ? 1 : 0.5 }}
                    >
                      <Upload size={13} />
                      <span>Upload .jar</span>
                      <input
                        type="file"
                        accept=".jar"
                        style={{ display: 'none' }}
                        disabled={!supportsAddons || installingCustomMod}
                        onChange={handleUploadCustomModFile}
                      />
                    </label>
                  </div>
                </div>

                {/* Installed Mods / Plugins List */}
                {installedAddons.length > 0 && (
                  <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
                    <div style={{ padding: '8px 12px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', fontSize: '11px', fontWeight: 700, display: 'flex', justifyContent: 'space-between' }}>
                      <span>INSTALLED MODS &amp; PLUGINS</span>
                      <span className="text-muted">{installedAddons.length} TOTAL</span>
                    </div>
                    <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                      {installedAddons.map((addon) => (
                        <div
                          key={addon.fileName}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '8px 12px',
                            borderBottom: '1px solid var(--border-subtle)',
                            fontSize: '12px'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span className={`status-badge ${addon.enabled ? 'status-online' : 'status-stopped'}`}>
                              {addon.enabled ? 'ACTIVE' : 'DISABLED'}
                            </span>
                            <span style={{ fontWeight: 600 }}>{addon.name}</span>
                            <span className="text-muted" style={{ fontSize: '11px' }}>
                              ({addon.type} · {addon.sizeKb} KB)
                            </span>
                          </div>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              className="cli-btn cli-btn-muted"
                              style={{ padding: '2px 8px', fontSize: '10px' }}
                              onClick={() => handleToggleAddon(addon)}
                            >
                              <Power size={10} /> {addon.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              className="cli-btn cli-btn-danger"
                              style={{ padding: '2px 8px', fontSize: '10px' }}
                              onClick={() => handleDeleteAddon(addon)}
                            >
                              <Trash2 size={10} /> Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 4. IP Connection Guardian Summary */}
            <div className="cli-pane">
              <div className="cli-pane-header">
                <span>&gt; IP CONNECTION GUARDIAN // RATE LIMITS &amp; ANOMALY DETECTION</span>
                <span className="text-cyan">Status: Monitoring</span>
              </div>
              <div style={{ padding: '14px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginBottom: '12px' }}>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', background: 'var(--bg-elevated)' }}>
                    <div className="text-muted" style={{ fontSize: '11px' }}>PACKET RATE LIMITER</div>
                    <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--primary)', marginTop: '4px' }}>
                      {Number(rateLimit) > 0 ? `ENABLED (${rateLimit} pkts/s)` : 'UNLIMITED'}
                    </div>
                  </div>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', background: 'var(--bg-elevated)' }}>
                    <div className="text-muted" style={{ fontSize: '11px' }}>AUTHENTICATION MODE</div>
                    <div style={{ fontSize: '15px', fontWeight: 800, color: onlineModeEnabled ? 'var(--primary)' : 'var(--secondary)', marginTop: '4px' }}>
                      {onlineModeEnabled ? 'MOJANG VERIFIED' : 'OFFLINE / CRACKED'}
                    </div>
                  </div>
                  <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px', background: 'var(--bg-elevated)' }}>
                    <div className="text-muted" style={{ fontSize: '11px' }}>SPAWN PROTECTION RADIUS</div>
                    <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--accent-light)', marginTop: '4px' }}>
                      {spawnProtection || 0} BLOCKS
                    </div>
                  </div>
                </div>

                <div className="text-muted" style={{ fontSize: '11px' }}>
                  The IP Guardian monitors inbound connections for bot floods and exploit packets. Suspicious IPs can be banned from the Bans tab or console.
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
