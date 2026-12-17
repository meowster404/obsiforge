const path = require('path');
const { fileURLToPath } = require('url');

const ALLOWED_LINUX_BACKENDS = new Set([
  'gnome_libsecret',
  'kwallet',
  'kwallet5',
  'kwallet6'
]);

/**
 * Verifies OS-backed safeStorage availability and rejects insecure Linux backends (e.g. basic_text).
 */
function isSecureOsStorageAvailable(safeStorageApi, platform = process.platform) {
  if (!safeStorageApi || typeof safeStorageApi.isEncryptionAvailable !== 'function') {
    return { available: false, reason: 'OS-backed encryption API is unavailable.' };
  }
  if (!safeStorageApi.isEncryptionAvailable()) {
    return { available: false, reason: 'OS-backed encryption is unavailable on this system.' };
  }

  if (platform === 'linux') {
    const backend =
      typeof safeStorageApi.getSelectedStorageBackend === 'function'
        ? safeStorageApi.getSelectedStorageBackend()
        : 'unknown';
    if (!ALLOWED_LINUX_BACKENDS.has(backend)) {
      return {
        available: false,
        reason: `Insecure or unavailable Linux secret storage backend ('${backend}'). Configure libsecret/GNOME Keyring or KWallet.`
      };
    }
    return { available: true, backend };
  }

  return { available: true, backend: platform };
}

/**
 * Validates that an IPC event originates from the primary BrowserWindow's main frame
 * and a trusted application origin.
 */
function validateIpcSender(event, mainWindow, options = {}) {
  if (!mainWindow || (typeof mainWindow.isDestroyed === 'function' && mainWindow.isDestroyed())) {
    throw new Error('Unauthorized IPC sender: window unavailable');
  }
  if (!event || !event.sender || event.sender.id !== mainWindow.webContents.id) {
    throw new Error('Unauthorized IPC sender');
  }

  const expectedMainFrame = mainWindow.webContents.mainFrame;
  if (expectedMainFrame) {
    const frame = event.senderFrame;
    if (!frame) {
      throw new Error('Unauthorized IPC frame: missing senderFrame');
    }
    const sameRef = frame === expectedMainFrame;
    const sameIds =
      typeof frame.routingId === 'number' &&
      typeof expectedMainFrame.routingId === 'number' &&
      frame.routingId === expectedMainFrame.routingId &&
      frame.processId === expectedMainFrame.processId;
    if (!sameRef && !sameIds) {
      throw new Error('Unauthorized IPC frame: non-main frame rejected');
    }
  }

  const frameUrl = event.senderFrame?.url || (typeof event.sender.getURL === 'function' ? event.sender.getURL() : '');
  if (!frameUrl) {
    throw new Error('Unauthorized IPC origin: empty URL');
  }

  let parsed;
  try {
    parsed = new URL(frameUrl);
  } catch {
    throw new Error('Unauthorized IPC origin: invalid URL');
  }

  const isDev = Boolean(options.isDev);
  if (isDev) {
    if (parsed.origin !== 'http://localhost:5173' && parsed.origin !== 'http://127.0.0.1:5173') {
      throw new Error(`Unauthorized IPC dev origin: ${parsed.origin}`);
    }
    return;
  }

  if (parsed.protocol !== 'file:') {
    throw new Error(`Unauthorized IPC origin protocol: ${parsed.protocol}`);
  }
  if (options.prodIndexPath) {
    const resolvedSender = path.resolve(fileURLToPath(frameUrl));
    const resolvedExpected = path.resolve(options.prodIndexPath);
    if (resolvedSender !== resolvedExpected) {
      throw new Error('Unauthorized IPC file origin');
    }
  }
}

module.exports = {
  ALLOWED_LINUX_BACKENDS,
  isSecureOsStorageAvailable,
  validateIpcSender
};
