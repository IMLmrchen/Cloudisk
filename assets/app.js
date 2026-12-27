(function () {
  'use strict';

  const state = {
    files: [],
    busy: false,
    downloadResetTimer: null,
    duckResetTimer: null,
  };

  const list = document.getElementById('fileList');
  const status = document.getElementById('status');
  const downloadLauncher = document.getElementById('downloadLauncher');
  const duckButton = document.getElementById('duckButton');
  const duckAudio = document.getElementById('duckAudio');

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function setStatus(message, kind = '') {
    status.textContent = message || '';
    status.className = kind ? `status ${kind}` : 'status';
  }

  function findFile(fileName) {
    return state.files.find((file) => file.file === fileName) || null;
  }

  function renderFiles(files) {
    state.files = files;
    list.innerHTML = files
      .map((file) => {
        const name = escapeHtml(file.name);
        const encodedFile = encodeURIComponent(file.file);
        const fileAttribute = escapeHtml(file.file);
        const hint = file.protected
          ? '<span class="password-hint">（需要密码）</span>'
          : '';

        return `<div class="file-item"><a href="/api/download?file=${encodedFile}&amp;download=1" download="${name}" data-file="${fileAttribute}">${name}</a>${hint}</div>`;
      })
      .join('');
  }

  async function loadFiles() {
    try {
      const response = await fetch('/api/files', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const payload = await response.json();

      if (!response.ok || !payload || payload.ok !== true || !Array.isArray(payload.files)) {
        throw new Error('文件列表加载失败');
      }

      renderFiles(payload.files);
    } catch {
      list.textContent = '文件列表加载失败，请刷新页面重试。';
    }
  }

  function triggerDownload(url, fileName) {
    if (typeof url !== 'string' || !url.startsWith('/files/')) {
      setStatus('下载链接无效，请刷新页面后重试。', 'error');
      return;
    }

    clearTimeout(state.downloadResetTimer);
    downloadLauncher.href = url;
    downloadLauncher.setAttribute('download', fileName);
    downloadLauncher.click();
    state.downloadResetTimer = setTimeout(() => {
      downloadLauncher.removeAttribute('href');
      downloadLauncher.removeAttribute('download');
    }, 2000);
  }

  async function verifyAndDownload(file) {
    const password = window.prompt(`请输入「${file.name}」的下载密码：`);

    if (password === null) {
      setStatus('已取消下载。');
      return;
    }

    if (!password) {
      setStatus('请输入密码！', 'error');
      return;
    }

    state.busy = true;
    setStatus('正在验证密码…');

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
        typeof payload.downloadUrl !== 'string'
      ) {
        setStatus(
          payload && payload.message ? payload.message : '下载失败，请稍后再试。',
          'error',
        );
        return;
      }

      setStatus(`密码正确，开始下载「${file.name}」…`, 'ok');
      triggerDownload(payload.downloadUrl, file.name);
    } catch {
      setStatus('请求失败，请检查网络连接后重试。', 'error');
    } finally {
      state.busy = false;
    }
  }

  list.addEventListener('click', async (event) => {
    const link = event.target.closest('a[data-file]');
    if (!link) return;

    const file = findFile(link.dataset.file);
    if (!file) return;

    if (file.protected) {
      event.preventDefault();
      if (state.busy) {
        setStatus('正在验证密码，请稍候…');
        return;
      }
      await verifyAndDownload(file);
      return;
    }

    setStatus(`已开始下载「${file.name}」。`);
  });

  duckButton.addEventListener('click', () => {
    clearTimeout(state.duckResetTimer);
    duckButton.textContent = '嘎！';

    try {
      duckAudio.pause();
      duckAudio.currentTime = 0;
      const playback = duckAudio.play();
      if (playback && typeof playback.catch === 'function') {
        playback.catch(() => {});
      }
    } catch {
      // 浏览器不允许自动播放声音时，按钮文字的变化仍然有效。
    }

    state.duckResetTimer = setTimeout(() => {
      duckButton.textContent = '点我';
    }, 700);
  });

  loadFiles();
})();
