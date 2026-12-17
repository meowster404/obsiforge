# Troubleshooting Guide

## Common Development Issues

### 1. `npm run dev` fails because port `5173` is already in use
Another Vite dev server instance is still running. Stop the existing process or run:
- Windows PowerShell: `Get-NetTCPConnection -LocalPort 5173 | Select-Object OwningProcess` and stop the process.
- macOS/Linux: `lsof -ti :5173 | xargs kill`

### 2. Electron window opens blank white screen
- Make sure `vite` is serving `http://localhost:5173` before Electron launches (`npm run dev` handles this via `wait-on`).
- In production builds, ensure `npm run build` completed so `dist/index.html` exists.

### 3. `npm run build` or `npx oxlint src` fails in CI
- Run `npm ci` (not `npm install`) to match the exact lockfile dependencies.
- Run `npx oxlint src` and `npm run build` locally to catch TypeScript or lint errors before pushing.

## Common Runtime Issues

### 4. Minecraft server fails to start due to Java version mismatch
- Minecraft `1.20.5+` generally requires **Java 21**.
- Minecraft `1.18`–`1.20.4` generally requires **Java 17**.
- Minecraft `1.17` generally requires **Java 16**.
- Minecraft `1.16.5` and older commonly use **Java 8**, depending on the version and server software.
- Open **App Settings** or the server's **Setup Wizard** in ObsiForge to install the matching portable Adoptium Java runtime.

### 5. Friends cannot connect to a local server
- **Tailscale Mesh VPN**: Have friends join your Tailnet and connect using your Tailscale IP (`100.x.y.z`) or MagicDNS hostname.
- **Playit.gg / Pinggy**: Start the tunnel in the server's **Cloud & Network** tab and copy the generated tunnel address.
- **Direct Port Forwarding / UPnP**: Ensure TCP `25565` (Java) or UDP `19132` (Bedrock) is permitted through your OS firewall and router.

### 6. CurseForge mods fail to load in Mods & Addons
- CurseForge requires a valid API key. Add your key in **App Settings** (`CurseForge API Key`) or set `VITE_CURSEFORGE_API_KEY` in `.env` during development. Modrinth works without an API key.
