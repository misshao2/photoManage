(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const LABELS = ['截图', '人像', '风景', '其他'];

  const state = {
    cfg: {}, stats: {}, operations: [], view: 'moments',
    moments: [], photos: [], lbList: [], lbIndex: 0,
    ssList: [], ssIndex: 0, ssTimer: null, ssPaused: false,
    lbScale: 1, lbRotate: 0, lbX: 0, lbY: 0, lbPathShown: '',
    selectedDeletes: new Set(), lastConfirm: null, polling: false,
    folder: localStorage.getItem('photoFolder') || '', folders: [],
    album: localStorage.getItem('photoAlbum') || '',
    viewer: null, simulated: false,
  };

  function withFolder(path) {
    if (!state.folder) return path;
    return path + (path.includes('?') ? '&' : '?') + 'folder=' + encodeURIComponent(state.folder);
  }

  function renderFolderFilter() {
    const sel = $('#folderFilter');
    if (!sel) return;
    const folders = state.folders || [];
    const known = new Set(folders.map(f => f.path));
    if (state.folder && !known.has(state.folder)) {
      state.folder = '';
      localStorage.removeItem('photoFolder');
    }
    sel.innerHTML = '<option value="">全部相册</option>' + folders.map(f =>
      `<option value="${esc(f.path)}">${esc(f.path)}（${f.count}）</option>`
    ).join('');
    sel.value = state.folder || '';
  }

  const api = async (path, options = {}) => {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtSize = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e3).toFixed(0) + ' KB';
  const thumb = (p) => `/api/photos/${encodeURIComponent(p.id || p.path)}/thumb`;
  const slide = (p) => `/api/photos/${encodeURIComponent(p.id || p.path)}/media`;
  const dateOf = (p) => (p.taken_at || '').slice(0, 10) || '日期未知';
  const captionOf = (p) => [dateOf(p), p.place || '地点未知'].join(' · ');

  let toastTimer;
  function toast(msg, isErr = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
  }

  async function bootstrap() {
    const data = await api(withFolder('/api/bootstrap'));
    state.cfg = data.config;
    state.stats = data.stats;
    state.folders = data.folders || [];
    renderFolderFilter();
    state.templates = data.templates;
    state.operations = data.operations;
    state.viewer = data.viewer;
    state.simulated = Boolean(data.config?.simulated);
    document.documentElement.dataset.theme = state.cfg.viewer_theme || 'dark';
    renderStats();
    renderOpHistory();
    if (!state.polling) renderView();
  }

  function renderStats() {
    const s = state.stats;
    $('#cnt-moments').textContent = s.moments ?? 0;
    for (const lab of LABELS) $('#cnt-' + lab).textContent = s.labels?.[lab] ?? 0;
    $('#cnt-duplicates').textContent = s.duplicates ?? 0;
    $('#cnt-unknown').textContent = s.unknown ?? 0;
    $('#statLine').innerHTML = `共 <b>${s.total ?? 0}</b> 张照片 · <b>${s.with_gps ?? 0}</b> 张含 GPS · <b>${s.overrides ?? 0}</b> 项人工校正`;
    const privacy = $('#privacyLine');
    if (privacy) {
      const who = state.viewer?.name ? `当前：${esc(state.viewer.name)}` : '需登录';
      privacy.innerHTML = `${who} · 照片存于云端` + (state.simulated ? '<div class="dev-note">本地预览为模拟登录，不是真实账号</div>' : '');
    }
    syncDownloadButtons();
  }

  function renderOpHistory() {
    const box = $('#opHistory');
    if (!state.operations.length) {
      box.innerHTML = '<div class="op-row"><span class="op-status">暂无移动或删除记录</span></div>';
      return;
    }
    box.innerHTML = state.operations.map(op => `
      <div class="op-row">
        <span class="op-type">${op.type === 'archive' ? '归档' : '删除'}</span>
        <span>${esc(op.created_at)} · ${op.items.length} 张</span>
        <span class="op-status">${op.undone ? '已撤销' : esc(op.status)}</span>
        ${!op.undone ? `<button class="btn btn-sm" data-undo="${op.id}">撤销</button>` : ''}
      </div>`).join('');
    box.querySelectorAll('[data-undo]').forEach(btn => btn.onclick = () => undoOp(Number(btn.dataset.undo)));
  }

  function tileHtml(p, opts = {}) {
    const badges = [];
    if (p.has_override) badges.push('<span class="tile-badge ov">已校正</span>');
    if (p.dup_role === 'duplicate') badges.push('<span class="tile-badge dup">重复副本</span>');
    else if (p.dup_role === 'original' && p.dup_group) badges.push('<span class="tile-badge dup">重复组</span>');
    const check = opts.selectable
      ? `<input type="checkbox" class="tile-check" data-del="${esc(p.path)}" ${state.selectedDeletes.has(p.path) ? 'checked' : ''}>`
      : '';
    return `<div class="tile" data-path="${esc(p.path)}">
      <img loading="lazy" src="${thumb(p)}" alt="${esc(p.name)}">
      ${badges.join('')}${check}
      <div class="tile-foot">${esc(p.date_short || dateOf(p))} · ${esc(p.place || '地点未知')}</div>
    </div>`;
  }

  function bindTiles(container, list) {
    container.querySelectorAll('.tile').forEach(el => {
      el.onclick = (e) => {
        if (e.target.matches('input[type=checkbox]')) return;
        const idx = list.findIndex(p => p.path === el.dataset.path);
        if (idx >= 0) openLightbox(list, idx);
      };
    });
    container.querySelectorAll('input[data-del]').forEach(cb => {
      cb.onchange = () => {
        const path = cb.dataset.del;
        if (cb.checked) state.selectedDeletes.add(path);
        else state.selectedDeletes.delete(path);
        const cnt = $('#delSelectedCount');
        if (cnt) cnt.textContent = state.selectedDeletes.size;
        const stickyCnt = $('#delSelectedCountSticky');
        if (stickyCnt) stickyCnt.textContent = state.selectedDeletes.size;
      };
    });
  }

  async function renderView() {
    const content = $('#content');
    const view = state.view;
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    if (view === 'moments') {
      $('#viewTitle').textContent = '时刻';
      $('#viewSubtitle').textContent = '按拍摄日期与地点自动聚合，相邻日期同地点合并';
      if (!state.stats.total) return renderEmpty(content);
      const { moments } = await api(withFolder('/api/moments'));
      state.moments = moments;
      if (!moments.length) return renderEmpty(content, '还没有照片', '点击右上角「上传照片」，从手机相册或电脑选择图片。');
      content.innerHTML = moments.map((m, i) => `
        <section class="moment">
          <div class="moment-head">
            <h2>${esc(m.title)}</h2>
            <span class="count">${m.count} 张</span>
            <button class="play" data-play-moment="${i}">▶ 放映此刻</button>
          </div>
          <div class="chips">${LABELS.filter(l => m.counts[l]).map(l => `<span class="chip">${l} <b>${m.counts[l]}</b></span>`).join('')}</div>
          <div class="grid" data-grid="${i}">${m.photos.map(p => tileHtml(p)).join('')}</div>
        </section>`).join('');
      content.querySelectorAll('[data-play-moment]').forEach(btn => {
        btn.onclick = () => startSlideshow(moments[Number(btn.dataset.playMoment)].photos, 0);
      });
      moments.forEach((m, i) => bindTiles(content.querySelector(`[data-grid="${i}"]`), m.photos));
      return;
    }

    if (view === 'duplicates') {
      $('#viewTitle').textContent = '重复组';
      $('#viewSubtitle').textContent = '文件哈希 + 感知哈希检测；仅标记，勾选副本后可手动移入回收站';
      const { photos } = await api(withFolder('/api/photos?dup_only=1'));
      state.photos = photos;
      if (!photos.length) return renderEmpty(content, '未发现重复照片', '上传后会自动标记完全重复与近似重复的照片。');
      const groups = {};
      for (const p of photos) (groups[p.dup_group] ||= []).push(p);
      content.innerHTML = `
        <div class="toolbar">
          <span class="hint">已选中 <b id="delSelectedCount">0</b> 张副本</span>
          <span class="spacer"></span>
          <button class="btn btn-ghost btn-sm" id="btnSelectAllDups">全选副本</button>
          <button class="btn btn-ghost btn-sm" id="btnClearDups">取消全选</button>
          <button class="btn btn-danger btn-sm" id="btnDeleteSelected">删除所选照片</button>
          <button class="btn btn-ghost btn-sm" id="btnPlayAllDups">▶ 放映（每组一张）</button>
        </div>` +
        Object.entries(groups).map(([gid, items], i) => `
          <div class="dup-group">
            <div class="dup-group-head">
              <h3>${gid.startsWith('E') ? '完全重复' : '近似重复'} · 第 ${i + 1} 组</h3>
              <span class="tag">${items.length} 张，默认保留最大原片</span>
              <button class="btn btn-ghost btn-sm" data-select-group="${i}">全选本组副本</button>
            </div>
            <div class="grid" data-dupgrid="${i}">${items.map(p => tileHtml(p, { selectable: p.dup_role === 'duplicate' })).join('')}</div>
          </div>`).join('');
      Object.values(groups).forEach((items, i) => bindTiles(content.querySelector(`[data-dupgrid="${i}"]`), items));
      $('#btnPlayAllDups').onclick = () => startSlideshow(photos.filter(p => p.dup_role !== 'duplicate'), 0);
      const syncDupChecks = () => {
        content.querySelectorAll('input[data-del]').forEach(cb => {
          cb.checked = state.selectedDeletes.has(cb.dataset.del);
        });
        const cnt = $('#delSelectedCount');
        if (cnt) cnt.textContent = state.selectedDeletes.size;
        const stickyCnt = $('#delSelectedCountSticky');
        if (stickyCnt) stickyCnt.textContent = state.selectedDeletes.size;
      };
      $('#btnSelectAllDups').onclick = () => {
        photos.filter(p => p.dup_role === 'duplicate').forEach(p => state.selectedDeletes.add(p.path));
        syncDupChecks();
      };
      $('#btnClearDups').onclick = () => {
        state.selectedDeletes.clear();
        syncDupChecks();
      };
      content.querySelectorAll('[data-select-group]').forEach(btn => {
        btn.onclick = () => {
          const items = Object.values(groups)[Number(btn.dataset.selectGroup)] || [];
          items.filter(p => p.dup_role === 'duplicate').forEach(p => state.selectedDeletes.add(p.path));
          syncDupChecks();
        };
      });
      $('#btnDeleteSelected').onclick = () => {
        if (!state.selectedDeletes.size) return toast('请先勾选要删除的照片');
        openDeletePreview(Array.from(state.selectedDeletes));
      };
      syncDupChecks();
      content.insertAdjacentHTML('beforeend', `
        <div class="dup-sticky">
          <span>已选中 <b id="delSelectedCountSticky">${state.selectedDeletes.size}</b> 张</span>
          <button class="btn btn-danger" id="btnDeleteSelectedSticky">删除所选照片</button>
        </div>`);
      $('#btnDeleteSelectedSticky').onclick = () => {
        if (!state.selectedDeletes.size) return toast('请先勾选要删除的照片');
        openDeletePreview(Array.from(state.selectedDeletes));
      };
      return;
    }

    const isUnknown = view === 'unknown';
    const label = view.startsWith('label:') ? view.split(':')[1] : null;
    const { photos } = await api(withFolder('/api/photos' + (label ? '?label=' + encodeURIComponent(label) : '')));
    const list = isUnknown ? photos.filter(p => !p.taken_at || ['文件修改时间', '未知'].includes(p.time_source)) : photos;
    state.photos = list;
    $('#viewTitle').textContent = isUnknown ? '日期未知 / 待核对' : label;
    $('#viewSubtitle').textContent = isUnknown
      ? '无 EXIF 拍摄时间、由文件修改时间推断的照片，可在查看器中校正'
      : `共 ${list.length} 张 · 点击照片可校正标签、时间与地点`;
    if (!list.length) return renderEmpty(content, '没有符合条件的照片', '可先扫描照片或切换其他分类。');
    const selectable = Boolean(label);
    content.innerHTML = `
      <div class="toolbar">
        <span class="hint">共 <b>${list.length}</b> 张</span>
        ${selectable ? `<span class="hint">已选中 <b id="delSelectedCount">${state.selectedDeletes.size}</b> 张</span>` : ''}
        <span class="spacer"></span>
        ${selectable ? '<button class="btn btn-ghost btn-sm" id="btnSelectAllLabel">全选</button><button class="btn btn-ghost btn-sm" id="btnClearLabel">取消全选</button><button class="btn btn-danger btn-sm" id="btnDeleteSelected">删除所选照片</button>' : ''}
        <button class="btn btn-accent btn-sm" id="btnPlayFiltered">▶ 自动放映</button>
      </div>
      <div class="grid" id="flatGrid">${list.map(p => tileHtml(p, { selectable })).join('')}</div>` + (selectable ? `
        <div class="dup-sticky">
          <span>已选中 <b id="delSelectedCountSticky">${state.selectedDeletes.size}</b> 张</span>
          <button class="btn btn-danger" id="btnDeleteSelectedSticky">删除所选照片</button>
        </div>` : '');
    bindTiles($('#flatGrid'), list);
    $('#btnPlayFiltered').onclick = () => startSlideshow(list, 0);
    if (selectable) {
      const syncLabelChecks = () => {
        content.querySelectorAll('input[data-del]').forEach(cb => {
          cb.checked = state.selectedDeletes.has(cb.dataset.del);
        });
        const cnt = $('#delSelectedCount');
        if (cnt) cnt.textContent = state.selectedDeletes.size;
        const stickyCnt = $('#delSelectedCountSticky');
        if (stickyCnt) stickyCnt.textContent = state.selectedDeletes.size;
      };
      $('#btnSelectAllLabel').onclick = () => {
        list.forEach(p => state.selectedDeletes.add(p.path));
        syncLabelChecks();
      };
      $('#btnClearLabel').onclick = () => {
        state.selectedDeletes.clear();
        syncLabelChecks();
      };
      const deleteSelected = () => {
        if (!state.selectedDeletes.size) return toast('请先勾选要删除的照片');
        openDeletePreview(Array.from(state.selectedDeletes));
      };
      $('#btnDeleteSelected').onclick = deleteSelected;
      $('#btnDeleteSelectedSticky').onclick = deleteSelected;
      syncLabelChecks();
    }
  }

  function renderEmpty(content, title = '开始整理你的照片', desc = '') {
    content.innerHTML = `<div class="empty">
      <div class="empty-ico">◈</div>
      <h2>${esc(title)}</h2>
      <p>${desc || '从手机相册或电脑选择照片上传到云端。登录后可在任意设备打开同一相册。单张会自动缩小并转为 JPEG（约 4.2 MB 上限）。张数和总容量不限额。'}</p>
      <button class="btn btn-primary" id="btnEmptyUpload">上传照片</button>
    </div>`;
    $('#btnEmptyUpload').onclick = () => $('#fileInput').click();
  }

  /* ---------- 查看器与人工校正 ---------- */
  function openLightbox(list, index) {
    state.lbList = list;
    state.lbIndex = index;
    $('#lbEdit').classList.add('hidden');
    $('#lightbox').classList.remove('hidden');
    renderLightbox();
  }
  function closeLightbox() { $('#lightbox').classList.add('hidden'); state.lbPathShown = ''; }

  function resetLightboxView() {
    state.lbScale = 1;
    state.lbRotate = 0;
    state.lbX = 0;
    state.lbY = 0;
    applyLightboxView();
  }

  function rotationFit() {
    const img = $('#lbImg');
    const stage = $('.lb-stage');
    if (!img || !stage || state.lbRotate % 180 === 0) return 1;
    const w = img.clientWidth;
    const h = img.clientHeight;
    if (!w || !h) return 1;
    return Math.min(1, stage.clientWidth / h, stage.clientHeight / w);
  }

  function applyLightboxView() {
    const img = $('#lbImg');
    if (!img) return;
    const scale = state.lbScale * rotationFit();
    img.style.transform = `translate(${state.lbX}px, ${state.lbY}px) rotate(${state.lbRotate}deg) scale(${scale})`;
    img.style.cursor = state.lbScale > 1 ? 'grab' : 'default';
  }

  function zoomLightbox(factor) {
    const next = Math.min(8, Math.max(0.2, state.lbScale * factor));
    state.lbScale = Math.round(next * 100) / 100;
    if (state.lbScale <= 1) { state.lbX = 0; state.lbY = 0; }
    applyLightboxView();
  }

  function rotateLightbox(delta) {
    state.lbRotate = (state.lbRotate + delta + 360) % 360;
    state.lbX = 0;
    state.lbY = 0;
    applyLightboxView();
  }


  function renderLightbox() {
    const p = state.lbList[state.lbIndex];
    if (!p) return closeLightbox();
    if (state.lbPathShown !== p.path) {
      resetLightboxView();
      state.lbPathShown = p.path;
    }
    $('#lbImg').src = slide(p);
    $('#lbMeta').innerHTML = `<b>${esc(p.label)}</b>${p.label_conf != null ? `（置信度 ${Math.round((p.label_conf || 0) * 100)}%）` : ''}
      · ${esc(p.taken_at || '日期未知')} <span style="opacity:.7">[${esc(p.time_source || '')}]</span>
      · ${esc(p.place || '地点未知')} <span style="opacity:.7">[${esc(p.place_source || '')}]</span>
      · ${p.size != null ? fmtSize(p.size) : '大小未知'}
      ${p.label_detail ? ' · ' + esc(p.label_detail) : ''}`;
    $('#edLabel').value = LABELS.includes(p.label) ? p.label : '其他';
    $('#edDate').value = p.taken_at || '';
    $('#edPlace').value = p.place || '';
    const pathBtn = $('#lbPath');
    pathBtn.textContent = p.name || p.path;
    pathBtn.title = p.name || '';
    pathBtn.onclick = () => {};
    const prev = $('#lbPrev');
    const next = $('#lbNext');
    prev.disabled = state.lbIndex <= 0;
    next.disabled = state.lbIndex >= state.lbList.length - 1;
  }

  /* ---------- 幻灯片 ---------- */
  function startSlideshow(list, index = 0) {
    if (!list.length) return toast('当前没有可放映的照片');
    closeLightbox();
    state.ssList = list;
    state.ssIndex = index;
    state.ssPaused = false;
    $('#btnSsPause').textContent = '暂停';
    $('#slideshow').classList.remove('hidden');
    showSlide();
    scheduleSlide();
  }
  function showSlide() {
    const p = state.ssList[state.ssIndex];
    if (!p) return stopSlideshow();
    const img = $('#ssImg');
    img.classList.remove('visible');
    img.src = slide(p);
    void img.offsetWidth;
    img.classList.add('visible');
    $('#ssCaption').textContent = `${captionOf(p)}  ·  ${state.ssIndex + 1} / ${state.ssList.length}`;
  }
  function scheduleSlide() {
    clearTimeout(state.ssTimer);
    if (state.ssPaused) return;
    const sec = Math.max(1, Number(state.cfg.slideshow_seconds) || 4);
    state.ssTimer = setTimeout(() => {
      state.ssIndex = (state.ssIndex + 1) % state.ssList.length;
      showSlide();
      scheduleSlide();
    }, sec * 1000);
  }
  function stopSlideshow() {
    clearTimeout(state.ssTimer);
    $('#slideshow').classList.add('hidden');
  }

  /* ---------- 预览与确认（唯一安全闸门） ---------- */
  function openConfirm(title, preview, mode) {
    state.lastConfirm = { preview, mode };
    $('#confirmTitle').textContent = title;
    $('#confirmWarning').textContent = preview.warning;
    $('#confirmMeta').innerHTML = `共 <b>${preview.total_files}</b> 张 · 合计 <b>${fmtSize(preview.total_size)}</b> · 删除后可在操作记录中撤销`;
    const rows = preview.items.map(it => {
      if (mode === 'archive') {
        return `<div class="file-row"><span class="path">${esc(it.src)}</span><span class="arrow">→</span><span class="path">${esc(it.dst)}</span></div>`;
      }
      return `<div class="file-row"><span class="path">${esc(it.src)}</span></div>`;
    }).join('');
    $('#confirmList').innerHTML = rows;
    $('#confirmResult').classList.add('hidden');
    $('#btnExecute').classList.remove('hidden');
    $('#btnExecute').disabled = false;
    $('#btnExecute').textContent = '我已核对清单，确认执行';
    $('#btnUndo').classList.add('hidden');
    $('#confirmModal').classList.remove('hidden');
  }

  async function executeConfirm() {
    const { preview, mode } = state.lastConfirm;
    const btn = $('#btnExecute');
    btn.disabled = true;
    btn.textContent = '执行中…（请先完成备份）';
    try {
      const url = mode === 'archive' ? '/api/archive/execute' : '/api/delete/execute';
      const res = await api(url, { method: 'POST', body: { token: preview.token, items: preview.items } });
      const summary = mode === 'archive' ? `已移动 ${res.moved}/${res.total} 张` : `已删除 ${res.deleted}/${res.total} 张`;
      const hideUndoDialog = res.ok && state.cfg.show_undo_dialog !== true;
      if (hideUndoDialog) {
        $('#confirmModal').classList.add('hidden');
      } else {
        $('#confirmResult').textContent = res.ok
          ? `${summary}。${res.backup_dir || ''}。可点击下方「撤销本次操作」恢复。`
          : `${summary}，但中途出错：${res.error}。已执行部分可从备份恢复。`;
        $('#confirmResult').classList.remove('hidden');
        btn.classList.add('hidden');
        $('#btnUndo').classList.remove('hidden');
        $('#btnUndo').dataset.opId = res.operation_id;
      }
      if (mode === 'delete' && (res.deleted || 0) > 0) {
        (preview.items || []).slice(0, res.deleted).forEach(it => state.selectedDeletes.delete(it.src));
      }
      await bootstrap();
      if (mode === 'delete') {
        const deletedCount = res.deleted || 0;
        const current = state.lbList && state.lbList[state.lbIndex];
        const lbOpen = !$('#lightbox').classList.contains('hidden');
        if (lbOpen && current && deletedCount > 0) {
          const done = (preview.items || []).slice(0, deletedCount);
          if (done.some(it => it.src === current.path)) {
            const inCategory = String(state.view || '').startsWith('label:');
            if (!inCategory) {
              closeLightbox();
            } else {
              const deleted = new Set(done.map(it => it.src));
              const oldIndex = state.lbIndex;
              const remaining = state.lbList.filter(item => !deleted.has(item.path));
              if (!remaining.length) {
                closeLightbox();
              } else {
                let target = state.lbList.slice(oldIndex + 1).find(item => !deleted.has(item.path));
                if (!target) target = state.lbList.slice(0, oldIndex).reverse().find(item => !deleted.has(item.path));
                state.lbList = remaining;
                state.lbIndex = Math.max(0, remaining.findIndex(item => item.path === target.path));
                renderLightbox();
              }
            }
          }
        }
      }
      toast(res.ok ? summary : '操作部分失败，请查看提示');
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      btn.textContent = '我已核对清单，确认执行';
    }
  }

  async function undoOp(id) {
    try {
      const res = await api('/api/operations/undo', { method: 'POST', body: { id } });
      toast(res.ok ? `已撤销，恢复 ${res.restored} 张` : `撤销失败：${res.error}`, !res.ok);
      await bootstrap();
      $('#confirmModal').classList.add('hidden');
    } catch (err) { toast(err.message, true); }
  }

  async function openDeletePreview(paths) {
    try {
      const preview = await api('/api/delete/preview', { method: 'POST', body: { paths } });
      openConfirm('删除预览', preview, 'delete');
    } catch (err) { toast(err.message, true); }
  }

  /* ---------- 设置 ---------- */
  function openSettings() {
    const c = state.cfg;
    $('#cfgAlbum').value = state.album || '';
    $('#cfgSeconds').value = c.slideshow_seconds || 4;
    $('#cfgMinSize').value = c.min_file_kb ?? 0;
    $('#cfgShowUndo').checked = c.show_undo_dialog === true;
    $('#cfgDhash').value = c.dhash_threshold ?? 5;
    renderOpHistory();
    $('#settingsModal').classList.remove('hidden');
  }
  async function saveSettings() {
    try {
      state.album = $('#cfgAlbum').value.trim();
      if (state.album) localStorage.setItem('photoAlbum', state.album);
      else localStorage.removeItem('photoAlbum');
      const body = {
        slideshow_seconds: Number($('#cfgSeconds').value) || 4,
        min_file_kb: Math.max(0, Number($('#cfgMinSize').value) || 0),
        show_undo_dialog: $('#cfgShowUndo').checked,
        dhash_threshold: Number($('#cfgDhash').value) || 5,
      };
      const res = await api('/api/config', { method: 'POST', body });
      state.cfg = res.config;
      $('#settingsModal').classList.add('hidden');
      await bootstrap();
      toast('设置已保存');
    } catch (err) { toast(err.message, true); }
  }

  async function resetAllRecords() {
    try {
      const info = await api('/api/reset/preview');
      const c = info.counts;
      const ok = window.confirm(
        `即将删除云端照片 ${c.photos} 张、人工校正 ${c.overrides} 条、操作记录 ${c.operations} 条。\n\n原图不可恢复。\n\n确定继续吗？`
      );
      if (!ok) return;
      const res = await api('/api/reset/execute', { method: 'POST', body: {} });
      $('#settingsModal').classList.add('hidden');
      toast(`已清空 ${res.total} 条记录`);
      await bootstrap();
    } catch (err) { toast(err.message, true); }
  }

  /* ---------- 事件绑定 ---------- */
  function setNavOpen(open) {
    $('.sidebar').classList.toggle('open', open);
    $('#navBackdrop').classList.toggle('hidden', !open);
  }

  function bindEvents() {
    $('#btnMenu').onclick = () => setNavOpen(!$('.sidebar').classList.contains('open'));
    $('#navBackdrop').onclick = () => setNavOpen(false);
    $('#btnDrawerHistory').onclick = () => { setNavOpen(false); renderOpHistory(); $('#historyModal').classList.remove('hidden'); };
    $('#btnDrawerSettings').onclick = () => { setNavOpen(false); openSettings(); };
    window.addEventListener('resize', () => { if (window.innerWidth > 900) setNavOpen(false); });

    const folderSel = $('#folderFilter');
    if (folderSel) folderSel.onchange = () => {
      state.folder = folderSel.value;
      if (state.folder) localStorage.setItem('photoFolder', state.folder);
      else localStorage.removeItem('photoFolder');
      state.selectedDeletes.clear();
      bootstrap().catch(err => toast(err.message, true));
    };
    $$('.nav-item[data-view]').forEach(b => b.onclick = () => {
      state.view = b.dataset.view; state.selectedDeletes.clear(); setNavOpen(false); renderView();
    });
    $('#btnScan').onclick = () => $('#fileInput').click();
    const startDownloadAll = () => { setNavOpen(false); downloadPhotos({ album: '' }); };
    const startDownloadAlbum = () => { setNavOpen(false); downloadPhotos({ album: state.folder || '' }); };
    $('#btnDownloadAll').onclick = startDownloadAll;
    $('#btnDownloadAlbum').onclick = startDownloadAlbum;
    $('#btnDrawerDownloadAll').onclick = startDownloadAll;
    $('#btnDrawerDownloadAlbum').onclick = startDownloadAlbum;
    $('#fileInput').onchange = (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      uploadFiles(files);
    };
    $('#btnHistory').onclick = () => { renderOpHistory(); $('#historyModal').classList.remove('hidden'); };
    $('#btnSettings').onclick = openSettings;
    $('#btnTheme').onclick = async () => {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
      await api('/api/config', { method: 'POST', body: { viewer_theme: theme } });
      state.cfg.viewer_theme = theme;
    };
    $$('[data-close]').forEach(b => b.onclick = () => $('#' + b.dataset.close).classList.add('hidden'));
    $('#btnSaveConfig').onclick = saveSettings;
    $('#btnResetAll').onclick = resetAllRecords;
    $('#btnCancelConfirm').onclick = () => $('#confirmModal').classList.add('hidden');
    $('#btnExecute').onclick = executeConfirm;
    $('#btnUndo').onclick = (e) => undoOp(Number(e.target.dataset.opId));
    $('#btnToggleEdit').onclick = () => $('#lbEdit').classList.toggle('hidden');
    bindDropUpload();

    $('#btnCloseLb').onclick = closeLightbox;
    $('#btnZoomIn').onclick = () => zoomLightbox(1.25);
    $('#btnZoomOut').onclick = () => zoomLightbox(0.8);
    $('#btnRotLeft').onclick = () => rotateLightbox(-90);
    $('#btnRotRight').onclick = () => rotateLightbox(90);
    $('#btnViewReset').onclick = () => resetLightboxView();
    const lbStage = $('.lb-stage');
    lbStage.addEventListener('wheel', (e) => {
      if ($('#lightbox').classList.contains('hidden')) return;
      e.preventDefault();
      zoomLightbox(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
    const lbImg = $('#lbImg');
    let dragging = false, dragX = 0, dragY = 0, originX = 0, originY = 0;
    lbImg.addEventListener('mousedown', (e) => {
      if (state.lbScale <= 1) return;
      dragging = true;
      dragX = e.clientX;
      dragY = e.clientY;
      originX = state.lbX;
      originY = state.lbY;
      lbImg.style.cursor = 'grabbing';
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      state.lbX = originX + (e.clientX - dragX);
      state.lbY = originY + (e.clientY - dragY);
      applyLightboxView();
      lbImg.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      applyLightboxView();
    });
    lbImg.addEventListener('load', () => applyLightboxView());

    // 触摸手势：放大后单指平移、双指捏合缩放；未放大时左右滑动切图
    let touchMode = '', lastDist = 0, startX = 0, startY = 0, lastX = 0, lastY = 0;
    const distOf = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    lbStage.addEventListener('touchstart', (e) => {
      if ($('#lightbox').classList.contains('hidden')) return;
      if (e.touches.length === 2) {
        touchMode = 'pinch';
        lastDist = distOf(e.touches);
      } else if (e.touches.length === 1) {
        touchMode = state.lbScale > 1 ? 'pan' : 'swipe';
        startX = lastX = e.touches[0].clientX;
        startY = lastY = e.touches[0].clientY;
      }
    }, { passive: true });
    lbStage.addEventListener('touchmove', (e) => {
      if ($('#lightbox').classList.contains('hidden')) return;
      if (e.touches.length === 2 && touchMode === 'pinch') {
        e.preventDefault();
        const d = distOf(e.touches);
        if (lastDist > 0 && d > 0) zoomLightbox(d / lastDist);
        lastDist = d;
      } else if (e.touches.length === 1 && touchMode === 'pan') {
        e.preventDefault();
        const x = e.touches[0].clientX, y = e.touches[0].clientY;
        state.lbX += x - lastX;
        state.lbY += y - lastY;
        lastX = x; lastY = y;
        applyLightboxView();
      }
    }, { passive: false });
    lbStage.addEventListener('touchend', (e) => {
      if (touchMode === 'swipe' && e.changedTouches.length === 1) {
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0 && state.lbIndex < state.lbList.length - 1) { state.lbIndex += 1; renderLightbox(); }
          else if (dx > 0 && state.lbIndex > 0) { state.lbIndex -= 1; renderLightbox(); }
        }
      }
      if (e.touches.length === 0) touchMode = '';
      else if (e.touches.length === 1) {
        touchMode = state.lbScale > 1 ? 'pan' : 'swipe';
        lastX = startX = e.touches[0].clientX;
        lastY = startY = e.touches[0].clientY;
      } else if (e.touches.length === 2) { touchMode = 'pinch'; lastDist = distOf(e.touches); }
    }, { passive: true });

    // 幻灯片触摸滑动与按钮
    const ss = $('#slideshow');
    let ssStartX = 0, ssStartY = 0;
    ss.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      ssStartX = e.touches[0].clientX;
      ssStartY = e.touches[0].clientY;
    }, { passive: true });
    ss.addEventListener('touchend', (e) => {
      if (!e.changedTouches.length || e.touches.length || !state.ssList.length) return;
      const dx = e.changedTouches[0].clientX - ssStartX;
      const dy = e.changedTouches[0].clientY - ssStartY;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) state.ssIndex = (state.ssIndex + 1) % state.ssList.length;
        else state.ssIndex = (state.ssIndex - 1 + state.ssList.length) % state.ssList.length;
        showSlide(); scheduleSlide();
      }
    }, { passive: true });
    $('#btnSsPause').onclick = () => {
      state.ssPaused = !state.ssPaused;
      $('#btnSsPause').textContent = state.ssPaused ? '继续' : '暂停';
      scheduleSlide();
    };
    $('#btnSsExit').onclick = stopSlideshow;

    $('#lbPrev').onclick = () => { if (state.lbIndex <= 0) return; state.lbIndex -= 1; renderLightbox(); };
    $('#lbNext').onclick = () => { if (state.lbIndex >= state.lbList.length - 1) return; state.lbIndex += 1; renderLightbox(); };
    $('#btnPlayFromLb').onclick = () => startSlideshow(state.lbList, state.lbIndex);
    $('#btnDeleteOne').onclick = () => openDeletePreview([state.lbList[state.lbIndex].path]);
    $('#btnSaveOverride').onclick = async () => {
      const p = state.lbList[state.lbIndex];
      try {
        await api('/api/override', { method: 'POST', body: {
          path: p.path, label: $('#edLabel').value, taken_at: $('#edDate').value.trim(), place: $('#edPlace').value.trim(),
        }});
        toast('人工校正已保存，重新扫描不会覆盖');
        await bootstrap();
        Object.assign(p, { label: $('#edLabel').value, taken_at: $('#edDate').value.trim() || null, place: $('#edPlace').value.trim() || null, has_override: true });
        renderLightbox();
      } catch (err) { toast(err.message, true); }
    };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('.sidebar').classList.contains('open')) {
        setNavOpen(false);
        return;
      }
      if (!$('#confirmModal').classList.contains('hidden') && e.key === 'Enter' && !e.repeat) {
        const exec = $('#btnExecute');
        const tag = (e.target && e.target.tagName) || '';
        if (!exec.classList.contains('hidden') && !exec.disabled && tag !== 'BUTTON' && tag !== 'TEXTAREA' && tag !== 'INPUT' && tag !== 'SELECT') {
          e.preventDefault();
          exec.click();
        }
        return;
      }
      if (!$('#slideshow').classList.contains('hidden')) {
        if (e.key === 'Escape') stopSlideshow();
        else if (e.key === 'ArrowRight') { state.ssIndex = (state.ssIndex + 1) % state.ssList.length; showSlide(); scheduleSlide(); }
        else if (e.key === 'ArrowLeft') { state.ssIndex = (state.ssIndex - 1 + state.ssList.length) % state.ssList.length; showSlide(); scheduleSlide(); }
        else if (e.key === ' ') { e.preventDefault(); state.ssPaused = !state.ssPaused; scheduleSlide(); }
        return;
      }
      if (!$('#lightbox').classList.contains('hidden')) {
        if (e.key === 'Escape') closeLightbox();
        else if (e.key === 'ArrowRight') $('#lbNext').click();
        else if (e.key === 'ArrowLeft') $('#lbPrev').click();
        else if (e.key === 'Delete') {
          const tag = (e.target && e.target.tagName) || '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
          if (!$('#confirmModal').classList.contains('hidden')) return;
          e.preventDefault();
          $('#btnDeleteOne').click();
        }
      }
    });
  }

  function syncDownloadButtons() {
    const hasAlbum = Boolean(state.folder);
    const hasPhotos = (state.stats.total || 0) > 0;
    ['#btnDownloadAll', '#btnDrawerDownloadAll'].forEach((sel) => {
      const el = $(sel);
      if (el) el.disabled = !hasPhotos;
    });
    ['#btnDownloadAlbum', '#btnDrawerDownloadAlbum'].forEach((sel) => {
      const el = $(sel);
      if (el) el.disabled = !hasAlbum || !hasPhotos;
    });
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(n) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; }
  function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; }

  function encodeName(name) {
    return new TextEncoder().encode(name);
  }

  function uniqueZipPath(used, dir, rawName) {
    let base = String(rawName || 'photo.jpg').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '_') || 'photo.jpg';
    if (!/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(base)) base += '.jpg';
    const folder = String(dir || '未分组').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '_') || '未分组';
    let rel = folder + '/' + base;
    let n = 1;
    const dot = base.lastIndexOf('.');
    while (used.has(rel.toLowerCase())) {
      const next = `${base.slice(0, dot)}-${n}${base.slice(dot)}`;
      rel = folder + '/' + next;
      n += 1;
    }
    used.add(rel.toLowerCase());
    return rel;
  }

  function buildZip(entries) {
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((Math.max(now.getFullYear(), 1980) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
      const nameBytes = encodeName(entry.name);
      const data = entry.data;
      const crc = crc32(data);
      const gp = 0x0800;
      const local = [
        u32(0x04034b50), u16(20), u16(gp), u16(0), u16(dosTime), u16(dosDate),
        u32(crc), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0),
        nameBytes, data,
      ];
      const localSize = 30 + nameBytes.length + data.length;
      const central = [
        u32(0x02014b50), u16(20), u16(20), u16(gp), u16(0), u16(dosTime), u16(dosDate),
        u32(crc), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0), u16(0),
        u16(0), u16(0), u32(0), u32(offset), nameBytes,
      ];
      locals.push(...local);
      centrals.push(...central);
      offset += localSize;
    }
    const centralStart = offset;
    let centralSize = 0;
    for (const part of centrals) centralSize += part.length;
    const eocd = [
      u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
      u32(centralSize), u32(centralStart), u16(0),
    ];
    const chunks = [...locals, ...centrals, ...eocd];
    let total = 0;
    for (const part of chunks) total += part.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of chunks) { out.set(part, pos); pos += part.length; }
    return out;
  }

  async function downloadPhotos({ album }) {
    if (state.polling) return toast('请等待当前上传或下载完成');
    const scoped = Boolean(album);
    if (scoped && !album) return toast('请先选择一个相册', true);
    try {
      const query = scoped ? '/api/photos?folder=' + encodeURIComponent(album) : '/api/photos';
      const { photos } = await api(query);
      if (!photos.length) return toast(scoped ? '当前相册没有照片' : '没有可下载的照片', true);
      state.polling = true;
      $('#scanBanner').classList.remove('hidden');
      const used = new Set();
      const entries = [];
      for (let i = 0; i < photos.length; i += 1) {
        const p = photos[i];
        $('#scanFill').style.width = Math.round((i / photos.length) * 100) + '%';
        $('#scanText').textContent = `正在打包 ${i + 1}/${photos.length}：${p.name || ''}`;
        const res = await fetch(slide(p));
        if (!res.ok) throw new Error(`下载失败：${p.name || p.path}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        const dir = scoped ? album : (p.album || '未分组');
        entries.push({ name: uniqueZipPath(used, dir, p.name), data: buf });
      }
      $('#scanText').textContent = '正在生成压缩包…';
      const zip = buildZip(entries);
      const blob = new Blob([zip], { type: 'application/zip' });
      const stamp = new Date().toISOString().slice(0, 10);
      const label = scoped ? album : '全部照片';
      const fileName = `PhotoMoments-${label.replace(/[\\/:*?"<>|]+/g, '_')}-${stamp}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      $('#scanFill').style.width = '100%';
      $('#scanText').textContent = `已开始下载 ${photos.length} 张`;
      toast(`已打包 ${photos.length} 张`);
    } catch (err) {
      toast(err.message || String(err), true);
    } finally {
      state.polling = false;
      setTimeout(() => $('#scanBanner').classList.add('hidden'), 1800);
    }
  }

  /* ---------- 上传：客户端压缩 + EXIF ---------- */
  function bindDropUpload() {
    const mask = $('#dropMask');
    let dragCount = 0;
    window.addEventListener('dragenter', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      dragCount += 1;
      mask.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCount = Math.max(0, dragCount - 1);
      if (!dragCount) mask.classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCount = 0;
      mask.classList.add('hidden');
      const files = Array.from(e.dataTransfer.files || []).filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
      if (files.length) uploadFiles(files);
    });
  }

  function readAscii(view, offset, length) {
    let out = '';
    for (let i = 0; i < length; i += 1) {
      const code = view.getUint8(offset + i);
      if (!code) break;
      out += String.fromCharCode(code);
    }
    return out.trim();
  }

  function parseJpegExif(buffer) {
    const view = new DataView(buffer);
    const empty = { takenAt: null, timeSource: '未知', lat: null, lon: null, cameraMake: null, orientation: 1 };
    if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return empty;
    let offset = 2;
    while (offset + 4 < view.byteLength) {
      if (view.getUint8(offset) !== 0xff) break;
      const marker = view.getUint8(offset + 1);
      const size = view.getUint16(offset + 2);
      if (marker === 0xe1 && size > 8 && readAscii(view, offset + 4, 4) === 'Exif') {
        return parseTiff(buffer, offset + 10, empty);
      }
      if (size < 2) break;
      offset += 2 + size;
    }
    return empty;
  }

  function parseTiff(buffer, tiffStart, empty) {
    const view = new DataView(buffer);
    const endian = String.fromCharCode(view.getUint8(tiffStart), view.getUint8(tiffStart + 1));
    const little = endian === 'II';
    if (endian !== 'II' && endian !== 'MM') return empty;
    const result = { ...empty };
    let latRef = '', lonRef = '', latValues = [], lonValues = [];
    const visited = new Set();
    const readIfd = (ifdOffset, kind) => {
      const abs = tiffStart + ifdOffset;
      if (abs + 2 > view.byteLength || visited.has(abs)) return;
      visited.add(abs);
      const count = view.getUint16(abs, little);
      for (let i = 0; i < count; i += 1) {
        const entry = abs + 2 + i * 12;
        if (entry + 12 > view.byteLength) return;
        const tag = view.getUint16(entry, little);
        const type = view.getUint16(entry + 2, little);
        const num = view.getUint32(entry + 4, little);
        const valueOff = entry + 8;
        const typeSize = type === 3 ? 2 : type === 4 || type === 9 ? 4 : type === 5 || type === 10 ? 8 : 1;
        const byteLen = num * typeSize;
        const dataOffset = byteLen > 4 ? tiffStart + view.getUint32(valueOff, little) : valueOff;
        if (dataOffset < 0 || dataOffset + Math.min(byteLen, 256) > view.byteLength) continue;
        if (kind === 'ifd0' && tag === 0x010f && type === 2) result.cameraMake = readAscii(view, dataOffset, num);
        else if (kind === 'ifd0' && tag === 0x0112 && type === 3) result.orientation = view.getUint16(dataOffset, little) || 1;
        else if (kind === 'ifd0' && tag === 0x8769 && type === 4) readIfd(view.getUint32(valueOff, little), 'exif');
        else if (kind === 'ifd0' && tag === 0x8825 && type === 4) readIfd(view.getUint32(valueOff, little), 'gps');
        else if (kind === 'exif' && (tag === 0x9003 || tag === 0x9004) && type === 2) {
          const raw = readAscii(view, dataOffset, num);
          const match = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
          if (match && (!result.takenAt || tag === 0x9003)) {
            result.takenAt = `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
            result.timeSource = 'EXIF';
          }
        } else if (kind === 'gps' && tag === 1 && type === 2) latRef = readAscii(view, dataOffset, num);
        else if (kind === 'gps' && tag === 3 && type === 2) lonRef = readAscii(view, dataOffset, num);
        else if (kind === 'gps' && tag === 2 && type === 5) {
          latValues = [];
          for (let k = 0; k < Math.min(num, 3); k += 1) {
            const n = view.getUint32(dataOffset + k * 8, little);
            const d = view.getUint32(dataOffset + k * 8 + 4, little) || 1;
            latValues.push(n / d);
          }
        } else if (kind === 'gps' && tag === 4 && type === 5) {
          lonValues = [];
          for (let k = 0; k < Math.min(num, 3); k += 1) {
            const n = view.getUint32(dataOffset + k * 8, little);
            const d = view.getUint32(dataOffset + k * 8 + 4, little) || 1;
            lonValues.push(n / d);
          }
        }
      }
    };
    readIfd(view.getUint32(tiffStart + 4, little), 'ifd0');
    const dms = (values, ref) => {
      if (values.length < 3) return null;
      const sign = ref === 'S' || ref === 'W' ? -1 : 1;
      return sign * (values[0] + values[1] / 60 + values[2] / 3600);
    };
    if (latValues.length && latRef) result.lat = dms(latValues, latRef);
    if (lonValues.length && lonRef) result.lon = dms(lonValues, lonRef);
    return result;
  }

  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`无法解码 ${file.name}（HEIC 请在系统相册中导出为 JPEG）`));
      };
      img.src = url;
    });
  }

  function orientedSize(w, h, orientation) {
    return orientation >= 5 && orientation <= 8 ? { w: h, h: w } : { w, h };
  }

  function drawOriented(img, orientation) {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const { w, h } = orientedSize(srcW, srcH, orientation);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    switch (orientation) {
      case 2: ctx.transform(-1, 0, 0, 1, w, 0); break;
      case 3: ctx.transform(-1, 0, 0, -1, w, h); break;
      case 4: ctx.transform(1, 0, 0, -1, 0, h); break;
      case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
      case 6: ctx.transform(0, 1, -1, 0, w, 0); break;
      case 7: ctx.transform(0, -1, -1, 0, w, h); break;
      case 8: ctx.transform(0, -1, 1, 0, 0, h); break;
      default: break;
    }
    ctx.drawImage(img, 0, 0);
    return canvas;
  }

  function canvasToBlob(source, maxEdge, quality) {
    const w0 = source.width;
    const h0 = source.height;
    const scale = Math.min(1, maxEdge / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(source, 0, 0, w, h);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve({ blob, width: w, height: h, canvas }), 'image/jpeg', quality));
  }

  function computeDhash(canvas) {
    const work = document.createElement('canvas');
    work.width = 9;
    work.height = 8;
    const ctx = work.getContext('2d');
    ctx.drawImage(canvas, 0, 0, 9, 8);
    const data = ctx.getImageData(0, 0, 9, 8).data;
    let bits = '';
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const i = (y * 9 + x) * 4;
        const j = (y * 9 + x + 1) * 4;
        const left = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        const right = data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114;
        bits += left > right ? '1' : '0';
      }
    }
    let hex = '';
    for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex;
  }

  async function processFile(file) {
    const buf = await file.arrayBuffer();
    const exif = parseJpegExif(buf);
    const img = await loadImageFile(file);
    const oriented = drawOriented(img, exif.orientation || 1);
    let quality = 0.82;
    let display = await canvasToBlob(oriented, 2560, quality);
    while (display.blob && display.blob.size > 4_100_000 && quality > 0.5) {
      quality -= 0.08;
      display = await canvasToBlob(oriented, 2560, quality);
    }
    if (!display.blob || display.blob.size > 4_200_000) {
      display = await canvasToBlob(oriented, 1920, 0.72);
    }
    if (!display.blob) throw new Error(`${file.name} 压缩失败`);
    let thumb = await canvasToBlob(oriented, 480, 0.72);
    let tq = 0.72;
    while (thumb.blob && thumb.blob.size > 200_000 && tq > 0.4) {
      tq -= 0.1;
      thumb = await canvasToBlob(oriented, 480, tq);
    }
    if (!thumb.blob) throw new Error(`${file.name} 缩略图失败`);
    return {
      name: file.name,
      display: display.blob,
      thumb: thumb.blob,
      width: display.width,
      height: display.height,
      dhash: computeDhash(oriented),
      takenAt: exif.takenAt,
      timeSource: exif.takenAt ? 'EXIF' : null,
      lat: exif.lat,
      lon: exif.lon,
      cameraMake: exif.cameraMake,
      lastModified: file.lastModified || null,
    };
  }

  async function uploadFiles(files) {
    if (!files.length) return;
    const minBytes = Math.max(0, Number(state.cfg.min_file_kb) || 0) * 1024;
    const picked = files.filter((f) => f.size >= minBytes);
    if (!picked.length) return toast('没有符合大小要求的图片', true);
    if (picked.length < files.length) toast(`已跳过 ${files.length - picked.length} 个过小的文件`);
    state.polling = true;
    $('#scanBanner').classList.remove('hidden');
    let added = 0, dup = 0, failed = 0;
    for (let i = 0; i < picked.length; i += 1) {
      const file = picked[i];
      $('#scanFill').style.width = Math.round((i / picked.length) * 100) + '%';
      $('#scanText').textContent = `正在处理 ${i + 1}/${picked.length}：${file.name}`;
      try {
        const item = await processFile(file);
        const fd = new FormData();
        fd.append('photo', item.display, item.name.replace(/\.[^.]+$/, '') + '.jpg');
        fd.append('thumb', item.thumb, 'thumb.jpg');
        fd.append('meta', JSON.stringify({
          name: item.name,
          album: state.album || '',
          width: item.width,
          height: item.height,
          dhash: item.dhash,
          takenAt: item.takenAt,
          timeSource: item.timeSource,
          lat: item.lat,
          lon: item.lon,
          cameraMake: item.cameraMake,
          lastModified: item.lastModified,
        }));
        const res = await fetch('/api/upload', { method: 'POST', body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || `上传失败 (${res.status})`);
        if (data.duplicate) dup += 1;
        else added += 1;
      } catch (err) {
        failed += 1;
        toast(err.message || String(err), true);
      }
    }
    $('#scanFill').style.width = '100%';
    $('#scanText').textContent = `完成：新增 ${added}，已存在 ${dup}，失败 ${failed}`;
    state.polling = false;
    setTimeout(() => $('#scanBanner').classList.add('hidden'), 2200);
    await bootstrap();
    if (added) toast(`已上传 ${added} 张`);
  }

  bindEvents();
  bootstrap().catch(err => toast(err.message, true));
})();
