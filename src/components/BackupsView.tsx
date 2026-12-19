import React, { useState, useEffect, useCallback } from 'react';
import { ServerConfig, BackupItem } from '../types/electron';
import { Archive, Plus, RotateCcw, Trash2, RefreshCw, Upload, Download } from 'lucide-react';
import { customConfirm } from '../utils/dialog';
import { notifyError } from '../utils/toast';

interface BackupsViewProps {
  server: ServerConfig | null;
  googleDrivePath?: string;
  googleDriveWebhook?: string;
}

export const BackupsView: React.FC<BackupsViewProps> = ({ server, googleDrivePath = '', googleDriveWebhook = '' }) => {
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [snapshotName, setSnapshotName] = useState('');
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [backingUpDrive, setBackingUpDrive] = useState(false);
  const [driveFolder, setDriveFolder] = useState(googleDrivePath);
  const [statusMsg, setStatusMsg] = useState('');
  const [autoSchedule, setAutoSchedule] = useState<'off' | '2h' | '6h' | '24h'>(server?.autoBackupInterval || 'off');
  const [localSaves, setLocalSaves] = useState<Array<{ name: string; path: string; modified: number }>>([]);
  const [customWorldPath, setCustomWorldPath] = useState('');

  useEffect(() => {
    window.mcServerAPI?.listLocalMinecraftSaves?.().then(setLocalSaves).catch(() => {});
  }, [server]);

  const refreshBackups = useCallback(async () => {
    if (!server) return;
    try {
      const list = await window.mcServerAPI.listBackups(server.id);
      setBackups(list);
    } catch (e) {
      console.error('Failed listing backups:', e);
    }
  }, [server]);

  useEffect(() => {
    if (!server) return;
    let isCancelled = false;
    window.mcServerAPI.listBackups(server.id)
      .then(list => {
        if (!isCancelled) setBackups(list);
      })
      .catch(e => {
        console.error('Failed listing backups:', e);
      });
    return () => {
      isCancelled = true;
    };
  }, [server]);

  const handleCreateSnapshot = async () => {
    if (!server) return;
    setCreating(true);
    setStatusMsg('Creating world snapshot archive...');
    try {
      const res = await window.mcServerAPI.createBackup(server.id, snapshotName || 'manual');
      setStatusMsg(`Snapshot created: ${res.fileName}`);
      setSnapshotName('');
      refreshBackups();
    } catch (e: any) {
      setStatusMsg(`Failed creating backup: ${e.message}`);
    } finally {
      setCreating(false);
    }
  };

  const handleRestoreBackup = async (fileName: string) => {
    if (!server) return;
    if (server.status && server.status !== 'stopped') {
      notifyError('Stop the server and wait for shutdown before restoring a backup.');
      return;
    }
    const ok = await customConfirm(`Restoring "${fileName}" will overwrite current world data. Proceed?`, {
      title: 'Restore World Snapshot',
      confirmLabel: 'Restore',
      danger: true
    });
    if (!ok) {
      return;
    }

    setRestoring(true);
    setStatusMsg(`Restoring archive ${fileName}...`);
    try {
      await window.mcServerAPI.restoreBackup(server.id, fileName);
      setStatusMsg(`Successfully restored world snapshot from ${fileName}.`);
    } catch (e: any) {
      setStatusMsg(`Restore failed: ${e.message}`);
    } finally {
      setRestoring(false);
    }
  };

  const handleDeleteBackup = async (fileName: string) => {
    if (!server) return;
    const ok = await customConfirm(`Delete backup archive "${fileName}"?`, {
      title: 'Delete Backup',
      confirmLabel: 'Delete',
      danger: true
    });
    if (ok) {
      await window.mcServerAPI.deleteBackup(server.id, fileName);
      refreshBackups();
    }
  };

  return (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)', gap: '16px', overflowY: 'auto' }}>
      {/* Top Banner & Trigger */}
      <div className="cli-pane" style={{ padding: '14px' }}>
        <div className="cli-pane-header" style={{ margin: '-14px -14px 14px -14px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Archive size={14} color="var(--primary)" /> CREATE SNAPSHOT // WORLD ARCHIVE
          </span>
          <span className="text-muted">ZIP COMPRESSION ENGINE</span>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="cli-input"
            style={{ maxWidth: '320px' }}
            placeholder="Snapshot tag (e.g. before_ender_dragon)..."
            value={snapshotName}
            onChange={(e) => setSnapshotName(e.target.value)}
          />

          <button
            className="cli-btn"
            onClick={handleCreateSnapshot}
            disabled={creating}
          >
            <Plus size={13} /> {creating ? 'Compressing...' : 'Create Snapshot'}
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
            <span className="text-muted" style={{ fontSize: '11px' }}>AUTO-BACKUP:</span>
            <select
              className="cli-select"
              value={autoSchedule}
              onChange={async (e) => {
                const next = e.target.value as 'off' | '2h' | '6h' | '24h';
                setAutoSchedule(next);
                if (server) {
                  await window.mcServerAPI.updateServer(server.id, { autoBackupInterval: next });
                  setStatusMsg(`[SCHEDULE] Automated background backups set to: ${next.toUpperCase()}`);
                }
              }}
            >
              <option value="off">DISABLED</option>
              <option value="2h">EVERY 2 HOURS</option>
              <option value="6h">EVERY 6 HOURS</option>
              <option value="24h">DAILY (24H)</option>
            </select>
          </div>
        </div>
      </div>

      {statusMsg && (
        <div style={{
          padding: '8px 12px',
          background: 'rgba(51, 255, 0, 0.08)',
          border: '1px solid var(--border)',
          color: 'var(--primary)',
          fontSize: '11px'
        }}>
          &gt; {statusMsg}
        </div>
      )}

      {/* Backups List Pane */}
      <div className="cli-pane" style={{ flex: 1 }}>
        <div className="cli-pane-header">
          <span>&gt; AVAILABLE WORLD SNAPSHOT ARCHIVES</span>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <span className="text-muted">TOTAL: {backups.length}</span>
            <button className="cli-btn cli-btn-muted" style={{ padding: '2px 6px', fontSize: '10px' }} onClick={refreshBackups}>
              <RefreshCw size={10} /> Refresh
            </button>
          </div>
        </div>

        <div style={{ padding: '10px', overflowX: 'auto' }}>
          <table className="cli-table">
            <thead>
              <tr>
                <th>ARCHIVE NAME</th>
                <th>SIZE</th>
                <th>TIMESTAMP</th>
                <th style={{ textAlign: 'right' }}>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', padding: '30px', color: 'var(--muted-text)' }}>
                    No world snapshots found. Click Create Snapshot above to archive your world.
                  </td>
                </tr>
              ) : (
                backups.map((b, i) => (
                  <tr key={i}>
                    <td style={{ fontWeight: 700 }}>{b.fileName}</td>
                    <td className="text-cyan">{b.sizeMb} MB</td>
                    <td className="text-muted">{new Date(b.createdAt).toLocaleString()}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        className="cli-btn cli-btn-secondary"
                        style={{ padding: '2px 8px', fontSize: '11px', marginRight: '6px' }}
                        onClick={() => handleRestoreBackup(b.fileName)}
                        disabled={restoring}
                        title="Restore this snapshot over current world"
                      >
                        <RotateCcw size={11} /> Restore
                      </button>
                      <button
                        className="cli-btn cli-btn-danger"
                        style={{ padding: '2px 8px', fontSize: '11px' }}
                        onClick={() => handleDeleteBackup(b.fileName)}
                        title="Delete archive file"
                      >
                        <Trash2 size={11} /> Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* World Save Importer & Exporter */}
      <div className="cli-pane">
        <div className="cli-pane-header">
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Upload size={14} color="var(--cyan)" /> WORLD SAVE IMPORTER &amp; EXPORTER
          </span>
          <button
            type="button"
            className="cli-btn cli-btn-secondary"
            style={{ padding: '2px 8px', fontSize: '10px' }}
            onClick={async () => {
              if (!server) return;
              const res = await window.mcServerAPI.exportWorldSave(server.id);
              setStatusMsg(res.success ? `World saved to ${res.filePath}` : `${res.message}`);
            }}
          >
            <Download size={11} /> Export World .zip
          </button>
        </div>
        <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="text"
              className="cli-input"
              style={{ flex: 1, minWidth: '240px' }}
              placeholder="Paste path to .zip or Minecraft world folder..."
              value={customWorldPath}
              onChange={(e) => setCustomWorldPath(e.target.value)}
            />
            <button
              type="button"
              className="cli-btn"
              onClick={async () => {
                if (!server || !customWorldPath.trim()) return;
                if (server.status && server.status !== 'stopped') { notifyError('Stop the server and wait for shutdown before importing a world.'); return; }
                const res = await window.mcServerAPI.importWorldSave(server.id, customWorldPath.trim());
                setStatusMsg(res.success ? `Imported: ${res.message}` : `Error: ${res.message}`);
              }}
            >
              <Upload size={12} /> Import World
            </button>
          </div>
          {localSaves.length > 0 && (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="text-muted" style={{ fontSize: '11px' }}>Local Saves:</span>
              {localSaves.slice(0, 6).map(save => (
                <button
                  key={save.path}
                  type="button"
                  className="cli-btn cli-btn-muted"
                  style={{ padding: '3px 9px', fontSize: '11px' }}
                  onClick={async () => {
                    if (!server) return;
                    if (server.status && server.status !== 'stopped') { notifyError('Stop the server and wait for shutdown before importing a world.'); return; }
                    const ok = await customConfirm(`Import singleplayer world "${save.name}" into this server?`, {
                      title: 'Import World',
                      confirmLabel: 'Import'
                    });
                    if (!ok) return;
                    const res = await window.mcServerAPI.importWorldSave(server.id, save.path);
                    setStatusMsg(res.success ? `Imported: ${res.message}` : `Error: ${res.message}`);
                  }}
                >
                  {save.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Google Drive World Backup */}
      <div className="cli-pane">
        <div className="cli-pane-header">
          <span>Google Drive World Backup</span>
          <span className="text-muted">Cloud Archive Sync</span>
        </div>
        <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12px' }}>
          <p className="text-muted" style={{ margin: 0 }}>
            Archive your world and sync it directly to your Google Drive Desktop folder (or configured Drive webhook in App Settings).
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="text"
              className="cli-input"
              style={{ flex: 1, minWidth: '240px' }}
              placeholder="Google Drive folder (e.g. G:\My Drive\ObsiForge Backups)"
              value={driveFolder}
              onChange={(e) => setDriveFolder(e.target.value)}
            />
            <button
              type="button"
              className="cli-btn"
              disabled={backingUpDrive || !server}
              onClick={async () => {
                if (!server) return;
                setBackingUpDrive(true);
                const res = await window.mcServerAPI.backupToGoogleDrive(server.id, driveFolder, googleDriveWebhook);
                setBackingUpDrive(false);
                setStatusMsg(res.message || (res.success ? 'Backed up to Google Drive.' : 'Backup failed.'));
                refreshBackups();
              }}
            >
              <Upload size={13} /> {backingUpDrive ? 'Uploading...' : 'Backup World to Google Drive'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
