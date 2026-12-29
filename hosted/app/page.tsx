import Script from "next/script";

export default function Page() {
  return (
    <>
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">◈</div>
            <div>
              <div className="brand-name">PhotoMoments</div>
              <div className="brand-sub">云端照片时刻</div>
            </div>
          </div>
          <nav className="nav" id="nav">
            <button className="nav-item active" data-view="moments"><span className="nav-ico">▦</span><span>时刻</span><em id="cnt-moments"></em></button>
            <div className="nav-group">内容分类</div>
            <button className="nav-item" data-view="label:风景"><span className="nav-ico">▣</span><span>风景</span><em id="cnt-风景"></em></button>
            <button className="nav-item" data-view="label:人像"><span className="nav-ico">◉</span><span>人像</span><em id="cnt-人像"></em></button>
            <button className="nav-item" data-view="label:截图"><span className="nav-ico">▤</span><span>截图</span><em id="cnt-截图"></em></button>
            <button className="nav-item" data-view="label:其他"><span className="nav-ico">◇</span><span>其他</span><em id="cnt-其他"></em></button>
            <div className="nav-group">整理</div>
            <button className="nav-item" data-view="duplicates"><span className="nav-ico">⧉</span><span>重复组</span><em id="cnt-duplicates"></em></button>
            <button className="nav-item" data-view="unknown"><span className="nav-ico">◌</span><span>日期未知</span><em id="cnt-unknown"></em></button>
          </nav>
          <div className="drawer-actions">
            <button className="nav-item" id="btnDrawerDownloadAll"><span className="nav-ico">↓</span><span>下载全部照片</span></button>
            <button className="nav-item" id="btnDrawerDownloadAlbum"><span className="nav-ico">↓</span><span>下载当前相册</span></button>
            <button className="nav-item" id="btnDrawerHistory"><span className="nav-ico">↶</span><span>操作记录</span></button>
            <button className="nav-item" id="btnDrawerSettings"><span className="nav-ico">⚙</span><span>设置</span></button>
          </div>
          <div className="sidebar-foot">
            <div className="stat-line" id="statLine">尚未上传照片</div>
            <div className="privacy" id="privacyLine">需登录 · 照片存于云端数据库</div>
          </div>
        </aside>

        <main className="main">
          <header className="topbar">
            <div className="topbar-title">
              <button className="btn btn-icon btn-menu" id="btnMenu" title="打开菜单" aria-label="打开菜单">☰</button>
              <div>
                <h1 id="viewTitle">时刻</h1>
                <span className="subtitle" id="viewSubtitle">按拍摄日期与地点聚合</span>
              </div>
            </div>
            <div className="topbar-actions">
              <label className="folder-filter"><span className="folder-filter-label">相册</span>
                <select id="folderFilter" title="只显示一个相册">
                  <option value="">全部相册</option>
                </select>
              </label>
              <button className="btn btn-primary" id="btnScan">上传照片</button>
              <button className="btn btn-ghost" id="btnDownloadAll" title="打包下载全部照片">下载全部</button>
              <button className="btn btn-ghost" id="btnDownloadAlbum" title="打包下载当前相册" disabled>下载相册</button>
              <button className="btn btn-ghost" id="btnHistory">操作记录</button>
              <button className="btn btn-ghost" id="btnSettings">设置</button>
              <button className="btn btn-icon" id="btnTheme" title="切换明暗主题">◐</button>
            </div>
          </header>

          <div className="scan-banner hidden" id="scanBanner">
            <div className="scan-spinner"></div>
            <div className="scan-text" id="scanText">正在上传…</div>
            <div className="scan-bar"><div className="scan-fill" id="scanFill"></div></div>
          </div>

          <div className="content" id="content"></div>
        </main>
        <div className="nav-backdrop hidden" id="navBackdrop"></div>
      </div>

      <input id="fileInput" className="hidden" type="file" accept="image/*" multiple />

      <div className="modal hidden" id="settingsModal">
        <div className="modal-card modal-wide">
          <div className="modal-head"><h2>设置</h2><button className="close" data-close="settingsModal">✕</button></div>
          <div className="modal-body">
            <div className="field">
              <label>本次上传归入相册（可选）</label>
              <input id="cfgAlbum" placeholder="例如：2024 杭州，或留空" />
              <small>手机可从相册多选上传。页面会自动缩小并转为 JPEG，以便云端保存。不读取电脑磁盘路径。</small>
            </div>
            <div className="field">
              <label>忽略小于此大小的原文件（KB）</label>
              <input id="cfgMinSize" type="number" min="0" max="102400" defaultValue={0} />
              <small>默认 0。设为 200 可跳过过小的图。</small>
            </div>
            <div className="field">
              <label>幻灯片停留（秒）</label>
              <input id="cfgSeconds" type="number" min="1" max="60" />
            </div>
            <div className="field">
              <label className="check-line"><input id="cfgShowUndo" type="checkbox" /> 删除完成后显示撤销弹框</label>
              <small>关闭后删除完成会直接关掉确认框，仍可在「操作记录」里撤销。</small>
            </div>
            <div className="field">
              <label>清空云端相册</label>
              <div className="danger-box">删除当前登录账号下的全部云端照片、人工校正与操作记录。不可恢复原图。</div>
            </div>
            <div className="field">
              <button className="btn btn-danger btn-sm" id="btnResetAll">清空我的全部照片</button>
            </div>
            <details className="advanced">
              <summary>高级设置</summary>
              <div className="field">
                <label>近似重复阈值（0–16，越小越严格）</label>
                <input id="cfgDhash" type="number" min="0" max="16" />
              </div>
            </details>
          </div>
          <div className="modal-foot">
            <button className="btn btn-ghost" data-close="settingsModal">取消</button>
            <button className="btn btn-primary" id="btnSaveConfig">保存设置</button>
          </div>
        </div>
      </div>

      <div className="modal hidden" id="historyModal">
        <div className="modal-card">
          <div className="modal-head"><h2>操作记录</h2><button className="close" data-close="historyModal">✕</button></div>
          <div className="modal-body">
            <div id="opHistory" className="op-history"></div>
          </div>
          <div className="modal-foot">
            <button className="btn btn-ghost" data-close="historyModal">关闭</button>
          </div>
        </div>
      </div>

      <div className="modal hidden" id="confirmModal">
        <div className="modal-card modal-wide">
          <div className="modal-head"><h2 id="confirmTitle">操作预览</h2><button className="close" data-close="confirmModal">✕</button></div>
          <div className="modal-body">
            <div className="danger-box" id="confirmWarning"></div>
            <div className="confirm-meta" id="confirmMeta"></div>
            <div className="file-list" id="confirmList"></div>
            <div id="confirmResult" className="confirm-result hidden"></div>
          </div>
          <div className="modal-foot">
            <button className="btn btn-ghost" id="btnCancelConfirm">关闭</button>
            <button className="btn btn-danger hidden" id="btnExecute">我已核对清单，确认执行</button>
            <button className="btn btn-primary hidden" id="btnUndo">撤销本次操作</button>
          </div>
        </div>
      </div>

      <div className="lightbox hidden" id="lightbox">
        <div className="lb-top">
          <div className="lb-actions">
            <button className="btn btn-ghost btn-sm" id="btnZoomOut" title="缩小">缩小</button>
            <button className="btn btn-ghost btn-sm" id="btnZoomIn" title="放大">放大</button>
            <button className="btn btn-ghost btn-sm" id="btnRotLeft" title="向左旋转">左转</button>
            <button className="btn btn-ghost btn-sm" id="btnRotRight" title="向右旋转">右转</button>
            <button className="btn btn-ghost btn-sm" id="btnViewReset" title="恢复原始大小和方向">复位</button>
            <button className="btn btn-ghost btn-sm" id="btnPlayFromLb">▶ 从此张放映</button>
            <button className="btn btn-ghost btn-sm" id="btnDeleteOne">删除此照片</button>
            <button className="btn btn-icon" id="btnCloseLb">✕</button>
          </div>
        </div>
        <button className="lb-arrow lb-prev" id="lbPrev">‹</button>
        <div className="lb-stage"><img id="lbImg" alt="" /></div>
        <button className="lb-arrow lb-next" id="lbNext">›</button>
        <div className="lb-info">
          <div className="lb-meta" id="lbMeta"></div>
          <button className="btn btn-ghost btn-sm" id="btnToggleEdit">校正</button>
          <div className="lb-edit hidden" id="lbEdit">
            <select id="edLabel"><option>截图</option><option>人像</option><option>风景</option><option>其他</option></select>
            <input id="edDate" placeholder="YYYY-MM-DD HH:MM:SS" />
            <input id="edPlace" placeholder="拍摄地点" />
            <button className="btn btn-primary btn-sm" id="btnSaveOverride">保存校正</button>
          </div>
          <button type="button" className="lb-path" id="lbPath" title="文件名"></button>
        </div>
      </div>

      <div className="slideshow hidden" id="slideshow">
        <img id="ssImg" alt="" />
        <div className="ss-caption" id="ssCaption"></div>
        <div className="ss-controls">
          <button className="btn btn-ghost btn-sm" id="btnSsPause">暂停</button>
          <button className="btn btn-ghost btn-sm" id="btnSsExit">退出</button>
        </div>
        <div className="ss-hint">← / → 切换 · 空格 暂停 · Esc 退出 · 左右滑动切换</div>
      </div>

      <div className="drop-mask hidden" id="dropMask">松开即可上传照片</div>
      <div className="toast hidden" id="toast"></div>
      <Script src="/static/app.js" strategy="afterInteractive" />
    </>
  );
}
