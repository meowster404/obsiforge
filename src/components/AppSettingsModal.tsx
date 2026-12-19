import React, { useState, useEffect } from 'react';
import { X, Palette, Type, HardDrive, Wrench, Download, Check } from 'lucide-react';
import { AppPreferences, THEME_PRESETS, applyAppPreferences } from '../utils/appPreferences';

interface AppSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  prefs: AppPreferences;
  onSavePrefs: (next: AppPreferences) => void;
  onOpenSetupWizard: () => void;
  onOpenUpdateModal: () => void;
}

export const AppSettingsModal: React.FC<AppSettingsModalProps> = ({
  isOpen,
  onClose,
  prefs,
  onSavePrefs,
  onOpenSetupWizard,
  onOpenUpdateModal
}) => {
  const [draft, setDraft] = useState<AppPreferences>(prefs);
  const [saved, setSaved] = useState(false);
  const [serverDataDir, setServerDataDir] = useState('');
  const [storageMessage, setStorageMessage] = useState('');

  useEffect(() => {
    if (!isOpen || !window.mcServerAPI?.getStorageLocation) return;
    window.mcServerAPI.getStorageLocation().then(location => setServerDataDir(location.dataDir)).catch(() => {});
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = () => {
    localStorage.setItem('obsiforge_app_prefs', JSON.stringify(draft));
    applyAppPreferences(draft);
    onSavePrefs(draft);
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  };

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(6, 7, 10, 0.82)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10002,
      padding: '16px'
    }}>
      <div className="cli-pane" style={{ width: '580px', maxWidth: '95vw', maxHeight: '88dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: 'var(--shadow-md)' }}>
        <div className="cli-pane-header" style={{ padding: '12px 16px', flexShrink: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
            <img src="./obsiforge-icon.svg" alt="ObsiForge" style={{ width: '18px', height: '18px' }} />
            App Settings
          </span>
          <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 7px' }} onClick={onClose} aria-label="Close">
            <X size={13} />
          </button>
        </div>

        <div style={{ padding: '18px', display: 'flex', flexDirection: 'column', gap: '18px', overflowY: 'auto', flex: 1 }}>
          {/* App Theme */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600, marginBottom: '8px' }}>
              <Palette size={14} color="var(--amethyst)" /> App Theme
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
              {(Object.keys(THEME_PRESETS) as Array<AppPreferences['theme']>).map(key => {
                const t = THEME_PRESETS[key];
                const active = draft.theme === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      const next = { ...draft, theme: key };
                      setDraft(next);
                      applyAppPreferences(next);
                    }}
                    className="cli-btn cli-btn-muted"
                    style={{
                      justifyContent: 'flex-start',
                      padding: '9px 12px',
                      borderColor: active ? t.accent : 'var(--border)',
                      background: active ? `${t.accent}22` : 'var(--bg-input)'
                    }}
                  >
                    <span style={{ width: '12px', height: '12px', borderRadius: '999px', background: t.accent, flexShrink: 0 }} />
                    <span style={{ fontWeight: active ? 600 : 400 }}>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Size */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600, marginBottom: '8px' }}>
              <Type size={14} color="var(--amethyst)" /> Typography Density
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
              {([
                { id: '12px', label: 'Compact (12px)' },
                { id: '13px', label: 'Default (13px)' },
                { id: '14px', label: 'Comfortable (14px)' }
              ] as const).map(opt => {
                const active = draft.fontSize === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      const next = { ...draft, fontSize: opt.id };
                      setDraft(next);
                      applyAppPreferences(next);
                    }}
                    className="cli-btn"
                    style={{
                      justifyContent: 'center',
                      background: active ? 'var(--accent)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      color: active ? '#fff' : 'var(--muted-text)'
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Server Storage Location */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '9px', padding: '12px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
              <HardDrive size={14} color="var(--amethyst)" /> Minecraft Server Storage
            </div>
            <div className="text-muted" style={{ fontSize: '11px' }}>
              Click <strong>Choose Folder &amp; Migrate</strong> to pick a drive or folder in File Explorer (e.g. <code>D:\</code>). ObsiForge automatically creates an organized <code>ObsiForgeData</code> subfolder there, migrates and verifies your servers, and cleans up the old copy.
            </div>
            <div style={{ fontSize: '11.5px', fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px 10px', wordBreak: 'break-all' }}>
              {serverDataDir || 'Loading...'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cli-btn cli-btn-muted"
                onClick={async () => {
                  setStorageMessage('Opening folder picker & migrating...');
                  try {
                    const result = await window.mcServerAPI.chooseStorageLocation();
                    if (result.success && result.dataDir) {
                      setServerDataDir(result.dataDir);
                      setStorageMessage(result.message || `Migrated ${result.migratedServers || 0} server(s).`);
                    } else if (result.cancelled) {
                      setStorageMessage('');
                    } else {
                      setStorageMessage(result.message || 'Storage migration failed.');
                    }
                  } catch (err: any) {
                    setStorageMessage(err?.message || 'Storage migration failed.');
                  }
                }}
              >
                Choose Folder &amp; Migrate
              </button>
              {storageMessage && <span className="text-muted" style={{ fontSize: '11px' }}>{storageMessage}</span>}
            </div>
          </div>

          {/* Google Drive Backup Sync */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px', background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
              <HardDrive size={14} color="var(--amethyst)" /> Google Drive World Backup
            </div>
            <div>
              <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>
                Google Drive Sync Folder Path (e.g. G:\My Drive\ObsiForge Backups)
              </label>
              <input
                type="text"
                className="cli-input"
                placeholder="G:\My Drive\ObsiForge Backups or ~/Google Drive/ObsiForge"
                value={draft.googleDrivePath}
                onChange={(e) => setDraft({ ...draft, googleDrivePath: e.target.value })}
              />
            </div>
            <div>
              <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>
                Google Apps Script / Drive Webhook URL (optional)
              </label>
              <input
                type="text"
                className="cli-input"
                placeholder="https://script.google.com/macros/s/.../exec"
                value={draft.googleDriveWebhook}
                onChange={(e) => setDraft({ ...draft, googleDriveWebhook: e.target.value })}
              />
            </div>
          </div>

          {/* Quick Tools */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="cli-btn cli-btn-muted" onClick={() => { onClose(); onOpenSetupWizard(); }}>
              <Wrench size={13} /> Java &amp; Runtime Installer
            </button>
            <button type="button" className="cli-btn cli-btn-muted" onClick={() => { onClose(); onOpenUpdateModal(); }}>
              <Download size={13} /> Check Software Updates
            </button>
          </div>
        </div>

        <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'flex', justifyContent: 'flex-end', gap: '8px', flexShrink: 0 }}>
          <button type="button" className="cli-btn cli-btn-muted" onClick={onClose}>
            Close
          </button>
          <button type="button" className="cli-btn" onClick={handleSave}>
            {saved ? <Check size={13} /> : null} {saved ? 'Saved' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
};
