import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemver,
  detectPlugin2WindowsSupport,
  discoverNativeInstalledPlugins,
  extractPlugin2SectionFromChuanban,
  findNewCommunityPlugins,
  parseCommunityPluginsFromReadme,
} from './core.mjs';
import { installPlugin, getPluginStatus, uninstallPlugin } from './install.mjs';
import { buildManagedInstallArgs, createHubServer, detectMountedModules } from './server.mjs';

function recycleTempDir(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return;
  if (process.platform === 'win32') {
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:TARGET_RECYCLE_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
      ],
      { stdio: 'ignore', windowsHide: true, timeout: 15000, env: { ...process.env, TARGET_RECYCLE_PATH: dirPath } }
    );
  }
}

const SAMPLE_README = `
# Title

## 🌱 社区衍生与进阶扩展（可选插件）

### 1. 常驻模型配额进度条与独立池胶囊 — [\`ghang/ghang-antigravity-local-ui\`](https://github.com/ghang/ghang-antigravity-local-ui)（by [@ghang](https://github.com/ghang)）
- **左下角常驻额度看板**：实时展示百分比。

### 2. 右侧栏双栏文献阅读、编辑与划词引用工作台 — [\`guiyulou/guiyulou-antigravity-sidebar\`](https://github.com/guiyulou/guiyulou-antigravity-sidebar)（by 西塞山的鳜鱼篓）
- **适用范围与一键加装**：当前 \`v1.0\` 原生支持 **macOS / Linux**。

### 3. 侧边栏「最近」时间分组视图与折叠项目状态角标 — [\`wysxxx/antigravity-sidebar-enhance\`](https://github.com/wysxxx/antigravity-sidebar-enhance)（by [@wysxxx](https://github.com/wysxxx)）
- **「项目管理」一键原位切换**。

### 4. 自动工作流面板 — [\`alice/antigravity-workflow-panel\`](https://github.com/alice/antigravity-workflow-panel)（by [@alice](https://github.com/alice)）
- **全新工作流画布**：可视化查看执行状态。

## 🔗 资源入口
`;

test('parseCommunityPluginsFromReadme parses existing 3 + newly added 4th plugin', () => {
  const parsed = parseCommunityPluginsFromReadme(SAMPLE_README);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].repo, 'ghang/ghang-antigravity-local-ui');
  assert.equal(parsed[1].repo, 'guiyulou/guiyulou-antigravity-sidebar');
  assert.equal(parsed[2].repo, 'wysxxx/antigravity-sidebar-enhance');
  assert.equal(parsed[3].repo, 'alice/antigravity-workflow-panel');
  assert.match(parsed[3].summary, /全新工作流画布/);

  const newcomers = findNewCommunityPlugins(parsed);
  assert.equal(newcomers.length, 1);
  assert.equal(newcomers[0].repo, 'alice/antigravity-workflow-panel');
});

test('detectPlugin2WindowsSupport detects unsupported, partial, and supported states', () => {
  const p2Section = extractPlugin2SectionFromChuanban(SAMPLE_README);
  const unsup = detectPlugin2WindowsSupport({
    sidecarJsonText: JSON.stringify({ command: '/bin/sh', args: ['start.sh'] }),
    guiyulouReadmeText: '如果使用的是 Windows 版，可以说请先把这个插件改成适合 Windows 的版本。目前还没有在 Windows 上实测。',
    chuanbanPlugin2SectionText: p2Section,
  });
  assert.equal(unsup.status, 'unsupported');

  const partial = detectPlugin2WindowsSupport({
    sidecarJsonText: JSON.stringify({ command: 'node', args: ['server.mjs'] }),
    guiyulouReadmeText: '目前还没有在 Windows 上实测。',
    chuanbanPlugin2SectionText: p2Section,
  });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.signals.sidecarNativeWin, true);

  const sup = detectPlugin2WindowsSupport({
    sidecarJsonText: JSON.stringify({ command: 'node', args: ['server.mjs'] }),
    guiyulouReadmeText: '现已原生支持 macOS、Linux 与 Windows。',
    chuanbanPlugin2SectionText: '当前 v1.1 原生支持 macOS / Linux / Windows。',
  });
  assert.equal(sup.status, 'supported');
  assert.equal(sup.signals.sidecarNativeWin, true);
  assert.equal(sup.signals.upstreamReadmeWin, true);
  assert.equal(sup.signals.chuanbanReadmeWin, true);
});

test('server enforces token, loopback origin, dismiss, and update whitelist', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-test-'));
  const token = 'test-secret-token-123';
  const { server } = createHubServer({
    port: 0,
    token,
    userDir: tmpDir,
    configFile: join(tmpDir, 'config.json'),
    stateFile: join(tmpDir, 'state.json'),
    managedPlugins: {
      ghang: { id: 'ghang', repo: 'ghang/ghang-antigravity-local-ui', name: 'ghang', dir: join(tmpDir, 'missing1'), markerStart: 'X' },
      wysxxx: { id: 'wysxxx', repo: 'wysxxx/antigravity-sidebar-enhance', name: 'wysxxx', dir: join(tmpDir, 'missing2'), markerStart: 'Y' },
    },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const noToken = await fetch(`${baseUrl}/api/health`);
    assert.equal(noToken.status, 403);

    const badOrigin = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.example.com', 'X-Plugin-Hub-Token': token },
    });
    assert.equal(badOrigin.status, 403);

    const okHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://127.0.0.1:12639', 'X-Plugin-Hub-Token': token },
    });
    assert.equal(okHealth.status, 200);
    assert.equal(okHealth.headers.get('access-control-allow-private-network'), 'true');

    const badUpdate = await fetch(`${baseUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
      body: JSON.stringify({ ids: ['arbitrary-unknown-id'] }),
    });
    assert.equal(badUpdate.status, 400);

    const dismissRes = await fetch(`${baseUrl}/api/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
      body: JSON.stringify({ kind: 'new-plugin', key: 'alice/antigravity-workflow-panel' }),
    });
    assert.equal(dismissRes.status, 200);
    const dismissBody = await dismissRes.json();
    assert.deepEqual(dismissBody.state.dismissed.newPlugins, ['alice/antigravity-workflow-panel']);
  } finally {
    server.close();
    recycleTempDir(tmpDir);
  }
});

test('findNewCommunityPlugins excludes installed community repos', () => {
  const parsed = parseCommunityPluginsFromReadme(SAMPLE_README);
  const filtered = findNewCommunityPlugins(parsed, undefined, ['alice/antigravity-workflow-panel']);
  assert.equal(filtered.length, 0);
});

test('compareSemver compares versions cleanly', () => {
  assert.equal(compareSemver('2.1.1', '2.1.0'), 1);
  assert.equal(compareSemver('v2.1.0', '2.1.0'), 0);
  assert.equal(compareSemver('2.1.9', '2.2.0'), -1);
});

test('discoverNativeInstalledPlugins enforces chuanban community boundary and skips non-community/core/external repos', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-native-'));
  try {
    const pluginsDir = join(tmpDir, 'plugins');
    const diagDir = join(pluginsDir, 'chuanban-diag');
    const disDir = join(pluginsDir, 'disabled-plugin');
    const coreDir = join(pluginsDir, 'chuanban-themes');
    const tokenDir = join(pluginsDir, 'chuanban-token-analytics');
    const mktDir = join(pluginsDir, 'marketing-skills');
    const hubDir = join(pluginsDir, 'extension-hub');
    const readmeCommunityDir = join(pluginsDir, 'workflow-panel');
    for (const d of [diagDir, disDir, coreDir, tokenDir, mktDir, hubDir, readmeCommunityDir]) {
      mkdirSync(d, { recursive: true });
    }

    writeFileSync(
      join(diagDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-diag',
        display_name: 'Chuanban Quota & Diagnostics',
        version: '2.1.0',
        author: { url: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag' },
      })
    );
    writeFileSync(
      join(disDir, 'plugin.json'),
      JSON.stringify({
        name: 'disabled-plugin',
        version: '1.0.0',
        author: { url: 'https://github.com/alice/disabled-plugin' },
      })
    );
    writeFileSync(
      join(coreDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-antigravity-themes',
        version: '6.2.2',
        author: { url: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch' },
      })
    );
    writeFileSync(
      join(tokenDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-token-analytics',
        version: '6.3.15',
        author: { name: 'Chuanban (Anarcadia)', url: 'https://github.com/Anarcadia' },
        homepage: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch',
        repository: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch',
      })
    );
    writeFileSync(
      join(mktDir, 'plugin.json'),
      JSON.stringify({
        name: 'marketing-skills',
        version: '2.14.53',
        author: { name: 'Corey Haines' },
        homepage: 'https://github.com/coreyhaines31/marketingskills',
        repository: 'https://github.com/coreyhaines31/marketingskills',
      })
    );
    writeFileSync(
      join(hubDir, 'plugin.json'),
      JSON.stringify({
        name: 'extension-hub',
        version: '1.2.0',
        author: { name: 'JolieWu591', url: 'https://github.com/JolieWu591' },
        homepage: 'https://github.com/JolieWu591/antigravity-skill-plugin-manager',
        repository: 'https://github.com/JolieWu591/antigravity-skill-plugin-manager',
      })
    );
    writeFileSync(
      join(readmeCommunityDir, 'plugin.json'),
      JSON.stringify({
        name: 'workflow-panel',
        displayName: 'Workflow Panel',
        version: '1.0.0',
        repository: 'https://github.com/alice/antigravity-workflow-panel',
      })
    );

    const configPath = join(tmpDir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          'chuanban-diag': { enabled: true },
          'disabled-plugin': { enabled: false },
        },
      })
    );

    const foundDefault = discoverNativeInstalledPlugins({ pluginsDir, configPath });
    assert.deepEqual(
      foundDefault.map((p) => p.id),
      ['chuanban-diag']
    );
    assert.equal(foundDefault[0].repo, 'shixiaogaoya/chuanban-antigravity-diag');
    assert.equal(foundDefault[0].version, '2.1.0');
    assert.equal(foundDefault[0].enabled, true);

    const foundWithAllowed = discoverNativeInstalledPlugins({
      pluginsDir,
      configPath,
      allowedRepos: ['alice/antigravity-workflow-panel'],
    });
    assert.deepEqual(
      foundWithAllowed.map((p) => p.id).sort(),
      ['chuanban-diag', 'workflow-panel']
    );

    const amarkDir = join(pluginsDir, 'amark');
    mkdirSync(amarkDir, { recursive: true });
    writeFileSync(
      join(amarkDir, 'plugin.json'),
      JSON.stringify({
        name: 'amark',
        displayName: 'Amark',
        version: '0.5.9',
      })
    );
    const foundWithAmark = discoverNativeInstalledPlugins({ pluginsDir, configPath });
    const amarkEntry = foundWithAmark.find((p) => p.id === 'amark');
    assert.ok(amarkEntry);
    assert.equal(amarkEntry.repo, 'Anarcadia/Amark-antigravity-editor');
    assert.equal(amarkEntry.version, '0.5.9');
    assert.equal(amarkEntry.enabled, true);

    const readmeParsed = parseCommunityPluginsFromReadme(REAL_V6316_ESCAPED_README);
    assert.equal(
      findNewCommunityPlugins(readmeParsed, undefined, ['shixiaogaoya/chuanban-antigravity-diag']).some(
        (x) => x.repo === 'Anarcadia/Amark-antigravity-editor'
      ),
      true
    );
    assert.equal(
      findNewCommunityPlugins(readmeParsed, undefined, [
        'shixiaogaoya/chuanban-antigravity-diag',
        'Anarcadia/Amark-antigravity-editor',
      ]).length,
      0
    );
  } finally {
    recycleTempDir(tmpDir);
  }
});

test('discoverNativeInstalledPlugins keeps disabled community native plugins but excludes disabled non-community/core plugins', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-native-disabled-'));
  try {
    const pluginsDir = join(tmpDir, 'plugins');
    const diagDir = join(pluginsDir, 'chuanban-diag');
    const amarkDir = join(pluginsDir, 'amark');
    const disDir = join(pluginsDir, 'disabled-plugin');
    const mktDir = join(pluginsDir, 'marketing-skills');
    const coreDir = join(pluginsDir, 'chuanban-themes');
    const tokenDir = join(pluginsDir, 'chuanban-token-analytics');
    for (const d of [diagDir, amarkDir, disDir, mktDir, coreDir, tokenDir]) {
      mkdirSync(d, { recursive: true });
    }

    writeFileSync(
      join(diagDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-diag',
        display_name: 'Chuanban Quota & Diagnostics',
        version: '3.0.1',
        author: { url: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag' },
      })
    );
    writeFileSync(
      join(amarkDir, 'plugin.json'),
      JSON.stringify({
        name: 'amark',
        displayName: 'Amark',
        version: '0.5.9',
      })
    );
    writeFileSync(
      join(disDir, 'plugin.json'),
      JSON.stringify({
        name: 'disabled-plugin',
        version: '1.0.0',
        author: { url: 'https://github.com/alice/disabled-plugin' },
      })
    );
    writeFileSync(
      join(mktDir, 'plugin.json'),
      JSON.stringify({
        name: 'marketing-skills',
        version: '2.14.53',
        homepage: 'https://github.com/coreyhaines31/marketingskills',
        repository: 'https://github.com/coreyhaines31/marketingskills',
      })
    );
    writeFileSync(
      join(coreDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-antigravity-themes',
        version: '6.2.2',
        author: { url: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch' },
      })
    );
    writeFileSync(
      join(tokenDir, 'plugin.json'),
      JSON.stringify({
        name: 'chuanban-token-analytics',
        version: '6.3.15',
        author: { name: 'Chuanban (Anarcadia)', url: 'https://github.com/Anarcadia' },
        homepage: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch',
        repository: 'https://github.com/Anarcadia/chuanban-antigravity-theme-patch',
      })
    );

    const configPath = join(tmpDir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          'chuanban-diag': { enabled: false },
          'disabled-plugin': { enabled: false },
          'marketing-skills': { enabled: false },
          'chuanban-antigravity-themes': { enabled: false },
          'chuanban-token-analytics': { enabled: false },
        },
      })
    );

    const found = discoverNativeInstalledPlugins({ pluginsDir, configPath });
    assert.deepEqual(
      found.map((p) => p.id).sort(),
      ['amark', 'chuanban-diag']
    );
    const diag = found.find((p) => p.id === 'chuanban-diag');
    assert.equal(diag.repo, 'shixiaogaoya/chuanban-antigravity-diag');
    assert.equal(diag.enabled, false);
    assert.equal(diag.version, '3.0.1');
    const amark = found.find((p) => p.id === 'amark');
    assert.equal(amark.repo, 'Anarcadia/Amark-antigravity-editor');
    assert.equal(amark.enabled, true);
  } finally {
    recycleTempDir(tmpDir);
  }
});

test('server runAllChecks skips unmounted missing optional plugins and handles mounted-without-repo gracefully', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-check-'));
  const token = 'test-token-check-456';
  const userDir = join(tmpDir, 'user');
  const pluginsDir = join(tmpDir, 'plugins');
  const fakeMktDir = join(pluginsDir, 'marketing-skills');
  mkdirSync(userDir, { recursive: true });
  mkdirSync(fakeMktDir, { recursive: true });
  writeFileSync(
    join(fakeMktDir, 'plugin.json'),
    JSON.stringify({
      name: 'marketing-skills',
      version: '2.14.53',
      homepage: 'https://github.com/coreyhaines31/marketingskills',
      repository: 'https://github.com/coreyhaines31/marketingskills',
    })
  );
  writeFileSync(join(userDir, 'custom.js'), '/* __AG_PLUGIN_QUOTA_BAR_START__ */\nconsole.log(1);\n/* __AG_PLUGIN_QUOTA_BAR_END__ */\n');

  const { server } = createHubServer({
    port: 0,
    token,
    userDir,
    pluginsDir,
    antigravityConfigPath: join(tmpDir, 'missing-config.json'),
    configFile: join(tmpDir, 'ecosystem-hub-config.json'),
    stateFile: join(tmpDir, 'ecosystem-hub-state.json'),
    managedPlugins: {
      ghang: {
        id: 'ghang',
        repo: 'ghang/ghang-antigravity-local-ui',
        name: 'ghang',
        nameEn: 'ghang',
        dir: join(tmpDir, 'missing-ghang'),
        markerStart: '/* __AG_PLUGIN_QUOTA_BAR_START__ */',
        url: 'https://github.com/ghang/ghang-antigravity-local-ui',
      },
      wysxxx: {
        id: 'wysxxx',
        repo: 'wysxxx/antigravity-sidebar-enhance',
        name: 'wysxxx',
        nameEn: 'wysxxx',
        dir: join(tmpDir, 'missing-wysxxx'),
        markerStart: '/* __AG_PLUGIN_SIDEBAR_ENHANCE_START__ */',
        url: 'https://github.com/wysxxx/antigravity-sidebar-enhance',
      },
    },
    fetchText: async (url) => {
      if (url.includes('chuanban-antigravity-theme-patch')) return SAMPLE_README;
      if (url.includes('sidecar.json')) return JSON.stringify({ command: '/bin/sh', args: ['start.sh'] });
      return '目前还没有在 Windows 上实测。';
    },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
      body: '{}',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.state.installedPlugins.length, 1);
    assert.equal(body.state.installedPlugins[0].id, 'ghang');
    assert.equal(body.state.installedPlugins[0].mounted, true);
    assert.equal(body.state.installedPlugins[0].repoExists, false);
    assert.equal(body.state.installedPlugins[0].canHubUpdate, false);
    assert.equal(body.state.installedPlugins[0].error, null);
    assert.equal(body.state.newPlugins.items.length, 1);
    assert.equal(body.state.newPlugins.items[0].repo, 'alice/antigravity-workflow-panel');
  } finally {
    server.close();
    recycleTempDir(tmpDir);
  }
});

test('server /api/check keeps disabled chuanban-diag in installedPlugins with update and excludes it from newPlugins', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-disabled-diag-'));
  const token = 'test-token-disabled-diag-789';
  const userDir = join(tmpDir, 'user');
  const pluginsDir = join(tmpDir, 'plugins');
  const diagDir = join(pluginsDir, 'chuanban-diag');
  mkdirSync(userDir, { recursive: true });
  mkdirSync(diagDir, { recursive: true });
  writeFileSync(
    join(diagDir, 'plugin.json'),
    JSON.stringify({
      name: 'chuanban-diag',
      display_name: 'Chuanban Quota & Diagnostics',
      version: '3.0.1',
      author: { url: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag' },
    })
  );
  const antigravityConfigPath = join(tmpDir, 'config.json');
  writeFileSync(
    antigravityConfigPath,
    JSON.stringify({
      plugins: {
        'chuanban-diag': { enabled: false },
      },
    })
  );

  const { server } = createHubServer({
    port: 0,
    token,
    userDir,
    pluginsDir,
    antigravityConfigPath,
    configFile: join(tmpDir, 'ecosystem-hub-config.json'),
    stateFile: join(tmpDir, 'ecosystem-hub-state.json'),
    managedPlugins: {},
    fetchText: async (url) => {
      if (url.includes('/releases/latest/download/latest.json')) {
        return JSON.stringify({
          version: '3.1.0',
          releaseUrl: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag/releases/tag/v3.1.0',
          changelog: ['Fix quota pace'],
        });
      }
      if (url.includes('chuanban-antigravity-theme-patch')) return REAL_V6316_ESCAPED_README;
      if (url.includes('sidecar.json')) return JSON.stringify({ command: '/bin/sh', args: ['start.sh'] });
      return '目前还没有在 Windows 上实测。';
    },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
      body: '{}',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    const diag = body.state.installedPlugins.find((p) => p.id === 'chuanban-diag');
    assert.ok(diag, 'disabled chuanban-diag should stay in installedPlugins');
    assert.equal(diag.enabled, false);
    assert.equal(diag.installType, 'native');
    assert.equal(diag.canHubUpdate, false);
    assert.equal(diag.localShort, 'v3.0.1');
    assert.equal(diag.remoteShort, 'v3.1.0');
    assert.equal(diag.hasUpdate, true);
    assert.equal(
      body.state.newPlugins.items.some((p) => p.repo === 'shixiaogaoya/chuanban-antigravity-diag'),
      false
    );
  } finally {
    server.close();
    recycleTempDir(tmpDir);
  }
});

test('discoverNativeInstalledPlugins matches disabled config keys case-insensitively and by directory name', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-native-case-'));
  try {
    const pluginsDir = join(tmpDir, 'plugins');
    const amarkDir = join(pluginsDir, 'amark');
    mkdirSync(amarkDir, { recursive: true });
    writeFileSync(
      join(amarkDir, 'plugin.json'),
      JSON.stringify({
        name: 'Amark',
        displayName: 'Amark',
        version: '0.5.11',
      })
    );
    const configPath = join(tmpDir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          amark: { enabled: false },
        },
      })
    );
    const found = discoverNativeInstalledPlugins({ pluginsDir, configPath });
    assert.equal(found.length, 1);
    assert.equal(found[0].id, 'Amark');
    assert.equal(found[0].enabled, false);
  } finally {
    recycleTempDir(tmpDir);
  }
});

test('server /api/check re-filters cached newPlugins against installed repos when README fetch fails', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-cache-refilter-'));
  const token = 'test-refilter-token';
  const userDir = join(tmpDir, 'user');
  const pluginsDir = join(tmpDir, 'plugins');
  const diagDir = join(pluginsDir, 'chuanban-diag');
  const stateFile = join(tmpDir, 'ecosystem-hub-state.json');
  const antigravityConfigPath = join(tmpDir, 'config.json');
  mkdirSync(userDir, { recursive: true });
  mkdirSync(diagDir, { recursive: true });
  writeFileSync(
    join(diagDir, 'plugin.json'),
    JSON.stringify({
      name: 'chuanban-diag',
      display_name: 'Chuanban Quota & Diagnostics',
      version: '3.0.1',
      repository: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag',
    })
  );
  writeFileSync(
    antigravityConfigPath,
    JSON.stringify({ plugins: { 'chuanban-diag': { enabled: false } } })
  );
  writeFileSync(
    stateFile,
    JSON.stringify({
      checkedAt: '2026-12-19T15:22:50.621Z',
      installedPlugins: [],
      newPlugins: {
        totalListed: 2,
        items: [
          { index: 4, title: 'Diag', repo: 'shixiaogaoya/chuanban-antigravity-diag', url: 'https://github.com/shixiaogaoya/chuanban-antigravity-diag', summary: '' },
          { index: 5, title: 'Quiet Light', repo: 'GuyunLuke/antigravity-quiet-light-theme', url: 'https://github.com/GuyunLuke/antigravity-quiet-light-theme', summary: '' },
        ],
      },
      dismissed: { newPlugins: [], plugin2WinReason: '' },
    })
  );

  const { server } = createHubServer({
    port: 0,
    token,
    userDir,
    pluginsDir,
    antigravityConfigPath,
    configFile: join(tmpDir, 'ecosystem-hub-config.json'),
    stateFile,
    managedPlugins: {},
    fetchText: async (url) => {
      if (url.includes('chuanban-antigravity-theme-patch')) throw new Error('network down');
      if (url.includes('/releases/latest/download/latest.json')) {
        return JSON.stringify({ version: '3.0.1', changelog: [] });
      }
      throw new Error('HTTP 404');
    },
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
      body: '{}',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.state.installedPlugins.some((p) => p.id === 'chuanban-diag' && p.enabled === false), true);
    assert.deepEqual(
      body.state.newPlugins.items.map((p) => p.repo),
      ['GuyunLuke/antigravity-quiet-light-theme']
    );
  } finally {
    server.close();
    recycleTempDir(tmpDir);
  }
});

test('installPlugin / getPluginStatus / uninstallPlugin round-trip in isolated temp dir', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-install-'));
  const userDir = join(tmpDir, 'user');
  const sidecarDir = join(tmpDir, 'sidecars', 'chuanban-plugin-hub');
  mkdirSync(userDir, { recursive: true });
  writeFileSync(join(userDir, 'custom.js'), '// user custom js\n');
  writeFileSync(join(userDir, 'custom.css'), '/* user custom css */\n');

  try {
    const installed = installPlugin({ targetDir: userDir, sidecarDir, skipKeepAlive: true });
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
    assert.equal(installed.ok, true);
    assert.equal(installed.version, pkg.version);
    assert.equal(installed.runtimeInstalled, true);
    assert.equal(existsSync(join(userDir, 'plugin-hub-runtime', 'server.mjs')), true);
    assert.equal(existsSync(join(userDir, 'plugin-hub-runtime', 'core.mjs')), true);
    assert.equal(existsSync(join(sidecarDir, 'sidecar.json')), true);

    const status = getPluginStatus({ targetDir: userDir, sidecarDir });
    assert.equal(status.jsInstalled, true);
    assert.equal(status.cssInstalled, true);
    assert.equal(status.runtimeInstalled, true);
    assert.equal(status.sidecarRegistered, true);
    assert.equal(readFileSync(join(userDir, 'custom.js'), 'utf8').includes('// user custom js'), true);

    const removed = uninstallPlugin({ targetDir: userDir, sidecarDir, skipKeepAlive: true });
    assert.equal(removed.ok, true);
    assert.equal(removed.jsRemoved, true);
    assert.equal(removed.cssRemoved, true);

    const statusAfter = getPluginStatus({ targetDir: userDir, sidecarDir });
    assert.equal(statusAfter.jsInstalled, false);
    assert.equal(statusAfter.cssInstalled, false);
    assert.equal(readFileSync(join(userDir, 'custom.js'), 'utf8').includes('// user custom js'), true);
    assert.equal(readFileSync(join(userDir, 'custom.css'), 'utf8').includes('/* user custom css */'), true);
  } finally {
    recycleTempDir(tmpDir);
  }
});

test('plugin-hub.js compiles cleanly and prevents duplicate self-managed plugin rows', () => {
  const src = readFileSync(new URL('./plugin-hub.js', import.meta.url), 'utf8')
    .replace(/__HUB_PORT__/g, '47891')
    .replace(/__HUB_TOKEN__/g, 'test-token');
  new Function('ctx', 'boot', src);
  assert.match(src, /SELF_MANAGED_ROW_SELECTORS/);
  assert.match(src, /p\.enabled\s*===\s*false\s*\|\|\s*!selfManagedIds\.has\(p\.id\)/);
  assert.match(src, /p\.installType\s*===\s*'native'\s*&&\s*p\.enabled\s*===\s*false/);
  assert.match(src, /browserFallbackCheck\(state\.data\)/);
  assert.match(src, /p\.installType\s*!==\s*'native'/);
  assert.match(src, /ag-ph-state-pill/);
  assert.match(src, /已禁用/);
  assert.match(src, /Disabled/);
  assert.doesNotMatch(src, /\btitle\s*=\s*['"]|setAttribute\(\s*['"]title['"]|\.title\s*=/);
});

const REAL_V6316_ESCAPED_README = `
## 🌱 社区衍生与进阶扩展（可选插件）

### 1\\. 内置 AI 协同 Markdown 编辑器 — [\`Anarcadia/Amark-antigravity-editor\`](https://github.com/Anarcadia/Amark-antigravity-editor)（Amark）
- **补齐内置文档编辑短板**：原地阅读与编辑。

### 2\\. 右侧栏双栏文献阅读、编辑与划词引用工作台 — \`guiyulou/guiyulou-antigravity-sidebar\`（by 西塞山的鳜鱼篓 [@guiyulou](https://github.com/guiyulou)）
- **适用范围与一键加装**：当前 \`v1.0\` 原生支持 **macOS / Linux**。

### 3\\. 侧边栏「最近」时间分组视图与折叠项目状态角标 — \`wysxxx/antigravity-sidebar-enhance\`（by [@wysxxx](https://github.com/wysxxx)）
- **「项目管理」一键原位切换**。

### 4. 模型池配额预测、掉缓存请求诊断与人民币汇率 — [\`shixiaogaoya/chuanban-antigravity-diag\`](https://github.com/shixiaogaoya/chuanban-antigravity-diag)（by [@shixiaogaoya](https://github.com/shixiaogaoya)）
- **实时模型池配额与耗尽预测**。

## 🔗 资源入口
`;

test('parseCommunityPluginsFromReadme parses escaped numbered headings and backtick-only repos', () => {
  const parsed = parseCommunityPluginsFromReadme(REAL_V6316_ESCAPED_README);
  assert.equal(parsed.length, 4);
  assert.deepEqual(
    parsed.map((p) => p.repo),
    [
      'Anarcadia/Amark-antigravity-editor',
      'guiyulou/guiyulou-antigravity-sidebar',
      'wysxxx/antigravity-sidebar-enhance',
      'shixiaogaoya/chuanban-antigravity-diag',
    ]
  );

  const newcomers = findNewCommunityPlugins(parsed, undefined, ['shixiaogaoya/chuanban-antigravity-diag']);
  assert.deepEqual(
    newcomers.map((p) => p.repo),
    ['Anarcadia/Amark-antigravity-editor']
  );

  const p2Section = extractPlugin2SectionFromChuanban(REAL_V6316_ESCAPED_README);
  assert.match(p2Section, /guiyulou\/guiyulou-antigravity-sidebar/);
  assert.equal(detectPlugin2WindowsSupport({ chuanbanPlugin2SectionText: p2Section }).signals.chuanbanReadmeWin, false);
});

test('detectMountedModules and buildManagedInstallArgs preserve modular ghang selections and hide unmounted clones', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'hub-modular-'));
  const userDir = join(tmpDir, 'user');
  const ghangDir = join(tmpDir, 'ghang-antigravity-local-ui');
  mkdirSync(userDir, { recursive: true });
  mkdirSync(join(ghangDir, '.git'), { recursive: true });

  const ghangSpec = {
    id: 'ghang',
    repo: 'ghang/ghang-antigravity-local-ui',
    name: '本地增强 (ghang)',
    nameEn: 'Local UI Suite (ghang)',
    dir: ghangDir,
    markerStart: '/* __AG_PLUGIN_QUOTA_BAR_START__ */',
    legacyMarkerStart: '/* __AG_PLUGIN_QUOTA_BAR_START__ */',
    moduleMarkers: {
      'quota-bar-pro': '/* __AG_PLUGIN_QUOTA_BAR_PRO_START__ */',
      'remote-metrics': '/* __AG_PLUGIN_REMOTE_METRICS_START__ */',
    },
    url: 'https://github.com/ghang/ghang-antigravity-local-ui',
  };

  try {
    writeFileSync(
      join(userDir, 'custom.js'),
      '/* __AG_PLUGIN_QUOTA_BAR_PRO_START__ */\n/* __AG_PLUGIN_REMOTE_METRICS_START__ */\n'
    );
    const both = detectMountedModules(userDir, ghangSpec);
    assert.equal(both.mounted, true);
    assert.deepEqual(both.mountedModules.sort(), ['quota-bar-pro', 'remote-metrics']);
    const argsBoth = buildManagedInstallArgs(ghangSpec, userDir);
    assert.equal(argsBoth.includes('--modules'), true);
    assert.equal(argsBoth[argsBoth.indexOf('--modules') + 1], 'quota-bar-pro,remote-metrics');

    writeFileSync(join(userDir, 'custom.js'), '/* __AG_PLUGIN_QUOTA_BAR_PRO_START__ */\n');
    const proOnlyArgs = buildManagedInstallArgs(ghangSpec, userDir);
    assert.equal(proOnlyArgs[proOnlyArgs.indexOf('--modules') + 1], 'quota-bar-pro');

    writeFileSync(join(userDir, 'custom.js'), '/* __AG_PLUGIN_QUOTA_BAR_START__ */\n');
    const legacyArgs = buildManagedInstallArgs(ghangSpec, userDir);
    assert.equal(legacyArgs[legacyArgs.indexOf('--modules') + 1], 'quota-bar-pro,remote-metrics');

    writeFileSync(join(userDir, 'custom.js'), '// clean custom.js\n');
    const token = 'test-modular-token';
    const { server } = createHubServer({
      port: 0,
      token,
      userDir,
      pluginsDir: join(tmpDir, 'plugins'),
      antigravityConfigPath: join(tmpDir, 'missing-config.json'),
      configFile: join(tmpDir, 'ecosystem-hub-config.json'),
      stateFile: join(tmpDir, 'ecosystem-hub-state.json'),
      managedPlugins: { ghang: ghangSpec },
      fetchText: async (url) => {
        if (url.includes('chuanban-antigravity-theme-patch')) return REAL_V6316_ESCAPED_README;
        if (url.includes('sidecar.json')) return JSON.stringify({ command: '/bin/sh', args: ['start.sh'] });
        return '目前还没有在 Windows 上实测。';
      },
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Plugin-Hub-Token': token },
        body: '{}',
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.state.installedPlugins.length, 0);
      assert.equal(body.state.newPlugins.totalListed, 4);
      assert.deepEqual(
        body.state.newPlugins.items.map((x) => x.repo),
        ['Anarcadia/Amark-antigravity-editor', 'shixiaogaoya/chuanban-antigravity-diag']
      );
    } finally {
      server.close();
    }
  } finally {
    recycleTempDir(tmpDir);
  }
});
