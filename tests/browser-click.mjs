#!/usr/bin/env node
/**
 * 用真实浏览器输入事件（鼠标点击、键盘输入）验证 Cloudisk 的下载体验。
 *
 * 依赖：Node.js >= 22（内置 WebSocket / fetch）和一个开启远程调试的 Edge。
 * 默认连接 http://127.0.0.1:9333；可用 CDP_PORT 修改。未检测到时会在
 * .test-artifacts/edge-profile 启动一个隔离的 Edge，不会接触日常浏览器配置。
 *
 * 运行：npm run test:browser
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { FILE_ENTRIES, FILES_DIR } = require('../lib/catalog.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, '.test-artifacts');
const DOWNLOADS = path.join(ARTIFACTS, 'downloads');
const SCREENSHOTS = path.join(ARTIFACTS, 'screenshots');
const PROFILE = path.join(ARTIFACTS, 'edge-profile');
const REPORT_PATH = path.join(ARTIFACTS, 'browser-click-report.json');
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

const passwordByFile = new Map(FILE_ENTRIES.map((entry) => [entry.file, entry.password]));
const metadataByFile = new Map(FILE_ENTRIES.map((entry) => [entry.file, entry]));

fs.mkdirSync(DOWNLOADS, { recursive: true });
fs.mkdirSync(SCREENSHOTS, { recursive: true });
fs.mkdirSync(PROFILE, { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  status: 'running',
  browser: null,
  steps: [],
  downloads: [],
  screenshots: [],
  consoleErrors: [],
  pageErrors: [],
  nativeDialogs: [],
};

const cleanupTasks = [];
let reportWritten = false;

function writeReport(status) {
  report.status = status;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  reportWritten = true;
}

function pass(name, details = {}) {
  report.steps.push({ name, status: 'passed', ...details });
  console.log(`  PASS  ${name}`);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function listDownloads() {
  return fs
    .readdirSync(DOWNLOADS, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function clearDownloads() {
  for (const name of listDownloads()) {
    const target = path.resolve(DOWNLOADS, name);
    assert.equal(path.dirname(target), path.resolve(DOWNLOADS), '测试下载目录边界检查');
    fs.unlinkSync(target);
  }
  assert.deepEqual(listDownloads(), []);
}

async function waitFor(check, { label = '条件', timeout = 12000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  throw new Error(
    `等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`,
  );
}

class CdpSession {
  constructor(webSocketUrl, label) {
    this.webSocketUrl = webSocketUrl;
    this.label = label;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.webSocketUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error(`无法连接 CDP：${this.label}`));
    });

    this.ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        if (message.error) {
          waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
        } else {
          waiter.resolve(message.result || {});
        }
        return;
      }

      const handlers = this.listeners.get(message.method) || [];
      for (const handler of handlers) {
        try {
          handler(message.params || {});
        } catch {
          // 收集事件时的异常不应打断浏览器会话。
        }
      }
    };
    this.ws.onclose = () => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error(`${waiter.method}: CDP 连接已关闭`));
      }
      this.pending.clear();
    };
    return this;
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`${method}: CDP 尚未连接`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.close();
  }
}

async function getBrowserInfo() {
  try {
    const response = await fetch(`${CDP_HTTP}/json/version`, {
      signal: AbortSignal.timeout(1200),
    });
    if (response.ok) return await response.json();
  } catch {
    // 外部浏览器尚未启动，下面尝试启动隔离实例。
  }

  const candidates = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) {
    throw new Error(`请先启动远程调试浏览器（端口 ${CDP_PORT}），或设置 EDGE_PATH`);
  }

  const browserProcess = spawn(
    executable,
    [
      '--headless=new',
      '--disable-gpu',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--window-size=1440,1000',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--metrics-recording-only',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  browserProcess.unref();
  report.autoLaunchedBrowser = true;

  return waitFor(
    async () => {
      try {
        const response = await fetch(`${CDP_HTTP}/json/version`);
        if (response.ok) return await response.json();
      } catch {
        return null;
      }
      return null;
    },
    { label: '隔离 Edge 提供 CDP', timeout: 15000, interval: 200 },
  );
}

async function startAppServer() {
  if (process.env.TEST_BASE_URL) {
    return { baseUrl: process.env.TEST_BASE_URL.replace(/\/$/, ''), child: null };
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '0',
      CLOUDISK_TOKEN_SECRET: crypto.randomBytes(32).toString('hex'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const baseUrl = await waitFor(
    () => {
      if (child.exitCode !== null) {
        throw new Error(`Cloudisk 测试服务提前退出：${stderr || stdout}`);
      }
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      return match ? match[0] : null;
    },
    { label: 'Cloudisk 测试服务启动', timeout: 12000, interval: 60 },
  );

  await waitFor(
    async () => {
      try {
        return (await fetch(`${baseUrl}/api/health`)).ok;
      } catch {
        return false;
      }
    },
    { label: 'Cloudisk 健康检查', timeout: 8000, interval: 100 },
  );

  return { baseUrl, child };
}

async function stopAppServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    delay(2000),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function main() {
  const app = await startAppServer();
  cleanupTasks.push(() => stopAppServer(app.child));

  const browserInfo = await getBrowserInfo();
  report.browser = browserInfo.Browser || null;
  const browser = await new CdpSession(browserInfo.webSocketDebuggerUrl, 'browser').connect();
  cleanupTasks.push(() => browser.close());

  const downloadEvents = [];
  browser.on('Browser.downloadWillBegin', (event) => {
    downloadEvents.push({
      phase: 'begin',
      suggestedFilename: event.suggestedFilename,
      time: new Date().toISOString(),
    });
  });
  browser.on('Browser.downloadProgress', (event) => {
    if (event.state === 'completed' || event.state === 'canceled') {
      downloadEvents.push({
        phase: event.state,
        receivedBytes: event.receivedBytes,
        totalBytes: event.totalBytes,
        time: new Date().toISOString(),
      });
    }
  });

  await browser.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: DOWNLOADS,
    eventsEnabled: true,
  });

  const { targetId } = await browser.send('Target.createTarget', {
    url: 'about:blank',
  });
  cleanupTasks.push(async () => {
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
  });

  const target = await waitFor(
    async () => {
      const targets = await (await fetch(`${CDP_HTTP}/json/list`)).json();
      return targets.find((item) => item.id === targetId) || null;
    },
    { label: '新开的浏览器标签页', timeout: 5000, interval: 80 },
  );
  const page = await new CdpSession(target.webSocketDebuggerUrl, 'page').connect();
  cleanupTasks.push(() => page.close());

  page.on('Runtime.exceptionThrown', (event) => {
    const details = event.exceptionDetails || {};
    report.pageErrors.push(details.exception?.description || details.text || '未知页面异常');
  });
  page.on('Runtime.consoleAPICalled', (event) => {
    if (event.type === 'error') {
      report.consoleErrors.push(
        (event.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' '),
      );
    }
  });
  page.on('Log.entryAdded', (event) => {
    if (event.entry?.level === 'error') {
      report.consoleErrors.push(`${event.entry.text || 'console error'} ${event.entry.url || ''}`.trim());
    }
  });
  page.on('Page.javascriptDialogOpening', (event) => {
    report.nativeDialogs.push({ type: event.type, message: event.message });
    page.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  });

  await Promise.all([
    page.send('Page.enable'),
    page.send('Runtime.enable'),
    page.send('Log.enable'),
    page.send('Network.enable'),
  ]);

  async function evaluate(expression) {
    const result = await page.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        '页面脚本执行失败';
      throw new Error(detail);
    }
    return result.result?.value;
  }

  async function setViewport(width, height, mobile = false) {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
      screenWidth: width,
      screenHeight: height,
    });
    await delay(250);
  }

  async function screenshot(name, { fullPage = false } = {}) {
    const options = { format: 'png', fromSurface: true, captureBeyondViewport: fullPage };
    if (fullPage) {
      const metrics = await page.send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize || metrics.contentSize;
      options.clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
    }
    const result = await page.send('Page.captureScreenshot', options);
    const fileName = `${name}.png`;
    const targetPath = path.join(SCREENSHOTS, fileName);
    fs.writeFileSync(targetPath, Buffer.from(result.data, 'base64'));
    report.screenshots.push(path.relative(ROOT, targetPath).replaceAll('\\', '/'));
    return targetPath;
  }

  async function elementInfo(selector, index = 0) {
    return evaluate(`(() => {
      const nodes = document.querySelectorAll(${JSON.stringify(selector)});
      const el = nodes[${index}];
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        text: (el.innerText || el.textContent || '').trim(),
        tag: el.tagName,
        href: el.getAttribute('href'),
        download: el.getAttribute('download'),
        disabled: Boolean(el.disabled),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight
      };
    })()`);
  }

  async function clickSelector(selector, index = 0) {
    let info = await elementInfo(selector, index);
    assert.ok(info, `待点击的元素不存在：${selector}[${index}]`);
    assert.equal(info.disabled, false, `待点击元素处于禁用状态：${selector}`);
    await delay(60);
    info = await elementInfo(selector, index);
    assert.ok(info.x >= 0 && info.x <= info.viewportWidth, `点击点横向超出视口：${selector}`);
    assert.ok(info.y >= 0 && info.y <= info.viewportHeight, `点击点纵向超出视口：${selector}`);
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: info.x,
      y: info.y,
      button: 'none',
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: info.x,
      y: info.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: info.x,
      y: info.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
    return info;
  }

  async function typeInto(selector, text) {
    await clickSelector(selector);
    await evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      input.focus();
      input.select();
    })()`);
    await page.send('Input.insertText', { text });
  }

  async function pressKey(key, code, virtualKeyCode, text = '') {
    const common = {
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
    };
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...common });
    if (text) {
      await page.send('Input.dispatchKeyEvent', {
        type: 'char',
        ...common,
        text,
        unmodifiedText: text,
      });
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
  }

  async function waitForDialog(open, label) {
    await waitFor(
      () => evaluate(`document.getElementById('passwordDialog').open === ${open}`),
      { label, timeout: 6000 },
    );
  }

  async function waitForDownload(fileName, sourceName, timeout = 20000) {
    const sourcePath = path.join(FILES_DIR, sourceName);
    const expectedSize = fs.statSync(sourcePath).size;
    const expectedHash = sha256File(sourcePath);
    const targetPath = path.join(DOWNLOADS, fileName);

    const result = await waitFor(
      () => {
        if (!fs.existsSync(targetPath)) return null;
        if (fs.existsSync(`${targetPath}.crdownload`)) return null;
        const stat = fs.statSync(targetPath);
        if (stat.size !== expectedSize) return null;
        if (sha256File(targetPath) !== expectedHash) return null;
        return { filePath: targetPath, size: stat.size, sha256: expectedHash };
      },
      { label: `下载完成：${fileName}`, timeout, interval: 120 },
    );

    report.downloads.push({
      name: fileName,
      size: result.size,
      sha256: result.sha256,
      matchesSource: true,
    });
    return result;
  }

  async function ensureNoDownload(ms = 450) {
    await delay(ms);
    assert.deepEqual(listDownloads(), [], '这个操作不应该开始任何下载');
  }

  console.log(`Cloudisk 浏览器点击验证：${app.baseUrl}`);
  await setViewport(1440, 1000, false);
  await page.send('Page.navigate', { url: `${app.baseUrl}/` });

  await waitFor(
    () =>
      evaluate(
        "document.readyState === 'complete' && document.querySelectorAll('.file-row').length === 7",
      ),
    { label: '文件列表加载完成', timeout: 15000 },
  );
  await delay(1000);

  const initial = await evaluate(`(() => {
    const links = [...document.querySelectorAll('#fileList a[data-download-link]')];
    const names = [...document.querySelectorAll('#fileList a.file-name')].map((link) => link.textContent.trim());
    const jelly = document.getElementById('jelly');
    const resources = performance.getEntriesByType('resource').map((entry) => new URL(entry.name).origin);
    return {
      title: document.title,
      rows: document.querySelectorAll('.file-row').length,
      links: links.length,
      names,
      realAnchors: links.every((link) => link.tagName === 'A' && link.hasAttribute('href')),
      anchorsAllDownload: links.every((link) => link.hasAttribute('download')),
      noPasswordInHref: links.every((link) => !/password|chy15cmdick|zzhnb/i.test(link.getAttribute('href'))),
      stats: [
        document.getElementById('statFiles').textContent,
        document.getElementById('statSize').textContent,
        document.getElementById('statProtected').textContent
      ],
      countText: document.getElementById('libraryCount').textContent.trim(),
      loadingHidden: document.getElementById('loadingState').hidden,
      jellyLoaded: jelly.complete && jelly.naturalWidth > 0,
      externalOrigins: [...new Set(resources)].filter((origin) => origin !== location.origin),
      overflow: document.documentElement.scrollWidth - innerWidth
    };
  })()`);

  assert.match(initial.title, /Cloudisk/);
  assert.equal(initial.rows, 7);
  assert.equal(initial.links, 14, '每个文件应有名称链接和操作链接两个真实超链接');
  assert.equal(initial.realAnchors, true);
  assert.equal(initial.anchorsAllDownload, true);
  assert.equal(initial.noPasswordInHref, true);
  assert.deepEqual(initial.stats, ['7', '267 MB', '6']);
  assert.match(initial.countText, /共 7 个文件/);
  assert.equal(initial.loadingHidden, true);
  assert.equal(initial.jellyLoaded, true);
  assert.deepEqual(initial.externalOrigins, []);
  assert.ok(initial.overflow <= 1, '桌面宽度不应出现横向滚动条');
  pass('首页加载：7 个文件、统计数据和真实下载超链接', {
    rows: initial.rows,
    links: initial.links,
  });

  await screenshot('01-home-desktop');
  await screenshot('01-home-desktop-full', { fullPage: true });

  // 原代码的 Q 弹云朵和音效彩蛋。
  await clickSelector('#jelly');
  await delay(90);
  const jelly = await evaluate(`(() => {
    const img = document.getElementById('jelly');
    const audio = document.getElementById('jellyAudio');
    return {
      inlineTransform: img.style.transform,
      computedTransform: getComputedStyle(img).transform,
      audioPaused: audio.paused,
      audioError: audio.error ? audio.error.code : null,
      audioReadyState: audio.readyState
    };
  })()`);
  assert.match(jelly.inlineTransform, /scale\(/, '点击云朵应触发原来的弹簧动画');
  assert.notEqual(jelly.computedTransform, 'none');
  pass('点击云朵：Q 弹动画仍正常触发', {
    audioPaused: jelly.audioPaused,
    audioError: jelly.audioError,
  });
  await delay(1150);

  // 场景一：受保护文件点击后弹出密码框；空密码、错密码都不下载。
  clearDownloads();
  const gt = metadataByFile.get('gt.zip');
  const gtPassword = passwordByFile.get('gt.zip');
  assert.ok(gt && gtPassword);

  await clickSelector('a.file-name[data-file="gt.zip"]');
  await waitForDialog(true, '点击鬼图.zip 后弹出密码框');
  await delay(250);
  const opened = await evaluate(`(() => {
    const dialog = document.getElementById('passwordDialog');
    const input = document.getElementById('passwordInput');
    return {
      open: dialog.open,
      modal: dialog.matches(':modal'),
      target: document.getElementById('passwordFileName').textContent,
      inputType: input.type,
      inputValue: input.value,
      focused: document.activeElement === input,
      nativePromptUsed: false
    };
  })()`);
  assert.equal(opened.open, true);
  assert.equal(opened.modal, true);
  assert.equal(opened.target, gt.name);
  assert.equal(opened.inputType, 'password');
  assert.equal(opened.inputValue, '');
  assert.equal(opened.focused, true);
  assert.equal(report.nativeDialogs.length, 0, '必须使用页面内的密码框，而非浏览器原生 prompt');
  await ensureNoDownload(250);
  pass('点击受保护的「鬼图.zip」：弹出页面内密码框且不直接下载');

  await screenshot('02-password-dialog');

  await clickSelector('#passwordSubmit');
  await waitFor(() => evaluate("document.getElementById('passwordError').textContent.includes('请先输入密码')"), {
    label: '空密码提示',
  });
  assert.equal(await evaluate("document.getElementById('passwordDialog').open"), true);
  await ensureNoDownload(250);
  pass('空密码提交：显示「请先输入密码」并停留在密码框');

  const wrongGtPassword = 'not-the-right-password';
  await typeInto('#passwordInput', wrongGtPassword);
  assert.equal(await evaluate("document.getElementById('passwordInput').value"), wrongGtPassword);

  await clickSelector('#passwordToggle');
  assert.equal(await evaluate("document.getElementById('passwordInput').type"), 'text');
  await clickSelector('#passwordToggle');
  assert.equal(await evaluate("document.getElementById('passwordInput').type"), 'password');

  await clickSelector('#passwordSubmit');
  await waitFor(
    () => evaluate("document.getElementById('passwordError').textContent.includes('密码错误')"),
    { label: '错误密码提示' },
  );
  const afterWrong = await evaluate(`(() => {
    const dialog = document.getElementById('passwordDialog');
    const input = document.getElementById('passwordInput');
    return {
      open: dialog.open,
      value: input.value,
      error: document.getElementById('passwordError').textContent,
      disabled: input.disabled
    };
  })()`);
  assert.equal(afterWrong.open, true);
  assert.equal(afterWrong.value, wrongGtPassword);
  assert.match(afterWrong.error, /密码错误/);
  assert.equal(afterWrong.disabled, false);
  await ensureNoDownload(350);
  pass('错误密码：显示服务端错误提示，密码框保留且没有任何下载');

  await screenshot('02-password-error');

  await typeInto('#passwordInput', gtPassword);
  assert.equal(await evaluate("document.getElementById('passwordInput').value"), gtPassword);
  await pressKey('Enter', 'Enter', 13, '\r');
  await waitForDialog(false, '正确密码后密码框关闭');
  await waitForDownload(gt.name, gt.file);
  assert.match(
    await evaluate("document.getElementById('toastMessage').textContent"),
    /密码正确.*鬼图\.zip/,
  );
  assert.equal(await evaluate("document.getElementById('passwordInput').value"), '');
  assert.equal(await evaluate("document.getElementById('passwordDialog').open"), false);
  pass('正确密码并按 Enter：密码框关闭，超链接实际下载「鬼图.zip」且内容完全一致', {
    downloaded: gt.name,
    size: gt.size,
  });
  await screenshot('03-password-success');

  // 场景二：取消与 Esc 都不应放行下载；另一个文件仍使用自己的密码。
  clearDownloads();
  await clickSelector('a.download-link[data-file="gt-2.zip"]');
  await waitForDialog(true, '点击鬼图-2.zip 的操作链接后弹出密码框');
  await clickSelector('#passwordCancel');
  await waitForDialog(false, '取消后关闭密码框');
  await ensureNoDownload(400);
  assert.equal(await evaluate("document.getElementById('passwordInput').value"), '');
  pass('取消下载：关闭密码框，不触发下载');

  await clickSelector('a.file-name[data-file="gt-2.zip"]');
  await waitForDialog(true, '再次点击鬼图-2.zip');
  await pressKey('Escape', 'Escape', 27);
  await waitForDialog(false, '按 Esc 关闭密码框');
  await ensureNoDownload(400);
  pass('按 Esc 关闭密码框：不触发下载');

  const zzh = metadataByFile.get('zzhf.zip');
  const zzhPassword = passwordByFile.get('zzhf.zip');
  assert.ok(zzh && zzhPassword);
  assert.notEqual(zzhPassword, gtPassword);

  await clickSelector('a.download-link[data-file="zzhf.zip"]');
  await waitForDialog(true, '点击 zzh.zip 后弹出密码框');
  await typeInto('#passwordInput', gtPassword);
  await clickSelector('#passwordSubmit');
  await waitFor(
    () => evaluate("document.getElementById('passwordError').textContent.includes('密码错误')"),
    { label: '另一个文件拒绝旧密码' },
  );
  await ensureNoDownload(350);
  await typeInto('#passwordInput', zzhPassword);
  await clickSelector('#passwordSubmit');
  await waitForDialog(false, 'zzh.zip 使用自己的密码通过');
  await waitForDownload(zzh.name, zzh.file);
  pass('不同文件使用各自的密码：「zzh.zip」拒绝通用密码，输入自己的密码后成功下载', {
    downloaded: zzh.name,
    size: zzh.size,
  });
  clearDownloads();
  await delay(250);

  // 场景三：公开文件直接点击真实链接下载，不弹密码框。
  const image = metadataByFile.get('chybee.jpg');
  assert.ok(image && image.password === null);
  await clickSelector('a.file-name[data-file="chybee.jpg"]');
  await delay(120);
  assert.equal(await evaluate("document.getElementById('passwordDialog').open"), false);
  await waitForDownload(image.name, image.file);
  assert.deepEqual(listDownloads(), [image.name]);
  await delay(300);
  pass('点击公开的「长号宇蜂神.jpg」：不弹密码框，直接下载且内容完全一致', {
    downloaded: image.name,
    size: image.size,
  });
  clearDownloads();

  // 场景四：图片预览不会误下载；预览里的“保存原图”是第二条真实的下载超链接。
  await waitFor(() => evaluate("!document.getElementById('toast').classList.contains('show')"), {
    label: '下载提示自动消失',
    timeout: 6000,
  });
  await clickSelector('button[data-preview-file="chybee.jpg"]');
  await waitFor(() => evaluate("document.getElementById('previewDialog').open"), {
    label: '打开图片预览',
  });
  await waitFor(
    () =>
      evaluate(
        "document.getElementById('previewImage').complete && document.getElementById('previewImage').naturalWidth === 2270",
      ),
    { label: '原图预览加载完成' },
  );
  await ensureNoDownload(300);
  await screenshot('04-image-preview');
  await clickSelector('#previewDownload');
  await waitForDownload(image.name, image.file);
  await waitFor(() => evaluate("!document.getElementById('previewDialog').open"), {
    label: '保存原图后关闭预览',
  });
  pass('图片预览与「保存原图」超链接：预览不自动下载，点击保存后下载成功');
  clearDownloads();

  // 场景五：搜索、筛选、空状态与重置。
  await typeInto('#fileSearch', '神图');
  await waitFor(() => evaluate("document.querySelectorAll('.file-row').length === 1"), {
    label: '搜索“神图”剩下一个结果',
  });
  assert.equal(
    await evaluate("document.querySelector('.file-row .file-name').textContent.trim()"),
    '神图.zip',
  );
  assert.match(await evaluate("document.getElementById('libraryCount').textContent"), /找到 1 个文件/);
  await clickSelector('#clearSearch');
  await waitFor(() => evaluate("document.querySelectorAll('.file-row').length === 7"), {
    label: '清空搜索恢复全部文件',
  });
  await clickSelector('button[data-filter="image"]');
  await waitFor(() => evaluate("document.querySelectorAll('.file-row').length === 1"), {
    label: '筛选图片只剩一张',
  });
  assert.equal(
    await evaluate("document.querySelector('.file-row .file-name').textContent.trim()"),
    image.name,
  );
  await clickSelector('button[data-filter="archive"]');
  await waitFor(() => evaluate("document.querySelectorAll('.file-row').length === 6"), {
    label: '筛选压缩包剩六个',
  });
  await clickSelector('button[data-filter="all"]');
  await typeInto('#fileSearch', '不存在的文件');
  await waitFor(() => evaluate("!document.getElementById('emptyState').hidden"), {
    label: '搜索无结果时显示空状态',
  });
  assert.equal(await evaluate("document.querySelectorAll('.file-row').length"), 0);
  await clickSelector('#resetFilters');
  await waitFor(() => evaluate("document.querySelectorAll('.file-row').length === 7"), {
    label: '清空筛选恢复全部文件',
  });
  assert.equal(await evaluate("document.getElementById('fileSearch').value"), '');
  pass('搜索、类型筛选、空状态与清空筛选');

  // 场景六：窄屏布局和移动端密码框。
  await setViewport(390, 844, true);
  await waitFor(() => evaluate("!document.getElementById('toast').classList.contains('show')"), {
    label: '移动端截图前提示自动消失',
    timeout: 6000,
  });
  await evaluate('window.scrollTo(0, 0)');
  await delay(350);
  const mobile = await evaluate(`(() => ({
    innerWidth,
    rows: document.querySelectorAll('.file-row').length,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    headerVisible: document.querySelector('.site-header').getBoundingClientRect().height > 0
  }))()`);
  assert.equal(mobile.innerWidth, 390);
  assert.equal(mobile.rows, 7);
  assert.ok(mobile.scrollWidth <= 391, `移动端出现横向溢出：${mobile.scrollWidth}`);
  assert.ok(mobile.bodyScrollWidth <= 391, `移动端 body 出现横向溢出：${mobile.bodyScrollWidth}`);
  await screenshot('05-home-mobile-full', { fullPage: true });
  await clickSelector('a.file-name[data-file="nom.zip"]');
  await waitForDialog(true, '移动端点击受保护文件弹出密码框');
  await delay(350);
  const mobileDialog = await evaluate(`(() => {
    const rect = document.getElementById('passwordForm').getBoundingClientRect();
    return {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height, vw: innerWidth, vh: innerHeight
    };
  })()`);
  assert.ok(mobileDialog.left >= 0 && mobileDialog.right <= mobileDialog.vw + 1, '移动端密码框横向超出视口');
  assert.ok(mobileDialog.top >= 0 && mobileDialog.bottom <= mobileDialog.vh + 1, '移动端密码框纵向超出视口');
  await screenshot('06-password-mobile');
  await clickSelector('#passwordCancel');
  await waitForDialog(false, '移动端取消后关闭');
  await ensureNoDownload(200);
  pass('390px 窄屏：布局无横向溢出，点击仍然弹出适配视口的密码框');

  const responsiveChecks = [];
  for (const [width, height] of [
    [320, 700],
    [360, 780],
    [480, 800],
    [768, 900],
    [1024, 900],
  ]) {
    await setViewport(width, height, width < 600);
    const metrics = await evaluate(`(() => ({
      innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      rows: document.querySelectorAll('.file-row').length
    }))()`);
    assert.equal(metrics.innerWidth, width, `视口宽度应为 ${width}`);
    assert.equal(metrics.rows, 7);
    assert.ok(metrics.scrollWidth <= width + 1, `${width}px 出现横向溢出：${metrics.scrollWidth}`);
    assert.ok(metrics.bodyScrollWidth <= width + 1, `${width}px body 出现横向溢出：${metrics.bodyScrollWidth}`);
    responsiveChecks.push({ width, passed: true });
  }
  pass('响应式宽度复检：320 / 360 / 480 / 768 / 1024px 均无横向溢出', {
    responsiveChecks,
  });

  // 两次故意输入错误密码会得到语义正确的 HTTP 403；Chromium 会把非 2xx 的
  // fetch 自动记为一条资源日志，这是预期行为，不是脚本异常。
  report.expected403ResourceLogs = report.consoleErrors.filter(
    (message) =>
      message.includes('status of 403') && message.includes('/api/download'),
  );
  report.consoleErrors = report.consoleErrors.filter(
    (message) => !report.expected403ResourceLogs.includes(message),
  );
  assert.equal(report.expected403ResourceLogs.length, 2, '两次故意使用错误密码应分别得到 403');
  assert.deepEqual(report.nativeDialogs, [], '页面不应调用浏览器原生 prompt/alert/confirm');
  assert.deepEqual(report.pageErrors, [], `页面出现未捕获异常：${report.pageErrors.join(' | ')}`);
  assert.deepEqual(
    report.consoleErrors,
    [],
    `浏览器控制台出现错误：${report.consoleErrors.join(' | ')}`,
  );
  assert.ok(downloadEvents.some((event) => event.phase === 'begin'));
  assert.ok(downloadEvents.some((event) => event.phase === 'completed'));
  report.downloadEvents = downloadEvents;
  pass('浏览器控制台无报错，下载事件正常完成');
}

let exitCode = 0;
try {
  await main();
  writeReport('passed');
  console.log(`\n全部浏览器点击验证通过。报告：${path.relative(ROOT, REPORT_PATH)}`);
} catch (error) {
  exitCode = 1;
  report.failure = {
    message: error.message,
    stack: String(error.stack || '').split('\n').slice(0, 8).join('\n'),
  };
  if (!reportWritten) writeReport('failed');
  console.error(`\n浏览器点击验证失败：${error.message}`);
  console.error(error.stack);
} finally {
  for (const cleanup of cleanupTasks.reverse()) {
    try {
      await cleanup();
    } catch {
      // 清理失败不覆盖真正的测试结果。
    }
  }
}

process.exitCode = exitCode;
