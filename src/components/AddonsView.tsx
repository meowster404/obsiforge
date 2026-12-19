import React, { useState, useEffect } from 'react';
import { ServerConfig, AddonItem } from '../types/electron';
import { Package, Search, Download, Trash2, Power, AlertTriangle, CheckCircle, ExternalLink, RefreshCw, Star } from 'lucide-react';
import axios from 'axios';
import { neonAuth } from '../services/neonAuth';
import { customConfirm } from '../utils/dialog';
import { notifyError } from '../utils/toast';

interface AddonsViewProps {
  server: ServerConfig | null;
}

type AddonSource = 'modrinth' | 'curseforge';
type ContentTypeFilter = 'all' | 'mod' | 'plugin' | 'modpack' | 'resourcepack' | 'datapack' | 'shader';
type SortFilter = 'downloads' | 'relevance' | 'updated' | 'follows';

function extractCleanMcVersion(raw?: string): string {
  if (!raw) return '';
  const match = raw.match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : raw.trim();
}

interface ModrinthHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string;
  downloads: number;
  follows: number;
  author: string;
  project_type: string;
  categories: string[];
  versions: string[];
  latest_version: string;
  date_modified: string;
}

interface DependencyItem {
  projectId?: string;
  versionId?: string;
  title: string;
  fileName: string;
  downloadUrl: string;
}

export const AddonsView: React.FC<AddonsViewProps> = ({ server }) => {
  const [addonSource, setAddonSource] = useState<AddonSource>('modrinth');
  const [cfApiKey, setCfApiKey] = useState<string>('');
  const [activeSubTab, setActiveSubTab] = useState<'installed' | 'browser'>('browser');
  const [installedAddons, setInstalledAddons] = useState<AddonItem[]>([]);
  const [dragOver, setDragOver] = useState(false);

  // Search & Catalog Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [contentType, setContentType] = useState<ContentTypeFilter>('all');
  const [sortBy, setSortBy] = useState<SortFilter>('downloads');
  const [searchResults, setSearchResults] = useState<ModrinthHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Dependency Resolution Modal State
  const [resolvingDependency, setResolvingDependency] = useState(false);
  const [dependencyModal, setDependencyModal] = useState<{
    targetMod: { title: string; fileName: string; downloadUrl: string };
    requiredDeps: DependencyItem[];
  } | null>(null);

  // Drag-and-drop dependency prompt modal state
  const [dragDepPrompt, setDragDepPrompt] = useState<{
    fileName: string;
    requiredDeps: string[];
  } | null>(null);

  const [installStatusMsg, setInstallStatusMsg] = useState<string>('');
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [modUpdates, setModUpdates] = useState<Array<{
    addonFile: string;
    projectTitle: string;
    newFileName: string;
    versionNumber: string;
    downloadUrl: string;
  }>>([]);
  const [updatingModFile, setUpdatingModFile] = useState<string | null>(null);

  const isPluginEngine = ['paper', 'purpur', 'spigot'].includes(server?.engine || '');

  useEffect(() => {
    let cancelled = false;
    neonAuth.loadOciConfig().then(config => {
      if (!cancelled && config?.curseForgeApiKey) setCfApiKey(config.curseForgeApiKey);
    }).catch(error => console.warn('Unable to load encrypted CurseForge credentials:', error));
    return () => { cancelled = true; };
  }, []);

  const saveCurseForgeKey = async () => {
    const current = await neonAuth.loadOciConfig();
    const saved = await neonAuth.saveOciConfig({
      ...(current || {
        provider: 'oci', tenancyOcid: '', userOcid: '', compartmentOcid: '', fingerprint: '',
        region: 'us-ashburn-1', privateKeyPem: '', instanceIp: '', instancePort: server?.port || 25565
      }),
      curseForgeApiKey: cfApiKey.trim()
    });
    if (!saved) throw new Error('Could not save the API key in OS-backed encrypted storage.');
  };

  const loadInstalledAddons = async () => {
    if (!server) return;
    try {
      const list = await window.mcServerAPI.listAddons(server.id);
      setInstalledAddons(list);
    } catch (e) {
      console.error('Failed to list addons:', e);
    }
  };

  const handleToggleAddon = async (item: AddonItem) => {
    if (!server) return;
    await window.mcServerAPI.toggleAddon(server.id, item.fileName, !item.enabled);
    loadInstalledAddons();
  };

  const handleDeleteAddon = async (item: AddonItem) => {
    if (!server) return;
    const ok = await customConfirm(`Delete "${item.name}" from this server?`, {
      title: 'Delete Addon',
      confirmLabel: 'Delete',
      danger: true
    });
    if (ok) {
      await window.mcServerAPI.deleteAddon(server.id, item.fileName);
      loadInstalledAddons();
    }
  };

  // Robust Modrinth / CurseForge Search Query
  const handleSearch = async (overrideType?: ContentTypeFilter, overrideSort?: SortFilter, overrideSource?: AddonSource) => {
    setSearching(true);
    setInstallStatusMsg('');

    const targetType = overrideType !== undefined ? overrideType : contentType;
    const targetSort = overrideSort !== undefined ? overrideSort : sortBy;
    const targetSource = overrideSource !== undefined ? overrideSource : addonSource;
    const cleanVer = extractCleanMcVersion(server?.mcVersion);

    if (targetSource === 'curseforge') {
      const key = cfApiKey.trim();
      if (!key) {
        setSearchResults([]);
        setSearching(false);
        setInstallStatusMsg('Enter your CurseForge API Key below (or in App Settings) to search and install CurseForge mods.');
        return;
      }
      try {
        const loaderMap: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
        const params: any = {
          gameId: 432,
          classId: targetType === 'modpack' ? 4471 : targetType === 'mod' ? 6 : undefined,
          searchFilter: searchQuery.trim() || undefined,
          sortField: targetSort === 'updated' ? 3 : 2,
          sortOrder: 'desc',
          pageSize: 24
        };
        if (cleanVer) params.gameVersion = cleanVer;
        if (server?.engine && loaderMap[server.engine]) params.modLoaderType = loaderMap[server.engine];

        const cfRes = await axios.get('https://api.curseforge.com/v1/mods/search', {
          params,
          headers: { 'x-api-key': key, 'Accept': 'application/json' }
        });

        const hits: ModrinthHit[] = (cfRes.data?.data || []).map((m: any) => ({
          project_id: `cf:${m.id}`,
          slug: m.slug || String(m.id),
          title: m.name,
          description: m.summary || '',
          icon_url: m.logo?.thumbnailUrl || '',
          downloads: m.downloadCount || 0,
          follows: m.thumbsUpCount || 0,
          author: m.authors?.[0]?.name || 'Author',
          project_type: targetType === 'modpack' ? 'modpack' : 'mod',
          categories: (m.categories || []).map((c: any) => c.name),
          versions: cleanVer ? [cleanVer] : [],
          latest_version: m.latestFiles?.[0]?.downloadUrl || '',
          date_modified: m.dateModified || ''
        }));
        setSearchResults(hits);
      } catch (err: any) {
        setInstallStatusMsg(`CurseForge API error: ${err.response?.status === 403 ? 'Invalid CurseForge API Key.' : err.message}`);
      } finally {
        setSearching(false);
      }
      return;
    }

    try {
      const facets: string[][] = [];

      // Project type facet
      if (targetType !== 'all') {
        facets.push([`project_type:${targetType}`]);
      }

      // Loader facet matching server engine if user is filtering mods or plugins
      if (server && ['mod', 'plugin', 'all'].includes(targetType)) {
        if (['paper', 'purpur', 'spigot'].includes(server.engine)) {
          facets.push(['categories:paper', 'categories:spigot', 'categories:purpur']);
        } else if (server.engine === 'fabric') {
          facets.push(['categories:fabric', 'categories:quilt']);
        } else if (server.engine === 'forge') {
          facets.push(['categories:forge']);
        } else if (server.engine === 'neoforge') {
          facets.push(['categories:neoforge']);
        }
      }

      const params: any = {
        query: searchQuery.trim(),
        index: targetSort,
        limit: 24
      };

      if (facets.length > 0) {
        params.facets = JSON.stringify(facets);
      }

      const res = await axios.get('https://api.modrinth.com/v2/search', {
        params
      });

      const hits: ModrinthHit[] = res.data.hits.map((h: any) => ({
        project_id: h.project_id,
        slug: h.slug,
        title: h.title,
        description: h.description,
        icon_url: h.icon_url,
        downloads: h.downloads || 0,
        follows: h.follows || 0,
        author: h.author || 'Author',
        project_type: h.project_type,
        categories: h.categories || [],
        versions: h.versions || [],
        latest_version: h.latest_version || 'Latest',
        date_modified: h.date_modified
      }));

      setSearchResults(hits);
    } catch (err: any) {
      console.error('Modrinth search query error:', err);
      // Fallback simple query without facets if restricted
      try {
        const fallbackRes = await axios.get('https://api.modrinth.com/v2/search', {
          params: { query: searchQuery.trim() || 'optimization', limit: 20 }
        });
        setSearchResults(fallbackRes.data.hits);
      } catch {
        setInstallStatusMsg('ERROR: Could not contact Modrinth API.');
      }
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (!server) return;
    let isCancelled = false;
    window.mcServerAPI.listAddons(server.id)
      .then(list => {
        if (!isCancelled) setInstalledAddons(list);
      })
      .catch(e => {
        console.error('Failed to list addons:', e);
      });
    return () => {
      isCancelled = true;
    };
  }, [server]);

  useEffect(() => {
    let isCancelled = false;
    const fetchCatalog = async () => {
      try {
        const facets: string[][] = [];
        const cleanVer = extractCleanMcVersion(server?.mcVersion);
        if (contentType !== 'all') {
          facets.push([`project_type:${contentType}`]);
        }
        if (server && ['mod', 'plugin', 'all'].includes(contentType)) {
          if (['paper', 'purpur', 'spigot'].includes(server.engine)) {
            facets.push(['categories:paper', 'categories:spigot', 'categories:purpur']);
          } else if (server.engine === 'fabric') {
            facets.push(['categories:fabric', 'categories:quilt']);
          } else if (server.engine === 'forge') {
            facets.push(['categories:forge']);
          } else if (server.engine === 'neoforge') {
            facets.push(['categories:neoforge']);
          }
        }
        if (cleanVer && ['mod', 'plugin', 'modpack', 'all'].includes(contentType)) {
          facets.push([`versions:${cleanVer}`]);
        }
        if (['mod', 'plugin', 'modpack', 'all'].includes(contentType)) {
          facets.push(['server_side:required', 'server_side:optional']);
        }
        const params: any = {
          query: searchQuery.trim(),
          index: sortBy,
          limit: 30
        };
        if (facets.length > 0) params.facets = JSON.stringify(facets);
        const res = await axios.get('https://api.modrinth.com/v2/search', {
          params
        });
        if (!isCancelled) {
          const hits: ModrinthHit[] = res.data.hits
            .map((h: any) => ({
              project_id: h.project_id,
              slug: h.slug,
              title: h.title,
              description: h.description,
              icon_url: h.icon_url,
              downloads: h.downloads || 0,
              follows: h.follows || 0,
              author: h.author || 'Author',
              project_type: h.project_type,
              categories: h.categories || [],
              versions: h.versions || [],
              latest_version: h.latest_version || 'Latest',
              date_modified: h.date_modified
            }))
            .filter((h: ModrinthHit & { server_side?: string }) => {
              if (!server) return true;
              if ((h as any).server_side === 'unsupported') return false;
              const verOk = !cleanVer || h.versions.length === 0 || h.versions.includes(cleanVer);
              const loaderOk =
                ['paper', 'purpur', 'spigot'].includes(server.engine)
                  ? h.categories.some(c => ['paper', 'spigot', 'purpur', 'bukkit'].includes(c))
                  : server.engine === 'fabric'
                    ? h.categories.includes('fabric') || h.categories.includes('quilt')
                    : h.categories.includes(server.engine);
              return verOk && (['resourcepack', 'shader'].includes(h.project_type) || loaderOk);
            });
          setSearchResults(hits);
        }
      } catch (err) {
        console.error('Initial catalog fetch failed:', err);
      }
    };
    fetchCatalog();
    return () => {
      isCancelled = true;
    };
  }, [server, contentType, searchQuery, sortBy]);

  // 1-Click Install with Version & Dependency Resolution
  const handleInstallClick = async (project: ModrinthHit) => {
    if (!server) return;
    if (server.engine === 'vanilla' || server.engine === 'bedrock') {
      setInstallStatusMsg(`Incompatible: ${server.engine.toUpperCase()} servers do not support Java mods or plugins.`);
      return;
    }

    if (project.project_type === 'modpack') {
      setResolvingDependency(true);
      setInstallStatusMsg(`Resolving server-compatible release for ${project.title}...`);
      try {
        const versionsRes = await axios.get(`https://api.modrinth.com/v2/project/${project.project_id}/version`);
        const cleanVersion = extractCleanMcVersion(server.mcVersion);
        const compatible = (versionsRes.data || []).find((version: any) => {
          const hasMinecraft = !cleanVersion || version.game_versions?.includes(cleanVersion);
          const hasLoader = !version.loaders?.length || version.loaders.includes(server.engine);
          return hasMinecraft && hasLoader && version.files?.some((file: any) => file.filename?.endsWith('.mrpack'));
        });
        if (!compatible) throw new Error(`No modpack release matches Minecraft ${cleanVersion} and ${server.engine}.`);
        const packFile = compatible.files.find((file: any) => file.primary && file.filename?.endsWith('.mrpack'))
          || compatible.files.find((file: any) => file.filename?.endsWith('.mrpack'));
        const result = await window.mcServerAPI.installModrinthModpack(server.id, packFile.url);
        if (!result.success) throw new Error(result.message || 'Modpack installation failed.');
        setInstallStatusMsg(`Installed ${result.name || project.title} with ${result.installedFiles || 0} server files.`);
        await loadInstalledAddons();
      } catch (error: any) {
        setInstallStatusMsg(`Modpack install failed: ${error.message}`);
      } finally {
        setResolvingDependency(false);
      }
      return;
    }

    if (project.project_id.startsWith('cf:') && project.project_type === 'modpack') {
      setInstallStatusMsg('CurseForge modpack archives are not supported by the current installer yet. Use the Modrinth source for .mrpack installation.');
      return;
    }

    if (project.project_id.startsWith('cf:')) {
      setResolvingDependency(true);
      setInstallStatusMsg(`Finding a compatible CurseForge file for "${project.title}"...`);
      try {
        const modId = Number(project.project_id.slice(3));
        const loaderMap: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
        const cleanVersion = extractCleanMcVersion(server.mcVersion);
        const params: Record<string, string | number> = { pageSize: 50, index: 0 };
        if (cleanVersion) params.gameVersion = cleanVersion;
        if (loaderMap[server.engine]) params.modLoaderType = loaderMap[server.engine];
        const filesRes = await axios.get(`https://api.curseforge.com/v1/mods/${modId}/files`, {
          params,
          headers: { 'x-api-key': cfApiKey.trim(), Accept: 'application/json' }
        });
        const file = (filesRes.data?.data || []).find((candidate: any) =>
          candidate.isAvailable !== false && candidate.downloadUrl && candidate.fileName
        );
        if (!file) {
          throw new Error(`No downloadable file matches Minecraft ${cleanVersion || 'version'} and ${server.engine}.`);
        }
        await window.mcServerAPI.installAddonFromUrl(server.id, file.downloadUrl, file.fileName);
        setInstallStatusMsg(`Installed "${project.title}" (${file.fileName}) from CurseForge.`);
        await loadInstalledAddons();
      } catch (err: any) {
        setInstallStatusMsg(`CurseForge install failed: ${err.response?.status === 403 ? 'API key rejected or file access denied.' : err.message}`);
      } finally {
        setResolvingDependency(false);
      }
      return;
    }

    setResolvingDependency(true);
    setInstallStatusMsg(`Checking compatibility & dependencies for "${project.title}"...`);

    try {
      const versionsRes = await axios.get(`https://api.modrinth.com/v2/project/${project.project_id}/version`);
      const versions = versionsRes.data;

      if (!versions || versions.length === 0) {
        setInstallStatusMsg(`No release versions found for "${project.title}".`);
        setResolvingDependency(false);
        return;
      }

      const cleanVer = extractCleanMcVersion(server.mcVersion);
      const matchingVersion = versions.find((v: any) => {
        const hasLoader =
          v.loaders.includes(server.engine) ||
          (['paper', 'purpur'].includes(server.engine) && (v.loaders.includes('spigot') || v.loaders.includes('bukkit')));
        const hasVersion = !cleanVer || v.game_versions.includes(cleanVer);
        return hasLoader && hasVersion;
      });

      if (!matchingVersion) {
        const loaderOnly = versions.find((v: any) =>
          v.loaders.includes(server.engine) ||
          (['paper', 'purpur'].includes(server.engine) && (v.loaders.includes('spigot') || v.loaders.includes('bukkit')))
        );
        if (!loaderOnly) {
          setInstallStatusMsg(`Incompatible: "${project.title}" does not support ${server.engine.toUpperCase()}.`);
          setResolvingDependency(false);
          return;
        }
        const proceed = await customConfirm(
          `"${project.title}" has no exact build for Minecraft ${cleanVer}. Install latest ${server.engine} build (${loaderOnly.game_versions?.[0] || 'unknown'}) anyway?`,
          { title: 'Compatibility Warning', confirmLabel: 'Install Anyway' }
        );
        if (!proceed) {
          setInstallStatusMsg(`Cancelled installing "${project.title}" due to version mismatch.`);
          setResolvingDependency(false);
          return;
        }
      }

      const targetVersion = matchingVersion || versions.find((v: any) =>
        v.loaders.includes(server.engine) ||
        (['paper', 'purpur'].includes(server.engine) && (v.loaders.includes('spigot') || v.loaders.includes('bukkit')))
      ) || versions[0];

      const targetFile = targetVersion.files.find((f: any) => f.primary) || targetVersion.files[0];

      // Inspect dependencies
      const requiredDeps: DependencyItem[] = [];
      if (targetVersion.dependencies && targetVersion.dependencies.length > 0) {
        for (const dep of targetVersion.dependencies) {
          if (dep.dependency_type === 'required' && (dep.project_id || dep.version_id)) {
            try {
              let depProjectName = dep.file_name || 'Required Dependency';
              let depDownloadUrl = '';
              let depFileName = dep.file_name || '';

              if (dep.version_id) {
                const depVerRes = await axios.get(`https://api.modrinth.com/v2/version/${dep.version_id}`);
                const depFile = depVerRes.data.files.find((f: any) => f.primary) || depVerRes.data.files[0];
                depDownloadUrl = depFile.url;
                depFileName = depFile.filename;
                depProjectName = depVerRes.data.name || depFileName;
              } else if (dep.project_id) {
                const depProjRes = await axios.get(`https://api.modrinth.com/v2/project/${dep.project_id}`);
                depProjectName = depProjRes.data.title;

                const depVersionsRes = await axios.get(`https://api.modrinth.com/v2/project/${dep.project_id}/version`);
                if (depVersionsRes.data.length > 0) {
                  const depVer = depVersionsRes.data[0];
                  const depFile = depVer.files.find((f: any) => f.primary) || depVer.files[0];
                  depDownloadUrl = depFile.url;
                  depFileName = depFile.filename;
                }
              }

              if (depDownloadUrl && depFileName) {
                requiredDeps.push({
                  projectId: dep.project_id,
                  versionId: dep.version_id,
                  title: depProjectName,
                  fileName: depFileName,
                  downloadUrl: depDownloadUrl
                });
              }
            } catch { }
          }
        }
      }

      setResolvingDependency(false);

      if (requiredDeps.length > 0) {
        setDependencyModal({
          targetMod: {
            title: project.title,
            fileName: targetFile.filename,
            downloadUrl: targetFile.url
          },
          requiredDeps
        });
      } else {
        await executeDownload(targetFile.url, targetFile.filename, project.title);
      }
    } catch (err: any) {
      console.error('Install error:', err);
      setInstallStatusMsg(`ERROR: Failed to resolve ${project.title}`);
      setResolvingDependency(false);
    }
  };

  const executeDownload = async (url: string, fileName: string, title: string) => {
    if (!server) return;
    setInstallStatusMsg(`Downloading ${fileName}...`);
    try {
      await window.mcServerAPI.installAddonFromUrl(server.id, url, fileName);
      setInstallStatusMsg(`Installed "${title}" into server.`);
      loadInstalledAddons();
    } catch (e: any) {
      setInstallStatusMsg(`Download failed: ${e.message}`);
    }
  };

  const handleConfirmDependencyInstall = async () => {
    if (!dependencyModal || !server) return;
    const { targetMod, requiredDeps } = dependencyModal;
    setDependencyModal(null);

    // Install primary mod
    await executeDownload(targetMod.downloadUrl, targetMod.fileName, targetMod.title);

    // Install required dependencies
    for (const dep of requiredDeps) {
      setInstallStatusMsg(`Downloading dependency ${dep.title}...`);
      await executeDownload(dep.downloadUrl, dep.fileName, dep.title);
    }

    setInstallStatusMsg(`Installed "${targetMod.title}" + ${requiredDeps.length} required dependencies.`);
    loadInstalledAddons();
  };

  // Drag and Drop File Handler with Automated Dependency Check
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!server) return;

    const files = Array.from(e.dataTransfer.files);
    const jarFiles = files.filter(f => f.name.endsWith('.jar'));

    if (jarFiles.length === 0) {
      notifyError('Only .jar files can be installed as mods/plugins.');
      return;
    }

    for (const file of jarFiles) {
      const filePath = (file as any).path || file.name;
      setInstallStatusMsg(`Installing file: ${file.name}...`);
      await window.mcServerAPI.installAddonFromFile(server.id, filePath);

      // Inspect jar for required dependencies
      if (window.mcServerAPI.inspectJar) {
        try {
          const info = await window.mcServerAPI.inspectJar(filePath);
          if (info && info.requiredDeps && info.requiredDeps.length > 0) {
            // Check if any required dep is missing from installedAddons
            const missing = info.requiredDeps.filter(dep =>
              !installedAddons.some(a => a.fileName.toLowerCase().includes(dep.toLowerCase()))
            );
            if (missing.length > 0) {
              setDragDepPrompt({
                fileName: file.name,
                requiredDeps: missing
              });
            }
          }
        } catch { }
      }
    }

    loadInstalledAddons();
  };

  const handleAutoInstallMissingDragDeps = async () => {
    if (!dragDepPrompt || !server) return;
    const depsToInstall = dragDepPrompt.requiredDeps;
    setDragDepPrompt(null);

    for (const dep of depsToInstall) {
      setInstallStatusMsg(`Searching Modrinth for "${dep}"...`);
      try {
        const searchRes = await axios.get('https://api.modrinth.com/v2/search', {
          params: { query: dep, limit: 1 }
        });
        if (searchRes.data.hits.length > 0) {
          const hit = searchRes.data.hits[0];
          await handleInstallClick(hit);
        }
      } catch { }
    }
  };

  const formatNumber = (num: number) => {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toString();
  };

  return (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)', gap: '16px', overflowY: 'auto' }}>
      {/* Top Tabs & Source Switcher */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            className={`cli-btn ${activeSubTab === 'browser' && addonSource === 'modrinth' ? '' : 'cli-btn-muted'}`}
            onClick={() => {
              setActiveSubTab('browser');
              setAddonSource('modrinth');
              handleSearch(undefined, undefined, 'modrinth');
            }}
          >
            <Download size={13} /> Modrinth
          </button>
          <button
            className={`cli-btn ${activeSubTab === 'browser' && addonSource === 'curseforge' ? '' : 'cli-btn-muted'}`}
            onClick={() => {
              setActiveSubTab('browser');
              setAddonSource('curseforge');
              handleSearch(undefined, undefined, 'curseforge');
            }}
          >
            <Download size={13} /> CurseForge
          </button>
          <button
            className={`cli-btn ${activeSubTab === 'installed' ? '' : 'cli-btn-muted'}`}
            onClick={() => setActiveSubTab('installed')}
          >
            <Package size={13} /> Installed ({installedAddons.length})
          </button>
        </div>

        <button className="cli-btn cli-btn-muted" onClick={loadInstalledAddons} title="Refresh directory">
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {activeSubTab === 'browser' && addonSource === 'curseforge' && !cfApiKey && (
        <div className="cli-pane" style={{ padding: '12px 14px', flexDirection: 'row', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="password"
            className="cli-input"
            style={{ flex: 1, minWidth: '240px' }}
            placeholder="Paste CurseForge API Key to enable CurseForge search..."
            value={cfApiKey}
            onChange={(e) => setCfApiKey(e.target.value.trim())}
          />
          <button
            type="button"
            className="cli-btn"
            onClick={async () => {
              try {
                await saveCurseForgeKey();
                setInstallStatusMsg('CurseForge API key saved securely.');
                handleSearch(undefined, undefined, 'curseforge');
              } catch (error: any) {
                setInstallStatusMsg(error.message || 'Failed to save CurseForge API key securely.');
              }
            }}
          >
            Save &amp; Search
          </button>
        </div>
      )}

      {installStatusMsg && (
        <div style={{
          padding: '8px 12px',
          background: 'var(--primary-soft)',
          border: '1px solid var(--primary-border)',
          borderRadius: 'var(--radius-sm)',
          color: 'var(--primary)',
          fontSize: '11.5px',
          display: 'flex',
          alignItems: 'center',
          gap: '8px'
        }}>
          <span>&gt;</span>
          <span>{installStatusMsg}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 1: BROWSER & MODRINTH SEARCH                                          */}
      {/* ========================================================================= */}
      {activeSubTab === 'browser' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Search Row */}
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
              <span className="text-muted" style={{ fontSize: '11px', fontWeight: 700 }}>SEARCH:</span>
              <input
                type="text"
                className="cli-input"
                placeholder="Search mods, plugins, modpacks, resource packs, shaders (e.g. Sodium, Lithium, WorldEdit, Essentials)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              />
            </div>

            {/* Sort Dropdown */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span className="text-muted" style={{ fontSize: '11px' }}>SORT:</span>
              <select
                className="cli-select"
                value={sortBy}
                onChange={(e) => {
                  const val = e.target.value as SortFilter;
                  setSortBy(val);
                  handleSearch(undefined, val);
                }}
              >
                <option value="downloads">Popularity (Most Downloads)</option>
                <option value="relevance">Relevance</option>
                <option value="updated">Recently Updated</option>
                <option value="follows">Most Followed</option>
              </select>
            </div>

            <button className="cli-btn" onClick={() => handleSearch()} disabled={searching}>
              <Search size={13} /> {searching ? 'Searching...' : 'Search'}
            </button>
          </div>

          {/* Content Type Filter Chips */}
          <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '4px' }}>
            {[
              { id: 'all', label: 'All' },
              { id: 'mod', label: 'Mods' },
              { id: 'plugin', label: 'Plugins' },
              { id: 'modpack', label: 'Modpacks' },
              { id: 'resourcepack', label: 'Resource Packs' },
              { id: 'datapack', label: 'Datapacks' },
              { id: 'shader', label: 'Shaders' }
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => {
                  setContentType(tab.id as ContentTypeFilter);
                  handleSearch(tab.id as ContentTypeFilter);
                }}
                className={`pill-chip ${contentType === tab.id ? 'active' : ''}`}
                style={contentType === tab.id ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' } : undefined}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="text-muted" style={{ fontSize: '11px' }}>
            ENGINE CONTEXT: [{server?.engine.toUpperCase()}] | TARGET MC: [{server?.mcVersion}] | AUTO-DEPENDENCY RESOLVER: [ACTIVE]
          </div>

          {/* Results Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '12px' }}>
            {searchResults.map((proj) => {
              const isCompatible = server ? (
                proj.project_type === 'modpack'
                  ? ['fabric', 'forge', 'neoforge'].includes(server.engine)
                  : server.engine === 'vanilla' ||
                  proj.categories.includes(server.engine) ||
                  (['paper', 'purpur'].includes(server.engine) && proj.categories.includes('spigot'))
              ) : true;

              return (
                <div key={proj.project_id} className="cli-pane" style={{ padding: '12px', display: 'flex', flexDirection: 'column' }}>
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                    {proj.icon_url ? (
                      <img
                        src={proj.icon_url}
                        alt={proj.title}
                        style={{ width: '42px', height: '42px', objectFit: 'contain', border: '1px solid var(--border)' }}
                      />
                    ) : (
                      <div style={{ width: '42px', height: '42px', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Package size={22} color="var(--accent-light)" />
                      </div>
                    )}

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: '13px', color: 'var(--primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {proj.title}
                      </div>
                      <div className="text-muted" style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px' }}>
                        <span>BY: {proj.author}</span>
                        <span>•</span>
                        <span className="text-cyan">{formatNumber(proj.downloads)} DLs</span>
                        <span>•</span>
                        <span className="text-amber"><Star size={10} style={{ verticalAlign: 'middle' }} /> {formatNumber(proj.follows)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-muted" style={{ fontSize: '11px', margin: '8px 0', minHeight: '34px', lineHeight: '1.4', flex: 1 }}>
                    {proj.description.slice(0, 100)}...
                  </div>

                  {/* Badges */}
                  <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' }}>
                    <span className="status-badge status-stopped" style={{ fontSize: '9px' }}>
                      {proj.project_type.toUpperCase()}
                    </span>
                    {proj.categories.slice(0, 3).map(c => (
                      <span key={c} className="status-badge status-online" style={{ fontSize: '9px' }}>
                        {c.toUpperCase()}
                      </span>
                    ))}
                    {isCompatible ? (
                      <span className="status-badge status-online" style={{ fontSize: '9px', marginLeft: 'auto' }}>
                        ✓ COMPATIBLE
                      </span>
                    ) : (
                      <span className="status-badge status-starting" style={{ fontSize: '9px', marginLeft: 'auto' }}>
                        CHECK LOADER
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed var(--border)', paddingTop: '8px' }}>
                    <a
                      href={`https://modrinth.com/${proj.project_type}/${proj.slug}`}
                      target="_blank"
                      rel="noreferrer"
                      className="cli-btn cli-btn-muted"
                      style={{ fontSize: '10px', padding: '2px 6px' }}
                    >
                      <ExternalLink size={10} /> Info
                    </a>

                    <button
                      className="cli-btn"
                      style={{ fontSize: '11px', padding: '3px 10px', fontWeight: 800 }}
                      onClick={() => handleInstallClick(proj)}
                      disabled={resolvingDependency}
                    >
                      <Download size={11} /> Install
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: INSTALLED ADDONS & DRAG-AND-DROP                                    */}
      {/* ========================================================================= */}
      {activeSubTab === 'installed' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Drag & Drop Zone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            style={{
              border: `2px dashed ${dragOver ? 'var(--accent)' : 'var(--border)'}`,
              borderRadius: 'var(--radius-md)',
              padding: '22px',
              textAlign: 'center',
              background: dragOver ? 'var(--accent-soft)' : 'var(--bg-input)',
              cursor: 'pointer',
              transition: 'all 150ms ease-out'
            }}
          >
            <Package size={26} color="var(--amethyst)" style={{ margin: '0 auto 8px auto', display: 'block' }} />
            <div style={{ fontWeight: 600, fontSize: '13px', color: 'var(--text-primary)' }}>
              Drag &amp; Drop .jar files here to install
            </div>
            <div className="text-muted" style={{ fontSize: '11px', marginTop: '4px' }}>
              Files are automatically inspected for missing required dependencies upon upload!
            </div>
          </div>

          {/* Addons Table */}
          <div className="cli-pane">
            <div className="cli-pane-header">
              <span>&gt; INSTALLED ADDONS &amp; ACTIVE TOGGLES ({installedAddons.length})</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  className="cli-btn cli-btn-secondary"
                  style={{ padding: '3px 10px', fontSize: '11px' }}
                  disabled={!server || checkingUpdates || installedAddons.length === 0}
                  onClick={async () => {
                    if (!server) return;
                    setCheckingUpdates(true);
                    setModUpdates([]);
                    setInstallStatusMsg(`Checking Modrinth for updates compatible with MC ${extractCleanMcVersion(server.mcVersion) || server.mcVersion}...`);
                    try {
                      const cleanVer = extractCleanMcVersion(server.mcVersion);
                      const loaderAliases = ['paper', 'purpur', 'spigot'].includes(server.engine)
                        ? ['paper', 'purpur', 'spigot', 'bukkit']
                        : [server.engine];
                      const found: typeof modUpdates = [];
                      for (const addon of installedAddons) {
                        const baseName = addon.name.replace(/\.jar$/i, '').split(/[-_+]/)[0];
                        if (!baseName || baseName.length < 2) continue;
                        try {
                          const sRes = await axios.get('https://api.modrinth.com/v2/search', {
                            params: { query: baseName, limit: 3 },
                            timeout: 8000
                          });
                          const hit = (sRes.data?.hits || [])[0];
                          if (!hit) continue;
                          const vRes = await axios.get(`https://api.modrinth.com/v2/project/${hit.project_id}/version`, { timeout: 8000 });
                          const match = (Array.isArray(vRes.data) ? vRes.data : []).find((v: any) => {
                            const lOk = !v.loaders?.length || v.loaders.some((l: string) => loaderAliases.includes(l));
                            const mcOk = !cleanVer || v.game_versions?.includes(cleanVer);
                            return lOk && mcOk && v.files?.length > 0;
                          });
                          const primary = match?.files?.find((f: any) => f.primary) || match?.files?.[0];
                          if (primary && primary.filename !== addon.name) {
                            found.push({
                              addonFile: addon.fileName,
                              projectTitle: hit.title,
                              newFileName: primary.filename,
                              versionNumber: match.version_number || 'Latest',
                              downloadUrl: primary.url
                            });
                          }
                        } catch {}
                      }
                      setModUpdates(found);
                      setInstallStatusMsg(
                        found.length > 0
                          ? `Found ${found.length} compatible mod/plugin update(s).`
                          : 'All detected mods/plugins are up to date for this Minecraft version.'
                      );
                    } finally {
                      setCheckingUpdates(false);
                    }
                  }}
                >
                  <RefreshCw size={11} className={checkingUpdates ? 'animate-spin' : ''} />
                  <span>{checkingUpdates ? 'Checking...' : 'Check Mod Updates'}</span>
                </button>
                {modUpdates.length > 0 && (
                  <button
                    type="button"
                    className="cli-btn"
                    style={{ padding: '3px 10px', fontSize: '11px' }}
                    disabled={Boolean(updatingModFile)}
                    onClick={async () => {
                      if (!server) return;
                      for (const upd of modUpdates) {
                        setUpdatingModFile(upd.addonFile);
                        setInstallStatusMsg(`Downloading update: ${upd.projectTitle} (${upd.newFileName})...`);
                        try {
                          await window.mcServerAPI.deleteAddon(server.id, upd.addonFile);
                          await window.mcServerAPI.installAddonFromUrl(server.id, upd.downloadUrl, upd.newFileName);
                        } catch {}
                      }
                      setUpdatingModFile(null);
                      setModUpdates([]);
                      await loadInstalledAddons();
                      setInstallStatusMsg('Updated all compatible mods/plugins.');
                    }}
                  >
                    <Download size={11} /> Update All ({modUpdates.length})
                  </button>
                )}
                <span className="text-muted">LOCATION: /{isPluginEngine ? 'plugins' : 'mods'}</span>
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="cli-table">
                <thead>
                  <tr>
                    <th>STATUS / ACTIVE</th>
                    <th>NAME / FILENAME</th>
                    <th>SIZE</th>
                    <th>TYPE</th>
                    <th style={{ textAlign: 'right' }}>ACTIONS</th>
                  </tr>
                </thead>
                <tbody>
                  {installedAddons.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: '30px', color: 'var(--muted-text)' }}>
                        NO ADDONS INSTALLED YET. SWITCH TO [BROWSE REPO &amp; SEARCH] OR DRAG .JAR FILES ABOVE.
                      </td>
                    </tr>
                  ) : (
                    installedAddons.map((item, idx) => (
                      <tr key={idx}>
                        <td>
                          <button
                            onClick={() => handleToggleAddon(item)}
                            className={`cli-btn ${item.enabled ? '' : 'cli-btn-muted'}`}
                            style={{ padding: '2px 8px', fontSize: '10px', fontWeight: 800 }}
                            title="Toggle active status"
                          >
                            <Power size={11} /> {item.enabled ? 'Active' : 'Disabled'}
                          </button>
                        </td>
                        <td style={{ fontWeight: 700 }}>
                          <span style={{ color: item.enabled ? 'var(--primary)' : 'var(--muted-text)' }}>
                            {item.fileName}
                          </span>
                        </td>
                        <td className="text-muted">{item.sizeKb} KB</td>
                        <td>
                          <span style={{ fontSize: '10px', color: 'var(--cyan)' }}>[{item.type.toUpperCase()}]</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            className="cli-btn cli-btn-danger"
                            style={{ padding: '2px 8px', fontSize: '11px' }}
                            onClick={() => handleDeleteAddon(item)}
                            title="Delete addon file permanently"
                          >
                            <Trash2 size={11} /> Delete
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODRINTH DEPENDENCY RESOLVER MODAL                                        */}
      {/* ========================================================================= */}
      {dependencyModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          background: 'rgba(0, 0, 0, 0.88)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000
        }}>
          <div className="cli-pane" style={{ width: '540px', maxWidth: '90vw', padding: '0', border: '1px solid var(--secondary-border)' }}>
            <div className="cli-pane-header" style={{ background: 'var(--secondary-soft)', borderBottom: '1px solid var(--secondary-border)' }}>
              <span className="text-amber" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <AlertTriangle size={15} /> Dependency Resolver Alert
              </span>
              <span className="text-muted">MODRINTH API</span>
            </div>

            <div style={{ padding: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--primary)', marginBottom: '8px' }}>
                "{dependencyModal.targetMod.title}" requires the following core dependencies:
              </div>

              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px', marginBottom: '14px' }}>
                {dependencyModal.requiredDeps.map((dep, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', marginBottom: '4px' }}>
                    <CheckCircle size={13} color="var(--primary)" />
                    <span style={{ fontWeight: 700 }}>{dep.title}</span>
                    <span className="text-muted" style={{ fontSize: '11px' }}>({dep.fileName})</span>
                  </div>
                ))}
              </div>

              <div className="text-amber" style={{ fontSize: '11px', marginBottom: '16px' }}>
                * Would you like ObsiForge to automatically download and verify all dependencies?
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button className="cli-btn cli-btn-muted" onClick={() => setDependencyModal(null)}>
                  Cancel
                </button>
                <button className="cli-btn cli-btn-secondary" style={{ fontWeight: 800 }} onClick={handleConfirmDependencyInstall}>
                  Auto-Install Dependencies
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* DRAG & DROP JAR DEPENDENCY PROMPT MODAL                                   */}
      {/* ========================================================================= */}
      {dragDepPrompt && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          background: 'rgba(0, 0, 0, 0.88)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000
        }}>
          <div className="cli-pane" style={{ width: '540px', maxWidth: '90vw', padding: '0', border: '1px solid var(--secondary-border)' }}>
            <div className="cli-pane-header" style={{ background: 'var(--secondary-soft)', borderBottom: '1px solid var(--secondary-border)' }}>
              <span className="text-amber" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <AlertTriangle size={15} /> Missing Dependency Detected from JAR
              </span>
              <span className="text-muted">JAR METADATA ANALYZER</span>
            </div>

            <div style={{ padding: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--primary)', marginBottom: '8px' }}>
                The uploaded file "{dragDepPrompt.fileName}" declares dependencies that are not yet installed:
              </div>

              <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px', marginBottom: '14px' }}>
                {dragDepPrompt.requiredDeps.map((dep, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', marginBottom: '4px' }}>
                    <span className="text-amber">&gt;</span>
                    <strong className="text-cyan">{dep}</strong>
                  </div>
                ))}
              </div>

              <div className="text-amber" style={{ fontSize: '11px', marginBottom: '16px' }}>
                Would you like ObsiForge to automatically query Modrinth and install the missing dependencies for you?
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button className="cli-btn cli-btn-muted" onClick={() => setDragDepPrompt(null)}>
                  Dismiss
                </button>
                <button className="cli-btn cli-btn-secondary" style={{ fontWeight: 800 }} onClick={handleAutoInstallMissingDragDeps}>
                  Auto-Fetch from Modrinth
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
