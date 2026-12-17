import React from 'react';
import {
  Plus,
  Settings,
  Download,
  User
} from 'lucide-react';
import { ServerConfig } from '../types/electron';
import { ObsiUser, OciGuiConfig } from '../services/neonAuth';

export type NavTab = 'config' | 'addons' | 'players' | 'backups' | 'cloud' | 'watchdog';

interface NavigationProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  unresolvedCrashesCount?: number;
  servers: ServerConfig[];
  currentServer: ServerConfig | null;
  isManagingServer: boolean;
  onBackToHub: () => void;
  onOpenGlobalCloud: () => void;
  onSelectServer: (server: ServerConfig) => void;
  onOpenCreateModal: () => void;
  onOpenAuthModal: () => void;
  onOpenUpdateModal?: () => void;
  onOpenAppSettings?: () => void;
  currentUser: ObsiUser | null;
  ociConfig?: OciGuiConfig | null;
  hasUpdate?: boolean;
}

export const Navigation: React.FC<NavigationProps> = ({
  onBackToHub,
  onOpenCreateModal,
  onOpenAuthModal,
  onOpenUpdateModal,
  onOpenAppSettings,
  currentUser,
  hasUpdate
}) => {
  const railBtnStyle = (active: boolean): React.CSSProperties => ({
    width: '38px',
    height: '38px',
    borderRadius: '8px',
    border: active ? '1px solid var(--accent-border)' : '1px solid transparent',
    background: active ? 'var(--accent-soft)' : 'transparent',
    color: active ? 'var(--amethyst)' : 'var(--muted-text)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    position: 'relative',
    transition: 'background-color 150ms ease-out, color 150ms ease-out, border-color 150ms ease-out'
  });

  return (
    <aside style={{
      width: '58px',
      minWidth: '58px',
      height: '100%',
      background: 'var(--bg-rail)',
      borderRight: '1px solid var(--border)',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '12px 0'
    }}>
      {/* Top: Brand Logo + Global App Navigation */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
        <button
          type="button"
          onClick={onBackToHub}
          title="ObsiForge Fleet"
          aria-label="ObsiForge Fleet"
          style={{
            width: '38px',
            height: '38px',
            borderRadius: '9px',
            border: '1px solid var(--border)',
            background: 'var(--bg-pane)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            marginBottom: '6px'
          }}
        >
          <img src="./obsiforge-icon.svg" alt="ObsiForge" style={{ width: '24px', height: '24px' }} />
        </button>

        <button
          type="button"
          onClick={onOpenCreateModal}
          title="Create New Server"
          aria-label="Create New Server"
          style={{
            width: '36px',
            height: '36px',
            borderRadius: '8px',
            border: '1px solid var(--accent-border)',
            background: 'var(--accent-soft)',
            color: 'var(--amethyst)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer'
          }}
        >
          <Plus size={18} />
        </button>
      </div>

      {/* Bottom: App Settings, Updates, Operator Avatar */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
        {onOpenAppSettings && (
          <button
            type="button"
            onClick={onOpenAppSettings}
            title="App Settings & Themes"
            aria-label="App Settings"
            style={railBtnStyle(false)}
          >
            <Settings size={17} />
          </button>
        )}

        {onOpenUpdateModal && (
          <button
            type="button"
            onClick={onOpenUpdateModal}
            title={hasUpdate ? 'Update Available (v2.0.0b)' : 'Software Updates'}
            aria-label="Software Updates"
            style={railBtnStyle(Boolean(hasUpdate))}
          >
            <Download size={17} />
            {hasUpdate && (
              <span style={{
                position: 'absolute',
                top: '5px',
                right: '5px',
                width: '7px',
                height: '7px',
                borderRadius: '999px',
                background: 'var(--accent)'
              }} />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenAuthModal}
          title={currentUser ? `${currentUser.username} (${currentUser.role})` : 'Operator & Neon DB'}
          aria-label="Operator Account"
          style={{
            width: '34px',
            height: '34px',
            borderRadius: '999px',
            border: '1px solid var(--border)',
            background: 'var(--bg-elevated)',
            color: 'var(--text-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            fontSize: '12px',
            fontWeight: 600
          }}
        >
          {currentUser ? currentUser.username.charAt(0).toUpperCase() : <User size={16} />}
        </button>
      </div>
    </aside>
  );
};
