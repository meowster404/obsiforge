export interface AppPreferences {
  theme: 'violet' | 'emerald' | 'cobalt' | 'crimson';
  fontSize: '12px' | '13px' | '14px';
  googleDrivePath: string;
  googleDriveWebhook: string;
  curseForgeApiKey: string;
}

export const THEME_PRESETS: Record<AppPreferences['theme'], { label: string; accent: string; hover: string; light: string }> = {
  violet: { label: 'Obsidian Violet', accent: '#7c3aed', hover: '#6d28d9', light: '#a78bfa' },
  emerald: { label: 'Emerald Forge', accent: '#059669', hover: '#047857', light: '#34d399' },
  cobalt: { label: 'Cobalt Sky', accent: '#2563eb', hover: '#1d4ed8', light: '#60a5fa' },
  crimson: { label: 'Crimson Nether', accent: '#e11d48', hover: '#be123c', light: '#fb7185' }
};

export function applyAppPreferences(prefs: AppPreferences) {
  const t = THEME_PRESETS[prefs.theme] || THEME_PRESETS.violet;
  const root = document.documentElement;
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--accent-hover', t.hover);
  root.style.setProperty('--accent-light', t.light);
  root.style.setProperty('--amethyst', t.light);
  root.style.setProperty('--cyan', t.light);
  root.style.setProperty('--accent-soft', `${t.accent}29`);
  root.style.setProperty('--accent-border', `${t.light}73`);
  root.style.setProperty('--amethyst-soft', `${t.light}24`);
  root.style.setProperty('--amethyst-border', `${t.light}6b`);
  root.style.setProperty('--base-font-size', prefs.fontSize);
}

export function loadAppPreferences(): AppPreferences {
  try {
    const raw = localStorage.getItem('obsiforge_app_prefs');
    if (raw) {
      return {
        theme: 'violet',
        fontSize: '13px',
        googleDrivePath: '',
        googleDriveWebhook: '',
        curseForgeApiKey: (import.meta as any).env?.VITE_CURSEFORGE_API_KEY || '',
        ...JSON.parse(raw)
      };
    }
  } catch {}
  return {
    theme: 'violet',
    fontSize: '13px',
    googleDrivePath: '',
    googleDriveWebhook: '',
    curseForgeApiKey: (import.meta as any).env?.VITE_CURSEFORGE_API_KEY || ''
  };
}
