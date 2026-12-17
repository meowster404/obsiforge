# Security Architecture & Contributor Checklist

For vulnerability reporting instructions, see [SECURITY.md](../SECURITY.md).

## 1. Electron Security Boundaries

ObsiForge separates renderer code from direct Node.js access, but the renderer is not configured with Electron's sandbox:

- **`nodeIntegration: false`** and **`contextIsolation: true`** are set in `electron/main.cjs` (`BrowserWindow` `webPreferences`).
- **`sandbox: false`** is also set explicitly. Do not describe the renderer as sandboxed; enabling Electron's sandbox should be evaluated separately with compatibility testing.
- **`electron/preload.cjs`** exposes a purpose-built API on `window.mcServerAPI` via `contextBridge.exposeInMainWorld`. The raw `ipcRenderer` object is not exposed, although each exposed method still needs appropriate validation and authorization in its main-process IPC handler.

## 2. Credential & Secret Handling

- **Password-derived key**: `hashPassword` uses Web Crypto `PBKDF2` with `SHA-256`, `100,000` iterations, and a caller-supplied salt. It derives and exports a 256-bit AES-GCM key as a hexadecimal string; this is not a conventional password-hashing format (`src/utils/crypto.ts`).
- **Credential encryption**: `encryptSecret` / `decryptSecret` derive 256-bit AES-GCM keys using PBKDF2 with `SHA-256` and `50,000` iterations. Each encrypted payload contains a cryptographically generated 16-byte salt, a 12-byte IV, and the ciphertext (`src/utils/crypto.ts`).
- **Local OCI credential storage (`safeStorage`)**: Local OCI credentials are encrypted and decrypted in Electron's main process (`electron/main.cjs`, `electron/credentialSecurity.cjs`) using OS-backed `safeStorage` (`safeStorage.encryptString()` / `safeStorage.decryptString()`):
  - **Windows**: Uses DPAPI.
  - **macOS**: Uses Keychain.
  - **Linux**: Requires a secure secret-service backend (`gnome_libsecret`, `kwallet`, `kwallet5`, or `kwallet6`). Insecure or unavailable backends (`basic_text`, `unknown`) are explicitly rejected.
  - `safeStorage.isEncryptionAvailable()` and backend checks run before every read/write; if unavailable, ObsiForge fails safely without falling back to plaintext or a hard-coded key.
  - **Platform threat-model limitation**: OS-backed encryption protects credentials at rest on disk, but does not protect against malware or an attacker who already controls the logged-in OS account.
  - **IPC sender validation**: Credential IPC handlers (`credentials:*`) validate both the primary `BrowserWindow` main frame and trusted application origin before accessing `safeStorage`.
- **Cloud sync encryption**: Optional Neon DB credential sync (`obsiforge_cloud_configs`) uses `encryptSecret` / `decryptSecret` only when an explicit user/session key is available (`src/services/neonAuth.ts`).
- **No Hardcoded Secrets**: Never commit `.env`, real API keys, Neon connection strings, or PEM private keys. `.env.example` is a configuration template containing sample values and placeholders; never replace them with real credentials.

## 3. Security Checklist for New Integrations

When adding a new cloud provider, backup target, or Electron IPC handler:

- [ ] Expose only narrow, purpose-built methods in `electron/preload.cjs` (never expose generic `exec` or arbitrary file-write primitives).
- [ ] Validate all `serverId`, `fileName`, and path parameters in `electron/main.cjs` before filesystem operations.
- [ ] Never log API keys, PEM keys, webhook URLs, or database connection strings to stdout/console or crash reports.
- [ ] Keep `nodeIntegration: false` and `contextIsolation: true` untouched.
- [ ] Run `npx oxlint src` and `npm test` and review `.github/workflows/codeql.yml` alerts.
