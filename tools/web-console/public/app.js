const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const VIEW_TITLES = {
  matrix: '项目矩阵与发布指引',
  debugger: '实网采集与 MCP 协议调试',
  radar: 'Apify Store 定量选品雷达',
  scaffold: '新建商业 Actor 脚手架',
};

function notify(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => {
    el.style.display = 'none';
  }, 2200);
}

async function copyText(text, label = '已复制到剪贴板') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      notify(label);
      return;
    }
  } catch {
    // Fallback to execCommand below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = String(text ?? '');
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(ta);
    notify(copied ? label : '复制失败，请手动选择复制');
  } catch {
    notify('复制失败，请手动选择复制');
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return esc(url.href);
  } catch { /* invalid upstream link */ }
  return '#';
}

function switchView(viewId) {
  $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewId));
  $$('.view-panel').forEach((p) => p.classList.toggle('active', p.id === `view-${viewId}`));
}

$$('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

function renderKpiStrip(t) {
  if (!t) return '';
  const healthy = t.totalChargedEvents === 0 || t.estimatedNetMarginPct >= 70;
  return `
    <div class="kpi-strip">
      <div class="kpi-cell">
        <div class="kpi-label">模拟计费事件</div>
        <div class="kpi-val">${t.totalChargedEvents}</div>
        <div class="kpi-sub">拦截异常/空数据: ${t.skippedSanityFailures}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">请求总耗时</div>
        <div class="kpi-val">${t.durationMs} ms</div>
        <div class="kpi-sub">峰值内存: ${t.peakMemoryMb} MB</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">下行网络流量</div>
        <div class="kpi-val">${(t.bytesDownloaded / 1024).toFixed(2)} KB</div>
        <div class="kpi-sub">单条均摊: ${t.kilobytesPerChargedEvent} KB</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">模拟营收 / 开发者80%分成</div>
        <div class="kpi-val">$${t.grossRevenueUsd.toFixed(4)}</div>
        <div class="kpi-sub">净分成: $${t.developerRevenueShareUsd.toFixed(4)}</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">预估净利率 (目标 ≥70%)</div>
        <div class="kpi-val" style="color:${healthy ? 'var(--green-ink)' : 'var(--red-ink)'}">
          ${t.totalChargedEvents > 0 ? `${t.estimatedNetMarginPct.toFixed(2)}%` : '无结果收入'}
        </div>
        <div class="kpi-sub">平台CU及流量成本: $${t.estimatedPlatformUsageCostUsd.toFixed(6)}</div>
      </div>
    </div>
  `;
}

let currentApifyAuth = { loggedIn: false, user: null, maskedToken: null };
let pendingCloudPushSlug = null;
let activeBuildPollTimer = null;
let drawerRevision = 0;
let cachedZhDocs = {};

function getActorZhGuide(actor) {
  const doc = actor?.zhGuide || cachedZhDocs[actor?.slug];
  if (doc) return doc;
  return {
    zhName: actor?.title || actor?.slug || '自定义商业 Actor',
    category: '自定义采集器',
    summary:
      actor?.description ||
      '基于 @factory/actor-core 构建的按结果计费（PPE）数据采集器，内置 Standby MCP 服务接口。',
    inputs: '目标关键词、域名或 URL 列表（详见右侧「配置与SEO」中的输入表单结构）',
    outputs: '经 BillingGuard 校验后的结构化 JSON 数据集记录',
    useCases: 'Apify Store 按结果售卖、n8n/Make 自动化工作流与 AI Agent 调用',
    highlights: '纯 HTTP 免浏览器 · BillingGuard 空数据免结果费 · 内置 /mcp 服务',
  };
}

function renderActorDocBox(guide) {
  return `
    <div class="actor-doc-box">
      <div class="actor-doc-head">
        <span class="actor-zh-name">${esc(guide.zhName)}</span>
        ${guide.category ? `<span class="tag">${esc(guide.category)}</span>` : ''}
        ${guide.mcpTool ? `<span class="mono actor-mcp-pill">MCP工具: ${esc(guide.mcpTool)}</span>` : ''}
      </div>
      <p class="actor-doc-summary">${esc(guide.summary)}</p>
      <div class="actor-doc-grid">
        <div class="actor-doc-item">
          <span class="actor-doc-k">输入什么</span>
          <span class="actor-doc-v">${esc(guide.inputs)}</span>
        </div>
        <div class="actor-doc-item">
          <span class="actor-doc-k">输出什么</span>
          <span class="actor-doc-v">${esc(guide.outputs)}</span>
        </div>
        <div class="actor-doc-item">
          <span class="actor-doc-k">谁会买单</span>
          <span class="actor-doc-v">${esc(guide.useCases)}</span>
        </div>
        <div class="actor-doc-item">
          <span class="actor-doc-k">核心卖点</span>
          <span class="actor-doc-v">${esc(guide.highlights)}</span>
        </div>
      </div>
    </div>
  `;
}

function stopBuildPolling() {
  drawerRevision++;
  if (activeBuildPollTimer) {
    clearTimeout(activeBuildPollTimer);
    activeBuildPollTimer = null;
  }
}

function renderApifyAuthHeader(auth) {
  currentApifyAuth = auth || { loggedIn: false, user: null, maskedToken: null };
  const tag = $('#apifyAuthTag');
  const btn = $('#openAuthModalBtn');
  if (!tag || !btn) return;

  if (currentApifyAuth.loggedIn && currentApifyAuth.user) {
    tag.className = 'tag tag-green';
    tag.innerHTML = `<span class="tag-dot"></span>@${esc(currentApifyAuth.user.username)}`;
    btn.className = 'btn btn-default btn-xs';
    btn.textContent = '账号管理';
  } else {
    tag.className = 'tag';
    tag.innerHTML = '<span class="tag-dot"></span>Apify 未登录';
    btn.className = 'btn btn-primary btn-xs';
    btn.textContent = '登录 Apify';
  }
}

function openAuthModal(pendingSlug = null) {
  pendingCloudPushSlug = pendingSlug;
  const body = $('#authModalBody');
  $('#authModalBackdrop').classList.add('open');

  if (currentApifyAuth.loggedIn && currentApifyAuth.user) {
    const u = currentApifyAuth.user;
    body.innerHTML = `
      <div class="notice notice-ok" style="margin:0">
        <span>当前已连接 Apify 账号：<strong>@${esc(u.username)}</strong> (${esc(u.planId || 'FREE')})</span>
      </div>
      <div style="font-size:12px;color:var(--ink-muted)">
        <div>邮箱：${esc(u.email || '-')}</div>
        <div style="margin-top:4px">本地凭证：<code>~/.apify/auth.json</code> (${esc(currentApifyAuth.maskedToken || '')})，与终端 <code>apify-cli</code> 自动共享登录态。</div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px">
        <button class="btn btn-danger-text btn-xs" id="logoutApifyBtn">退出当前账号</button>
      </div>
    `;
    $('#logoutApifyBtn')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/apify/logout', { method: 'POST' });
        const d = await res.json();
        if (!d.ok) throw new Error(d.error);
        stopBuildPolling();
        renderApifyAuthHeader(d.apifyAuth);
        renderActorsTable(d.actors || []);
        $('#authModalBackdrop').classList.remove('open');
        notify('已退出 Apify 账号');
      } catch (e) {
        notify(`退出失败: ${e.message}`);
      }
    });
    return;
  }

  body.innerHTML = `
    ${
      pendingSlug
        ? `<div class="notice notice-warn" style="margin:0"><span>首次上传 <code>${esc(pendingSlug)}</code> 前，请先粘贴一次您的 Apify API Token，登录成功后将自动继续上传。</span></div>`
        : ''
    }
    <div style="font-size:12.5px;color:var(--ink-secondary);line-height:1.6">
      1. 打开 <a href="https://console.apify.com/settings/integrations" target="_blank" rel="noopener noreferrer" style="color:var(--blue);font-weight:600">Apify Console -> Settings -> Integrations ↗</a><br/>
      2. 复制您的 <strong>Personal API token</strong>（以 <code>apify_api_</code> 开头）粘贴至下方：
    </div>
    <div class="field">
      <label for="apifyTokenInput">Personal API Token</label>
      <input id="apifyTokenInput" type="password" placeholder="apify_api_xxxxxxxxxxxxxxxxxxxx" autocomplete="off" />
    </div>
    <div id="authErrorArea"></div>
    <div style="font-size:11.5px;color:var(--ink-muted)">
      凭证仅保存在您本机 <code>~/.apify/auth.json</code>（权限 600），同时自动打通终端 <code>apify-cli</code> 登录态。
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button class="btn btn-primary" id="submitApifyLoginBtn">验证并登录</button>
    </div>
  `;

  setTimeout(() => $('#apifyTokenInput')?.focus(), 50);

  const doLogin = async () => {
    const tokenVal = $('#apifyTokenInput').value.trim();
    if (!tokenVal) {
      $('#authErrorArea').innerHTML = '<div class="notice notice-err" style="margin:0">请粘贴您的 Apify Personal API Token</div>';
      return;
    }
    const btn = $('#submitApifyLoginBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = '验证账号中...';
    $('#authErrorArea').innerHTML = '';
    try {
      const res = await fetch('/api/apify/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: tokenVal }),
      });
      const d = await res.json();
      if (!d.ok) throw new Error(d.error);

      renderApifyAuthHeader(d.apifyAuth);
      renderActorsTable(d.actors || []);
      $('#authModalBackdrop').classList.remove('open');
      notify(`已登录 Apify 账号 @${d.apifyAuth.user.username}`);

      if (pendingCloudPushSlug) {
        const nextSlug = pendingCloudPushSlug;
        pendingCloudPushSlug = null;
        void pushActorToCloud(nextSlug);
      }
    } catch (e) {
      $('#authErrorArea').innerHTML = `<div class="notice notice-err" style="margin:0">${esc(e.message)}</div>`;
      btn.disabled = false;
      btn.textContent = '验证并登录';
    }
  };

  $('#submitApifyLoginBtn')?.addEventListener('click', doLogin);
  $('#apifyTokenInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') void doLogin();
  });
}

$('#openAuthModalBtn')?.addEventListener('click', () => openAuthModal(null));
$('#closeAuthModalBtn')?.addEventListener('click', () => {
  $('#authModalBackdrop').classList.remove('open');
});
$('#authModalBackdrop')?.addEventListener('click', (e) => {
  if (e.target.id === 'authModalBackdrop') {
    $('#authModalBackdrop').classList.remove('open');
  }
});

async function pushActorToCloud(slug) {
  if (!currentApifyAuth.loggedIn) {
    openAuthModal(slug);
    return;
  }

  stopBuildPolling();
  const revision = drawerRevision;
  $('#drawerTitle').textContent = `云端一键上传与构建 · ${slug}`;
  $('#drawerBody').innerHTML = `
    <div class="notice notice-warn" style="margin:0">
      <span>正在本地内联打包 <code>dist/main.js</code> 并将源码同步至 Apify Cloud (@${esc(currentApifyAuth.user?.username || '')})...</span>
    </div>
  `;
  $('#actorDrawerBackdrop').classList.add('open');

  try {
    const res = await fetch('/api/apify/push', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug }),
    });
    const d = await res.json();
    if (revision !== drawerRevision) return;
    if (res.status === 401 && d.needLogin) {
      $('#actorDrawerBackdrop').classList.remove('open');
      openAuthModal(slug);
      return;
    }
    if (!d.ok) throw new Error(d.error);

    renderActorsTable(d.actors || []);
    const dep = d.deployment;

    $('#drawerBody').innerHTML = `
      <div id="cloudBuildBanner" class="notice notice-warn" style="margin:0">
        <span>源码已上传 (${dep.filesUploadedCount} 个文件，${dep.createdNew ? '已创建新项目并写入 SEO 元数据' : '已无损同步版本并保留云端定价/图标/公开状态'}) · 云端 Docker 镜像构建状态：<strong id="cloudBuildStatusText">${esc(dep.buildStatus)}</strong></span>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <a href="${linkUrl(dep.consoleUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="text-decoration:none">打开 Apify 后台试跑与设置定价 ↗</a>
        <button class="btn btn-default" id="copyLiveMcpUrlBtn">复制专属 MCP 地址</button>
      </div>

      <div>
        <div style="font-size:12px;font-weight:600;margin-bottom:6px">云端专属 Standby MCP 接口地址</div>
        <div class="cmd-inline">
          <span>${esc(dep.mcpUrl)}</span>
        </div>
      </div>

      <div>
        <div style="font-size:12px;font-weight:600;margin-bottom:6px">实时云端 Docker 构建日志 (Build ID: <code>${esc(dep.buildId)}</code>)</div>
        <pre id="cloudBuildLogViewer" class="code-viewer" style="max-height:320px">正在等待 Apify 云端分配构建容器...</pre>
      </div>
    `;

    $('#copyLiveMcpUrlBtn')?.addEventListener('click', () =>
      copyText(dep.mcpUrl, '专属 MCP 地址已复制'),
    );

    let pollCount = 0;
    const pollOnce = async () => {
      const statusEl = $('#cloudBuildStatusText');
      const bannerEl = $('#cloudBuildBanner');
      const logEl = $('#cloudBuildLogViewer');
      if (revision !== drawerRevision || !statusEl || !bannerEl || !logEl) return;
      pollCount += 1;
      if (pollCount > 240) {
        bannerEl.className = 'notice notice-warn';
        statusEl.textContent = '轮询已达 10 分钟上限，请打开 Apify 后台查看最新状态';
        stopBuildPolling();
        return;
      }
      try {
        const bRes = await fetch(`/api/apify/builds/${encodeURIComponent(dep.buildId)}`);
        const bData = await bRes.json();
        if (revision !== drawerRevision) return;
        if (!bData.ok) throw new Error(bData.error || `HTTP ${bRes.status}`);

        statusEl.textContent = bData.status;
        if (bData.logTail) {
          logEl.textContent = bData.logTail;
          logEl.scrollTop = logEl.scrollHeight;
        }

        if (bData.status === 'SUCCEEDED') {
          bannerEl.className = 'notice notice-ok';
          statusEl.textContent = 'SUCCEEDED (云端镜像构建成功，可立即运行与上架)';
          stopBuildPolling();
          notify(`${slug} 云端构建成功！`);
        } else if (
          bData.status === 'FAILED' ||
          bData.status === 'ABORTED' ||
          bData.status === 'TIMED-OUT'
        ) {
          bannerEl.className = 'notice notice-err';
          stopBuildPolling();
        }
      } catch (err) {
        if (revision !== drawerRevision) return;
        bannerEl.className = 'notice notice-warn';
        statusEl.textContent = `状态暂不可用（${err.message}），正在重试`;
      }
      if (revision === drawerRevision) activeBuildPollTimer = setTimeout(pollOnce, 2500);
    };

    void pollOnce();
  } catch (e) {
    if (revision !== drawerRevision) return;
    $('#drawerBody').innerHTML = `<div class="notice notice-err">上传失败: ${esc(e.message)}</div>`;
  }
}

// ============================================================================
// VIEW 1: MATRIX LIST & DRAWER
// ============================================================================
function renderActorsTable(actors) {
  const container = $('#actorsListContainer');
  container.innerHTML = actors
    .map((a) => {
      const canDebug = a.isCoreFlagship;
      const guide = getActorZhGuide(a);
      return `
      <div class="actor-row">
        <div class="actor-row-head">
          <div class="actor-title-group">
            <strong style="font-size:14px;color:var(--ink)">${esc(a.title)}</strong>
            <span class="mono" style="color:var(--ink-muted)">actors/${esc(a.slug)}</span>
            ${
              a.bundleReady
                ? `<span class="tag tag-green"><span class="tag-dot"></span>已就绪 (${a.bundleSizeKb} KB)</span>`
                : `<span class="tag tag-amber"><span class="tag-dot"></span>未构建</span>`
            }
            <span class="tag">MCP ${esc(a.mcpPath)}</span>
            ${
              a.cloudConsoleUrl
                ? `<a href="${linkUrl(a.cloudConsoleUrl)}" target="_blank" rel="noopener noreferrer" class="tag tag-blue" style="text-decoration:none"><span class="tag-dot"></span>云端已有项目 ↗</a>`
                : ''
            }
          </div>
          <div class="actor-actions">
            <button class="btn btn-primary btn-xs push-cloud" data-slug="${esc(a.slug)}">一键上传云端</button>
            ${
              canDebug
                ? `<button class="btn btn-default btn-xs goto-debug" data-slug="${esc(a.slug)}">实网调试</button>`
                : ''
            }
            <button class="btn btn-default btn-xs rebuild-one" data-slug="${esc(a.slug)}">单独编译</button>
            <button class="btn btn-default btn-xs open-drawer" data-slug="${esc(a.slug)}">配置与SEO</button>
            ${
              !a.isCoreFlagship
                ? `<button class="btn btn-danger-text btn-xs delete-actor" data-slug="${esc(a.slug)}">删除</button>`
                : ''
            }
          </div>
        </div>

        ${renderActorDocBox(guide)}

        <div class="actor-meta-line">
          <span>推荐定价策略：${esc(a.pricingNote)}</span>
        </div>

        <div class="cmd-inline">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(a.pushCommand)}">备用命令行: ${esc(a.pushCommand)}</span>
          <button class="btn btn-default btn-xs copy-cmd" data-text="${esc(a.pushCommand)}">复制命令</button>
        </div>
      </div>
    `;
    })
    .join('');

  const tbody = container;

  tbody.querySelectorAll('.push-cloud').forEach((b) => {
    b.addEventListener('click', () => pushActorToCloud(b.dataset.slug));
  });

  tbody.querySelectorAll('.copy-cmd').forEach((b) => {
    b.addEventListener('click', () => copyText(b.dataset.text, '发布命令已复制'));
  });

  tbody.querySelectorAll('.goto-debug').forEach((b) => {
    b.addEventListener('click', () => {
      switchView('debugger');
      const slug = b.dataset.slug;
      if (slug === 'google-ads-transparency-scraper') {
        document.querySelector('[data-dbg="ads"]')?.click();
      } else if (slug === 'youtube-transcript-extractor') {
        document.querySelector('[data-dbg="yt"]')?.click();
      } else {
        document.querySelector('[data-dbg="mcp"]')?.click();
        const sel = $('#mcpActorSelect');
        if (sel) {
          sel.value = slug;
          sel.dispatchEvent(new Event('change'));
        }
      }
    });
  });

  tbody.querySelectorAll('.rebuild-one').forEach((b) => {
    b.addEventListener('click', async () => {
      b.disabled = true;
      b.textContent = '编译中...';
      try {
        const res = await fetch('/api/factory/build-all', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ slug: b.dataset.slug }),
        });
        const d = await res.json();
        if (!d.ok) throw new Error(d.error);
        renderActorsTable(d.actors);
        notify(`已重新编译 ${b.dataset.slug}`);
      } catch (e) {
        b.disabled = false;
        b.textContent = '单独编译';
        notify(`编译失败: ${e.message}`);
      }
    });
  });

  tbody.querySelectorAll('.delete-actor').forEach((b) => {
    b.addEventListener('click', async () => {
      const slug = b.dataset.slug;
      if (!window.confirm(`确定要删除本地测试项目 actors/${slug} 吗？该操作不可恢复。`)) return;
      b.disabled = true;
      try {
        const res = await fetch(`/api/factory/actors/${encodeURIComponent(slug)}`, {
          method: 'DELETE',
        });
        const d = await res.json();
        if (!d.ok) throw new Error(d.error);
        renderActorsTable(d.actors);
        notify(`已删除测试项目 ${slug}`);
      } catch (e) {
        b.disabled = false;
        notify(`删除失败: ${e.message}`);
      }
    });
  });

  tbody.querySelectorAll('.open-drawer').forEach((b) => {
    b.addEventListener('click', () => openActorDrawer(b.dataset.slug, actors));
  });
}

async function openActorDrawer(slug, actorsList) {
  stopBuildPolling();
  const revision = drawerRevision;
  const meta = actorsList.find((x) => x.slug === slug);
  $('#drawerTitle').textContent = `项目配置与上架资料 · ${slug}`;
  $('#drawerBody').innerHTML = '<div style="color:var(--ink-muted)">加载中...</div>';
  $('#actorDrawerBackdrop').classList.add('open');

  let d;
  try {
    const res = await fetch(`/api/actors/${encodeURIComponent(slug)}`);
    d = await res.json();
  } catch (e) {
    if (revision !== drawerRevision) return;
    $('#drawerBody').innerHTML = `<div class="notice notice-err">加载失败: ${esc(e.message)}</div>`;
    return;
  }
  if (revision !== drawerRevision) return;
  if (!d.ok) {
    $('#drawerBody').innerHTML = `<div class="notice notice-err">${esc(d.error)}</div>`;
    return;
  }

  const guide = getActorZhGuide(meta || { slug, title: d.actorJson?.title, description: d.actorJson?.description });
  const mcpSnippet = JSON.stringify(meta?.mcpConfigSnippet ?? {}, null, 2);
  const categoriesLabel = Array.isArray(meta?.categories) && meta.categories.length
    ? meta.categories.join(', ')
    : 'AUTOMATION, AI, DEVELOPER_TOOLS';
  $('#drawerBody').innerHTML = `
    <div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">0. 中文功能与商业定位说明</div>
      ${renderActorDocBox(guide)}
    </div>
    <div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">1. Apify Console 后台 SEO 标题 (seoTitle · ≤60字符)</div>
      <div class="cmd-inline">
        <span>${esc(meta?.seoTitle || '')}</span>
        <button class="btn btn-default btn-xs drawer-copy" data-text="${esc(meta?.seoTitle || '')}">复制</button>
      </div>
    </div>
    <div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">2. Apify Console 后台 SEO 描述 (seoDescription · ≤160字符) &amp; 官方分类 (${esc(categoriesLabel)})</div>
      <div class="cmd-inline">
        <span>${esc(meta?.seoDescription || '')}</span>
        <button class="btn btn-default btn-xs drawer-copy" data-text="${esc(meta?.seoDescription || '')}">复制</button>
      </div>
    </div>
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <span style="font-size:12px;font-weight:600">3. Claude / Cursor / AI Agent 接入配置 (/mcp)</span>
        <button class="btn btn-default btn-xs drawer-copy" data-text="${esc(mcpSnippet)}">复制 JSON</button>
      </div>
      <pre class="code-viewer" style="max-height:160px">${esc(mcpSnippet)}</pre>
    </div>
    <div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">4. 默认输入表单结构 (.actor/input_schema.json)</div>
      <pre class="code-viewer" style="max-height:200px">${esc(JSON.stringify(d.inputSchema, null, 2))}</pre>
    </div>
    <div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">5. 商店英文销售页预览 (README.md)</div>
      <pre class="code-viewer" style="max-height:240px">${esc(d.readme)}</pre>
    </div>
  `;

  $('#drawerBody').querySelectorAll('.drawer-copy').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.text));
  });
}

$('#closeDrawerBtn').addEventListener('click', () => {
  stopBuildPolling();
  $('#actorDrawerBackdrop').classList.remove('open');
});
$('#actorDrawerBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'actorDrawerBackdrop') {
    stopBuildPolling();
    $('#actorDrawerBackdrop').classList.remove('open');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if ($('#authModalBackdrop')?.classList.contains('open')) {
    $('#authModalBackdrop').classList.remove('open');
  } else if ($('#actorDrawerBackdrop')?.classList.contains('open')) {
    stopBuildPolling();
    $('#actorDrawerBackdrop').classList.remove('open');
  }
});

async function loadWorkspaceStatus() {
  try {
    const [statusRes, docsRes] = await Promise.all([
      fetch('/api/status'),
      fetch('/actor-docs.zh.json').catch(() => null),
    ]);
    if (docsRes && docsRes.ok) {
      cachedZhDocs = await docsRes.json().catch(() => ({}));
    }
    const d = await statusRes.json();
    if (!d.ok) throw new Error(d.error || `HTTP ${statusRes.status}`);
    $('#sidebarNodeInfo').textContent = `Node ${d.nodeVersion} · 共 ${d.actors?.length || 0} 款 Actor`;
    $('#proxyInput').value = d.proxyUrl || '';
    const tag = $('#proxyStatusTag');
    if (d.proxyUrl) {
      tag.className = 'tag tag-green';
      tag.innerHTML = '<span class="tag-dot"></span>代理已启用';
    } else {
      tag.className = 'tag';
      tag.innerHTML = '<span class="tag-dot"></span>直连模式';
    }
    renderApifyAuthHeader(d.apifyAuth);
    renderActorsTable(d.actors || []);
  } catch (e) {
    notify(`工作台状态加载失败: ${e.message}`);
  }
}

$('#saveProxyBtn').addEventListener('click', async () => {
  const btn = $('#saveProxyBtn');
  const tag = $('#proxyStatusTag');
  btn.disabled = true;
  tag.className = 'tag tag-amber';
  tag.innerHTML = '<span class="tag-dot"></span>测速中...';
  try {
    const res = await fetch('/api/settings/proxy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyUrl: $('#proxyInput').value.trim() }),
    });
    const d = await res.json();
    if (d.reachable) {
      tag.className = 'tag tag-green';
      tag.innerHTML = `<span class="tag-dot"></span>正常 (${d.latencyMs}ms)`;
      notify(`Apify 接口连通正常 (${d.latencyMs}ms)`);
    } else {
      tag.className = 'tag tag-red';
      tag.innerHTML = '<span class="tag-dot"></span>不可用';
      notify(`连接失败: ${d.error || `HTTP ${res.status}`}`);
    }
  } catch (e) {
    tag.className = 'tag tag-red';
    tag.innerHTML = '<span class="tag-dot"></span>请求异常';
    notify(`代理检测异常: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

$('#rebuildAllBtn').addEventListener('click', async () => {
  const btn = $('#rebuildAllBtn');
  btn.disabled = true;
  btn.textContent = '编译中...';
  try {
    const res = await fetch('/api/factory/build-all', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);
    renderActorsTable(d.actors);
    notify('全部项目独立产物编译完成');
  } catch (e) {
    notify(`编译失败: ${e.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '重新编译全部项目';
  }
});

// ============================================================================
// VIEW 2: LIVE DEBUGGER
// ============================================================================
$$('[data-dbg]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.dbg;
    $$('[data-dbg]').forEach((b) => b.classList.toggle('active', b.dataset.dbg === mode));
    $('#dbg-ads').style.display = mode === 'ads' ? 'block' : 'none';
    $('#dbg-yt').style.display = mode === 'yt' ? 'block' : 'none';
    $('#dbg-mcp').style.display = mode === 'mcp' ? 'block' : 'none';
  });
});

$$('.ads-preset').forEach((b) => {
  b.addEventListener('click', () => {
    $('#adsQueryInput').value = b.dataset.q;
  });
});

$('#runAdsBtn').addEventListener('click', async () => {
  const btn = $('#runAdsBtn');
  btn.disabled = true;
  btn.textContent = '检索中...';
  $('#adsStatusArea').innerHTML = '';
  $('#adsOutputArea').innerHTML = '';
  try {
    const res = await fetch('/api/playground/google-ads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: $('#adsQueryInput').value,
        region: $('#adsRegionInput').value,
        adFormat: $('#adsFormatInput').value,
        maxAds: Number($('#adsMaxInput').value),
        enrichDetails: $('#adsEnrichInput').value === 'true',
      }),
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);

    $('#adsKpiArea').innerHTML = renderKpiStrip(d.telemetry);

    if (d.upstreamWarning) {
      $('#adsStatusArea').innerHTML = `<div class="notice notice-warn">BillingGuard 风控门禁已拦截异常响应 (${esc(d.upstreamWarning)})，请查看本次模拟计费统计。</div>`;
    }

    const items = d.items || [];
    const rawJson = JSON.stringify(items, null, 2);
    const rows = items
      .map(
        (ad, i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td>
          <div style="font-weight:600">${esc(ad.advertiserName)}</div>
          <div class="mono" style="color:var(--ink-muted)">${esc(ad.advertiserId)}</div>
        </td>
        <td><span class="tag tag-blue">${esc(ad.format)}</span></td>
        <td class="mono">${esc(ad.creativeId)}</td>
        <td>${esc(ad.domain || '-')}</td>
        <td class="num">${esc(ad.totalDaysShown ?? '-')} 天</td>
        <td style="font-size:12px;max-width:260px">
          ${
            ad.enrichedDetails?.headline
              ? `<div style="font-weight:600">${esc(ad.enrichedDetails.headline)}</div>`
              : ''
          }
          ${
            ad.enrichedDetails?.adCopy
              ? `<div style="color:var(--ink-secondary)">${esc(ad.enrichedDetails.adCopy)}</div>`
              : ''
          }
          ${
            ad.enrichedDetails?.youtubeUrl
              ? `<a href="${linkUrl(ad.enrichedDetails.youtubeUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--blue)">查看广告视频 ↗</a>`
              : !ad.enrichedDetails
                ? '<span style="color:var(--ink-muted)">未开启深层解析</span>'
                : '-'
          }
        </td>
        <td style="text-align:right">
          <a href="${linkUrl(ad.transparencyUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--blue);text-decoration:none">官方页 ↗</a>
        </td>
      </tr>
    `,
      )
      .join('');

    $('#adsOutputArea').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <span style="font-size:12px;font-weight:600;color:var(--ink-secondary)">检索结果列表 (${items.length} 条)</span>
        <button class="btn btn-default btn-xs" id="copyAdsJson">复制原始 JSON</button>
      </div>
      <div class="table-container">
        <table>
          <thead>
            <tr>
              <th class="num">#</th><th>认证广告主</th><th>格式</th><th>创意 ID</th><th>域名</th><th class="num">累计投放</th><th>深层详情</th><th style="text-align:right">外链</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="8" style="color:var(--ink-muted);text-align:center;padding:20px">当前条件下无在投广告记录（未触发扣费）</td></tr>'}</tbody>
        </table>
      </div>
    `;
    $('#copyAdsJson')?.addEventListener('click', () => copyText(rawJson, 'JSON 已复制'));
  } catch (e) {
    $('#adsStatusArea').innerHTML = `<div class="notice notice-err">请求异常: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '执行检索';
  }
});

$$('.yt-preset').forEach((b) => {
  b.addEventListener('click', () => {
    $('#ytUrlsInput').value = b.dataset.url;
    $('#ytLangInput').value = b.dataset.lang;
  });
});

$('#runYtBtn').addEventListener('click', async () => {
  const btn = $('#runYtBtn');
  btn.disabled = true;
  btn.textContent = '提取中...';
  $('#ytStatusArea').innerHTML = '';
  $('#ytOutputArea').innerHTML = '';
  try {
    const res = await fetch('/api/playground/youtube-transcript', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        videoUrls: $('#ytUrlsInput').value,
        preferredLanguage: $('#ytLangInput').value,
        translateToLanguage: $('#ytTranslateInput').value,
      }),
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);

    $('#ytKpiArea').innerHTML = renderKpiStrip(d.telemetry);

    if (d.skipped?.length) {
      $('#ytStatusArea').innerHTML = d.skipped
        .map(
          (s) =>
            `<div class="notice notice-warn">BillingGuard 防空数据保护生效：已跳过 <code>${esc(s.input)}</code> (${esc(s.code)}: ${esc(s.reason)})，模拟结果费 $0.00。</div>`,
        )
        .join('');
    }

    const blocks = (d.items || [])
      .map((v, idx) => {
        const segRows = (v.segments || [])
          .slice(0, 80)
          .map(
            (s) =>
              `<tr><td class="mono" style="width:80px;color:var(--ink-muted)">${esc(s.timestamp)}</td><td>${esc(s.text)}</td></tr>`,
          )
          .join('');

        return `
        <div class="panel" style="margin-top:14px">
          <div class="panel-header" style="background:var(--bg-subtle)">
            <div>
              <div style="font-weight:600">${esc(v.title)}</div>
              <div style="font-size:12px;color:var(--ink-muted);margin-top:2px">
                频道: ${esc(v.channelName)} · 时长: ${esc(v.durationSeconds)}s · 词数: ${esc(v.wordCount)} · 单视频流量: <strong>${(v.bytesFetchedForVideo / 1024).toFixed(2)} KB</strong>
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <span class="tag tag-green">${esc(v.languageCode)} (${v.isAutoGenerated ? '自动生成' : '人工字幕'})</span>
              <button class="btn btn-default btn-xs copy-yt-full" data-idx="${idx}">复制合并全文</button>
              <button class="btn btn-default btn-xs copy-yt-json" data-idx="${idx}">复制 JSON</button>
            </div>
          </div>
          <div class="panel-body">
            <div style="font-size:12px;font-weight:600;color:var(--ink-secondary);margin-bottom:6px">合并纯文本 (适用于直接输入 LLM 总结改写)</div>
            <pre class="code-viewer" style="max-height:130px;margin-bottom:14px">${esc(v.fullText)}</pre>
            <div style="font-size:12px;font-weight:600;color:var(--ink-secondary);margin-bottom:6px">时间轴分段明细 (共 ${esc(v.segmentCount)} 段)</div>
            <div class="table-container" style="max-height:220px;overflow-y:auto">
              <table><tbody>${segRows}</tbody></table>
            </div>
          </div>
        </div>
      `;
      })
      .join('');

    $('#ytOutputArea').innerHTML = blocks;
    $$('.copy-yt-full').forEach((b) => {
      b.addEventListener('click', () => copyText(d.items[Number(b.dataset.idx)].fullText, '纯文本全文已复制'));
    });
    $$('.copy-yt-json').forEach((b) => {
      b.addEventListener('click', () =>
        copyText(JSON.stringify(d.items[Number(b.dataset.idx)], null, 2), 'JSON 已复制'),
      );
    });
  } catch (e) {
    $('#ytStatusArea').innerHTML = `<div class="notice notice-err">提取失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '提取字幕';
  }
});

// MCP Debugger preset auto-switch
const MCP_PRESETS = {
  'google-ads-transparency-scraper': '{"domain":"shopify.com","region":"US","maxAds":3}',
  'youtube-transcript-extractor':
    '{"videoUrls":["dQw4w9WgXcQ"],"preferredLanguage":"en","includeSegments":false}',
  'apple-app-store-scraper': '{"queryOrAppId":"389801252","country":"us","maxResults":5}',
  'google-news-rss-scraper': '{"query":"OpenAI","country":"US","timeWindow":"7d","maxArticles":5}',
  'shopify-store-products-scraper': '{"storeUrl":"allbirds.com","maxProducts":5,"onlyInStock":true}',
  'website-contact-email-scraper': '{"urlOrDomain":"apify.com","maxPages":3}',
  'google-play-store-scraper': '{"queryOrAppId":"com.instagram.android","country":"US","maxResults":5}',
  'youtube-search-comments-scraper': '{"queryOrVideoUrl":"AI agents tutorial","maxResults":5}',
  'google-autocomplete-scraper': '{"seedKeyword":"ai agent","expansionMode":"QUESTIONS","source":"web","maxSuggestions":10}',
  'ats-tech-jobs-scraper': '{"boardTarget":"greenhouse:anthropic","maxJobs":5}',
  'email-verifier-validator': '{"emails":["jan@apify.com","demo@mailinator.com","user@gmial.com"],"checkSpfDmarc":true}',
  'youtube-channel-videos-scraper': '{"channel":"@Apify","maxVideos":5,"includeShorts":true,"maxShorts":3}',
  'linkedin-ad-library-scraper': '{"query":"Shopify","queryType":"advertiser","country":"ALL","maxAds":5,"enrichDetails":false}',
  'website-markdown-rag-scraper': '{"url":"https://docs.apify.com/platform/actors","maxChars":10000,"includeLinks":false}',
};

$('#mcpActorSelect').addEventListener('change', () => {
  const actor = $('#mcpActorSelect').value;
  $('#mcpArgsInput').value = MCP_PRESETS[actor] || '{}';
});

$('#runMcpBtn').addEventListener('click', async () => {
  const btn = $('#runMcpBtn');
  btn.disabled = true;
  btn.textContent = '调用中...';
  try {
    let parsedArgs = {};
    if ($('#mcpMethodSelect').value === 'tools/call') {
      parsedArgs = JSON.parse($('#mcpArgsInput').value || '{}');
      if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
        throw new Error('工具调用参数必须为 JSON 对象，例如 {"domain":"shopify.com"}');
      }
    }
    const res = await fetch('/api/playground/mcp-call', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        actorSlug: $('#mcpActorSelect').value,
        method: $('#mcpMethodSelect').value,
        arguments: parsedArgs,
      }),
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);

    $('#mcpOutputArea').innerHTML = `
      <div class="notice ${d.rpcSucceeded ? 'notice-ok' : 'notice-err'}">
        <span>容器探针 HTTP ${d.readinessProbe.statusCode} · MCP 调用${d.rpcSucceeded ? '成功' : '失败'} · ${d.elapsedMs} ms</span>
      </div>
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">MCP JSON-RPC 2.0 响应报文</div>
      <pre class="code-viewer">${esc(JSON.stringify(d.rpcResponse, null, 2))}</pre>
    `;
  } catch (e) {
    $('#mcpOutputArea').innerHTML = `<div class="notice notice-err">MCP 调用失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '发送 MCP 请求';
  }
});

// ============================================================================
// VIEW 3: STORE RADAR
// ============================================================================
$$('[data-radar]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.radar;
    $$('[data-radar]').forEach((b) => b.classList.toggle('active', b.dataset.radar === mode));
    $('#radar-breakouts').style.display = mode === 'breakouts' ? 'block' : 'none';
    $('#radar-niche').style.display = mode === 'niche' ? 'block' : 'none';
    $('#radar-creator').style.display = mode === 'creator' ? 'block' : 'none';
  });
});

async function executeBreakouts(forceRefresh = false) {
  const btn = $('#runBreakoutsBtn');
  btn.disabled = true;
  btn.textContent = '扫描中...';
  try {
    const qs = new URLSearchParams({
      scan: $('#rbScanInput').value,
      minUsers: $('#rbMinUsers').value,
      minFreshness: $('#rbMinFresh').value,
      ...(forceRefresh ? { refresh: '1' } : {}),
    });
    const res = await fetch(`/api/radar/breakouts?${qs}`);
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);

    const rows = d.breakouts
      .map((b, i) => {
        const oppClass = b.opportunityTag === '低评分' ? 'tag-amber' : 'tag-blue';
        const diffClass = b.difficultyTag === '免登录易做' ? 'tag-green' : '';
        return `
      <tr>
        <td class="num">${i + 1}</td>
        <td>
          <div style="font-weight:600;color:var(--ink)">${esc(b.zhSummary || b.title)}</div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:4px">
            <a href="${linkUrl(b.url)}" target="_blank" rel="noopener noreferrer" class="mono" style="color:var(--blue);text-decoration:none;font-size:11.5px">${esc(b.fullName)} ↗</a>
            ${b.opportunityTag ? `<span class="tag ${oppClass}">${esc(b.opportunityTag)}</span>` : ''}
            ${b.difficultyTag ? `<span class="tag ${diffClass}">${esc(b.difficultyTag)}</span>` : ''}
          </div>
        </td>
        <td class="num" style="font-weight:600">${b.users30d.toLocaleString()}</td>
        <td class="num">${b.users7d.toLocaleString()} <span style="color:var(--ink-muted)">(${b.weeklyVelocityRatio}x)</span></td>
        <td class="num"><span class="tag tag-green">${(b.freshness * 100).toFixed(1)}%</span></td>
        <td class="num">${b.totalRuns.toLocaleString()}</td>
        <td class="num">${b.rating !== null ? `${b.rating.toFixed(2)} (${b.reviewCount})` : '暂无'}</td>
        <td style="font-size:12px">
          <div style="font-weight:500">${esc(b.zhPricingSummary || b.pricingSummary)}</div>
          <div style="font-size:11px;color:var(--ink-muted)">${esc(b.pricingSummary)}</div>
        </td>
        <td style="text-align:right">
          <button class="btn btn-default btn-xs ref-scaffold" data-slug="${esc(b.fullName.split('/')[1] || 'custom-scraper')}">引用立项</button>
        </td>
      </tr>
    `;
      })
      .join('');

    $('#rbOutput').innerHTML = `
      <div class="notice notice-ok">
        <span>扫描样本: 前 ${d.scanned} 名热门项目 · 命中黑马: <strong>${d.count}</strong> 款 ${d.fromCache ? '(缓存命中)' : `(耗时 ${d.elapsedMs}ms)`}</span>
      </div>
      <div class="table-container">
        <table>
          <thead>
            <tr>
              <th class="num">#</th><th>中文业务解读与机会标签</th><th class="num">30天活跃</th><th class="num">7天活跃 (日均折算比)</th><th class="num">月活占累计用户</th><th class="num">总运行次数</th><th class="num">评分</th><th>收费标准</th><th style="text-align:right">操作</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="9" style="text-align:center;color:var(--ink-muted);padding:18px">当前筛选条件下暂无命中项目</td></tr>'}</tbody>
        </table>
      </div>
    `;

    $('#rbOutput').querySelectorAll('.ref-scaffold').forEach((b) => {
      b.addEventListener('click', () => {
        switchView('scaffold');
        $('#genSlugInput').value = `${b.dataset.slug}-ppe`
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 63)
          .replace(/-+$/g, '');
      });
    });
  } catch (e) {
    $('#rbOutput').innerHTML = `<div class="notice notice-err">查询失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '查询黑马列表';
  }
}

$('#runBreakoutsBtn').addEventListener('click', () => executeBreakouts(false));
$('#refreshBreakoutsBtn').addEventListener('click', () => executeBreakouts(true));

$$('.rn-preset').forEach((b) => {
  b.addEventListener('click', () => {
    $('#rnKeywordInput').value = b.dataset.kw;
    $('#runNicheBtn').click();
  });
});

$('#runNicheBtn').addEventListener('click', async () => {
  const btn = $('#runNicheBtn');
  btn.disabled = true;
  btn.textContent = '验证中...';
  try {
    const kw = $('#rnKeywordInput').value.trim();
    const res = await fetch(`/api/radar/niche?keyword=${encodeURIComponent(kw)}`);
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);
    const a = d.analysis;

    const cleanVerdict = a.verdict.replace(/^[^\u4e00-\u9fa5A-Za-z0-9\[【]+/u, '');
    const rows = a.topActors
      .map(
        (x) => `
      <tr>
        <td class="num">${x.rank}</td>
        <td>
          <div style="font-weight:600">${esc(x.zhSummary || x.title)}</div>
          <div class="mono" style="font-size:11.5px;color:var(--ink-muted)">${esc(x.fullName)}</div>
        </td>
        <td class="num" style="font-weight:600">${x.users30d.toLocaleString()}</td>
        <td class="num">${x.users7d.toLocaleString()}</td>
        <td class="num">${x.freshnessPct}%</td>
        <td class="num">${x.rating !== null ? x.rating.toFixed(2) : '暂无'}</td>
        <td style="font-size:12px">${esc(x.zhPricingSummary || x.pricingSummary)}</td>
      </tr>
    `,
      )
      .join('');

    $('#rnOutput').innerHTML = `
      <div class="notice ${a.isFakeBlueOcean ? 'notice-err' : 'notice-ok'}">${esc(cleanVerdict)}</div>
      <div class="table-container">
        <table>
          <thead>
            <tr><th class="num">#</th><th>前排竞品 Actor</th><th class="num">30天活跃</th><th class="num">7天活跃</th><th class="num">月活占累计用户</th><th class="num">评分</th><th>定价模型</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="7" style="text-align:center;color:var(--ink-muted);padding:18px">当前样本无相关项目</td></tr>'}</tbody>
        </table>
      </div>
    `;
  } catch (e) {
    $('#rnOutput').innerHTML = `<div class="notice notice-err">验证失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '验证关键词盘子';
  }
});

$$('.rc-preset').forEach((b) => {
  b.addEventListener('click', () => {
    $('#rcUserInput').value = b.dataset.user;
    $('#runCreatorBtn').click();
  });
});

$('#runCreatorBtn').addEventListener('click', async () => {
  const btn = $('#runCreatorBtn');
  btn.disabled = true;
  btn.textContent = '拉取中...';
  try {
    const u = $('#rcUserInput').value.trim();
    const res = await fetch(`/api/radar/creator?username=${encodeURIComponent(u)}`);
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);
    const a = d.analysis;

    const rows = a.cashCows
      .map(
        (c) => `
      <tr>
        <td class="num">${c.rank}</td>
        <td>
          <div style="font-weight:600">${esc(c.zhSummary || c.title)}</div>
          <div class="mono" style="font-size:11.5px;color:var(--ink-muted)">${esc(c.fullName)}</div>
        </td>
        <td class="num" style="font-weight:600">${c.users30d.toLocaleString()}</td>
        <td class="num">${c.users7d.toLocaleString()}</td>
        <td class="num">${c.freshnessPct}%</td>
        <td class="num">${c.totalRuns.toLocaleString()}</td>
        <td class="num">${c.rating !== null ? c.rating.toFixed(2) : '暂无'}</td>
        <td style="font-size:12px">${esc(c.zhPricingSummary || c.pricingSummary)}</td>
      </tr>
    `,
      )
      .join('');

    $('#rcOutput').innerHTML = `
      <div class="kpi-strip" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
        <div class="kpi-cell"><div class="kpi-label">上架 Actor 总数</div><div class="kpi-val">${a.totalActors}</div></div>
        <div class="kpi-cell"><div class="kpi-label">各项目 30 天月活合计</div><div class="kpi-val">${a.totalUsers30d.toLocaleString()}</div><div class="kpi-sub">近 7 天: ${a.totalUsers7d.toLocaleString()}</div></div>
        <div class="kpi-cell"><div class="kpi-label">爆款命中率 (月活 ≥100)</div><div class="kpi-val">${a.hitRate100PlusPct}%</div><div class="kpi-sub">${a.hitCount100Plus} / ${a.totalActors} 款</div></div>
        <div class="kpi-cell"><div class="kpi-label">达标项目占比 (月活 ≥20)</div><div class="kpi-val" style="color:var(--green-ink)">${a.hitRate20PlusPct}%</div><div class="kpi-sub">${a.hitCount20Plus} / ${a.totalActors} 款</div></div>
      </div>
      <div class="table-container">
        <table>
          <thead>
            <tr><th class="num">#</th><th>月活最高的项目 (Top 15)</th><th class="num">30天活跃</th><th class="num">7天活跃</th><th class="num">月活占累计用户</th><th class="num">累计运行</th><th class="num">评分</th><th>定价结构</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="8" style="text-align:center;color:var(--ink-muted);padding:18px">未找到该开发者的公开 Actor</td></tr>'}</tbody>
        </table>
      </div>
    `;
  } catch (e) {
    $('#rcOutput').innerHTML = `<div class="notice notice-err">拉取失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '拉取账号数据';
  }
});

// ============================================================================
// VIEW 4: SCAFFOLD NEW ACTOR
// ============================================================================
$('#createActorBtn').addEventListener('click', async () => {
  const slug = $('#genSlugInput').value.trim().toLowerCase();
  if (!slug) {
    $('#genOutput').innerHTML = '<div class="notice notice-err">请填写符合小写连字符格式的英文项目名（如 shopify-leads-scraper）</div>';
    return;
  }
  const btn = $('#createActorBtn');
  btn.disabled = true;
  btn.textContent = '创建并编译中...';
  try {
    const res = await fetch('/api/factory/create-actor', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug,
        eventName: $('#genEventInput').value.trim(),
        pricePerThousandUsd: Number($('#genPriceInput').value),
      }),
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error);

    renderActorsTable(d.actors);
    const pushCmd = `cd actors/${slug} && npx apify-cli push`;
    $('#genOutput').innerHTML = `
      <div class="notice notice-ok">
        <span>项目 <code>actors/${esc(slug)}</code> 已创建并完成单文件编译 (<code>dist/main.js</code>)。</span>
        <button class="btn btn-primary btn-xs" id="pushScaffoldNowBtn">一键上传至 Apify 云端</button>
      </div>
      <div style="font-size:12px;color:var(--ink-muted);margin-bottom:8px">已生成文件：${d.created.filesCreated.map((f) => `<code>${esc(f)}</code>`).join('、')}</div>
      <div class="cmd-inline">
        <span>备用命令行: ${esc(pushCmd)}</span>
        <button class="btn btn-default btn-xs" id="copyScaffoldCmd">复制命令</button>
      </div>
    `;
    $('#pushScaffoldNowBtn')?.addEventListener('click', () => pushActorToCloud(slug));
    $('#copyScaffoldCmd')?.addEventListener('click', () => copyText(pushCmd, '发布命令已复制'));
  } catch (e) {
    $('#genOutput').innerHTML = `<div class="notice notice-err">创建失败: ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '创建并编译';
  }
});

void loadWorkspaceStatus();
