#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_MARKER_START = '/* __AG_PLUGIN_ECOSYSTEM_HUB_START__ */';
export const PLUGIN_MARKER_END = '/* __AG_PLUGIN_ECOSYSTEM_HUB_END__ */';
export const RUNTIME_DIR_NAME = 'plugin-hub-runtime';
export const PACKAGE_VERSION = '1.0.0';

const HUB_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TARGET_DIR = join(homedir(), '.gemini', 'antigravity', 'theme-patch', 'user');
const DEFAULT_SIDECAR_DIR = join(homedir(), '.gemini', 'config', 'sidecars', 'chuanban-plugin-hub');
const DEFAULT_PORT = 47891;
const TASK_NAME = 'ChuanbanPluginHubDaemon';
const VBS_FILENAME = 'ChuanbanPluginHubDaemon.vbs';

function moveToRecycleBinSync(targetPath) {
  if (!targetPath || !existsSync(targetPath)) return false;
  if (process.platform !== 'win32') return false;
  const stat = lstatSync(targetPath);
  const isDir = stat.isDirectory() && !stat.isSymbolicLink();
  const psScript = isDir
    ? `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:TARGET_RECYCLE_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')`
    : `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:TARGET_RECYCLE_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, TARGET_RECYCLE_PATH: targetPath },
    }
  );
  return res.status === 0 && !existsSync(targetPath);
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

export function hasPluginBlock(text) {
  if (typeof text !== 'string') return false;
  const s = text.indexOf(PLUGIN_MARKER_START);
  const e = text.indexOf(PLUGIN_MARKER_END);
  return s !== -1 && e !== -1 && e > s;
}

export function upsertPluginBlock(existingText, blockContent) {
  const raw = typeof existingText === 'string' ? existingText.replace(/^\uFEFF/, '') : '';
  const body = String(blockContent || '').trim();
  const wrapped = `${PLUGIN_MARKER_START}\n${body}\n${PLUGIN_MARKER_END}`;

  const s = raw.indexOf(PLUGIN_MARKER_START);
  const e = raw.indexOf(PLUGIN_MARKER_END);
  if (s !== -1 && e !== -1 && e > s) {
    const out = `${raw.slice(0, s)}${wrapped}${raw.slice(e + PLUGIN_MARKER_END.length)}`;
    return out.endsWith('\n') ? out : `${out}\n`;
  }
  const trimmed = raw.trimEnd();
  return trimmed ? `${trimmed}\n\n${wrapped}\n` : `${wrapped}\n`;
}

export function removePluginBlock(existingText) {
  if (typeof existingText !== 'string' || !existingText) return { text: '', removed: false };
  const raw = existingText.replace(/^\uFEFF/, '');
  const s = raw.indexOf(PLUGIN_MARKER_START);
  const e = raw.indexOf(PLUGIN_MARKER_END);
  if (s === -1 || e === -1 || e <= s) return { text: raw, removed: false };

  const before = raw.slice(0, s).replace(/[ \t]*\n+$/, '');
  const after = raw.slice(e + PLUGIN_MARKER_END.length).replace(/^\n+/, '');
  let joined = '';
  if (before && after) joined = `${before}\n\n${after}`;
  else if (before) joined = `${before}\n`;
  else if (after) joined = after.endsWith('\n') ? after : `${after}\n`;
  return { text: joined, removed: true };
}

function readConfigFlags(targetDir) {
  const cfgPath = join(targetDir, 'config.json');
  if (!existsSync(cfgPath)) {
    return { exists: false, patchDisabled: false, customCssDisabled: false, customJsDisabled: false };
  }
  try {
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    return {
      exists: true,
      patchDisabled: cfg?.enabled === false,
      customCssDisabled: cfg?.modules?.customCss === false,
      customJsDisabled: cfg?.modules?.customJs === false,
    };
  } catch {
    return { exists: true, patchDisabled: false, customCssDisabled: false, customJsDisabled: false };
  }
}

function ensureHubConfig(targetDir) {
  const cfgPath = join(targetDir, 'ecosystem-hub-config.json');
  if (existsSync(cfgPath)) {
    try {
      const cur = JSON.parse(readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
      if (cur && cur.token) return { port: Number(cur.port) || DEFAULT_PORT, token: String(cur.token), cfgPath };
    } catch {}
  }
  const cfg = {
    port: DEFAULT_PORT,
    token: randomBytes(32).toString('hex'),
  };
  writeAtomic(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`);
  return { ...cfg, cfgPath };
}

function xmlEsc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function queryWindowsKeepAliveTask(targetDir) {
  if (process.platform !== 'win32') {
    return { scheduledTaskRegistered: false, vbsExists: false };
  }
  const vbsPath = join(targetDir, VBS_FILENAME);
  const q = spawnSync('schtasks', ['/Query', '/TN', TASK_NAME], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
  });
  return {
    scheduledTaskRegistered: q.status === 0,
    vbsExists: existsSync(vbsPath),
    vbsPath,
  };
}

function stopRunningHubServerProcesses() {
  if (process.platform !== 'win32') return;
  try {
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name LIKE '%node%'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match '(chuanban-plugin-hub|plugin-hub-runtime)[\\\\/]server\\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { stdio: 'ignore', windowsHide: true, timeout: 6000 }
    );
  } catch {}
}

function registerWindowsKeepAliveTask(targetDir, runtimeDir) {
  if (process.platform !== 'win32') {
    return {
      registered: false,
      started: false,
      taskName: TASK_NAME,
      vbsPath: null,
      error: 'Windows only in v1.0 (macOS/Linux keep-alive pending)',
    };
  }
  const localVbsFile = join(targetDir, VBS_FILENAME);
  const serverScript = join(runtimeDir, 'server.mjs');
  const cmd = `""${process.execPath}"" ""${serverScript}""`;
  const vbsContent = `\uFEFFSet WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${cmd}", 0, False\r\n`;
  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
  writeFileSync(localVbsFile, vbsContent, 'utf16le');

  let userAuthor = (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : '') + (process.env.USERNAME || userInfo().username);
  let userSid = '';
  try {
    const whoRes = spawnSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
    });
    if (whoRes.status === 0) {
      const m = String(whoRes.stdout || '').trim().match(/^"([^"]+)","(S-1-[^"]+)"/);
      if (m) {
        userAuthor = m[1];
        userSid = m[2];
      }
    }
  } catch {}

  const principalId = userSid || userAuthor;
  const sddl = `D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;IU)${userSid ? `(A;;FA;;;${userSid})` : ''}S:(ML;;NW;;;ME)`;
  const pad2 = (n) => String(n).padStart(2, '0');
  const nowLocal = new Date();
  const startBoundary = `${nowLocal.getFullYear()}-${pad2(nowLocal.getMonth() + 1)}-${pad2(nowLocal.getDate())}T${pad2(nowLocal.getHours())}:${pad2(nowLocal.getMinutes())}:00`;

  const taskXml = [
    '\uFEFF<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Author>${xmlEsc(userAuthor)}</Author>`,
    `    <URI>\\${TASK_NAME}</URI>`,
    `    <SecurityDescriptor>${xmlEsc(sddl)}</SecurityDescriptor>`,
    '  </RegistrationInfo>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${xmlEsc(principalId)}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Enabled>true</Enabled>',
    '    <UseUnifiedSchedulingEngine>true</UseUnifiedSchedulingEngine>',
    '  </Settings>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${xmlEsc(principalId)}</UserId>`,
    '    </LogonTrigger>',
    '    <TimeTrigger>',
    '      <Repetition>',
    '        <Interval>PT5M</Interval>',
    '        <StopAtDurationEnd>false</StopAtDurationEnd>',
    '      </Repetition>',
    `      <StartBoundary>${startBoundary}</StartBoundary>`,
    '      <Enabled>true</Enabled>',
    '    </TimeTrigger>',
    '    <SessionStateChangeTrigger>',
    '      <Enabled>true</Enabled>',
    '      <StateChange>SessionUnlock</StateChange>',
    `      <UserId>${xmlEsc(principalId)}</UserId>`,
    '    </SessionStateChangeTrigger>',
    '  </Triggers>',
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>wscript.exe</Command>',
    `      <Arguments>//B //NoLogo &quot;${xmlEsc(localVbsFile)}&quot;</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');

  const tmpXmlPath = join(tmpdir(), `ag-plugin-hub-task-${process.pid}.xml`);
  let registered = false;
  let started = false;
  let error = null;

  try {
    writeFileSync(tmpXmlPath, taskXml, 'utf16le');
    const createRes = spawnSync('schtasks', ['/Create', '/TN', TASK_NAME, '/XML', tmpXmlPath, '/F'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    if (createRes.status === 0) {
      registered = true;
      const runRes = spawnSync('schtasks', ['/Run', '/TN', TASK_NAME], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      started = runRes.status === 0;
      if (!started) {
        error = String(runRes.stderr || runRes.stdout || '').trim() || `schtasks /Run exited ${runRes.status}`;
      }
    } else {
      error = String(createRes.stderr || createRes.stdout || '').trim() || `schtasks /Create exited ${createRes.status}`;
    }
  } catch (err) {
    error = String(err?.message || err);
  } finally {
    try {
      if (existsSync(tmpXmlPath)) unlinkSync(tmpXmlPath);
    } catch {}
  }

  return { registered, started, taskName: TASK_NAME, vbsPath: localVbsFile, error };
}

function deployRuntimeFiles(targetDir) {
  const runtimeDir = join(targetDir, RUNTIME_DIR_NAME);
  if (!existsSync(runtimeDir)) mkdirSync(runtimeDir, { recursive: true });
  for (const fname of ['server.mjs', 'core.mjs', 'package.json']) {
    const src = join(HUB_DIR, fname);
    if (existsSync(src)) {
      writeAtomic(join(runtimeDir, fname), readFileSync(src, 'utf8'));
    }
  }
  return runtimeDir;
}

export function getPluginStatus({ targetDir = DEFAULT_TARGET_DIR, sidecarDir = DEFAULT_SIDECAR_DIR } = {}) {
  const jsPath = join(targetDir, 'custom.js');
  const cssPath = join(targetDir, 'custom.css');
  const jsText = existsSync(jsPath) ? readFileSync(jsPath, 'utf8') : '';
  const cssText = existsSync(cssPath) ? readFileSync(cssPath, 'utf8') : '';
  const sidecarPath = join(sidecarDir, 'sidecar.json');
  const hubCfgPath = join(targetDir, 'ecosystem-hub-config.json');
  const runtimeDir = join(targetDir, RUNTIME_DIR_NAME);
  const runtimeInstalled =
    existsSync(join(runtimeDir, 'server.mjs')) && existsSync(join(runtimeDir, 'core.mjs'));
  return {
    version: PACKAGE_VERSION,
    platformSupported: process.platform === 'win32',
    targetDir,
    jsPath,
    cssPath,
    jsInstalled: hasPluginBlock(jsText),
    cssInstalled: hasPluginBlock(cssText),
    runtimeDir,
    runtimeInstalled,
    sidecarRegistered: existsSync(sidecarPath),
    sidecarPath,
    configExists: existsSync(hubCfgPath),
    ...queryWindowsKeepAliveTask(targetDir),
    ...readConfigFlags(targetDir),
  };
}

export function installPlugin({
  targetDir = DEFAULT_TARGET_DIR,
  sidecarDir = DEFAULT_SIDECAR_DIR,
  skipKeepAlive = false,
} = {}) {
  const srcJsPath = join(HUB_DIR, 'plugin-hub.js');
  const srcCssPath = join(HUB_DIR, 'plugin-hub.css');
  if (!existsSync(srcJsPath) || !existsSync(srcCssPath)) {
    throw new Error(`Hub source files missing in ${HUB_DIR}`);
  }

  const hubCfg = ensureHubConfig(targetDir);
  const srcJs = readFileSync(srcJsPath, 'utf8')
    .replace(/__HUB_PORT__/g, String(hubCfg.port))
    .replace(/__HUB_TOKEN__/g, hubCfg.token);
  const srcCss = readFileSync(srcCssPath, 'utf8');

  const dstJsPath = join(targetDir, 'custom.js');
  const dstCssPath = join(targetDir, 'custom.css');
  const prevJs = existsSync(dstJsPath) ? readFileSync(dstJsPath, 'utf8') : '';
  const prevCss = existsSync(dstCssPath) ? readFileSync(dstCssPath, 'utf8') : '';

  const nextJs = upsertPluginBlock(prevJs, srcJs);
  const nextCss = upsertPluginBlock(prevCss, srcCss);
  writeAtomic(dstJsPath, nextJs);
  writeAtomic(dstCssPath, nextCss);

  if (!skipKeepAlive && process.platform === 'win32') {
    stopRunningHubServerProcesses();
  }
  const runtimeDir = deployRuntimeFiles(targetDir);

  const sidecarPath = join(sidecarDir, 'sidecar.json');
  const sidecarJson = {
    display_name: 'Chuanban Plugin Radar',
    description: 'Local loopback helper for checking and selectively updating chuanban community plugins.',
    command: process.execPath,
    args: [join(runtimeDir, 'server.mjs')],
    restart_policy: 'always',
  };
  writeAtomic(sidecarPath, `${JSON.stringify(sidecarJson, null, 2)}\n`);

  const keepAliveTask = skipKeepAlive
    ? { registered: false, started: false, taskName: TASK_NAME, vbsPath: null, error: null }
    : registerWindowsKeepAliveTask(targetDir, runtimeDir);

  return {
    ok: true,
    action: 'install',
    version: PACKAGE_VERSION,
    platformSupported: process.platform === 'win32',
    targetDir,
    runtimeDir,
    runtimeInstalled: true,
    port: hubCfg.port,
    jsChanged: nextJs !== prevJs,
    cssChanged: nextCss !== prevCss,
    sidecarPath,
    keepAliveTask,
    ...readConfigFlags(targetDir),
  };
}

export function uninstallPlugin({
  targetDir = DEFAULT_TARGET_DIR,
  sidecarDir = DEFAULT_SIDECAR_DIR,
  skipKeepAlive = false,
} = {}) {
  const dstJsPath = join(targetDir, 'custom.js');
  const dstCssPath = join(targetDir, 'custom.css');
  let jsRemoved = false;
  let cssRemoved = false;
  let sidecarRemoved = false;
  let runtimeRemoved = false;
  let taskRemoved = false;
  let vbsRemoved = false;

  if (existsSync(dstJsPath)) {
    const res = removePluginBlock(readFileSync(dstJsPath, 'utf8'));
    if (res.removed) {
      writeAtomic(dstJsPath, res.text);
      jsRemoved = true;
    }
  }
  if (existsSync(dstCssPath)) {
    const res = removePluginBlock(readFileSync(dstCssPath, 'utf8'));
    if (res.removed) {
      writeAtomic(dstCssPath, res.text);
      cssRemoved = true;
    }
  }
  if (!skipKeepAlive && process.platform === 'win32') {
    const delRes = spawnSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    });
    taskRemoved = delRes.status === 0;
    stopRunningHubServerProcesses();
  }
  if (existsSync(sidecarDir)) {
    sidecarRemoved = moveToRecycleBinSync(sidecarDir);
  }
  const runtimeDir = join(targetDir, RUNTIME_DIR_NAME);
  if (existsSync(runtimeDir)) {
    runtimeRemoved = moveToRecycleBinSync(runtimeDir);
  }
  const vbsPath = join(targetDir, VBS_FILENAME);
  if (existsSync(vbsPath)) {
    vbsRemoved = moveToRecycleBinSync(vbsPath);
  }
  return {
    ok: true,
    action: 'uninstall',
    targetDir,
    jsRemoved,
    cssRemoved,
    sidecarRemoved,
    runtimeRemoved,
    taskRemoved,
    vbsRemoved,
  };
}

function parseArgs(argv) {
  const args = argv.slice(2);
  let cmd = 'status';
  let targetDir = DEFAULT_TARGET_DIR;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === 'install' || a === 'uninstall' || a === 'status') cmd = a;
    else if (a === '--json') json = true;
    else if (a === '--target-dir' && args[i + 1]) targetDir = resolve(args[++i]);
  }
  return { cmd, targetDir, json };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { cmd, targetDir, json } = parseArgs(process.argv);
  const result =
    cmd === 'install'
      ? installPlugin({ targetDir })
      : cmd === 'uninstall'
        ? uninstallPlugin({ targetDir })
        : getPluginStatus({ targetDir });
  console.log(JSON.stringify(result, null, json ? 2 : 2));
}
