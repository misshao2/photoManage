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
    sel.innerHTML = '<option value="">全部目录</option>' + folders.map(f =>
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
  const thumb = (p) => `/thumbs/${p.sha256.slice(0, 2)}/${p.sha256}_g.jpg`;
  const slide = (p) => '/media/slide?path=' + encodeURIComponent(p.path);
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
      if (!state.cfg.scan_roots?.length) return renderEmpty(content);
      const { moments } = await api(withFolder('/api/moments'));
      state.moments = moments;
      if (!moments.length) return renderEmpty(content, '扫描结果为空', '点击右上角「扫描照片」开始建立索引。');
      content.innerHTML = moments.map((m, i) => `
        <section class="moment">
          <div class="moment-head">
            <h2>${esc(m.title)}</h2>
            <span class="count">${m.count} 张</span>
            <button class="play" data-play-moment="${i}">▶ 放映此刻</button>
            <button class="btn btn-ghost btn-sm" data-archive-moment="${esc(m.id)}">归档此刻</button>
          </div>
          <div class="chips">${LABELS.filter(l => m.counts[l]).map(l => `<span class="chip">${l} <b>${m.counts[l]}</b></span>`).join('')}</div>
          <div class="grid" data-grid="${i}">${m.photos.map(p => tileHtml(p)).join('')}</div>
        </section>`).join('');
      content.querySelectorAll('[data-play-moment]').forEach(btn => {
        btn.onclick = () => startSlideshow(moments[Number(btn.dataset.playMoment)].photos, 0);
      });
      content.querySelectorAll('[data-archive-moment]').forEach(btn => {
        btn.onclick = () => openArchivePreview({ scope: { moment: btn.dataset.archiveMoment, folder: state.folder || undefined } });
      });
      moments.forEach((m, i) => bindTiles(content.querySelector(`[data-grid="${i}"]`), m.photos));
      return;
    }

    if (view === 'duplicates') {
      $('#viewTitle').textContent = '重复组';
      $('#viewSubtitle').textContent = '文件哈希 + 感知哈希检测；仅标记，勾选副本后可手动移入回收站';
      const { photos } = await api(withFolder('/api/photos?dup_only=1'));
      state.photos = photos;
      if (!photos.length) return renderEmpty(content, '未发现重复照片', '扫描后会自动标记完全重复与近似重复的照片。');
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
        ${label ? '<button class="btn btn-ghost btn-sm" id="btnArchiveLabel">归档当前分类</button>' : ''}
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
    const archiveLabelBtn = $('#btnArchiveLabel');
    if (archiveLabelBtn) archiveLabelBtn.onclick = () => openArchivePreview({ scope: { label, folder: state.folder || undefined } });
  }

  function renderEmpty(content, title = '开始整理你的照片', desc = '') {
    content.innerHTML = `<div class="empty">
      <div class="empty-ico">◈</div>
      <h2>${esc(title)}</h2>
      <p>${desc || '先在「设置」中填写照片根目录，再点击「扫描照片」建立索引。程序只读取照片，不会改动原文件。'}</p>
      <button class="btn btn-primary" id="btnEmptySettings">设置照片目录</button>
    </div>`;
    $('#btnEmptySettings').onclick = openSettings;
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
    pathBtn.textContent = p.path;
    pathBtn.title = '打开文件所在位置';
    pathBtn.onclick = async () => {
      try {
        await api('/api/reveal', { method: 'POST', body: { path: p.path } });
      } catch (err) { toast(err.message, true); }
    };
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
    $('#confirmMeta').innerHTML = `共 <b>${preview.total_files}</b> 张 · 合计 <b>${fmtSize(preview.total_size)}</b> · 分批处理（每批 ≤ ${preview.max_batch} 张）· 执行前强制备份至 <code>.data/backup/</code>`;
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
      const summary = mode === 'archive' ? `已移动 ${res.moved}/${res.total} 张` : `已移入回收站 ${res.deleted}/${res.total} 张`;
      const hideUndoDialog = res.ok && state.cfg.show_undo_dialog !== true;
      if (hideUndoDialog) {
        $('#confirmModal').classList.add('hidden');
      } else {
        $('#confirmResult').textContent = res.ok
          ? `${summary}。备份目录：${res.backup_dir}。可点击下方「撤销本次操作」恢复。`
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

  async function openArchivePreview(payload = {}) {
    if (!state.cfg.archive_root) {
      toast('请先设置归档目录', true);
      openSettings();
      $('#cfgArchiveRoot').focus();
      return;
    }
    if (!payload.paths && !payload.scope) {
      toast('请在某个时刻上点「归档此刻」，或在分类里归档当前分类', true);
      return;
    }
    try {
      const preview = await api('/api/archive/preview', { method: 'POST', body: payload });
      openConfirm('归档预览', preview, 'archive');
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
    $('#cfgRoots').value = (c.scan_roots || []).join('\n');
    $('#cfgArchiveRoot').value = c.archive_root || '';
    $('#cfgTemplate').innerHTML = (state.templates || []).map(t => `<option ${t === c.archive_template ? 'selected' : ''}>${esc(t)}</option>`).join('');
    $('#cfgSeconds').value = c.slideshow_seconds || 4;
    $('#cfgMinSize').value = c.min_file_kb ?? 200;
    $('#cfgShowUndo').checked = c.show_undo_dialog === true;
    $('#cfgAutoClean').checked = c.auto_clean_invalid !== false;
    $('#cfgDhash').value = c.dhash_threshold ?? 5;
    $('#cfgGeoProvider').value = c.geo_provider || 'amap';
    $('#cfgGeoKey').value = c.geo_api_key || '';
    renderOpHistory();
    $('#settingsModal').classList.remove('hidden');
  }
  async function saveSettings() {
    try {
      const body = {
        scan_roots: $('#cfgRoots').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
        archive_root: $('#cfgArchiveRoot').value.trim(),
        archive_template: $('#cfgTemplate').value,
        slideshow_seconds: Number($('#cfgSeconds').value) || 4,
        min_file_kb: Math.max(0, Number($('#cfgMinSize').value) || 0),
        show_undo_dialog: $('#cfgShowUndo').checked,
        auto_clean_invalid: $('#cfgAutoClean').checked,
        dhash_threshold: Number($('#cfgDhash').value) || 5,
        geo_provider: $('#cfgGeoProvider').value,
        geo_api_key: $('#cfgGeoKey').value.trim(),
      };
      const res = await api('/api/config', { method: 'POST', body });
      state.cfg = res.config;
      $('#settingsModal').classList.add('hidden');
      await bootstrap();
      if (body.scan_roots.length) {
        toast('设置已保存，开始扫描');
        await startScan(false);
      } else {
        toast('设置已保存');
      }
    } catch (err) { toast(err.message, true); }
  }

  async function cleanInvalidLinks() {
    try {
      const info = await api('/api/cleanup/preview');
      if (!info.invalid) return toast(`没有失效索引：${info.total} 条记录全部有效`);
      const ok = window.confirm(
        `共 ${info.total} 条索引，其中 ${info.invalid} 条指向的文件已不存在（其中 ${info.marked_missing} 条已标记失效）。\n\n` +
        `将先备份索引库，再移除这些失效索引记录；不会删除任何照片文件。\n\n确定继续吗？`
      );
      if (!ok) return;
      const res = await api('/api/cleanup/execute', { method: 'POST', body: {} });
      toast(`已清理 ${res.removed} 条失效索引，保留 ${res.kept} 条；已备份 ${res.backup.split(/[\\/]/).pop()}`);
      await bootstrap();
    } catch (err) { toast(err.message, true); }
  }

  async function resetAllRecords() {
    try {
      const info = await api('/api/reset/preview');
      const c = info.counts;
      const ok = window.confirm(
        `即将清空：照片索引 ${c.photos} 条、人工校正 ${c.overrides} 条、地名缓存 ${c.geo_cache} 条、操作记录 ${c.operations} 条。\n\n` +
        `不会删除或移动任何照片文件，执行前会自动备份索引库；清空后将按当前照片根目录重新扫描。\n\n确定继续吗？`
      );
      if (!ok) return;
      const res = await api('/api/reset/execute', { method: 'POST', body: {} });
      $('#settingsModal').classList.add('hidden');
      toast(`已清空 ${res.total} 条记录，已备份 ${res.backup.split(/[\\/]/).pop()}`);
      await bootstrap();
      if (state.cfg.scan_roots?.length) await startScan(false);
      else { toast('索引已清空，请先填写照片根目录再扫描'); openSettings(); }
    } catch (err) { toast(err.message, true); }
  }

  async function startScan(full = false) {
    try {
      if (!state.cfg.scan_roots?.length) {
        toast('请先在设置中填写照片根目录', true);
        return openSettings();
      }
      const res = await api('/api/scan', { method: 'POST', body: { full } });
      if (!res.started) return toast(res.reason, true);
      state.polling = true;
      $('#scanBanner').classList.remove('hidden');
      pollScan();
    } catch (err) { toast(err.message, true); }
  }
  async function pollScan() {
    const s = await api('/api/scan/status');
    const pct = s.total ? Math.round(s.processed / s.total * 100) : 0;
    $('#scanFill').style.width = pct + '%';
    $('#scanText').textContent = s.running
      ? `${s.phase} · ${s.processed}/${s.total}（新增 ${s.added}，更新 ${s.updated}，跳过 ${s.skipped}）`
      : `扫描完成：新增 ${s.added}，更新 ${s.updated}，跳过 ${s.skipped}，清理失效 ${s.cleaned || 0}，失败 ${s.errors.length}`;
    if (s.running) return setTimeout(pollScan, 700);
    state.polling = false;
    setTimeout(() => $('#scanBanner').classList.add('hidden'), 2500);
    if (s.errors.length) toast(`扫描完成，但有 ${s.errors.length} 个文件读取失败`, true);
    await bootstrap();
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
    $$('.nav-item').forEach(b => b.onclick = () => {
      state.view = b.dataset.view; state.selectedDeletes.clear(); setNavOpen(false); renderView();
    });
    $('#btnScan').onclick = () => startScan(false);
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
    $('#btnCleanInvalid').onclick = cleanInvalidLinks;
    $('#btnResetAll').onclick = resetAllRecords;
    $('#btnCancelConfirm').onclick = () => $('#confirmModal').classList.add('hidden');
    $('#btnExecute').onclick = executeConfirm;
    $('#btnUndo').onclick = (e) => undoOp(Number(e.target.dataset.opId));
    $('#btnPickRoot').onclick = async () => {
      try {
        const res = await api('/api/pick-folder', { method: 'POST', body: { title: '选择照片文件夹' } });
        if (!res.path) return;
        $('#cfgRoots').value = res.path;
      } catch (err) { toast(err.message, true); }
    };
    $('#btnToggleEdit').onclick = () => $('#lbEdit').classList.toggle('hidden');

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

  bindEvents();
  bootstrap().catch(err => toast(err.message, true));
})();
