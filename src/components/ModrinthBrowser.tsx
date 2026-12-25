import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Check, Download, Package, Search, Star } from 'lucide-react';
import { neonAuth } from '../services/neonAuth';

export interface ModpackSelection {
  projectId: string;
  slug: string;
  title: string;
  iconUrl: string;
}

interface ModrinthBrowserProps {
  engine: string;
  mcVersion: string;
  selectedSlugs: string[];
  onToggleSlug: (slug: string) => void;
  selectedModpack: ModpackSelection | null;
  onSelectModpack: (pack: ModpackSelection | null) => void;
  quickSearch?: { query: string; type?: BrowserType; nonce: number } | null;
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
  server_side?: string;
}

type BrowserSource = 'modrinth' | 'curseforge';
type BrowserType = 'mod' | 'plugin' | 'modpack';
type SortFilter = 'downloads' | 'relevance' | 'updated' | 'follows';

function extractCleanMcVersion(raw?: string): string {
  if (!raw) return '';
  const match = raw.match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : raw.trim();
}

function formatNumber(num: number): string {
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function getDefaultType(engine: string): BrowserType {
  return ['paper', 'purpur', 'spigot'].includes(engine) ? 'plugin' : 'mod';
}

function getLoaderFacets(engine: string): string[] {
  if (['paper', 'purpur', 'spigot'].includes(engine)) {
    return ['categories:paper', 'categories:spigot', 'categories:purpur', 'categories:bukkit'];
  }
  if (engine === 'fabric') return ['categories:fabric', 'categories:quilt'];
  if (engine === 'forge') return ['categories:forge'];
  if (engine === 'neoforge') return ['categories:neoforge'];
  return [];
}

function isProjectCompatible(project: ModrinthHit, engine: string, cleanVersion: string): boolean {
  if (project.server_side === 'unsupported') {
    return false;
  }
  const loaderOk =
    project.project_type === 'modpack'
      ? ['fabric', 'forge', 'neoforge'].includes(engine)
      : engine === 'fabric'
        ? project.categories.includes('fabric') || project.categories.includes('quilt')
        : engine === 'forge'
          ? project.categories.includes('forge')
          : engine === 'neoforge'
            ? project.categories.includes('neoforge')
            : ['paper', 'purpur', 'spigot'].includes(engine)
              ? project.categories.some(c => ['paper', 'spigot', 'purpur', 'bukkit'].includes(c))
              : false;
  const versionOk = !cleanVersion || project.versions.includes(cleanVersion);
  return loaderOk && versionOk;
}

export const ModrinthBrowser: React.FC<ModrinthBrowserProps> = ({
  engine,
  mcVersion,
  selectedSlugs,
  onToggleSlug,
  selectedModpack,
  onSelectModpack,
  quickSearch
}) => {
  const engineSupported = ['fabric', 'forge', 'neoforge', 'paper', 'purpur', 'spigot'].includes(engine);
  const allowedTypes: BrowserType[] = ['paper', 'purpur', 'spigot'].includes(engine)
    ? ['plugin']
    : ['mod', 'modpack'];
  const [source, setSource] = useState<BrowserSource>('modrinth');
  const [cfApiKey, setCfApiKey] = useState('');
  const [cfKeyDraft, setCfKeyDraft] = useState('');
  const [browserType, setBrowserType] = useState<BrowserType>(getDefaultType(engine));
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortFilter>('downloads');
  const [results, setResults] = useState<ModrinthHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [depStatusMsg, setDepStatusMsg] = useState('');
  const [resolvingSlug, setResolvingSlug] = useState<string | null>(null);

  const cleanVersion = extractCleanMcVersion(mcVersion);

  useEffect(() => {
    let cancelled = false;
    neonAuth.loadOciConfig().then((cfg) => {
      if (!cancelled && cfg?.curseForgeApiKey) {
        setCfApiKey(cfg.curseForgeApiKey);
        setCfKeyDraft(cfg.curseForgeApiKey);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Keep the content type valid for the selected engine (e.g. Paper only has plugins).
  useEffect(() => {
    if (!allowedTypes.includes(browserType)) {
      setBrowserType(getDefaultType(engine));
    }
  }, [engine, browserType]);

  useEffect(() => {
    if (!quickSearch) return;
    if (quickSearch.type && allowedTypes.includes(quickSearch.type)) {
      setBrowserType(quickSearch.type);
    }
    setSearchQuery(quickSearch.query);
    setDebouncedQuery(quickSearch.query.trim());
  }, [quickSearch?.nonce]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!engineSupported) return;
    let cancelled = false;
    const runSearch = async () => {
      setSearching(true);
      setError('');
      try {
        if (source === 'curseforge') {
          const key = cfApiKey.trim();
          if (!key) {
            if (!cancelled) {
              setResults([]);
              setSearching(false);
            }
            return;
          }
          const loaderMap: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
          const params: any = {
            gameId: 432,
            classId: browserType === 'modpack' ? 4471 : 6,
            searchFilter: debouncedQuery || undefined,
            sortField: sortBy === 'updated' ? 3 : 2,
            sortOrder: 'desc',
            pageSize: 24
          };
          if (cleanVersion) params.gameVersion = cleanVersion;
          if (loaderMap[engine]) params.modLoaderType = loaderMap[engine];
          const cfRes = await axios.get('https://api.curseforge.com/v1/mods/search', {
            params,
            headers: { 'x-api-key': key, Accept: 'application/json' }
          });
          if (cancelled) return;
          const hits: ModrinthHit[] = (cfRes.data?.data || []).map((m: any) => ({
            project_id: `cf:${m.id}`,
            slug: `cf:${m.id}`,
            title: m.name,
            description: m.summary || '',
            icon_url: m.logo?.thumbnailUrl || '',
            downloads: m.downloadCount || 0,
            follows: m.thumbsUpCount || 0,
            author: m.authors?.[0]?.name || 'Author',
            project_type: browserType,
            categories: (m.categories || []).map((c: any) => String(c.name || '').toLowerCase()),
            versions: cleanVersion ? [cleanVersion] : []
          }));
          setResults(hits);
          return;
        }

        const facets: string[][] = [
          [`project_type:${browserType}`],
          ['server_side:required', 'server_side:optional']
        ];
        const loaderFacets = getLoaderFacets(engine);
        if (loaderFacets.length > 0) facets.push(loaderFacets);
        if (cleanVersion) {
          facets.push([`versions:${cleanVersion}`]);
        }
        const res = await axios.get('https://api.modrinth.com/v2/search', {
          params: {
            query: debouncedQuery,
            index: sortBy,
            limit: 30,
            facets: JSON.stringify(facets)
          }
        });
        if (cancelled) return;
        const hits: ModrinthHit[] = (res.data?.hits || [])
          .map((h: any) => ({
            project_id: h.project_id,
            slug: h.slug,
            title: h.title,
            description: h.description || '',
            icon_url: h.icon_url || '',
            downloads: h.downloads || 0,
            follows: h.follows || 0,
            author: h.author || 'Author',
            project_type: h.project_type || browserType,
            categories: h.categories || [],
            versions: h.versions || [],
            server_side: h.server_side
          }))
          .filter((h: ModrinthHit) => isProjectCompatible(h, engine, cleanVersion));
        setResults(hits);
      } catch (err: any) {
        if (cancelled) return;
        // Fall back to an unfaceted query if Modrinth rejects the facet filters, still enforcing compatibility.
        try {
          const fallback = await axios.get('https://api.modrinth.com/v2/search', {
            params: { query: debouncedQuery, index: sortBy, limit: 30 }
          });
          if (!cancelled) {
            setResults(
              (fallback.data?.hits || [])
                .filter((h: any) => h.project_type === browserType && h.server_side !== 'unsupported')
                .map((h: any) => ({
                  project_id: h.project_id,
                  slug: h.slug,
                  title: h.title,
                  description: h.description || '',
                  icon_url: h.icon_url || '',
                  downloads: h.downloads || 0,
                  follows: h.follows || 0,
                  author: h.author || 'Author',
                  project_type: h.project_type,
                  categories: h.categories || [],
                  versions: h.versions || [],
                  server_side: h.server_side
                }))
                .filter((h: ModrinthHit) => isProjectCompatible(h, engine, cleanVersion))
            );
          }
        } catch {
          if (!cancelled) {
            setResults([]);
            setError('Could not reach the Modrinth API. Check your connection and try again.');
          }
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    };
    runSearch();
    return () => {
      cancelled = true;
    };
  }, [engine, engineSupported, source, cfApiKey, browserType, debouncedQuery, sortBy, cleanVersion]);

  const handleSelectWithDependencies = async (project: ModrinthHit) => {
    const selectionKey = project.project_id.startsWith('cf:') ? project.project_id : project.slug;
    const alreadySelected = selectedSlugs.includes(selectionKey);
    onToggleSlug(selectionKey);
    if (alreadySelected) return;

    if (project.project_id.startsWith('cf:')) {
      const modId = Number(project.project_id.slice(3));
      if (!cfApiKey.trim() || !Number.isFinite(modId)) return;
      setResolvingSlug(selectionKey);
      try {
        const loaderMap: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
        const filesRes = await axios.get(`https://api.curseforge.com/v1/mods/${modId}/files`, {
          params: {
            pageSize: 10,
            ...(cleanVersion ? { gameVersion: cleanVersion } : {}),
            ...(loaderMap[engine] ? { modLoaderType: loaderMap[engine] } : {})
          },
          headers: { 'x-api-key': cfApiKey.trim(), Accept: 'application/json' },
          timeout: 10000
        });
        const file = (filesRes.data?.data || []).find((f: any) => f.isAvailable !== false && f.downloadUrl);
        const reqDeps = (file?.dependencies || []).filter((d: any) => d.relationType === 3 && d.modId);
        if (reqDeps.length > 0) {
          for (const dep of reqDeps) {
            const depKey = `cf:${dep.modId}`;
            if (!selectedSlugs.includes(depKey)) {
              onToggleSlug(depKey);
            }
          }
          setDepStatusMsg(`Auto-selected ${reqDeps.length} required CurseForge dependency(ies) for ${project.title}.`);
        }
      } catch {
      } finally {
        setResolvingSlug(null);
      }
      return;
    }

    setResolvingSlug(project.slug);
    try {
      const verRes = await axios.get(`https://api.modrinth.com/v2/project/${project.project_id}/version`, { timeout: 10000 });
      const versions = Array.isArray(verRes.data) ? verRes.data : [];
      const loaderAliases = ['paper', 'purpur', 'spigot'].includes(engine)
        ? ['paper', 'purpur', 'spigot', 'bukkit']
        : [engine];
      const match = versions.find((v: any) => {
        const loaderOk = !v.loaders?.length || v.loaders.some((l: string) => loaderAliases.includes(l));
        const mcOk = !cleanVersion || v.game_versions?.includes(cleanVersion);
        return loaderOk && mcOk;
      }) || versions[0];

      const requiredDeps = (match?.dependencies || []).filter((d: any) => d.dependency_type === 'required' && d.project_id);
      if (requiredDeps.length > 0) {
        const addedNames: string[] = [];
        for (const dep of requiredDeps) {
          try {
            const pRes = await axios.get(`https://api.modrinth.com/v2/project/${dep.project_id}`, { timeout: 8000 });
            const depSlug = pRes.data?.slug;
            const depTitle = pRes.data?.title || depSlug;
            if (depSlug && !selectedSlugs.includes(depSlug) && depSlug !== project.slug) {
              onToggleSlug(depSlug);
              addedNames.push(depTitle);
            }
          } catch {}
        }
        if (addedNames.length > 0) {
          setDepStatusMsg(`Auto-selected required dependency for ${project.title}: ${addedNames.join(', ')}`);
        }
      }
    } catch {
      // Ignore dependency lookup errors during quick selection; server creation also resolves dependencies.
    } finally {
      setResolvingSlug(null);
    }
  };

  if (!engineSupported) {
    return (
      <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px', fontSize: '11px' }} className="text-muted">
        {engine === 'bedrock'
          ? 'Bedrock Dedicated Servers do not support Java mods or plugins.'
          : 'Vanilla servers do not support Java mods or plugins. Choose Fabric, Forge, NeoForge, Paper, or Purpur to browse mods.'}
      </div>
    );
  }

  const typeLabels: Record<BrowserType, string> = {
    mod: 'Mods',
    plugin: 'Plugins',
    modpack: 'Modpacks'
  };

  return (
    <div style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
            {source === 'curseforge' ? 'CurseForge' : 'Modrinth'} {typeLabels[browserType]}
          </label>
          <div style={{ display: 'flex', gap: '4px' }}>
            <button
              type="button"
              className={`pill-chip ${source === 'modrinth' ? 'active' : ''}`}
              style={{ padding: '2px 8px', fontSize: '10.5px' }}
              onClick={() => setSource('modrinth')}
            >
              Modrinth
            </button>
            <button
              type="button"
              className={`pill-chip ${source === 'curseforge' ? 'active' : ''}`}
              style={{ padding: '2px 8px', fontSize: '10.5px' }}
              onClick={() => setSource('curseforge')}
            >
              CurseForge
            </button>
          </div>
        </div>
        <span className="text-muted" style={{ fontSize: '10.5px' }}>
          {engine.toUpperCase()} · MC {cleanVersion || 'any'}
        </span>
      </div>

      {source === 'curseforge' && !cfApiKey.trim() && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '8px' }}>
          <input
            type="password"
            className="cli-input"
            style={{ flex: 1, minWidth: '180px' }}
            placeholder="Paste CurseForge API Key to search CurseForge..."
            value={cfKeyDraft}
            onChange={(e) => setCfKeyDraft(e.target.value.trim())}
          />
          <button
            type="button"
            className="cli-btn"
            style={{ padding: '5px 10px', fontSize: '11px' }}
            onClick={async () => {
              if (!cfKeyDraft) return;
              const current = await neonAuth.loadOciConfig().catch(() => null);
              await neonAuth.saveOciConfig({
                ...(current || {
                  provider: 'oci', tenancyOcid: '', userOcid: '', compartmentOcid: '', fingerprint: '',
                  region: 'us-ashburn-1', privateKeyPem: '', instanceIp: '', instancePort: 25565
                }),
                curseForgeApiKey: cfKeyDraft
              });
              setCfApiKey(cfKeyDraft);
            }}
          >
            Save Key
          </button>
        </div>
      )}

      {/* Search & sort row */}
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <Search size={12} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', color: 'var(--muted-text)' }} />
          <input
            type="text"
            className="cli-input"
            style={{ width: '100%', paddingLeft: '26px' }}
            placeholder={`Search ${typeLabels[browserType].toLowerCase()} on ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <select
          className="cli-select"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortFilter)}
          aria-label="Sort Modrinth results"
        >
          <option value="downloads">Most Downloads</option>
          <option value="relevance">Relevance</option>
          <option value="updated">Recently Updated</option>
          <option value="follows">Most Followed</option>
        </select>
      </div>

      {/* Content type chips */}
      {allowedTypes.length > 1 && (
        <div style={{ display: 'flex', gap: '6px' }}>
          {allowedTypes.map(type => (
            <button
              key={type}
              type="button"
              className={`pill-chip ${browserType === type ? 'active' : ''}`}
              style={browserType === type ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' } : undefined}
              onClick={() => setBrowserType(type)}
            >
              {typeLabels[type]}
            </button>
          ))}
        </div>
      )}

      {/* Results */}
      {depStatusMsg && (
        <div style={{ fontSize: '11px', color: 'var(--primary)', background: 'var(--primary-soft)', border: '1px solid var(--primary-border)', borderRadius: 'var(--radius-sm)', padding: '6px 10px' }}>
          {depStatusMsg}
        </div>
      )}
      <div style={{ maxHeight: '230px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '6px', paddingRight: '2px' }}>
        {searching && (
          <div className="text-muted" style={{ fontSize: '11px', padding: '12px 4px', textAlign: 'center' }}>
            Searching Modrinth...
          </div>
        )}
        {!searching && error && (
          <div style={{ fontSize: '11px', color: 'var(--danger, #ff6b6b)', padding: '12px 4px', textAlign: 'center' }}>
            {error}
          </div>
        )}
        {!searching && !error && results.length === 0 && (
          <div className="text-muted" style={{ fontSize: '11px', padding: '12px 4px', textAlign: 'center' }}>
            No {typeLabels[browserType].toLowerCase()} found for {engine.toUpperCase()} on MC {cleanVersion || 'any'}. Try changing the search or filters.
          </div>
        )}
        {!searching && results.map(project => {
          const isModpack = project.project_type === 'modpack';
          const selectionKey = project.project_id.startsWith('cf:') ? project.project_id : project.slug;
          const selected = isModpack
            ? selectedModpack?.projectId === project.project_id
            : selectedSlugs.includes(selectionKey);
          const compatible = project.project_id.startsWith('cf:') || isProjectCompatible(project, engine, cleanVersion);
          return (
            <div
              key={project.project_id}
              style={{
                display: 'flex',
                gap: '8px',
                alignItems: 'flex-start',
                padding: '7px 8px',
                border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
                background: selected ? 'rgba(51, 255, 0, 0.06)' : 'var(--bg-panel, rgba(0,0,0,0.18))',
                borderRadius: 'var(--radius-sm)'
              }}
            >
              {project.icon_url ? (
                <img src={project.icon_url} alt={project.title} style={{ width: '34px', height: '34px', objectFit: 'contain', border: '1px solid var(--border)', flexShrink: 0 }} />
              ) : (
                <div style={{ width: '34px', height: '34px', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Package size={17} color="var(--accent-light)" />
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '260px' }}>
                    {project.title}
                  </span>
                  <span className="text-muted" style={{ fontSize: '9.5px' }}>by {project.author}</span>
                  <span className="text-cyan" style={{ fontSize: '9.5px' }}>{formatNumber(project.downloads)} DLs</span>
                  <span className="text-amber" style={{ fontSize: '9.5px' }}><Star size={9} style={{ verticalAlign: 'middle' }} /> {formatNumber(project.follows)}</span>
                  {compatible ? (
                    <span className="status-badge status-online" style={{ fontSize: '8.5px', padding: '0 4px' }}>✓ COMPATIBLE</span>
                  ) : (
                    <span className="status-badge status-starting" style={{ fontSize: '8.5px', padding: '0 4px' }}>CHECK VERSION</span>
                  )}
                </div>
                <div className="text-muted" style={{ fontSize: '10.5px', lineHeight: 1.35, marginTop: '2px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {project.description}
                </div>
              </div>
              <button
                type="button"
                className={selected ? 'cli-btn cli-btn-muted' : 'cli-btn'}
                style={{ fontSize: '10.5px', padding: '4px 8px', flexShrink: 0, whiteSpace: 'nowrap' }}
                disabled={resolvingSlug === selectionKey}
                onClick={() => {
                  if (isModpack) {
                    onSelectModpack(selected ? null : {
                      projectId: project.project_id,
                      slug: project.slug,
                      title: project.title,
                      iconUrl: project.icon_url
                    });
                  } else {
                    handleSelectWithDependencies(project);
                  }
                }}
              >
                {selected ? <Check size={11} /> : <Download size={11} />}
                {resolvingSlug === selectionKey ? 'Checking...' : selected ? 'Selected' : isModpack ? 'Select pack' : 'Add'}
              </button>
            </div>
          );
        })}
      </div>

      {/* Selection summary */}
      {(selectedSlugs.length > 0 || selectedModpack) && (
        <div style={{ borderTop: '1px dashed var(--border)', paddingTop: '7px', display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
          <span className="text-muted" style={{ fontSize: '10.5px', fontWeight: 700 }}>SELECTED:</span>
          {selectedModpack ? (
            <button
              type="button"
              className="pill-chip active"
              style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' }}
              onClick={() => onSelectModpack(null)}
              title="Click to remove"
            >
              {selectedModpack.title} (modpack) ×
            </button>
          ) : (
            selectedSlugs.map(slug => (
              <button
                key={slug}
                type="button"
                className="pill-chip active"
                style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: '#fff' }}
                onClick={() => onToggleSlug(slug)}
                title="Click to remove"
              >
                {slug} ×
              </button>
            ))
          )}
          {selectedModpack && (
            <span className="text-muted" style={{ fontSize: '10px', width: '100%' }}>
              A modpack is installed with its own mod list; individually selected mods are ignored.
            </span>
          )}
        </div>
      )}
    </div>
  );
};
