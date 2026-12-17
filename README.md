<img src="public/obsiforge-icon.png" alt="Project Logo" width="96" />

# ObsiForge // Cyber-Industrial Minecraft Engine Core

![ObsiForge Version](https://img.shields.io/badge/version-2.0.0b--beta-00e5ff?style=for-the-badge&logo=electron)
![Build](https://img.shields.io/badge/build-passing-33ff00?style=for-the-badge)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20(Intel%20%2B%20Silicon)-ffb000?style=for-the-badge)
![License](https://img.shields.io/badge/license-MIT-ffb000?style=for-the-badge)

> **ObsiForge** is an advanced cyber-industrial Minecraft Server Control Plane & Multi-Cloud Deployment platform built with React, TypeScript, Electron, Neon Serverless PostgreSQL, and support for Oracle Cloud (OCI), AWS EC2, Google Cloud (GCP), Microsoft Azure, Tailscale, and Aternos.

---

## ⚡ Key Features

- **Multi-Cloud Server Setup (OCI / AWS / GCP / Azure)**: One-time provider credentials setup on the Fleet screen plus per-server cloud configuration, 1-Click OCI REST API Launch, and 24/7 systemd scripts.
- **Aternos Auto-Wake on Join Proxy**: Built-in TCP Wake-on-Join listener that forwards players to your Aternos server when online or automatically triggers wake-up when someone tries to join a sleeping world.
- **Tailscale Mesh VPN & Public Tunnels**: Zero-port-forwarding private Tailnet support alongside Playit.gg (TCP `25565` + Bedrock UDP `19132`), Pinggy SSH tunnels, and UPnP automatic router port forwarding for local hosting.
- **Modrinth & CurseForge + Starter Mods**: Dual-source mod/plugin browser with strict loader & Minecraft version compatibility checks, plus automatic starter mod pre-installation (`Fabric API`, `Lithium`, `FerriteCore`, `Spark`, etc.) when creating modded servers.
- **Server Mode & Engine Control**: Choose `Survival`, `Creative`, `Adventure`, `Hardcore`, or `Spectator` on server creation, with live manifests for Paper, Purpur, Fabric, Vanilla, Forge, and **Bedrock Dedicated Server (BDS)** plus 1-click **GeyserMC + Floodgate** crossplay.
- **App-Managed Portable Java Runtime**: One-click Adoptium Temurin portable JDK (`Java 21`, `17`, `8`) installation for Windows & macOS (no admin required), auto-fallback on boot, plus `winget` / Homebrew system installation.
- **Backups, Google Drive Sync & World Tools**: Scheduled background zip backups (`2h` / `6h` / `24h`), one-click **Google Drive World Backup**, local `.minecraft/saves` & `.zip` world importer/exporter, embedded server console, and Discord Rich Presence.
- **Customizable UI & Silent Auto-Updater**: Theme switcher (`Obsidian Violet`, `Emerald Forge`, `Cobalt Sky`, `Crimson Nether`), font density options, custom dialogs/toasts, and silent in-place Windows updates.
- **Neon Serverless PostgreSQL Sync**: Encrypted cloud synchronization for server instances, cloud configurations, and role-based access control.

---

## 📦 Current Version

- **Current Build**: `2.0.0b` (Public Beta)
- **Supported Platforms**: Windows (`x64`, `arm64`) & macOS (`Intel x64`, `Apple Silicon arm64`)

---

## 🚀 Quick Start (Development)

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

## 🔨 Compiling Desktop Installers (Windows & macOS)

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

## 🔄 Automated CI/CD (GitHub Actions)

When a version tag is pushed (e.g. `v2.0.0b`), GitHub Actions automatically:
1. Compiles the production TypeScript & Vite bundles.
2. Packages Windows `.exe` (`x64`, `arm64`) on `windows-latest` and macOS `.dmg` / `.zip` (`x64`, `arm64`) on `macos-latest`.
3. Publishes a GitHub Release under `meowster404/obsiforge` with all installers attached.

---

## 🤝 Documentation, Contributing & Roadmap

- [Architecture Overview](docs/ARCHITECTURE.md) — Electron process model, `mcServerAPI` bridge, and module map
- [Development Guide](docs/DEVELOPMENT.md) — Local setup without cloud credentials
- [Testing Guide](docs/TESTING.md) — Running Vitest, Oxlint, and packaging checks
- [Troubleshooting](docs/TROUBLESHOOTING.md) — Common dev, Java runtime, and networking fixes
- [Security Guide](docs/SECURITY.md) — IPC isolation, credential handling, and integration checklist
- [CONTRIBUTING.md](CONTRIBUTING.md) — Fork workflow, branch naming, and PR guidelines
- [CHANGELOG.md](CHANGELOG.md) — Release history & [TODO.md](TODO.md) — Upcoming **v2.1.0** roadmap

---

## 🛡️ License
Distributed under the [MIT License](LICENSE). Developed for high-performance Minecraft communities.
