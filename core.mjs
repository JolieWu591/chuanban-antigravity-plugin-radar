import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const KNOWN_COMMUNITY_REPOS = [
  'ghang/ghang-antigravity-local-ui',
  'guiyulou/guiyulou-antigravity-sidebar',
  'wysxxx/antigravity-sidebar-enhance',
];

export const KNOWN_NATIVE_PLUGIN_REPOS = {
  amark: 'Anarcadia/Amark-antigravity-editor',
  'guiyulou-antigravity-sidebar': 'guiyulou/guiyulou-antigravity-sidebar',
};

export const SELF_REPOS = [
  'JolieWu591/chuanban-antigravity-plugin-radar',
  'JolieWu591/chuanban-plugin-hub',
];

export function extractGithubRepoFromUrl(urlStr) {
  const m = String(urlStr || '').match(/https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  if (!m) return '';
  return m[1].replace(/\.git$/i, '');
}

export function compareSemver(a, b) {
  const parse = (s) => {
    const m = String(s || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function discoverNativeInstalledPlugins({ pluginsDir, configPath, allowedRepos = [] } = {}) {
  if (!pluginsDir || !existsSync(pluginsDir)) return [];
  let cfg = {};
  if (configPath && existsSync(configPath)) {
    try {
      cfg = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) || {};
    } catch {
      cfg = {};
    }
  }

  const excludedRepos = new Set([
    'anarcadia/chuanban-antigravity-theme-patch',
    ...SELF_REPOS.map((r) => String(r || '').toLowerCase()),
  ]);
  const allowedRepoSet = new Set(
    [
      ...KNOWN_COMMUNITY_REPOS,
      ...Object.values(KNOWN_NATIVE_PLUGIN_REPOS),
      ...(Array.isArray(allowedRepos) ? allowedRepos : []),
    ]
      .map((r) => String(r || '').toLowerCase())
      .filter(Boolean)
  );

  const pluginCfgByLower = new Map();
  if (cfg?.plugins && typeof cfg.plugins === 'object') {
    for (const [k, v] of Object.entries(cfg.plugins)) {
      if (k) pluginCfgByLower.set(String(k).toLowerCase(), v);
    }
  }

  const results = [];
  let entries = [];
  try {
    entries = readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = join(pluginsDir, entry.name);
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    if (!manifest || typeof manifest !== 'object') continue;
    const id = String(manifest.name || entry.name).trim();
    if (!id) continue;
    const pluginCfg =
      cfg?.plugins?.[id] ??
      cfg?.plugins?.[entry.name] ??
      pluginCfgByLower.get(id.toLowerCase()) ??
      pluginCfgByLower.get(entry.name.toLowerCase());
    const enabled = pluginCfg?.enabled !== false;

    const repoCandidates = [
      typeof manifest?.repository === 'string' ? manifest.repository : manifest?.repository?.url,
      manifest?.author?.url,
      manifest?.homepage,
    ];
    let repo = '';
    for (const cand of repoCandidates) {
      const extracted = extractGithubRepoFromUrl(cand);
      if (extracted) {
        repo = extracted;
        break;
      }
    }
    if (!repo) {
      repo = KNOWN_NATIVE_PLUGIN_REPOS[id.toLowerCase()] || KNOWN_NATIVE_PLUGIN_REPOS[entry.name.toLowerCase()] || '';
    }
    if (!repo || excludedRepos.has(repo.toLowerCase())) continue;

    const isChuanbanCommunity =
      id.toLowerCase().startsWith('chuanban-') || allowedRepoSet.has(repo.toLowerCase());
    if (!isChuanbanCommunity) continue;

    results.push({
      id,
      repo,
      url: `https://github.com/${repo}`,
      name: String(manifest.display_name || manifest.displayName || id).trim(),
      version: String(manifest.version || '').replace(/^v/i, '').trim(),
      dir: pluginDir,
      enabled,
    });
  }
  return results;
}

function stripMarkdownLinksAndFormatting(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseCommunityPluginsFromReadme(readmeText) {
  const src = String(readmeText || '').replace(/\r\n/g, '\n');
  if (!src) return [];

  const sectionMatch = src.match(/^##\s+[^\n]*社区衍生[^\n]*$/m) || src.match(/^##\s+[^\n]*社区[^\n]*插件[^\n]*$/m);
  if (!sectionMatch || typeof sectionMatch.index !== 'number') return [];

  const startIdx = sectionMatch.index + sectionMatch[0].length;
  const rest = src.slice(startIdx);
  const nextH2 = rest.search(/\n##\s+/);
  const sectionBody = nextH2 >= 0 ? rest.slice(0, nextH2) : rest;

  const headingRegex = /^###\s+(\d+)\\?\.\s+(.+)$/gm;
  const matches = [...sectionBody.matchAll(headingRegex)];
  const plugins = [];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const index = Number(m[1]);
    const rawHeading = m[2].trim();
    const blockStart = m.index + m[0].length;
    const blockEnd = i + 1 < matches.length ? matches[i + 1].index : sectionBody.length;
    const blockBody = sectionBody.slice(blockStart, blockEnd).trim();

    const ghMatches = [...`${rawHeading}\n${blockBody}`.matchAll(/https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/g)];
    let repo = '';
    let url = '';
    for (const gm of ghMatches) {
      const candidate = gm[1].replace(/\.git$/i, '');
      if (candidate.toLowerCase() !== 'anarcadia/chuanban-antigravity-theme-patch') {
        repo = candidate;
        url = `https://github.com/${candidate}`;
        break;
      }
    }
    if (!repo) {
      const btMatches = [...rawHeading.matchAll(/`([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)`/g)];
      for (const bm of btMatches) {
        const candidate = bm[1].replace(/\.git$/i, '');
        if (candidate.toLowerCase() !== 'anarcadia/chuanban-antigravity-theme-patch') {
          repo = candidate;
          url = `https://github.com/${candidate}`;
          break;
        }
      }
    }

    const titlePart = rawHeading.split(/\s+[—-]{1,2}\s+/)[0] || rawHeading;
    const title = stripMarkdownLinksAndFormatting(titlePart);

    const lines = blockBody
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('####') && !l.startsWith('```') && !l.startsWith('<!--'));
    let summary = '';
    for (const line of lines) {
      if (/^[-*]\s+/.test(line)) {
        summary = stripMarkdownLinksAndFormatting(line.replace(/^[-*]\s+/, ''));
        break;
      }
    }
    if (!summary && lines.length > 0) {
      summary = stripMarkdownLinksAndFormatting(lines[0]);
    }
    if (summary.length > 140) {
      summary = `${summary.slice(0, 137)}...`;
    }

    plugins.push({
      index,
      title,
      repo,
      url,
      summary,
      sectionText: `${rawHeading}\n${blockBody}`,
    });
  }

  return plugins;
}

export function extractPlugin2SectionFromChuanban(readmeText) {
  const plugins = parseCommunityPluginsFromReadme(readmeText);
  const hit = plugins.find((p) => p.repo.toLowerCase() === 'guiyulou/guiyulou-antigravity-sidebar');
  return hit ? hit.sectionText : '';
}

export function findNewCommunityPlugins(parsedPlugins, knownRepos = KNOWN_COMMUNITY_REPOS, installedRepos = []) {
  const excludeSet = new Set(
    [...knownRepos, ...SELF_REPOS, ...installedRepos].map((r) => String(r || '').toLowerCase()).filter(Boolean)
  );
  return (Array.isArray(parsedPlugins) ? parsedPlugins : []).filter((p) => {
    if (!p || !p.repo) return false;
    return !excludeSet.has(String(p.repo).toLowerCase());
  });
}

export function detectPlugin2WindowsSupport({
  sidecarJsonText = '',
  guiyulouReadmeText = '',
  chuanbanPlugin2SectionText = '',
} = {}) {
  let sidecarCommand = '';
  let sidecarNativeWin = false;

  if (sidecarJsonText && String(sidecarJsonText).trim()) {
    try {
      const sc = JSON.parse(sidecarJsonText);
      sidecarCommand = String(sc?.command || '').trim();
      if (sidecarCommand) {
        const isPosixShell = /^(\/bin\/sh|sh|\/bin\/bash|bash|\/usr\/bin\/env)$/i.test(sidecarCommand);
        const argsStr = Array.isArray(sc?.args) ? sc.args.join(' ') : '';
        const launchesSh = /\bstart\.sh\b/i.test(argsStr);
        sidecarNativeWin = !isPosixShell && !launchesSh;
      }
      if (sc?.windows?.command || sc?.win32?.command || sc?.platforms?.win32?.command) {
        sidecarNativeWin = true;
      }
    } catch {
      sidecarNativeWin = false;
    }
  }

  const upText = String(guiyulouReadmeText || '');
  const upUntested =
    /还没有在\s*Windows\s*上实测|改成适合\s*Windows|not\s+yet\s+tested\s+on\s+Windows|not\s+supported\s+on\s+Windows/i.test(
      upText
    );
  const upstreamReadmeWin = Boolean(upText.trim() && !upUntested && /Windows/i.test(upText));

  const cbText = String(chuanbanPlugin2SectionText || '');
  const cbUnsupported =
    /仅原生适配\s*\*{0,2}\s*macOS\s*\/\s*Linux(?!\s*[\/、,，与和]\s*Windows)|尚未原生适配|原生支持\s*\*{0,2}\s*macOS\s*\/\s*Linux\s*\*{0,2}(?!\s*[\/、,，与和]\s*Windows)/i.test(
      cbText
    );
  const chuanbanReadmeWin = Boolean(
    cbText.trim() && !cbUnsupported && /Windows/i.test(cbText) && /(macOS|Linux)/i.test(cbText)
  );

  let status = 'unsupported';
  if (sidecarNativeWin && (upstreamReadmeWin || chuanbanReadmeWin)) {
    status = 'supported';
  } else if (sidecarNativeWin || upstreamReadmeWin || chuanbanReadmeWin) {
    status = 'partial';
  }

  const reasons = [];
  if (sidecarNativeWin) {
    reasons.push(`sidecar.json 入口已改为 ${sidecarCommand || '跨平台命令'}`);
  } else if (sidecarCommand) {
    reasons.push(`sidecar.json 仍为 ${sidecarCommand} (start.sh)`);
  }
  if (upstreamReadmeWin) reasons.push('上游 README 已说明支持 Windows');
  if (chuanbanReadmeWin) reasons.push('主仓 README 已标注适配 Windows');

  return {
    status,
    signals: {
      sidecarNativeWin,
      upstreamReadmeWin,
      chuanbanReadmeWin,
    },
    sidecarCommand,
    reason: reasons.join('；') || '仍仅原生支持 macOS / Linux',
  };
}
