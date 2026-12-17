# ObsiForge Architecture

ObsiForge (`v2.0.0b`) is an Electron + React + TypeScript desktop control plane for creating, configuring, modding, backing up, and hosting Minecraft Java and Bedrock servers across local and multi-cloud environments.

## 1. High-Level Process Model

```
┌──────────────────────────────────────────────────────────────────────┐
│ Renderer Process (React 19 + TypeScript + Vite)                      │
│  - src/App.tsx, src/components/*                                     │
│  - src/services/neonAuth.ts, src/services/updater.ts                 │
│  - src/utils/crypto.ts, toast.ts, dialog.ts, appPreferences.ts       │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ window.mcServerAPI (contextBridge)
┌───────────────────────────────▼──────────────────────────────────────┐
│ Preload Script (electron/preload.cjs)                                │
│  - contextIsolation: true, nodeIntegration: false                    │
│  - Exposes typed IPC invoke wrappers & event subscriptions           │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ ipcMain.handle / webContents.send
┌───────────────────────────────▼──────────────────────────────────────┐
│ Main Process (electron/main.cjs)                                     │
│  - Server lifecycle & process stdio streaming (Java & Bedrock)       │
│  - Portable Adoptium Java runtime installer & Winget/Homebrew        │
│  - Aternos Wake-on-Join TCP proxy                                    │
│  - OCI REST RSA-SHA256 provisioning, UPnP forwarding, Discord RPC    │
│  - Google Drive & local ZIP world backup/restore                     │
└──────────────────────────────────────────────────────────────────────┘
```

## 2. Directory Layout

- **`electron/`**
  - `main.cjs` — Electron `BrowserWindow` setup, `ipcMain.handle` endpoints, child process management, Aternos proxy, Java installer, and auto-updater installer launcher.
  - `preload.cjs` — Exposes `window.mcServerAPI` via `contextBridge.exposeInMainWorld`.
  - `installer.nsh` — Custom NSIS Windows installer branding, 64-bit registry hooks, and silent `/S` relaunch support.
- **`src/`**
  - `App.tsx` — Root workspace router with a 58px icon-rail navigation (`Navigation.tsx`), server switcher, and modal orchestration.
  - `components/` — Feature views and modals:
    - `ServersHubView.tsx`, `CreateServerModal.tsx`, `SetupWizardModal.tsx`
    - `ConfigView.tsx` (includes embedded `ConsoleView.tsx` and server properties/raw files)
    - `AddonsView.tsx` (Modrinth + CurseForge dual browser, dependency/compatibility checks)
    - `PlayersView.tsx`, `BackupsView.tsx`, `CloudNetworkView.tsx`, `WatchdogView.tsx`
    - `AuthGate.tsx`, `AppSettingsModal.tsx`, `ProviderCredentialsModal.tsx`, `CustomDialogModal.tsx`, `UpdateModal.tsx`
  - `services/`
    - `neonAuth.ts` — Optional Neon Postgres authentication & address formatting helpers (`cleanMinecraftAddress`, `generateObsiForgeAddress`).
    - `updater.ts` — `GitHubUpdaterService` for release checks and semantic/beta version comparison.
  - `utils/`
    - `crypto.ts` — Web Crypto API PBKDF2 + AES-GCM helpers (`hashPassword`, `generateSalt`, `encryptSecret`, `decryptSecret`).
    - `ansi.ts` — Minecraft ANSI & `§` log parsing (`cleanMinecraftText`, `getLogLevel`, `getLineColor`).
    - `appPreferences.ts` — Theme presets (`violet`, `emerald`, `cobalt`, `crimson`) and typography scale.
    - `toast.ts` & `dialog.ts` — Non-blocking toast queue and custom modal confirmation/prompt controllers.

## 3. Server-Scoped Data & Navigation Flow

1. **Global Setup (`Providers` & `Settings`)**: One-time credentials (OCI, AWS, GCP, Azure, Tailscale, CurseForge API key, Google Drive destination) and UI theme preferences live at the workspace level.
2. **Server Instances (`ServersHubView` -> `CreateServerModal`)**: Each server stores its own `hostService`, loader (`vanilla`, `paper`, `purpur`, `fabric`, `forge`, `neoforge`, `bedrock`), version, and runtime directory.
3. **Server Workspace**: Selecting a server opens server-scoped tabs (`Settings & Console`, `Mods & Addons`, `Players & Security`, `Backups & Google Drive`, `Cloud & Network`, `Watchdog`), where `CloudNetworkView` filters configuration panels to the active server's `hostService`.
