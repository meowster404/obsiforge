export interface AppPreferences {
  theme: 'violet' | 'emerald' | 'cobalt' | 'crimson';
  fontSize: '12px' | '13px' | '14px';
  googleDrivePath: string;
  googleDriveWebhook: string;
  curseForgeApiKey: string;
}

export const THEME_PRESETS: Record<AppPreferences['theme'], { label: string; accent: string; hover: string; light: string }> = {
  violet: { label: 'Obsidian Indigo', accent: '#6366f1', hover: '#4f46e5', light: '#a5b4fc' },
  emerald: { label: 'Emerald Slate', accent: '#10b981', hover: '#059669', light: '#6ee7b7' },
  cobalt: { label: 'Cobalt Sky', accent: '#3b82f6', hover: '#2563eb', light: '#93c5fd' },
  crimson: { label: 'Crimson Rose', accent: '#f43f5e', hover: '#e11d48', light: '#fda4af' }
};

export function applyAppPreferences(prefs: AppPreferences) {
  const t = THEME_PRESETS[prefs.theme] || THEME_PRESETS.violet;
  const root = document.documentElement;
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--accent-hover', t.hover);
  root.style.setProperty('--accent-light', t.light);
  root.style.setProperty('--amethyst', t.light);
  root.style.setProperty('--accent-soft', `${t.accent}24`);
  root.style.setProperty('--accent-border', `${t.light}61`);
  root.style.setProperty('--amethyst-soft', `${t.light}1f`);
  root.style.setProperty('--amethyst-border', `${t.light}5c`);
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
