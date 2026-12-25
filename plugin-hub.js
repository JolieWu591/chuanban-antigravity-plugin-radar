(() => {
  const HUB_PORT = Number('__HUB_PORT__') || 47891;
  const HUB_TOKEN = '__HUB_TOKEN__';
  const HUB_URL = `http://127.0.0.1:${HUB_PORT}`;
  const KNOWN_REPOS = [
    'ghang/ghang-antigravity-local-ui',
    'guiyulou/guiyulou-antigravity-sidebar',
    'wysxxx/antigravity-sidebar-enhance',
    'joliewu591/chuanban-antigravity-plugin-radar',
    'joliewu591/chuanban-plugin-hub',
  ];
  const SELF_MANAGED_ROW_SELECTORS = {
    'chuanban-diag': '[data-ag-diag-update-row="1"]',
  };

  const state = {
    loading: false,
    drawerOpen: false,
    updatingIds: new Set(),
    updateMessages: {},
    copiedKey: '',
    sidecarOnline: true,
    data: null,
    error: '',
  };

  let mountTimer = null;
  let observer = null;
  let langObserver = null;
  let lastTriggerAt = 0;
  let lastSelfManagedSig = '';

  function getSelfManagedIds(card = null) {
    const root = card || document;
    const ids = new Set();
    for (const [id, sel] of Object.entries(SELF_MANAGED_ROW_SELECTORS)) {
      if (root && typeof root.querySelector === 'function' && root.querySelector(sel)) {
        ids.add(id);
      }
    }
    return ids;
  }

  function getSelfManagedSig(card = null) {
    return [...getSelfManagedIds(card)].sort().join(',');
  }

  function isEnglish() {
    const lang = (document.documentElement.getAttribute('data-ag-lang') || document.documentElement.dataset.agLang || '').toLowerCase();
    return lang === 'en';
  }

  function t(zh, en) {
    return isEnglish() ? en : zh;
  }

  async function hubRequest(path, method = 'GET', body = null) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 16000);
    try {
      const opts = {
        method,
        signal: ac.signal,
        headers: {
          'X-Plugin-Hub-Token': HUB_TOKEN,
        },
      };
      if (body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      const res = await fetch(`${HUB_URL}${path}`, opts);
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      state.sidecarOnline = true;
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function parseReadmePluginsBrowser(readmeText) {
    const src = String(readmeText || '').replace(/\r\n/g, '\n');
    const sec = src.match(/^##\s+[^\n]*社区衍生[^\n]*$/m) || src.match(/^##\s+[^\n]*社区[^\n]*插件[^\n]*$/m);
    if (!sec || typeof sec.index !== 'number') return [];
    const rest = src.slice(sec.index + sec[0].length);
    const nextH2 = rest.search(/\n##\s+/);
    const body = nextH2 >= 0 ? rest.slice(0, nextH2) : rest;
    const matches = [...body.matchAll(/^###\s+(\d+)\\?\.\s+(.+)$/gm)];
    const out = [];
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const block = body.slice(m.index + m[0].length, i + 1 < matches.length ? matches[i + 1].index : body.length).trim();
      const gh = [...`${m[2]}\n${block}`.matchAll(/https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/g)];
      let repo = '';
      let url = '';
      for (const g of gh) {
        const cand = g[1].replace(/\.git$/i, '');
        if (cand.toLowerCase() !== 'anarcadia/chuanban-antigravity-theme-patch') {
          repo = cand;
          url = `https://github.com/${cand}`;
          break;
        }
      }
      if (!repo) {
        const bt = [...m[2].matchAll(/`([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)`/g)];
        for (const b of bt) {
          const cand = b[1].replace(/\.git$/i, '');
          if (cand.toLowerCase() !== 'anarcadia/chuanban-antigravity-theme-patch') {
            repo = cand;
            url = `https://github.com/${cand}`;
            break;
          }
        }
      }
      const title = m[2].split(/\s+[—-]{1,2}\s+/)[0].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim();
      out.push({ index: Number(m[1]), title, repo, url, summary: '', sectionText: `${m[2]}\n${block}` });
    }
    return out;
  }

  async function browserFallbackCheck(prevData = null) {
    const [cbRes, gScRes, gRmRes] = await Promise.allSettled([
      fetch('https://raw.githubusercontent.com/Anarcadia/chuanban-antigravity-theme-patch/main/README.md').then((r) => r.text()),
      fetch('https://raw.githubusercontent.com/guiyulou/guiyulou-antigravity-sidebar/main/guiyulou-antigravity-sidebar/sidecars/doc-pane/sidecar.json').then((r) => r.text()),
      fetch('https://raw.githubusercontent.com/guiyulou/guiyulou-antigravity-sidebar/main/README.md').then((r) => r.text()),
    ]);
    const cbText = cbRes.status === 'fulfilled' ? cbRes.value : '';
    const gSc = gScRes.status === 'fulfilled' ? gScRes.value : '';
    const gRm = gRmRes.status === 'fulfilled' ? gRmRes.value : '';
    const prevInstalled = Array.isArray(prevData?.installedPlugins) ? prevData.installedPlugins : [];
    const prevDismissed = prevData?.dismissed
      ? {
          newPlugins: Array.isArray(prevData.dismissed.newPlugins) ? [...prevData.dismissed.newPlugins] : [],
          plugin2WinReason: String(prevData.dismissed.plugin2WinReason || ''),
        }
      : { newPlugins: [], plugin2WinReason: '' };
    const parsed = parseReadmePluginsBrowser(cbText);
    const known = new Set([
      ...KNOWN_REPOS,
      ...prevInstalled.map((p) => String(p?.repo || '').toLowerCase()).filter(Boolean),
    ]);
    const newItems = parsed.filter((p) => p.repo && !known.has(p.repo.toLowerCase()));
    let p2Status = 'unsupported';
    let p2Reason = '仍仅原生支持 macOS / Linux';
    try {
      const sc = gSc ? JSON.parse(gSc) : {};
      const cmd = String(sc.command || '');
      const sidecarWin = Boolean(cmd && !/^(\/bin\/sh|sh|\/bin\/bash|bash)$/i.test(cmd));
      const rmWin = Boolean(gRm && !/还没有在\s*Windows\s*上实测|改成适合\s*Windows/i.test(gRm) && /Windows/i.test(gRm));
      if (sidecarWin && rmWin) {
        p2Status = 'supported';
        p2Reason = `sidecar.json 已改为 ${cmd}，且 README 已支持 Windows`;
      } else if (sidecarWin || rmWin) {
        p2Status = 'partial';
        p2Reason = sidecarWin ? `sidecar.json 已改为 ${cmd}` : 'README 已更新 Windows 描述';
      }
    } catch {}
    return {
      checkedAt: new Date().toISOString(),
      installedPlugins: prevInstalled,
      plugin2Windows: { status: p2Status, reason: p2Reason },
      newPlugins: { totalListed: parsed.length, items: newItems },
      dismissed: prevDismissed,
      lastError: null,
    };
  }

  async function loadInitialState() {
    if (state.data || state.loading) return;
    try {
      const res = await hubRequest('/api/state');
      state.data = res.state;
      renderAllRows();
    } catch {
      state.sidecarOnline = false;
      renderAllRows();
    }
  }

  async function runEcosystemCheck() {
    const now = Date.now();
    if (state.loading || now - lastTriggerAt < 800) return;
    lastTriggerAt = now;
    state.loading = true;
    state.error = '';
    renderAllRows();
    try {
      const res = await hubRequest('/api/check', 'POST', {});
      state.data = res.state;
      const summary = summarizeState(state.data);
      if (summary.hasActionable) state.drawerOpen = true;
    } catch (err) {
      state.sidecarOnline = false;
      try {
        state.data = await browserFallbackCheck(state.data);
        const summary = summarizeState(state.data);
        if (summary.hasActionable) state.drawerOpen = true;
      } catch (e2) {
        state.error = String(e2?.message || err?.message || err);
      }
    } finally {
      state.loading = false;
      renderAllRows();
    }
  }

  async function runUpdate(ids) {
    if (!ids.length) return;
    for (const id of ids) {
      state.updatingIds.add(id);
      state.updateMessages[id] = '';
    }
    renderAllRows();
    try {
      const res = await hubRequest('/api/update', 'POST', { ids });
      if (res.state) state.data = res.state;
      for (const r of res.results || []) {
        state.updateMessages[r.id] = r.ok
          ? t('已更新 · 2.5s 自动生效', 'Updated · hot-reloading in 2.5s')
          : `${t('失败', 'Failed')}: ${r.error}`;
      }
    } catch (err) {
      for (const id of ids) {
        state.updateMessages[id] = String(err?.message || err);
      }
    } finally {
      for (const id of ids) state.updatingIds.delete(id);
      renderAllRows();
    }
  }

  async function dismissItem(kind, key) {
    try {
      if (state.sidecarOnline) {
        const res = await hubRequest('/api/dismiss', 'POST', { kind, key, dismissed: true });
        if (res.state) state.data = res.state;
      } else if (state.data) {
        if (kind === 'new-plugin') state.data.dismissed.newPlugins.push(key);
        if (kind === 'plugin2-win') state.data.dismissed.plugin2WinReason = key;
      }
    } catch {}
    renderAllRows();
  }

  function copyText(key, text) {
    try {
      navigator.clipboard?.writeText(text);
    } catch {}
    state.copiedKey = key;
    renderAllRows();
    setTimeout(() => {
      if (state.copiedKey === key) {
        state.copiedKey = '';
        renderAllRows();
      }
    }, 1800);
  }

  function summarizeState(data, selfManagedIds = new Set()) {
    if (!data) {
      return {
        installedCount: 0,
        visibleInstalled: [],
        updatesCount: 0,
        newCount: 0,
        activeNew: [],
        p2WinReady: false,
        hasActionable: false,
      };
    }
    const allInstalled = data.installedPlugins || [];
    const installedRepos = new Set(allInstalled.map((p) => String(p.repo || '').toLowerCase()).filter(Boolean));
    const visibleInstalled = allInstalled.filter((p) => p.enabled === false || !selfManagedIds.has(p.id));
    const updatesCount = visibleInstalled.filter((p) => p.hasUpdate).length;
    const dismissedNew = new Set(data.dismissed?.newPlugins || []);
    const activeNew = (data.newPlugins?.items || []).filter(
      (p) => !dismissedNew.has(p.repo) && !installedRepos.has(String(p.repo || '').toLowerCase())
    );
    const p2 = data.plugin2Windows || { status: 'unsupported', reason: '' };
    const p2Active =
      p2.status !== 'unsupported' &&
      (data.dismissed?.plugin2WinReason || '') !== `${p2.status}:${p2.reason}`;
    return {
      installedCount: visibleInstalled.length,
      visibleInstalled,
      updatesCount,
      newCount: activeNew.length,
      activeNew,
      p2WinReady: p2Active,
      hasActionable: updatesCount > 0 || activeNew.length > 0 || p2Active,
    };
  }

  function formatTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return iso;
    }
  }

  function renderDrawerContent(drawer, selfManagedIds = new Set()) {
    drawer.innerHTML = '';
    if (!state.drawerOpen) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;

    const d = state.data;
    const summary = summarizeState(d, selfManagedIds);
    const wrap = document.createElement('div');
    wrap.className = 'ag-ph-sections';

    // === Section 1: 已装插件更新检测与选择性原地更新 ===
    const sec1 = document.createElement('div');
    sec1.className = 'ag-ph-sec';
    const installed = summary.visibleInstalled || [];
    const h1 = document.createElement('div');
    h1.className = 'ag-ph-sec-head';
    h1.textContent = installed.length
      ? t(`1. 已装插件更新（共 ${installed.length} 个）`, `1. Installed Plugins (${installed.length})`)
      : t('1. 已装插件更新', '1. Installed Plugins');
    sec1.appendChild(h1);

    const updatable = installed.filter((p) => p.hasUpdate && p.canHubUpdate !== false);
    if (!state.sidecarOnline && installed.length === 0) {
      const fb = document.createElement('div');
      fb.className = 'ag-ph-muted';
      fb.textContent = t(
        '本地助手未运行，可在终端运行 schtasks /Run /TN ChuanbanPluginHubDaemon 启动，或复制下方手动更新命令。',
        'Local helper offline. Run `schtasks /Run /TN ChuanbanPluginHubDaemon` or copy the manual update command below.'
      );
      sec1.appendChild(fb);
      const copyCmd = document.createElement('button');
      copyCmd.type = 'button';
      copyCmd.className = 'ag-patch-update-btn';
      copyCmd.textContent =
        state.copiedKey === 'manual-upd' ? t('已复制更新命令', 'Copied') : t('复制手动更新命令', 'Copy Update Command');
      copyCmd.addEventListener('click', () =>
        copyText(
          'manual-upd',
          'git -C "$HOME\\.gemini\\antigravity\\scratch\\ghang-antigravity-local-ui" pull; node "$HOME\\.gemini\\antigravity\\scratch\\ghang-antigravity-local-ui\\install.mjs" install --with-quota-pro --json; git -C "$HOME\\.gemini\\antigravity\\scratch\\antigravity-sidebar-enhance" pull; node "$HOME\\.gemini\\antigravity\\scratch\\antigravity-sidebar-enhance\\install.mjs" install --json'
        )
      );
      sec1.appendChild(copyCmd);
    } else if (installed.length === 0) {
      const empty1 = document.createElement('div');
      empty1.className = 'ag-ph-muted';
      empty1.textContent = t('点击「检查更新」开始检测本地插件。', 'Click Check Updates to scan local plugins.');
      sec1.appendChild(empty1);
    } else {
      for (const p of installed) {
        const item = document.createElement('div');
        item.className = 'ag-ph-item';
        const rowTop = document.createElement('div');
        rowTop.className = 'ag-ph-item-top';

        const canHubUpd = p.canHubUpdate !== false;
        const left = document.createElement('label');
        left.className = 'ag-ph-item-title';
        if (p.hasUpdate && canHubUpd) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = true;
          cb.dataset.agPhSelect = p.id;
          left.appendChild(cb);
        }
        const nameSpan = document.createElement('span');
        nameSpan.textContent = t(p.name, p.nameEn || p.name);
        left.appendChild(nameSpan);

        if (p.installType === 'native' && p.enabled === false) {
          const statePill = document.createElement('span');
          statePill.className = 'ag-patch-ver-badge is-ignored ag-ph-state-pill';
          statePill.textContent = t('已禁用', 'Disabled');
          left.appendChild(statePill);
        }

        const verBadge = document.createElement('span');
        verBadge.className = `ag-patch-ver-badge ${p.hasUpdate ? 'is-available' : p.error ? 'is-ignored' : 'is-ok'}`;
        if (p.hasUpdate) {
          verBadge.textContent =
            p.installType === 'native'
              ? `${p.localShort} → ${p.remoteShort}`
              : `${p.localShort} → ${p.remoteShort} (+${p.behindCount})`;
        } else if (p.error) {
          verBadge.textContent = t('检测失败', 'Error');
        } else if (p.installType !== 'native' && p.mounted && p.repoExists === false) {
          verBadge.textContent = t('已挂载 · 无本地仓', 'Mounted · No local clone');
        } else {
          verBadge.textContent = `${p.localShort || 'ok'} · ${t('已是最新', 'Up to date')}`;
        }
        left.appendChild(verBadge);
        rowTop.appendChild(left);

        const rightBtns = document.createElement('div');
        rightBtns.className = 'ag-ph-item-actions';
        if (p.hasUpdate) {
          if (canHubUpd) {
            const updBtn = document.createElement('button');
            updBtn.type = 'button';
            updBtn.className = 'ag-patch-update-btn ag-patch-update-btn--primary';
            updBtn.disabled = state.updatingIds.has(p.id);
            updBtn.textContent = state.updatingIds.has(p.id) ? t('更新中…', 'Updating…') : t('更新', 'Update');
            updBtn.addEventListener('click', () => runUpdate([p.id]));
            rightBtns.appendChild(updBtn);
          } else {
            const relLink = document.createElement('a');
            relLink.className = 'ag-patch-update-btn';
            relLink.href = p.releaseUrl || p.url;
            relLink.target = '_blank';
            relLink.rel = 'noopener noreferrer';
            relLink.textContent = t('发行说明', 'Releases');
            rightBtns.appendChild(relLink);

            const cpUpd = document.createElement('button');
            cpUpd.type = 'button';
            cpUpd.className = 'ag-patch-update-btn ag-patch-update-btn--primary';
            cpUpd.textContent =
              state.copiedKey === `upd-${p.id}` ? t('已复制', 'Copied') : t('复制更新指令', 'Copy Update Prompt');
            cpUpd.addEventListener('click', () =>
              copyText(
                `upd-${p.id}`,
                `请帮我审阅并更新原生社区插件 ${p.repo} 至 ${p.remoteShort}（${p.releaseUrl || p.url}）。`
              )
            );
            rightBtns.appendChild(cpUpd);
          }
        } else if (p.installType !== 'native' && p.mounted && p.repoExists === false && !p.error) {
          const cpUpd = document.createElement('button');
          cpUpd.type = 'button';
          cpUpd.className = 'ag-patch-update-btn';
          cpUpd.textContent =
            state.copiedKey === `upd-${p.id}` ? t('已复制', 'Copied') : t('复制更新指令', 'Copy Update Prompt');
          cpUpd.addEventListener('click', () =>
            copyText(
              `upd-${p.id}`,
              `请帮我检查并更新船板社区插件 ${p.repo}（${p.url}）。`
            )
          );
          rightBtns.appendChild(cpUpd);
        }
        rowTop.appendChild(rightBtns);
        item.appendChild(rowTop);

        if (p.hasUpdate && Array.isArray(p.pendingCommits) && p.pendingCommits.length) {
          const cl = document.createElement('ul');
          cl.className = 'ag-ph-commits';
          for (const c of p.pendingCommits.slice(0, 4)) {
            const li = document.createElement('li');
            li.textContent = c;
            cl.appendChild(li);
          }
          item.appendChild(cl);
        } else if (p.error) {
          const errDiv = document.createElement('div');
          errDiv.className = 'ag-ph-muted';
          errDiv.textContent = p.error;
          item.appendChild(errDiv);
        } else if (p.note || p.noteEn) {
          const noteDiv = document.createElement('div');
          noteDiv.className = 'ag-ph-muted';
          noteDiv.textContent = t(p.note || p.noteEn, p.noteEn || p.note);
          item.appendChild(noteDiv);
        }

        if (state.updateMessages[p.id]) {
          const msg = document.createElement('div');
          msg.className = 'ag-ph-msg';
          msg.textContent = state.updateMessages[p.id];
          item.appendChild(msg);
        }
        sec1.appendChild(item);
      }

      if (updatable.length >= 2) {
        const batchWrap = document.createElement('div');
        batchWrap.className = 'ag-ph-batch';
        const batchBtn = document.createElement('button');
        batchBtn.type = 'button';
        batchBtn.className = 'ag-patch-update-btn ag-patch-update-btn--primary';
        batchBtn.textContent = t('更新所选插件', 'Update Selected');
        batchBtn.addEventListener('click', () => {
          const selected = [...sec1.querySelectorAll('input[data-ag-ph-select]:checked')].map((x) => x.dataset.agPhSelect);
          runUpdate(selected);
        });
        batchWrap.appendChild(batchBtn);
        sec1.appendChild(batchWrap);
      }
    }
    wrap.appendChild(sec1);

    // === Section 2: 插件 2（guiyulou-antigravity-sidebar）Windows 支持监测 ===
    const sec2 = document.createElement('div');
    sec2.className = 'ag-ph-sec';
    const h2 = document.createElement('div');
    h2.className = 'ag-ph-sec-head';
    h2.textContent = t('2. 插件 2（guiyulou 侧边栏）Windows 支持监测', '2. Plugin 2 (guiyulou sidebar) Windows Support');
    sec2.appendChild(h2);

    const p2 = d?.plugin2Windows || { status: 'unsupported', reason: t('尚未检查', 'Not checked yet') };
    const p2Row = document.createElement('div');
    p2Row.className = 'ag-ph-item-top';
    const p2Badge = document.createElement('span');
    p2Badge.className = `ag-patch-ver-badge ${
      p2.status === 'supported' ? 'is-available' : p2.status === 'partial' ? 'is-available' : 'is-ignored'
    }`;
    p2Badge.textContent =
      p2.status === 'supported'
        ? t('已支持 Windows！可安装', 'Windows Supported!')
        : p2.status === 'partial'
          ? t('检测到 Windows 适配变化', 'Partial Windows Changes')
          : t('暂未原生支持 Windows', 'No Native Windows Yet');
    p2Row.appendChild(p2Badge);

    const p2Actions = document.createElement('div');
    p2Actions.className = 'ag-ph-item-actions';
    if (p2.status !== 'unsupported') {
      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'ag-patch-update-btn ag-patch-update-btn--primary';
      cpBtn.textContent = state.copiedKey === 'p2-install' ? t('已复制指令', 'Copied') : t('复制给 Agent 安装', 'Copy Install Prompt');
      cpBtn.addEventListener('click', () =>
        copyText(
          'p2-install',
          '请按船板主题补丁 README 的扩展说明，帮我检查并安装 guiyulou/guiyulou-antigravity-sidebar 右侧栏插件。'
        )
      );
      p2Actions.appendChild(cpBtn);

      const ignBtn = document.createElement('button');
      ignBtn.type = 'button';
      ignBtn.className = 'ag-patch-update-btn ag-patch-update-btn--ghost';
      ignBtn.textContent = t('忽略', 'Dismiss');
      ignBtn.addEventListener('click', () => dismissItem('plugin2-win', `${p2.status}:${p2.reason}`));
      p2Actions.appendChild(ignBtn);
    }
    const openP2 = document.createElement('a');
    openP2.className = 'ag-patch-update-btn';
    openP2.href = 'https://github.com/guiyulou/guiyulou-antigravity-sidebar';
    openP2.target = '_blank';
    openP2.rel = 'noopener noreferrer';
    openP2.textContent = t('仓库', 'Repo');
    p2Actions.appendChild(openP2);
    p2Row.appendChild(p2Actions);
    sec2.appendChild(p2Row);

    const p2Desc = document.createElement('div');
    p2Desc.className = 'ag-ph-muted';
    p2Desc.textContent = p2.reason || '';
    sec2.appendChild(p2Desc);
    wrap.appendChild(sec2);

    // === Section 3: 社区新插件发现 ===
    const sec3 = document.createElement('div');
    sec3.className = 'ag-ph-sec';
    const h3 = document.createElement('div');
    h3.className = 'ag-ph-sec-head';
    h3.textContent = t('3. 社区新插件发现', '3. New Community Plugins');
    sec3.appendChild(h3);

    const activeNew = summary.activeNew || [];
    if (activeNew.length === 0) {
      const noNew = document.createElement('div');
      noNew.className = 'ag-ph-muted';
      const total = d?.newPlugins?.totalListed ?? KNOWN_REPOS.length;
      noNew.textContent = t(`主仓 README 当前收录 ${total} 个社区插件，暂无新增。`, `README lists ${total} plugins; no new additions.`);
      sec3.appendChild(noNew);
    } else {
      for (const np of activeNew) {
        const item = document.createElement('div');
        item.className = 'ag-ph-item';
        const top = document.createElement('div');
        top.className = 'ag-ph-item-top';

        const titleWrap = document.createElement('div');
        titleWrap.className = 'ag-ph-item-title';
        const b = document.createElement('span');
        b.className = 'ag-patch-ver-badge is-available';
        b.textContent = t('新插件', 'New');
        const nm = document.createElement('span');
        nm.textContent = `${np.title} (${np.repo})`;
        titleWrap.appendChild(b);
        titleWrap.appendChild(nm);
        top.appendChild(titleWrap);

        const acts = document.createElement('div');
        acts.className = 'ag-ph-item-actions';
        const cp = document.createElement('button');
        cp.type = 'button';
        cp.className = 'ag-patch-update-btn ag-patch-update-btn--primary';
        cp.textContent = state.copiedKey === `np-${np.repo}` ? t('已复制', 'Copied') : t('复制给 Agent 安装', 'Copy Prompt');
        cp.addEventListener('click', () =>
          copyText(`np-${np.repo}`, `请帮我审阅并按船板 README 说明安装新社区插件 ${np.repo}（${np.url}）。`)
        );
        acts.appendChild(cp);

        const link = document.createElement('a');
        link.className = 'ag-patch-update-btn';
        link.href = np.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = t('仓库', 'Repo');
        acts.appendChild(link);

        const ig = document.createElement('button');
        ig.type = 'button';
        ig.className = 'ag-patch-update-btn ag-patch-update-btn--ghost';
        ig.textContent = t('忽略', 'Dismiss');
        ig.addEventListener('click', () => dismissItem('new-plugin', np.repo));
        acts.appendChild(ig);

        top.appendChild(acts);
        item.appendChild(top);
        if (np.summary) {
          const desc = document.createElement('div');
          desc.className = 'ag-ph-muted';
          desc.textContent = np.summary;
          item.appendChild(desc);
        }
        sec3.appendChild(item);
      }
    }
    wrap.appendChild(sec3);

    drawer.appendChild(wrap);
  }

  function computeRenderSig(selfManagedSig = '') {
    return JSON.stringify({
      lang: isEnglish() ? 'en' : 'zh',
      loading: state.loading,
      drawerOpen: state.drawerOpen,
      sidecarOnline: state.sidecarOnline,
      error: state.error,
      copiedKey: state.copiedKey,
      updating: [...state.updatingIds].sort(),
      updateMessages: state.updateMessages,
      selfManaged: selfManagedSig,
      data: state.data,
    });
  }

  function renderRowOnCard(card) {
    const updateRow = card.querySelector('[data-ag-patch-update-row="1"]');
    if (!updateRow) return;
    const updateDrawer = card.querySelector('[data-ag-patch-update-drawer="1"]');
    const anchor = updateDrawer && updateDrawer.parentElement === card ? updateDrawer : updateRow;

    let row = card.querySelector('[data-ag-plugin-hub-row="1"]');
    let drawer = card.querySelector('[data-ag-plugin-hub-drawer="1"]');
    if (!row) {
      row = document.createElement('div');
      row.setAttribute('data-ag-plugin-hub-row', '1');
      row.setAttribute('data-ag-plugin-ui', '1');
      row.setAttribute('data-ag-no-i18n', '1');
      card.insertBefore(row, anchor.nextSibling);
    } else if (row.parentElement !== card || anchor.nextSibling !== row) {
      card.insertBefore(row, anchor.nextSibling);
    }
    if (!drawer) {
      drawer = document.createElement('div');
      drawer.setAttribute('data-ag-plugin-hub-drawer', '1');
      drawer.setAttribute('data-ag-plugin-ui', '1');
      drawer.setAttribute('data-ag-no-i18n', '1');
      card.insertBefore(drawer, row.nextSibling);
    } else if (drawer.parentElement !== card || row.nextSibling !== drawer) {
      card.insertBefore(drawer, row.nextSibling);
    }

    const selfManagedIds = getSelfManagedIds(card);
    const selfManagedSig = [...selfManagedIds].sort().join(',');
    lastSelfManagedSig = selfManagedSig;

    const sig = computeRenderSig(selfManagedSig);
    if (row.getAttribute('data-ag-ph-sig') === sig) return;
    row.setAttribute('data-ag-ph-sig', sig);

    const baseRowClass =
      (updateRow.className || '').replace(/\bag-patch-update-row--stacked\b/g, '').trim() ||
      'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center';
    row.className = `${baseRowClass} ag-ph-row`;
    row.innerHTML = '';

    const summary = summarizeState(state.data, selfManagedIds);
    if (summary.hasActionable) row.setAttribute('data-ag-update-state', 'available');
    else row.removeAttribute('data-ag-update-state');

    const leftCol = document.createElement('div');
    leftCol.className = 'ag-patch-update-left flex-1 flex flex-col gap-0.5';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ag-patch-update-title-wrap';
    const lbl = document.createElement('span');
    lbl.className = 'ag-patch-update-label';
    lbl.textContent = t('社区插件生态', 'Community Plugins');
    titleWrap.appendChild(lbl);

    const badge = document.createElement('span');
    if (state.loading) {
      badge.className = 'ag-patch-ver-badge is-ignored';
      badge.textContent = t('检查中…', 'Checking…');
    } else if (!state.data) {
      badge.className = 'ag-patch-ver-badge is-ignored';
      badge.textContent = t('未检查（随「检查更新」联动）', 'Not checked yet');
    } else if (summary.hasActionable) {
      badge.className = 'ag-patch-ver-badge is-available';
      const parts = [];
      if (summary.updatesCount > 0) parts.push(t(`${summary.updatesCount} 个插件可更新`, `${summary.updatesCount} update(s)`));
      if (summary.p2WinReady) parts.push(t('插件 2 支持 Windows', 'Plugin 2 Windows Ready'));
      if (summary.newCount > 0) parts.push(t(`${summary.newCount} 个新插件`, `${summary.newCount} new`));
      badge.textContent = parts.join(' · ');
    } else {
      const cnt = summary.installedCount || 0;
      badge.className = 'ag-patch-ver-badge is-ok';
      badge.textContent = t(`已装 ${cnt} 个插件 · 均是最新`, `${cnt} installed · Up to date`);
    }
    titleWrap.appendChild(badge);
    leftCol.appendChild(titleWrap);

    const desc = document.createElement('div');
    desc.className = 'ag-patch-update-desc';
    if (state.error) {
      desc.textContent = `${t('检查异常', 'Check error')}: ${state.error}`;
    } else if (state.data?.checkedAt) {
      const tStr = formatTime(state.data.checkedAt);
      const p2 = state.data.plugin2Windows?.status === 'unsupported' ? t('插件2暂未支持Win', 'Plugin 2: no Win') : t('插件2有Win动态', 'Plugin 2: Win update');
      desc.textContent = `${t('上次检查', 'Last checked')}: ${tStr} · ${p2}`;
    } else {
      desc.textContent = t('点击「仅查插件」或「检查更新」扫描本地插件', 'Click Check Plugins to scan installed plugins');
    }
    leftCol.appendChild(desc);

    const rightCol = document.createElement('div');
    rightCol.className = 'ag-patch-update-right shrink-0 flex items-center gap-1.5';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ag-patch-update-btn';
    toggleBtn.textContent = state.drawerOpen ? t('收起详情', 'Hide') : t('展开详情', 'Details');
    toggleBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      state.drawerOpen = !state.drawerOpen;
      renderAllRows();
    });
    rightCol.appendChild(toggleBtn);

    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'ag-patch-update-btn';
    checkBtn.disabled = state.loading;
    checkBtn.textContent = state.loading ? t('检查中…', 'Checking…') : t('仅查插件', 'Check Plugins');
    checkBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      runEcosystemCheck();
    });
    rightCol.appendChild(checkBtn);

    row.appendChild(leftCol);
    row.appendChild(rightCol);
    renderDrawerContent(drawer, selfManagedIds);
  }

  function renderAllRows() {
    const rows = document.querySelectorAll('[data-ag-patch-update-row="1"]');
    for (let i = 0; i < rows.length; i++) {
      const card = rows[i].parentElement;
      if (card) renderRowOnCard(card);
    }
  }

  function scheduleMount() {
    if (mountTimer) return;
    mountTimer = setTimeout(() => {
      mountTimer = null;
      if (document.querySelector('[data-ag-patch-update-row="1"]')) {
        if (!state.data && !state.loading) loadInitialState();
        renderAllRows();
      }
    }, 80);
  }

  function isHubNode(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el && el.closest && el.closest('[data-ag-plugin-hub-row="1"], [data-ag-plugin-hub-drawer="1"]'));
  }

  function hasUnmountedTarget() {
    const rows = document.querySelectorAll('[data-ag-patch-update-row="1"]');
    for (let i = 0; i < rows.length; i++) {
      const card = rows[i].parentElement;
      if (card && !card.querySelector('[data-ag-plugin-hub-row="1"]')) return true;
    }
    return false;
  }

  function hasSelfManagedChanged() {
    const row = document.querySelector('[data-ag-patch-update-row="1"]');
    const card = row ? row.parentElement : null;
    return card ? getSelfManagedSig(card) !== lastSelfManagedSig : false;
  }

  function onCaptureClick(ev) {
    const target = ev.target && ev.target.closest ? ev.target.closest('[data-ag-patch-update-row="1"] .ag-patch-update-btn') : null;
    if (!target) return;
    const txt = (target.textContent || '').trim();
    if (/检查更新|Check Updates|更新を確認/i.test(txt)) {
      runEcosystemCheck();
    }
  }

  document.addEventListener('click', onCaptureClick, true);
  observer = new MutationObserver((records) => {
    let externalMutation = false;
    for (let i = 0; i < records.length; i++) {
      if (!isHubNode(records[i].target)) {
        externalMutation = true;
        break;
      }
    }
    if (externalMutation && (hasUnmountedTarget() || hasSelfManagedChanged())) {
      scheduleMount();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleMount();
  }
  langObserver = new MutationObserver(() => renderAllRows());
  langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ag-lang'] });

  window.__agPluginHub = {
    getState: () => state,
    check: runEcosystemCheck,
    isMounted: () => Boolean(document.querySelector('[data-ag-plugin-hub-row="1"]')),
  };

  if (typeof ctx !== 'undefined' && ctx && typeof ctx.onCleanup === 'function') {
    ctx.onCleanup(() => {
      document.removeEventListener('click', onCaptureClick, true);
      if (observer) observer.disconnect();
      if (langObserver) langObserver.disconnect();
      if (mountTimer) clearTimeout(mountTimer);
      document.querySelectorAll('[data-ag-plugin-hub-row="1"], [data-ag-plugin-hub-drawer="1"]').forEach((el) => el.remove());
      delete window.__agPluginHub;
    });
  }
})();
