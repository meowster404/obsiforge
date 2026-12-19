export interface UpdateInfo {
  status: 'available' | 'current' | 'error';
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  downloadUrl: string;
  htmlUrl: string;
  checkedAt: number;
  errorMessage?: string;
}

export const APP_CURRENT_VERSION = '2.1.1b';

export class GitHubUpdaterService {
  private repo: string;
  private lastCheckResult: UpdateInfo | null = null;

  constructor() {
    this.repo = (import.meta as any).env?.VITE_GITHUB_REPO || 'meowster404/obsiforge';
  }

  public setRepo(repo: string) {
    this.repo = repo;
  }

  public getRepo(): string {
    return this.repo;
  }

  public getLastCheckResult(): UpdateInfo | null {
    return this.lastCheckResult;
  }

  /**
   * Compares two semantic version strings (e.g. "1.0.0" > "1.0.0b", "1.1.0" > "1.0.0")
   */
  public isNewerVersion(latest: string, current: string): boolean {
    const cleanLatest = latest.replace(/^v/i, '').trim();
    const cleanCurrent = current.replace(/^v/i, '').trim();

    if (cleanLatest.toLowerCase() === cleanCurrent.toLowerCase()) {
      return false;
    }

    const parse = (v: string) => {
      const m = v.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)$/);
      const parts = [
        parseInt(m?.[1] || '0', 10) || 0,
        parseInt(m?.[2] || '0', 10) || 0,
        parseInt(m?.[3] || '0', 10) || 0
      ];
      const suffix = (m?.[4] || '').trim().toLowerCase();
      const isBeta = suffix.length > 0;
      const preNumMatch = suffix.match(/(\d+)/);
      const preNum = preNumMatch ? parseInt(preNumMatch[1], 10) : 0;
      return { parts, isBeta, preNum };
    };

    const l = parse(cleanLatest);
    const c = parse(cleanCurrent);

    for (let i = 0; i < 3; i++) {
      if (l.parts[i] > c.parts[i]) return true;
      if (l.parts[i] < c.parts[i]) return false;
    }

    // Same base X.Y.Z: stable > prerelease; higher prerelease number > lower
    if (c.isBeta && !l.isBeta) return true;
    if (!c.isBeta && l.isBeta) return false;
    if (c.isBeta && l.isBeta) return l.preNum > c.preNum;

    return false;
  }

  /**
   * Queries GitHub Releases API for latest release
   */
  public async checkForUpdates(): Promise<UpdateInfo> {
    try {
      // Query /releases instead of /releases/latest because GitHub hides pre-releases from /latest
      const res = await fetch(`https://api.github.com/repos/${this.repo}/releases`, {
        headers: {
          'Accept': 'application/vnd.github.v3+json'
        }
      });

      if (!res.ok) {
        if (res.status === 404) {
          // No releases published yet on repository
          const fallback: UpdateInfo = {
            status: 'current',
            hasUpdate: false,
            currentVersion: APP_CURRENT_VERSION,
            latestVersion: APP_CURRENT_VERSION,
            releaseName: 'Latest Build',
            releaseNotes: 'No releases published yet on GitHub. You are on the newest source build.',
            publishedAt: new Date().toISOString(),
            downloadUrl: `https://github.com/${this.repo}/releases`,
            htmlUrl: `https://github.com/${this.repo}`,
            checkedAt: Date.now()
          };
          this.lastCheckResult = fallback;
          return fallback;
        }
        throw new Error(`GitHub API returned status ${res.status}`);
      }

      const releases = await res.json();
      if (!Array.isArray(releases) || releases.length === 0) {
        const fallback: UpdateInfo = {
          status: 'current',
          hasUpdate: false,
          currentVersion: APP_CURRENT_VERSION,
          latestVersion: APP_CURRENT_VERSION,
          releaseName: 'Latest Build',
          releaseNotes: 'No releases published yet on GitHub.',
          publishedAt: new Date().toISOString(),
          downloadUrl: `https://github.com/${this.repo}/releases`,
          htmlUrl: `https://github.com/${this.repo}`,
          checkedAt: Date.now()
        };
        this.lastCheckResult = fallback;
        return fallback;
      }

      const latestRelease = releases[0];
      const latestTag = latestRelease.tag_name || latestRelease.name || APP_CURRENT_VERSION;
      const hasUpdate = this.isNewerVersion(latestTag, APP_CURRENT_VERSION);

      // Match installer asset for current OS and architecture (x64, ia32/x86, arm64)
      let downloadUrl = '';
      if (Array.isArray(latestRelease.assets) && latestRelease.assets.length > 0) {
        let clientPlatform = 'win32';
        let clientArch = 'x64';
        try {
          if ((window as any).mcServerAPI?.getSystemInfo) {
            const sys = await (window as any).mcServerAPI.getSystemInfo();
            if (sys?.platform) clientPlatform = sys.platform.toLowerCase();
            if (sys?.arch) clientArch = sys.arch.toLowerCase();
          }
        } catch { }

        const candidates = clientPlatform === 'darwin'
          ? latestRelease.assets.filter((a: any) => /\.(dmg|zip)$/i.test(a.name || ''))
          : latestRelease.assets.filter((a: any) => /\.exe$/i.test(a.name || ''));

        const matchedAsset = candidates.find((a: any) => a.name?.toLowerCase().includes(`-${clientArch}`) || a.name?.toLowerCase().includes(`_${clientArch}`))
          || (clientArch === 'ia32' ? candidates.find((a: any) => a.name?.toLowerCase().includes('x86')) : null)
          || candidates.find((a: any) => a.name?.toLowerCase().includes('x64'))
          || candidates[0];

        if (matchedAsset?.browser_download_url) {
          downloadUrl = matchedAsset.browser_download_url;
        }
      }

      const result: UpdateInfo = {
        status: hasUpdate ? 'available' : 'current',
        hasUpdate,
        currentVersion: APP_CURRENT_VERSION,
        latestVersion: latestTag.replace(/^v/i, ''),
        releaseName: latestRelease.name || latestTag,
        releaseNotes: latestRelease.body || 'No changelog description provided.',
        publishedAt: latestRelease.published_at || new Date().toISOString(),
        downloadUrl,
        htmlUrl: latestRelease.html_url || `https://github.com/${this.repo}/releases`,
        checkedAt: Date.now()
      };

      this.lastCheckResult = result;
      return result;
    } catch (err: any) {
      console.warn('GitHub update check notice:', err.message);
      const fallback: UpdateInfo = {
        status: 'error',
        hasUpdate: false,
        currentVersion: APP_CURRENT_VERSION,
        latestVersion: APP_CURRENT_VERSION,
        releaseName: 'Update Check Failed',
        releaseNotes: 'Unable to reach GitHub API. Check your internet connection or verify repository visibility.',
        publishedAt: new Date().toISOString(),
        downloadUrl: '',
        htmlUrl: `https://github.com/${this.repo}`,
        checkedAt: Date.now(),
        errorMessage: err.message || 'Unable to reach update server.'
      };
      this.lastCheckResult = fallback;
      return fallback;
    }
  }
}

export const gitHubUpdater = new GitHubUpdaterService();
