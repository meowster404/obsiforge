<img src="public/obsiforge-icon.png" alt="Project Logo" width="96" />

# ObsiForge — Minecraft Server Manager & Multi-Cloud Launcher

![ObsiForge Version](https://img.shields.io/badge/version-2.1.4b--beta-6366f1?style=for-the-badge&logo=electron)
![Build](https://img.shields.io/badge/build-passing-10b981?style=for-the-badge)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20(Intel%20%2B%20Silicon)-f59e0b?style=for-the-badge)
![License](https://img.shields.io/badge/license-MIT-6366f1?style=for-the-badge)

> **ObsiForge** is a desktop Minecraft server manager and multi-cloud launcher built with React, TypeScript, Electron, and Neon PostgreSQL, supporting local hosting as well as Oracle Cloud (OCI), AWS EC2, Google Cloud (GCP), Microsoft Azure, Tailscale, Playit.gg, and Aternos.

---

## Key Features

- **Multi-Environment Hosting & Guided Migration**: Run servers locally or migrate step-by-step to Oracle Cloud (OCI), AWS EC2, Google Cloud (GCP), Microsoft Azure, or Aternos with automated setup scripts and optional local cleanup.
- **Aternos & Local Auto-Wake Proxy**: Built-in Wake-on-Join TCP proxy that forwards players when your server is online, or automatically boots your local server / triggers your wake webhook when a player tries to connect.
- **Tailscale Mesh VPN & Public Tunnels**: Private Tailscale support alongside Playit.gg tunnels and UPnP router port forwarding for local hosting.
- **Modrinth & CurseForge Integration**: Browse and install compatible mods, plugins, and modpacks filtered to your server's exact loader and Minecraft version, with automatic required-dependency selection and updates.
- **Engine, Version & Portable Java Management**: Supports Paper, Purpur, Fabric, Forge, NeoForge, Vanilla, and Bedrock Dedicated Server (BDS) with 1-click **GeyserMC + Floodgate** crossplay, in-app Minecraft version updates, and automatic Adoptium Temurin portable JDK provisioning (including Java 25 for 26.x+ releases).
- **Access Control & Security Settings**: Manage online players, OPs, whitelists (with player avatars and roles), bans, customizable `server.properties` security rules, and security mods/plugins.
- **Backups, Storage Migration & World Tools**: Scheduled zip backups, Google Drive backup sync, `.minecraft/saves` & `.zip` world import/export, File Explorer folder migration (`ObsiForgeData`), embedded live console, and Discord Rich Presence.
- **Customizable Themes & Auto-Updater**: Switch accent themes, font sizes, and update silently in-place on Windows.

---

## Current Version

- **Current Build**: `2.1.4b` (Public Beta)
- **Supported Platforms**: Windows (`x64`, `arm64`) & macOS (`Intel x64`, `Apple Silicon arm64`)

---

## Quick Start (Development)

### 1. Clone the Repository
```bash
git clone https://github.com/meowster404/obsiforge.git
cd obsiforge
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Fill in your Neon PostgreSQL database URL, `VITE_GITHUB_REPO`, and optional tunnel/Aternos defaults (`VITE_BASE_TUNNEL_DOMAIN`, `VITE_BEDROCK_DEFAULT_PORT`, `VITE_ATERNOS_DEFAULT_URL`).

### 3. Install Dependencies
```bash
npm ci
```

### 4. Run Locally
```bash
# Run web client + Electron desktop runtime simultaneously:
npm run dev

# Or run Vite browser interface only:
npm run dev:vite
```

---

## Compiling Desktop Installers (Windows & macOS)

### Windows (`.exe` NSIS Installer — `x64` & `arm64`)
```bash
npm run dist:win
```

### macOS (`.dmg` & `.zip` — Intel `x64` & Apple Silicon `arm64`)
Run on a macOS host:
```bash
# Build both Intel (x64) and Apple Silicon (arm64):
npm run dist:mac

# Or build a single architecture:
npm run dist:mac:x64
npm run dist:mac:arm64
```
All compiled installers are output to the `release/` directory.

---

## Automated CI/CD (GitHub Actions)

When a release is triggered in CI/CD, GitHub Actions automatically:
1. Compiles the production TypeScript & Vite bundles.
2. Packages Windows `.exe` (`x64`, `arm64`) on `windows-latest` and macOS `.dmg` / `.zip` (`x64`, `arm64`) on `macos-latest`.
3. Publishes a GitHub Release under `meowster404/obsiforge` with all installers attached.

---

## Documentation, Contributing & Roadmap

- [Architecture Overview](docs/ARCHITECTURE.md) — Electron process model, `mcServerAPI` bridge, and module map
- [Development Guide](docs/DEVELOPMENT.md) — Local setup without cloud credentials
- [Testing Guide](docs/TESTING.md) — Running Vitest, Oxlint, and packaging checks
- [Troubleshooting](docs/TROUBLESHOOTING.md) — Common dev, Java runtime, and networking fixes
- [Security Guide](docs/SECURITY.md) — IPC isolation, credential handling, and integration checklist
- [CONTRIBUTING.md](CONTRIBUTING.md) — Fork workflow, branch naming, and PR guidelines
- [CHANGELOG.md](CHANGELOG.md) — Release history & [TODO.md](TODO.md) — Upcoming roadmap

---

## License
Distributed under the [MIT License](LICENSE).
