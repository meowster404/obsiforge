# Development Guide

This guide covers setting up a local development environment for ObsiForge without requiring live cloud provider credentials.

## Prerequisites

- **Node.js**: 22.12 or later (or 24.x / 26.x or later), matching the current Vite and Vitest engine requirements.
- **npm**: The version bundled with Node.js (use `npm ci` to match `package-lock.json`)
- **Java (Optional)**: Only needed if you intend to boot actual Java Edition Minecraft servers locally; ObsiForge can also download portable Adoptium Java runtimes from the UI.

## Initial Setup

```bash
git clone https://github.com/meowster404/obsiforge.git
cd obsiforge
npm ci
cp .env.example .env
```

Cloud provider credentials and external service configuration are not required for basic UI development and unit tests. Features that interact with external services may require their respective environment variables or credentials.

## Available Scripts

| Command | Purpose |
| :--- | :--- |
| `npm run dev:vite` | Starts the Vite dev server on `http://localhost:5173` |
| `npm run dev:electron` | Waits for port `5173` and launches the Electron shell |
| `npm run dev` | Runs `dev:vite` and `dev:electron` concurrently |
| `npm test` | Runs the Vitest unit test suite (`vitest run`) |
| `npx oxlint src` | Runs Oxlint across `src/` |
| `npm run build` | Type-checks (`tsc -b`) and builds the production Vite bundle (`dist/`) |
| `npm run dist:win` | Packages Windows NSIS installers (`x64` and `arm64`) |
| `npm run dist:mac` | Packages macOS `.dmg` and `.zip` builds (`x64` and `arm64`) |

## Developing Without Cloud Credentials

You do not need Oracle Cloud, AWS, GCP, Azure, Neon DB, or CurseForge keys to work on ObsiForge:

- **Authentication & cloud sync**: Account registration and login go through the ObsiForge API in `backend/` (a Vercel-hosted API that holds the Neon `DATABASE_URL` and `JWT_SECRET` as server-side secrets). The app only needs the public `VITE_API_URL`. Without a reachable API, those account features are unavailable; do not assume a built-in local administrator account.
- **Cloud Providers**: `CloudNetworkView.tsx` and `ProviderCredentialsModal.tsx` render configuration forms and generate CLI/firewall scripts locally. You can test UI state, validation, and persistence without provisioning live VMs.
- **Mod Browsing**: Modrinth endpoints work without an API key; CurseForge requests gracefully fall back or prompt for an optional key in App Settings.
- **Mock Browser Preview**: When running `npm run dev:vite` in a standalone browser without Electron, `src/utils/mockAPI.ts` provides fallback stubs so UI layout and contrast can be inspected directly at `http://localhost:5173`.

## Code Conventions

- Keep `npx oxlint src` and `npm run build` clean with 0 errors before opening a PR.
- Never use native `alert()`, `confirm()`, or `prompt()`. Use `pushToast()` from `src/utils/toast.ts` and `showConfirm()` / `showPrompt()` from `src/utils/dialog.ts`.
- Use CSS theme variables (`--accent`, `--bg-card`, `--text-primary`, etc.) defined in `src/index.css` instead of hardcoded colors.
