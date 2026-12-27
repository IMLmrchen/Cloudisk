(function () {
  'use strict';

  const state = {
    files: [],
    stats: null,
    query: '',
    filter: 'all',
    sort: 'recommended',
    loading: false,
    loadRequest: 0,
    pendingFile: null,
    lastFocus: null,
    submitting: false,
    previewTrigger: null,
    toastTimer: null,
    downloadResetTimer: null,
  };

  let els = {};
  const nameCollator = new Intl.Collator('zh-Hans-CN', {
    numeric: true,
    sensitivity: 'base',
  });

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let unitIndex = 0;

    while (size >= 1000 && unitIndex < units.length - 1) {
      size /= 1000;
      unitIndex += 1;
    }

    if (unitIndex === 0) return `${Math.round(size)} B`;
    const decimals = size >= 100 ? 0 : size >= 10 ? 1 : 2;
    let text = size.toFixed(decimals);
    if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
    return `${text} ${units[unitIndex]}`;
  }

  function findFile(fileName) {
    return state.files.find((file) => file.file === fileName) || null;
  }

  function normalizeFile(raw) {
    if (!raw || typeof raw.file !== 'string' || raw.file.length === 0) return null;
    const kind = raw.kind === 'image' ? 'image' : 'archive';
    const protectedFile = Boolean(raw.protected);

    return {
      file: raw.file,
      name: typeof raw.name === 'string' && raw.name ? raw.name : raw.file,
      kind,
      category: typeof raw.category === 'string' ? raw.category : kind === 'image' ? '图片' : '压缩包',
      description: typeof raw.description === 'string' ? raw.description : '',
      itemCount: Number.isFinite(raw.itemCount) ? raw.itemCount : 0,
      size: Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
      protected: protectedFile,
      previewable: Boolean(raw.previewable) && kind === 'image' && !protectedFile,
    };
  }

  function computeStats(files) {
    return {
      fileCount: files.length,
      protectedCount: files.filter((file) => file.protected).length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    };
  }

  function setStats(stats) {
    els.statFiles.textContent = String(stats.fileCount);
    els.statSize.textContent = formatBytes(stats.totalBytes);
    els.statProtected.textContent = String(stats.protectedCount);
  }

  function getVisibleFiles() {
    let visible = [...state.files];
    const query = state.query.trim().toLowerCase();

    if (query) {
      visible = visible.filter((file) =>
        [file.name, file.file, file.category, file.description]
          .join(' ')
          .toLowerCase()
          .includes(query),
      );
    }

    if (state.filter !== 'all') {
      visible = visible.filter((file) => file.kind === state.filter);
    }

    switch (state.sort) {
      case 'name':
        visible.sort((left, right) => nameCollator.compare(left.name, right.name));
        break;
      case 'size-desc':
        visible.sort((left, right) => right.size - left.size);
        break;
      case 'size-asc':
        visible.sort((left, right) => left.size - right.size);
        break;
      default:
        break;
    }

    return visible;
  }

  function hasActiveFilters() {
    return state.query.trim().length > 0 || state.filter !== 'all';
  }

  function renderFileRow(file) {
    const fileName = escapeHtml(file.name);
    const encodedFile = encodeURIComponent(file.file);
    const fileAttribute = escapeHtml(file.file);
    const downloadHref = `/api/download?file=${encodedFile}&amp;download=1`;
    const iconId = file.kind === 'image' ? 'i-image' : 'i-archive';
    const category = escapeHtml(file.category);
    const description = escapeHtml(file.description);
    const actionsLabel = file.protected
      ? `下载 ${file.name}，点击后输入密码`
      : `下载 ${file.name}`;
    const lockNotice = file.protected
      ? '<span class="lock-tag"><svg class="icon" aria-hidden="true"><use href="#i-lock"></use></svg>需要密码</span>'
      : '';
    const previewButton = file.previewable
      ? `<button class="icon-button" type="button" data-preview-file="${fileAttribute}" aria-label="预览 ${fileName}" title="预览图片">
          <svg class="icon" aria-hidden="true"><use href="#i-eye"></use></svg>
        </button>`
      : '';
    const actionIcon = file.protected ? 'i-lock' : 'i-download';
    const actionText = file.protected ? '输密码下载' : '直接下载';
    const linkClass = file.protected ? 'download-link is-protected' : 'download-link';

    return `
      <li class="file-row" data-file="${fileAttribute}">
        <span class="file-icon kind-${file.kind}" aria-hidden="true">
          <svg class="icon"><use href="#${iconId}"></use></svg>
        </span>
        <div class="file-info">
          <a class="file-name" href="${downloadHref}" download="${fileName}"
            data-download-link data-file="${fileAttribute}" aria-label="下载 ${fileName}${file.protected ? '，需要输入密码' : ''}">${fileName}</a>
          <p class="file-desc">
            <span class="kind-tag">${category}</span>
            <span>${description}</span>
            ${lockNotice}
          </p>
        </div>
        <span class="file-size">${formatBytes(file.size)}</span>
        <div class="file-actions">
          ${previewButton}
          <a class="${linkClass}" href="${downloadHref}" download="${fileName}"
            data-download-link data-file="${fileAttribute}" aria-label="${escapeHtml(actionsLabel)}">
            <svg class="icon" aria-hidden="true"><use href="#${actionIcon}"></use></svg>
            <span>${actionText}</span>
          </a>
        </div>
      </li>`;
  }

  function renderLibrary() {
    if (state.loading || !state.stats) return;

    const visible = getVisibleFiles();
    els.listLabels.hidden = visible.length === 0;
    els.fileList.hidden = visible.length === 0;
    els.fileList.innerHTML = visible.map(renderFileRow).join('');
    els.emptyState.hidden = visible.length !== 0;
    els.clearSearch.hidden = state.query.length === 0;

    if (state.files.length === 0) {
      els.libraryCount.textContent = '文件库还是空的';
    } else if (hasActiveFilters()) {
      els.libraryCount.textContent = `找到 ${visible.length} 个文件 · 共 ${state.stats.fileCount} 个`;
    } else {
      els.libraryCount.textContent = `共 ${state.stats.fileCount} 个文件，其中 ${state.stats.protectedCount} 个需要密码`;
    }
  }

  function showLoadError(error) {
    els.loadingState.hidden = true;
    els.fileList.hidden = true;
    els.listLabels.hidden = true;
    els.emptyState.hidden = true;
    els.errorState.hidden = false;
    els.errorDetail.textContent =
      error && error.name === 'AbortError'
        ? '加载超时了，请确认 Cloudisk 服务正在运行，然后再试一次。'
        : '无法连接文件库服务。请确认 Cloudisk 服务正在运行，然后再试一次。';
    els.libraryCount.textContent = '暂时无法读取文件库';
  }

  async function loadFiles() {
    const requestId = state.loadRequest + 1;
    state.loadRequest = requestId;
    state.loading = true;

    els.loadingState.hidden = false;
    els.fileList.hidden = true;
    els.listLabels.hidden = true;
    els.emptyState.hidden = true;
    els.errorState.hidden = true;
    els.libraryCount.textContent = '正在整理文件…';

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch('/api/files', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });

      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new Error('文件库返回了无法识别的内容');
      }

      if (!response.ok || !payload || payload.ok !== true || !Array.isArray(payload.files)) {
        throw new Error('文件库暂时不可用');
      }

      if (requestId !== state.loadRequest) return;

      const files = payload.files.map(normalizeFile).filter(Boolean);
      state.files = files;
      state.stats =
        payload.stats &&
        Number.isFinite(payload.stats.fileCount) &&
        Number.isFinite(payload.stats.totalBytes)
          ? payload.stats
          : computeStats(files);
      state.loading = false;

      setStats(state.stats);
      els.loadingState.hidden = true;
      renderLibrary();
    } catch (error) {
      if (requestId !== state.loadRequest) return;
      state.loading = false;
      showLoadError(error);
    } finally {
      clearTimeout(timeout);
    }
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    els.toastMessage.textContent = message;
    els.toast.classList.add('show');
    state.toastTimer = setTimeout(() => {
      els.toast.classList.remove('show');
    }, 3800);
  }

  function triggerDownload(url, fileName) {
    if (typeof url !== 'string' || !url.startsWith('/files/')) {
      showToast('下载链接无效，请重新验证后再试');
      return;
    }

    clearTimeout(state.downloadResetTimer);
    els.downloadLauncher.href = url;
    els.downloadLauncher.setAttribute('download', fileName);
    els.downloadLauncher.click();

    state.downloadResetTimer = setTimeout(() => {
      els.downloadLauncher.removeAttribute('href');
      els.downloadLauncher.removeAttribute('download');
    }, 2000);
  }

  function setSubmitting(isSubmitting) {
    state.submitting = isSubmitting;
    els.passwordInput.disabled = isSubmitting;
    els.passwordToggle.disabled = isSubmitting;
    els.passwordClose.disabled = isSubmitting;
    els.passwordCancel.disabled = isSubmitting;
    els.passwordSubmit.disabled = isSubmitting;
    els.passwordSubmit.classList.toggle('is-loading', isSubmitting);
    els.passwordSubmitLabel.textContent = isSubmitting ? '正在验证…' : '验证并下载';
  }

  function setPasswordError(message) {
    els.passwordError.textContent = message || '';
    els.passwordError.classList.toggle('has-error', Boolean(message));
    els.passwordInput.setAttribute('aria-invalid', message ? 'true' : 'false');

    if (message) {
      els.passwordForm.classList.remove('is-shaking');
      // 强制浏览器重新开始抖动动画。
      void els.passwordForm.offsetWidth;
      els.passwordForm.classList.add('is-shaking');
    } else {
      els.passwordForm.classList.remove('is-shaking');
    }
  }

  function setPasswordVisibility(visible) {
    els.passwordInput.type = visible ? 'text' : 'password';
    els.passwordToggle.textContent = visible ? '隐藏' : '显示';
    els.passwordToggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
    els.passwordToggle.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
  }

  function resetPasswordDialog() {
    els.passwordForm.reset();
    els.passwordForm.classList.remove('is-shaking');
    setPasswordVisibility(false);
    setSubmitting(false);
    setPasswordError('');
  }

  function openPasswordDialog(file, trigger) {
    state.pendingFile = file;
    state.lastFocus =
      trigger && typeof trigger.focus === 'function' ? trigger : document.activeElement;

    resetPasswordDialog();
    els.passwordFileName.textContent = file.name;
    els.passwordFileMeta.textContent = `${file.kind === 'image' ? '图片' : '压缩包'} · ${formatBytes(file.size)}`;
    els.passwordFileIconUse.setAttribute('href', file.kind === 'image' ? '#i-image' : '#i-archive');

    if (!els.passwordDialog.open) {
      els.passwordDialog.showModal();
    }
    requestAnimationFrame(() => {
      els.passwordInput.focus();
      els.passwordInput.select();
    });
  }

  function closePasswordDialog() {
    if (state.submitting) return;
    if (els.passwordDialog.open) els.passwordDialog.close('cancel');
  }

  async function submitPassword(event) {
    event.preventDefault();
    if (state.submitting || !state.pendingFile) return;

    const file = state.pendingFile;
    const password = els.passwordInput.value;

    if (!password) {
      setPasswordError('请先输入密码');
      els.passwordInput.focus();
      return;
    }

    setPasswordError('');
    setSubmitting(true);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await fetch('/api/download', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file: file.file, password }),
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (
        !response.ok ||
        !payload ||
        payload.ok !== true ||
        typeof payload.downloadUrl !== 'string' ||
        !payload.downloadUrl.startsWith('/files/')
      ) {
        const message =
          payload && typeof payload.message === 'string' && payload.message
            ? payload.message
            : response.status === 429
              ? '尝试次数有点多，请稍后再试'
              : `下载校验失败（${response.status}），请稍后再试`;
        const error = new Error(message);
        error.userMessage = message;
        throw error;
      }

      if (state.pendingFile !== file) return;

      setSubmitting(false);
      els.passwordDialog.close('success');
      showToast(`密码正确，正在下载「${file.name}」`);
      triggerDownload(payload.downloadUrl, file.name);
    } catch (error) {
      if (state.pendingFile !== file) return;

      setSubmitting(false);
      let message = error.userMessage;
      if (!message) {
        message =
          error.name === 'AbortError'
            ? '验证超时了，请再试一次'
            : '网络开小差了，请检查连接后再试';
      }
      setPasswordError(message);
      els.passwordInput.focus();
      els.passwordInput.select();
    } finally {
      clearTimeout(timeout);
    }
  }

  function openPreview(file, trigger) {
    if (!file.previewable) return;

    state.previewTrigger =
      trigger && typeof trigger.focus === 'function' ? trigger : document.activeElement;
    els.previewTitle.textContent = file.name;
    els.previewMeta.textContent = `${file.category} · ${formatBytes(file.size)} · 原图预览`;
    els.previewImage.alt = `${file.name} 的预览图`;
    els.previewImage.src = `/files/${encodeURIComponent(file.file)}`;
    els.previewDownload.dataset.file = file.file;
    els.previewDownload.href = `/api/download?file=${encodeURIComponent(file.file)}&download=1`;
    els.previewDownload.setAttribute('download', file.name);

    if (!els.previewDialog.open) els.previewDialog.showModal();
  }

  function closePreviewDialog() {
    if (els.previewDialog.open) els.previewDialog.close('close');
  }

  function onDownloadClick(event) {
    const link = event.target.closest('a[data-download-link]');
    if (!link) return;

    const file = findFile(link.dataset.file);
    if (!file) {
      event.preventDefault();
      showToast('这个文件暂时不可用，请刷新文件库后再试');
      return;
    }

    if (file.protected) {
      event.preventDefault();
      openPasswordDialog(file, link);
      return;
    }

    // 公开文件保留真正的超链接行为，由浏览器直接跟随 href 下载。
    if (link.id === 'previewDownload') {
      setTimeout(closePreviewDialog, 0);
    }
    setTimeout(() => showToast(`已开始下载「${file.name}」`), 400);
  }

  function resetFilters() {
    state.query = '';
    state.filter = 'all';
    els.fileSearch.value = '';
    els.filterGroup.querySelectorAll('[data-filter]').forEach((button) => {
      const active = button.dataset.filter === 'all';
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderLibrary();
    els.fileSearch.focus();
  }

  function bindLibraryEvents() {
    document.addEventListener('click', onDownloadClick);

    els.fileSearch.addEventListener('input', () => {
      state.query = els.fileSearch.value;
      renderLibrary();
    });

    els.clearSearch.addEventListener('click', () => {
      state.query = '';
      els.fileSearch.value = '';
      renderLibrary();
      els.fileSearch.focus();
    });

    els.filterGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-filter]');
      if (!button) return;

      state.filter = button.dataset.filter;
      els.filterGroup.querySelectorAll('[data-filter]').forEach((chip) => {
        const active = chip === button;
        chip.classList.toggle('is-active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderLibrary();
    });

    els.fileSort.addEventListener('change', () => {
      state.sort = els.fileSort.value;
      renderLibrary();
    });

    els.resetFilters.addEventListener('click', resetFilters);
    els.retryLoad.addEventListener('click', loadFiles);

    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-preview-file]');
      if (!button) return;
      const file = findFile(button.dataset.previewFile);
      if (file) openPreview(file, button);
    });
  }

  function bindPasswordEvents() {
    els.passwordForm.addEventListener('submit', submitPassword);
    els.passwordClose.addEventListener('click', closePasswordDialog);
    els.passwordCancel.addEventListener('click', closePasswordDialog);

    els.passwordToggle.addEventListener('click', () => {
      setPasswordVisibility(els.passwordInput.type === 'password');
      els.passwordInput.focus();
    });

    els.passwordInput.addEventListener('input', () => {
      if (els.passwordError.textContent) setPasswordError('');
    });

    els.passwordDialog.addEventListener('cancel', (event) => {
      if (state.submitting) event.preventDefault();
    });

    els.passwordDialog.addEventListener('click', (event) => {
      if (event.target === els.passwordDialog) closePasswordDialog();
    });

    els.passwordDialog.addEventListener('close', () => {
      const focusTarget = state.lastFocus;
      state.pendingFile = null;
      state.lastFocus = null;
      resetPasswordDialog();
      if (focusTarget && typeof focusTarget.focus === 'function' && document.contains(focusTarget)) {
        requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
      }
    });

    els.passwordForm.addEventListener('animationend', () => {
      els.passwordForm.classList.remove('is-shaking');
    });
  }

  function bindPreviewEvents() {
    els.previewClose.addEventListener('click', closePreviewDialog);
    els.previewDismiss.addEventListener('click', closePreviewDialog);

    els.previewDialog.addEventListener('click', (event) => {
      if (event.target === els.previewDialog) closePreviewDialog();
    });

    els.previewDialog.addEventListener('close', () => {
      const focusTarget = state.previewTrigger;
      state.previewTrigger = null;
      els.previewImage.removeAttribute('src');
      els.previewImage.alt = '';
      els.previewDownload.removeAttribute('href');
      els.previewDownload.dataset.file = '';
      if (focusTarget && typeof focusTarget.focus === 'function' && document.contains(focusTarget)) {
        requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
      }
    });

    els.previewImage.addEventListener('error', () => {
      if (els.previewImage.hasAttribute('src')) {
        els.previewMeta.textContent = '图片加载失败，请关闭后重试。';
      }
    });
  }

  function initJelly() {
    const img = els.jelly;
    const audio = els.jellyAudio;
    if (!img) return;

    const DURATION = 1100;
    const FREQ = 3.4;
    const DAMPING = 5.2;
    const AMPLITUDE = 0.18;
    const TILT = 1.5;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    let rafId = null;
    let startTime = 0;

    function playAudio() {
      if (!audio) return;
      try {
        audio.pause();
        audio.currentTime = 0;
        const playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
          playback.catch(() => {});
        }
      } catch {
        // 浏览器拒绝播放声音时，云朵的弹动仍然正常。
      }
    }

    function frame(now) {
      const t = (now - startTime) / 1000;

      if (t >= DURATION / 1000) {
        img.style.transform = 'translateZ(0)';
        rafId = null;
        return;
      }

      const decay = Math.exp(-DAMPING * t);
      const wave = Math.cos(2 * Math.PI * FREQ * t);
      const strength = decay * wave;
      const scaleX = 1 + AMPLITUDE * strength;
      const scaleY = 1 - AMPLITUDE * strength;
      const rotation = TILT * strength;

      img.style.transform = `translateZ(0) rotate(${rotation.toFixed(3)}deg) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`;
      rafId = requestAnimationFrame(frame);
    }

    function play(px = 0.5, py = 0.5) {
      img.style.transformOrigin = `${30 + px * 40}% ${30 + py * 40}%`;
      playAudio();

      if (reduceMotion.matches) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      startTime = performance.now();
      rafId = requestAnimationFrame(frame);
    }

    img.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const rect = img.getBoundingClientRect();
      const px = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const py = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      play(px, py);
    });

    img.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        play();
      }
    });

    img.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  function cacheElements() {
    const byId = (id) => document.getElementById(id);
    els = {
      statFiles: byId('statFiles'),
      statSize: byId('statSize'),
      statProtected: byId('statProtected'),
      libraryCount: byId('libraryCount'),
      listLabels: byId('listLabels'),
      loadingState: byId('loadingState'),
      fileList: byId('fileList'),
      emptyState: byId('emptyState'),
      errorState: byId('errorState'),
      errorDetail: byId('errorDetail'),
      retryLoad: byId('retryLoad'),
      fileSearch: byId('fileSearch'),
      clearSearch: byId('clearSearch'),
      filterGroup: document.querySelector('.filter-group'),
      fileSort: byId('fileSort'),
      resetFilters: byId('resetFilters'),
      passwordDialog: byId('passwordDialog'),
      passwordForm: byId('passwordForm'),
      passwordClose: byId('passwordClose'),
      passwordCancel: byId('passwordCancel'),
      passwordSubmit: byId('passwordSubmit'),
      passwordSubmitLabel: document.querySelector('#passwordSubmit .button-label'),
      passwordInput: byId('passwordInput'),
      passwordToggle: byId('passwordToggle'),
      passwordError: byId('passwordError'),
      passwordFileIconUse: byId('passwordFileIconUse'),
      passwordFileName: byId('passwordFileName'),
      passwordFileMeta: byId('passwordFileMeta'),
      previewDialog: byId('previewDialog'),
      previewTitle: byId('previewTitle'),
      previewClose: byId('previewClose'),
      previewDismiss: byId('previewDismiss'),
      previewImage: byId('previewImage'),
      previewMeta: byId('previewMeta'),
      previewDownload: byId('previewDownload'),
      downloadLauncher: byId('downloadLauncher'),
      toast: byId('toast'),
      toastMessage: byId('toastMessage'),
      jelly: byId('jelly'),
      jellyAudio: byId('jellyAudio'),
      year: byId('year'),
    };
  }

  function init() {
    cacheElements();
    if (els.year) els.year.textContent = String(new Date().getFullYear());
    bindLibraryEvents();
    bindPasswordEvents();
    bindPreviewEvents();
    initJelly();
    loadFiles();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
