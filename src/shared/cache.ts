// Exact paths relative to the active user's Local AppData. Never clear a
// package manager's installation, a browser profile, or offline site data.
const LOCAL_CACHES = new Set([
  'npm-cache',
  'pnpm-cache',
  'pip/cache',
  'yarn/cache',
  'nuget/v3-cache',
  'nuget/http-cache',
  'd3dscache',
  'nvidia/dxcache',
  'nvidia/glcache',
  'amd/dxcache',
]);

const CHROMIUM = /^(?:google\/chrome|microsoft\/edge|bravesoftware\/brave-browser|chromium)\/user data\//;
const PROFILE_CACHE = /^(?:default|profile \d+)\/(?:cache|code cache|gpucache|dawncache|dawngraphitecache|dawnwebgpucache)$/;
const FIREFOX_CACHE = /^mozilla\/firefox\/profiles\/[a-z0-9]{8}\.[\w.-]+\/cache2$/;
const APP_CACHE = /^(?:discord|code|code - insiders|slack)\/(?:cache|code cache|gpucache)$/;

function normalize(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function under(path: string, root?: string): string {
  if (!root) return '';
  const base = normalize(root);
  return /^[a-z]:\/./.test(base) && path.startsWith(base + '/') ? path.slice(base.length + 1) : '';
}

/** Shared by scan recommendations and the main process's contents-only action. */
export function cleanupKind(path: string, env: NodeJS.ProcessEnv = typeof process === 'undefined' ? {} : process.env): 'caches' | 'temp' | null {
  const p = normalize(path);
  const local = under(p, env.LOCALAPPDATA);
  if (local === 'temp' || under(p, env.SystemRoot ?? env.SYSTEMROOT) === 'temp') return 'temp';
  if (LOCAL_CACHES.has(local) || FIREFOX_CACHE.test(local) || APP_CACHE.test(local)) return 'caches';
  const browser = CHROMIUM.exec(local);
  if (browser) {
    const tail = local.slice(browser[0].length);
    if (PROFILE_CACHE.test(tail) || /^(shadercache|grshadercache|graphitedawncache)$/.test(tail)) return 'caches';
  }
  const roaming = under(p, env.APPDATA);
  if (roaming === 'npm-cache' || APP_CACHE.test(roaming)) return 'caches';
  return null;
}
