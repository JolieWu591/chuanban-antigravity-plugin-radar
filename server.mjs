import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  KNOWN_COMMUNITY_REPOS,
  compareSemver,
  detectPlugin2WindowsSupport,
  discoverNativeInstalledPlugins,
  extractPlugin2SectionFromChuanban,
  findNewCommunityPlugins,
  parseCommunityPluginsFromReadme,
} from './core.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_USER_DIR = join(homedir(), '.gemini', 'antigravity', 'theme-patch', 'user');
export const DEFAULT_PORT = 47891;

export function getDefaultManagedPlugins(repoDirs = {}) {
  const scratch = join(homedir(), '.gemini', 'antigravity', 'scratch');
  const overrides = repoDirs && typeof repoDirs === 'object' ? repoDirs : {};
  return {
    ghang: {
      id: 'ghang',
      repo: 'ghang/ghang-antigravity-local-ui',
      name: '本地增强 (ghang)',
      nameEn: 'Local UI Suite (ghang)',
      dir: overrides.ghang ? resolve(String(overrides.ghang)) : join(scratch, 'ghang-antigravity-local-ui'),
      markerStart: '/* __AG_PLUGIN_QUOTA_BAR_START__ */',
      legacyMarkerStart: '/* __AG_PLUGIN_QUOTA_BAR_START__ */',
      moduleMarkers: {
        'quota-bar-pro': '/* __AG_PLUGIN_QUOTA_BAR_PRO_START__ */',
        'remote-metrics': '/* __AG_PLUGIN_REMOTE_METRICS_START__ */',
      },
      url: 'https://github.com/ghang/ghang-antigravity-local-ui',
    },
    wysxxx: {
      id: 'wysxxx',
      repo: 'wysxxx/antigravity-sidebar-enhance',
      name: '侧边栏增强 (wysxxx)',
      nameEn: 'Sidebar Enhance (wysxxx)',
      dir: overrides.wysxxx ? resolve(String(overrides.wysxxx)) : join(scratch, 'antigravity-sidebar-enhance'),
      markerStart: '/* __AG_PLUGIN_SIDEBAR_ENHANCE_START__ */',
      url: 'https://github.com/wysxxx/antigravity-sidebar-enhance',
    },
  };
}

function writeAtomic(targetPath, content) {
  const dir = dirname(targetPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  writeFileSync(tmpPath, content, 'utf8');
  try {
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {}
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
      writeFileSync(targetPath, content, 'utf8');
      return;
    }
    throw err;
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

async function runCmd(cmd, args, timeoutMs = 15000) {
  const { stdout, stderr } = await execFileAsync(cmd, args, {
    timeout: timeoutMs,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
  });
  return { stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
}

async function fetchText(url, timeoutMs = 15000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { 'User-Agent': 'chuanban-antigravity-plugin-radar/1.0', 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export function detectMountedModules(userDir, plugin) {
  try {
    const jsPath = join(userDir, 'custom.js');
    if (!existsSync(jsPath)) {
      return { mounted: false, mountedModules: [], legacyMounted: false };
    }
    const jsText = readFileSync(jsPath, 'utf8');
    if (plugin?.moduleMarkers && typeof plugin.moduleMarkers === 'object') {
      const mountedModules = Object.entries(plugin.moduleMarkers)
        .filter(([, marker]) => marker && jsText.includes(marker))
        .map(([modId]) => modId);
      const legacyMounted = Boolean(plugin.legacyMarkerStart && jsText.includes(plugin.legacyMarkerStart));
      return {
        mounted: mountedModules.length > 0 || legacyMounted,
        mountedModules,
        legacyMounted,
      };
    }
    return {
      mounted: Boolean(plugin?.markerStart && jsText.includes(plugin.markerStart)),
      mountedModules: [],
      legacyMounted: false,
    };
  } catch {
    return { mounted: false, mountedModules: [], legacyMounted: false };
  }
}

export function buildManagedInstallArgs(plugin, userDir) {
  const args = [join(plugin.dir, 'install.mjs'), 'install'];
  if (plugin?.moduleMarkers && typeof plugin.moduleMarkers === 'object') {
    const { mountedModules, legacyMounted } = detectMountedModules(userDir, plugin);
    const modulesToKeep = mountedModules.length
      ? mountedModules
      : legacyMounted
        ? Object.keys(plugin.moduleMarkers)
        : [];
    if (modulesToKeep.length > 0) {
      args.push('--modules', modulesToKeep.join(','));
    }
  }
  args.push('--target-dir', userDir, '--json');
  return args;
}

function formatManagedPluginNames(plugin, mountedModules, legacyMounted) {
  if (plugin.id === 'ghang') {
    const hasPro = mountedModules.includes('quota-bar-pro');
    const hasRemote = mountedModules.includes('remote-metrics');
    if (hasPro && hasRemote) {
      return {
        name: '配额强化版 + 远程指标 (ghang)',
        nameEn: 'Quota Pro + Remote Metrics (ghang)',
      };
    }
    if (hasPro) {
      return {
        name: '配额强化版 (ghang · quota-bar-pro)',
        nameEn: 'Quota Pro (ghang · quota-bar-pro)',
      };
    }
    if (mountedModules.length > 0) {
      const joined = mountedModules.join(' + ');
      return {
        name: `本地增强 (ghang · ${joined})`,
        nameEn: `Local UI (ghang · ${joined})`,
      };
    }
    if (legacyMounted) {
      return {
        name: '模型配额进度条 (ghang · 旧版)',
        nameEn: 'Quota Bar (ghang · legacy)',
      };
    }
  }
  return { name: plugin.name, nameEn: plugin.nameEn };
}

async function inspectManagedPlugin(plugin, userDir) {
  const { mounted, mountedModules, legacyMounted } = detectMountedModules(userDir, plugin);
  if (!mounted) {
    return null;
  }
  const { name, nameEn } = formatManagedPluginNames(plugin, mountedModules, legacyMounted);
  const exists = existsSync(join(plugin.dir, '.git'));
  if (!exists) {
    return {
      id: plugin.id,
      repo: plugin.repo,
      name,
      nameEn,
      url: plugin.url,
      installType: 'marker',
      canHubUpdate: false,
      mounted: true,
      mountedModules,
      repoExists: false,
      localSha: '',
      localShort: 'mounted',
      localSubject: '',
      remoteSha: '',
      remoteShort: 'mounted',
      hasUpdate: false,
      behindCount: 0,
      pendingCommits: [],
      error: null,
      note: '已挂载（未检测到默认本地克隆目录，可复制指令由 Agent 更新）',
      noteEn: 'Mounted (no local git clone at default path; update via Agent)',
    };
  }

  try {
    const [{ stdout: localSha }, { stdout: localSubject }, { stdout: lsOut }] = await Promise.all([
      runCmd('git', ['-C', plugin.dir, 'rev-parse', 'HEAD']),
      runCmd('git', ['-C', plugin.dir, 'log', '-1', '--format=%s']),
      runCmd('git', ['-C', plugin.dir, 'ls-remote', 'origin', 'HEAD']),
    ]);
    const remoteSha = (lsOut.split(/\s+/)[0] || '').trim();
    const localShort = localSha.slice(0, 7);
    const remoteShort = remoteSha.slice(0, 7);
    let hasUpdate = Boolean(remoteSha && localSha && remoteSha !== localSha);
    let behindCount = 0;
    let pendingCommits = [];

    if (hasUpdate) {
      await runCmd('git', ['-C', plugin.dir, 'fetch', '--quiet', 'origin']);
      const { stdout: logOut } = await runCmd('git', [
        '-C',
        plugin.dir,
        'log',
        'HEAD..FETCH_HEAD',
        '--oneline',
        '-n',
        '5',
      ]);
      const { stdout: countOut } = await runCmd('git', [
        '-C',
        plugin.dir,
        'rev-list',
        '--count',
        'HEAD..FETCH_HEAD',
      ]);
      behindCount = Number(countOut) || 0;
      if (behindCount === 0) {
        hasUpdate = false;
      } else {
        pendingCommits = logOut ? logOut.split(/\r?\n/).filter(Boolean) : [];
      }
    }

    return {
      id: plugin.id,
      repo: plugin.repo,
      name,
      nameEn,
      url: plugin.url,
      installType: 'marker',
      canHubUpdate: true,
      mounted,
      mountedModules,
      repoExists: true,
      localSha,
      localShort,
      localSubject,
      remoteSha,
      remoteShort,
      hasUpdate,
      behindCount,
      pendingCommits,
      error: null,
    };
  } catch (err) {
    return {
      id: plugin.id,
      repo: plugin.repo,
      name,
      nameEn,
      url: plugin.url,
      installType: 'marker',
      canHubUpdate: true,
      mounted,
      mountedModules,
      repoExists: true,
      localSha: '',
      localShort: '',
      localSubject: '',
      remoteSha: '',
      remoteShort: '',
      hasUpdate: false,
      behindCount: 0,
      pendingCommits: [],
      error: String(err?.message || err).slice(0, 140),
    };
  }
}

function normalizeReleaseNotes(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4);
  }
  return String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•]\s+/, '').trim())
    .filter((l) => l && !l.startsWith('#'))
    .slice(0, 4);
}

async function inspectNativePlugin(nativePlugin, readmeByRepo, fetchTextFn = fetchText) {
  const owner = nativePlugin.repo.split('/')[0] || nativePlugin.id;
  const readmeEntry = readmeByRepo?.get(nativePlugin.repo.toLowerCase());
  const isDiag = nativePlugin.id === 'chuanban-diag';
  const isAmark = nativePlugin.id === 'amark';
  const name = isDiag
    ? '额度与诊断 (shixiaogaoya)'
    : isAmark
      ? 'Amark 写作编辑器 (Anarcadia)'
      : readmeEntry?.title
        ? `${readmeEntry.title} (${owner})`
        : `${nativePlugin.name} (${owner})`;
  const nameEn = isDiag
    ? 'Quota & Diagnostics (shixiaogaoya)'
    : isAmark
      ? 'Amark Markdown Editor (Anarcadia)'
      : `${nativePlugin.name} (${owner})`;

  const localVersion = String(nativePlugin.version || '').replace(/^v/i, '').trim();
  const localShort = localVersion ? `v${localVersion}` : 'native';
  let remoteVersion = '';
  let releaseUrl = `${nativePlugin.url}/releases`;
  let pendingCommits = [];
  let error = null;

  try {
    const rawLatest = await fetchTextFn(
      `https://github.com/${nativePlugin.repo}/releases/latest/download/latest.json`,
      8000
    );
    const parsed = JSON.parse(rawLatest);
    remoteVersion = String(parsed?.version || parsed?.tag || '').replace(/^v/i, '').trim();
    const relUrl = parsed?.releaseUrl || parsed?.fullReleaseUrl;
    if (relUrl) releaseUrl = String(relUrl);
    pendingCommits = normalizeReleaseNotes(parsed?.changelog);
  } catch (errLatest) {
    try {
      const rawApi = await fetchTextFn(`https://api.github.com/repos/${nativePlugin.repo}/releases/latest`, 8000);
      const rel = JSON.parse(rawApi);
      remoteVersion = String(rel?.tag_name || rel?.name || '').replace(/^v/i, '').trim();
      if (rel?.html_url) releaseUrl = String(rel.html_url);
      pendingCommits = normalizeReleaseNotes(rel?.body);
    } catch (errApi) {
      const msg1 = String(errLatest?.message || errLatest || '');
      const msg2 = String(errApi?.message || errApi || '');
      if (!/HTTP 404/i.test(msg2) && !/HTTP 404/i.test(msg1)) {
        error = msg2.slice(0, 140) || msg1.slice(0, 140) || 'Release check failed';
      }
    }
  }

  const hasUpdate = Boolean(remoteVersion && localVersion && compareSemver(remoteVersion, localVersion) > 0);
  const remoteShort = remoteVersion ? `v${remoteVersion}` : localShort;

  return {
    id: nativePlugin.id,
    repo: nativePlugin.repo,
    name,
    nameEn,
    url: nativePlugin.url,
    releaseUrl,
    installType: 'native',
    canHubUpdate: false,
    enabled: nativePlugin.enabled !== false,
    mounted: true,
    repoExists: false,
    localSha: localVersion,
    localShort,
    localSubject: '',
    remoteSha: remoteVersion || localVersion,
    remoteShort,
    hasUpdate,
    behindCount: hasUpdate ? 1 : 0,
    pendingCommits: hasUpdate ? pendingCommits : [],
    error,
  };
}

export function isLoopbackOrigin(origin) {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(origin).trim());
}

export function createHubServer(options = {}) {
  const userDir = options.userDir || process.env.PLUGIN_HUB_USER_DIR || DEFAULT_USER_DIR;
  const configFile =
    options.configFile || process.env.PLUGIN_HUB_CONFIG_FILE || join(userDir, 'ecosystem-hub-config.json');
  const stateFile =
    options.stateFile || process.env.PLUGIN_HUB_STATE_FILE || join(userDir, 'ecosystem-hub-state.json');

  const cfg = readJsonSafe(configFile, {});
  const port =
    options.port !== undefined
      ? Number(options.port)
      : process.env.PLUGIN_HUB_PORT !== undefined
        ? Number(process.env.PLUGIN_HUB_PORT)
        : Number(cfg.port) || DEFAULT_PORT;
  const token = String(options.token || process.env.PLUGIN_HUB_TOKEN || cfg.token || '');
  const managedPlugins = options.managedPlugins || getDefaultManagedPlugins(cfg.repoDirs);
  const pluginsDir =
    options.pluginsDir !== undefined ? options.pluginsDir : join(homedir(), '.gemini', 'config', 'plugins');
  const antigravityConfigPath =
    options.antigravityConfigPath !== undefined
      ? options.antigravityConfigPath
      : join(homedir(), '.gemini', 'config', 'config.json');
  const fetchTextFn = options.fetchText || fetchText;

  function loadState() {
    const def = {
      checkedAt: null,
      installedPlugins: [],
      plugin2Windows: {
        status: 'unsupported',
        signals: { sidecarNativeWin: false, upstreamReadmeWin: false, chuanbanReadmeWin: false },
        sidecarCommand: '/bin/sh',
        reason: '尚未检查',
      },
      newPlugins: {
        totalListed: KNOWN_COMMUNITY_REPOS.length,
        items: [],
      },
      dismissed: {
        newPlugins: [],
        plugin2WinReason: '',
      },
      lastError: null,
    };
    const loaded = readJsonSafe(stateFile, def);
    return {
      ...def,
      ...loaded,
      dismissed: {
        newPlugins: Array.isArray(loaded?.dismissed?.newPlugins) ? loaded.dismissed.newPlugins : [],
        plugin2WinReason: String(loaded?.dismissed?.plugin2WinReason || ''),
      },
    };
  }

  function saveState(nextState) {
    writeAtomic(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
    return nextState;
  }

  async function runAllChecks() {
    const prev = loadState();

    const pluginPromises = Object.values(managedPlugins).map((p) => inspectManagedPlugin(p, userDir));
    const cbReadmePromise = fetchTextFn(
      'https://raw.githubusercontent.com/Anarcadia/chuanban-antigravity-theme-patch/main/README.md'
    ).catch((e) => ({ __err: String(e?.message || e) }));
    const gSidecarPromise = fetchTextFn(
      'https://raw.githubusercontent.com/guiyulou/guiyulou-antigravity-sidebar/main/guiyulou-antigravity-sidebar/sidecars/doc-pane/sidecar.json'
    ).catch((e) => ({ __err: String(e?.message || e) }));
    const gReadmePromise = fetchTextFn(
      'https://raw.githubusercontent.com/guiyulou/guiyulou-antigravity-sidebar/main/README.md'
    ).catch((e) => ({ __err: String(e?.message || e) }));

    const [rawManagedResults, cbReadmeRes, gSidecarRes, gReadmeRes] = await Promise.all([
      Promise.all(pluginPromises),
      cbReadmePromise,
      gSidecarPromise,
      gReadmePromise,
    ]);
    const managedResults = rawManagedResults.filter(Boolean);

    const errors = [];
    const cbReadme = typeof cbReadmeRes === 'string' ? cbReadmeRes : '';
    if (typeof cbReadmeRes !== 'string') errors.push(`主仓 README: ${cbReadmeRes.__err}`);
    const gSidecar = typeof gSidecarRes === 'string' ? gSidecarRes : '';
    if (typeof gSidecarRes !== 'string') errors.push(`插件 2 sidecar.json: ${gSidecarRes.__err}`);
    const gReadme = typeof gReadmeRes === 'string' ? gReadmeRes : '';
    if (typeof gReadmeRes !== 'string') errors.push(`插件 2 README: ${gReadmeRes.__err}`);

    const parsed = cbReadme ? parseCommunityPluginsFromReadme(cbReadme) : [];
    const readmeByRepo = new Map(
      parsed.filter((p) => p && p.repo).map((p) => [String(p.repo).toLowerCase(), p])
    );

    const managedReposSet = new Set(
      Object.values(managedPlugins)
        .map((p) => String(p.repo || '').toLowerCase())
        .filter(Boolean)
    );
    const nativeCandidates = discoverNativeInstalledPlugins({
      pluginsDir,
      configPath: antigravityConfigPath,
      allowedRepos: [...readmeByRepo.keys()],
    }).filter((np) => !managedReposSet.has(np.repo.toLowerCase()));
    const nativeResults = await Promise.all(
      nativeCandidates.map((np) => inspectNativePlugin(np, readmeByRepo, fetchTextFn))
    );
    const installedPlugins = [...managedResults, ...nativeResults];

    const chuanbanPlugin2Section = cbReadme ? extractPlugin2SectionFromChuanban(cbReadme) : '';
    const plugin2Windows =
      gSidecar || gReadme || chuanbanPlugin2Section
        ? detectPlugin2WindowsSupport({
            sidecarJsonText: gSidecar,
            guiyulouReadmeText: gReadme,
            chuanbanPlugin2SectionText: chuanbanPlugin2Section,
          })
        : prev.plugin2Windows;

    const installedRepos = installedPlugins
      .filter((p) => p.mounted || p.installType === 'native')
      .map((p) => p.repo)
      .filter(Boolean);

    let newPlugins = prev.newPlugins;
    if (cbReadme) {
      const discovered = findNewCommunityPlugins(parsed, KNOWN_COMMUNITY_REPOS, installedRepos).map((p) => ({
        index: p.index,
        title: p.title,
        repo: p.repo,
        url: p.url,
        summary: p.summary,
      }));
      newPlugins = {
        totalListed: parsed.length,
        items: discovered,
      };
    } else if (Array.isArray(prev?.newPlugins?.items)) {
      newPlugins = {
        ...prev.newPlugins,
        items: findNewCommunityPlugins(prev.newPlugins.items, KNOWN_COMMUNITY_REPOS, installedRepos),
      };
    }

    const next = {
      checkedAt: new Date().toISOString(),
      installedPlugins,
      plugin2Windows,
      newPlugins,
      dismissed: prev.dismissed,
      lastError: errors.length ? errors.join('；') : null,
    };
    return saveState(next);
  }

  async function updatePlugins(ids) {
    const list = Array.isArray(ids) ? ids.map((x) => String(x).trim()).filter(Boolean) : [];
    if (!list.length) {
      return { status: 400, body: { ok: false, error: 'Missing plugin id(s)' } };
    }
    for (const id of list) {
      if (!Object.prototype.hasOwnProperty.call(managedPlugins, id)) {
        return { status: 400, body: { ok: false, error: `Unknown plugin id: ${id}` } };
      }
    }

    const results = [];
    const state = loadState();
    for (const id of list) {
      const plugin = managedPlugins[id];
      if (!existsSync(join(plugin.dir, '.git'))) {
        results.push({ id, ok: false, error: 'Local plugin repository not found' });
        continue;
      }
      try {
        const installArgs = buildManagedInstallArgs(plugin, userDir);
        await runCmd('git', ['-C', plugin.dir, 'pull', '--ff-only'], 30000);
        const { stdout: installOut } = await runCmd(process.execPath, installArgs, 20000);
        let installJson = null;
        try {
          installJson = JSON.parse(installOut);
        } catch {}
        const refreshed = await inspectManagedPlugin(plugin, userDir);
        if (refreshed) {
          const idx = state.installedPlugins.findIndex((p) => p.id === id);
          if (idx >= 0) state.installedPlugins[idx] = refreshed;
          else state.installedPlugins.push(refreshed);
        }
        results.push({
          id,
          ok: installJson ? Boolean(installJson.ok) : true,
          localShort: refreshed?.localShort || '',
          localSubject: refreshed?.localSubject || '',
        });
      } catch (err) {
        results.push({ id, ok: false, error: String(err?.message || err).slice(0, 180) });
      }
    }
    saveState(state);
    return {
      status: 200,
      body: {
        ok: results.every((r) => r.ok),
        results,
        state,
      },
    };
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const corsHeaders = {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Plugin-Hub-Token',
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    };
    if (origin) {
      if (!isLoopbackOrigin(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
        return;
      }
      corsHeaders['Access-Control-Allow-Origin'] = origin;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const reqToken = String(req.headers['x-plugin-hub-token'] || '');
    if (token && reqToken !== token) {
      res.writeHead(403, { ...corsHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const sendJson = (status, data) => {
      res.writeHead(status, { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };

    try {
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(200, { ok: true, pid: process.pid, version: '1.0.4' });
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        return sendJson(200, { ok: true, state: loadState() });
      }
      if (req.method === 'POST' && url.pathname === '/api/check') {
        const state = await runAllChecks();
        return sendJson(200, { ok: true, state });
      }

      let body = {};
      if (req.method === 'POST') {
        const raw = await new Promise((resolveBody, rejectBody) => {
          let buf = '';
          req.on('data', (chunk) => {
            buf += chunk;
            if (buf.length > 64 * 1024) rejectBody(new Error('Body too large'));
          });
          req.on('end', () => resolveBody(buf));
          req.on('error', rejectBody);
        });
        body = raw ? JSON.parse(raw) : {};
      }

      if (req.method === 'POST' && url.pathname === '/api/update') {
        const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
        const result = await updatePlugins(ids);
        return sendJson(result.status, result.body);
      }

      if (req.method === 'POST' && url.pathname === '/api/dismiss') {
        const state = loadState();
        const kind = String(body.kind || '');
        const key = String(body.key || '');
        const dismissedFlag = body.dismissed !== false;
        if (kind === 'new-plugin' && key) {
          const set = new Set(state.dismissed.newPlugins);
          if (dismissedFlag) set.add(key);
          else set.delete(key);
          state.dismissed.newPlugins = [...set];
          saveState(state);
          return sendJson(200, { ok: true, state });
        }
        if (kind === 'plugin2-win') {
          state.dismissed.plugin2WinReason = dismissedFlag ? key : '';
          saveState(state);
          return sendJson(200, { ok: true, state });
        }
        return sendJson(400, { ok: false, error: 'Invalid dismiss payload' });
      }

      return sendJson(404, { ok: false, error: 'Not found' });
    } catch (err) {
      return sendJson(500, { ok: false, error: String(err?.message || err) });
    }
  });

  return { server, port, token, loadState, saveState };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server, port } = createHubServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.log(`[chuanban-plugin-hub] Port ${port} already active, exiting cleanly.`);
      process.exit(0);
    }
    console.error(`[chuanban-plugin-hub] Server error:`, err);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[chuanban-plugin-hub] Listening on http://127.0.0.1:${port}`);
  });
}
