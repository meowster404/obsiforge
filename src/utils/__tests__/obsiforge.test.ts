import { describe, it, expect } from 'vitest';
import { cleanMinecraftAddress, generateObsiForgeAddress } from '../../services/neonAuth';
import { GitHubUpdaterService } from '../../services/updater';
import { pushToast, dismissToast, subscribeToasts, ToastItem } from '../toast';

describe('ObsiForge core utilities', () => {
  it('cleans http/https prefixes and trailing paths from Minecraft addresses', () => {
    expect(cleanMinecraftAddress('https://survival-node.a8f2.obsiforge.ply.gg/')).toBe('survival-node.a8f2.obsiforge.ply.gg');
    expect(cleanMinecraftAddress('http://129.153.44.12:25565/status')).toBe('129.153.44.12:25565');
    expect(cleanMinecraftAddress('  mc.example.com  ')).toBe('mc.example.com');
    expect(cleanMinecraftAddress('')).toBe('');
  });

  it('generates valid ObsiForge tunnel hostnames', () => {
    const addr = generateObsiForgeAddress('My Survival Server!');
    expect(addr).toMatch(/^my-survival-server\.[a-z0-9]+\.obsiforge\.ply\.gg$/);
  });

  it('compares semantic & beta version strings accurately', () => {
    const updater = new GitHubUpdaterService();
    expect(updater.isNewerVersion('2.0.0', '2.0.0b')).toBe(true);
    expect(updater.isNewerVersion('2.1.0b', '2.0.0b')).toBe(true);
    expect(updater.isNewerVersion('2.1.0-beta.2', '2.1.0-beta.1')).toBe(true);
    expect(updater.isNewerVersion('2.1.0-beta.1', '2.1.0-beta.2')).toBe(false);
    expect(updater.isNewerVersion('2.0.0b', '2.0.0b')).toBe(false);
    expect(updater.isNewerVersion('1.0.3b', '2.0.0b')).toBe(false);
  });

  it('manages non-blocking toast notifications', () => {
    let latest: ToastItem[] = [];
    const unsub = subscribeToasts((items) => {
      latest = items;
    });
    pushToast('error', 'Server port already in use', 0);
    expect(latest.length).toBeGreaterThanOrEqual(1);
    const added = latest[latest.length - 1];
    expect(added.type).toBe('error');
    expect(added.message).toBe('Server port already in use');

    dismissToast(added.id);
    expect(latest.some(t => t.id === added.id)).toBe(false);
    unsub();
  });
});
