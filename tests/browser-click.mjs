#!/usr/bin/env node
/**
 * 用真实浏览器输入事件验证极简版 Cloudisk：
 * 鼠标点击文字超链接 -> 原生密码输入框 -> 实际下载 -> 检查文件内容。
 *
 * 依赖 Node.js >= 22。默认连接 127.0.0.1:9333 上的 Edge；如果没有，
 * 会在 .test-artifacts/edge-profile 启动隔离的 headless Edge，不接触日常浏览器。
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
const { FILE_ENTRIES } = require('../lib/catalog.js');
const { FILES_DIR } = require('../lib/storage.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = path.join(ROOT, '.test-artifacts');
const DOWNLOADS = path.join(ARTIFACTS, 'downloads');
const SCREENSHOTS = path.join(ARTIFACTS, 'screenshots');
const PROFILE = path.join(ARTIFACTS, 'edge-profile');
const REPORT_PATH = path.join(ARTIFACTS, 'browser-click-report.json');
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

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
  dialogs: [],
  screenshots: [],
  consoleErrors: [],
  pageErrors: [],
};

const cleanupTasks = [];

function writeReport(status) {
  report.status = status;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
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

async function waitFor(check, { label = '条件', timeout = 12000, interval = 80 } = {}) {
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

  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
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

      for (const handler of this.listeners.get(message.method) || []) {
        try {
          handler(message.params || {});
        } catch {
          // 事件处理不应拖垮浏览器会话。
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
    if (response.ok) return { info: await response.json(), process: null };
  } catch {
    // 接下来启动隔离实例。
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
      '--window-size=1440,900',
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
  report.autoLaunchedBrowser = true;

  const info = await waitFor(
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

  return { info, process: browserProcess };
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
  report.baseUrl = app.baseUrl;
  cleanupTasks.push(() => stopAppServer(app.child));

  const browserState = await getBrowserInfo();
  report.browser = browserState.info.Browser || null;
  const browser = await new CdpSession(
    browserState.info.webSocketDebuggerUrl,
    'browser',
  ).connect();
  cleanupTasks.push(async () => {
    if (browserState.process) {
      await browser.send('Browser.close').catch(() => {});
    }
    browser.close();
  });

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

  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  cleanupTasks.push(async () => {
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
  });

  const target = await waitFor(
    async () => {
      const targets = await (await fetch(`${CDP_HTTP}/json/list`)).json();
      return targets.find((item) => item.id === targetId) || null;
    },
    { label: '新开的浏览器标签页', timeout: 5000 },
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
      report.consoleErrors.push(
        `${event.entry.text || 'console error'} ${event.entry.url || ''}`.trim(),
      );
    }
  });

  // 浏览器原生 prompt 的自动应答：在点击前登记，收到对话框事件后输入文字并确认。
  let nextDialogPlan = null;
  let pendingDialog = null;
  let dialogSequence = 0;

  function prepareDialog(plan) {
    assert.equal(nextDialogPlan, null, '上一次对话框应答尚未被消费');
    assert.equal(pendingDialog, null, '上一次对话框尚未处理完成');

    return new Promise((resolve, reject) => {
      const id = ++dialogSequence;
      const timer = setTimeout(() => {
        if (pendingDialog?.id === id) {
          pendingDialog = null;
          nextDialogPlan = null;
          reject(new Error('等待浏览器密码输入框超时'));
        }
      }, 7000);
      nextDialogPlan = plan;
      pendingDialog = { id, resolve, reject, timer };
    });
  }

  page.on('Page.javascriptDialogOpening', (event) => {
    const plan = nextDialogPlan;
    const expected = Boolean(plan);
    nextDialogPlan = null;
    const responsePlan = plan || { accept: false };
    const record = {
      type: event.type,
      message: event.message,
      accepted: Boolean(responsePlan.accept),
      expected,
    };
    report.dialogs.push(record);

    const params = { accept: Boolean(responsePlan.accept) };
    if (event.type === 'prompt' && responsePlan.accept) {
      params.promptText = responsePlan.promptText ?? '';
    }

    const waiter = pendingDialog;
    pendingDialog = null;
    page.send('Page.handleJavaScriptDialog', params).then(
      () => {
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(record);
        }
      },
      (error) => {
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.reject(error);
        }
      },
    );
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
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          '页面脚本执行失败',
      );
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
    await delay(220);
  }

  async function screenshot(name) {
    const result = await page.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    });
    const fileName = `${name}.png`;
    const targetPath = path.join(SCREENSHOTS, fileName);
    fs.writeFileSync(targetPath, Buffer.from(result.data, 'base64'));
    report.screenshots.push(path.relative(ROOT, targetPath).replaceAll('\\', '/'));
  }

  async function elementCenter(selector) {
    const info = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        text: (el.innerText || el.textContent || '').trim(),
        tag: el.tagName,
        href: el.getAttribute('href'),
        download: el.getAttribute('download'),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight
      };
    })()`);
    assert.ok(info, `元素不存在：${selector}`);
    assert.ok(info.width > 0 && info.height > 0, `元素不可见：${selector}`);
    return info;
  }

  async function clickSelector(selector, { dialog = null } = {}) {
    const dialogPromise = dialog ? prepareDialog(dialog) : null;
    let info = await elementCenter(selector);
    await delay(50);
    info = await elementCenter(selector);
    assert.ok(
      info.x >= 0 && info.x <= info.viewportWidth,
      `点击点横向超出视口：${selector}`,
    );
    assert.ok(
      info.y >= 0 && info.y <= info.viewportHeight,
      `点击点纵向超出视口：${selector}`,
    );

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

    const result = { info };
    if (dialogPromise) result.dialog = await dialogPromise;
    return result;
  }

  async function waitForDownload(fileName, sourceName, timeout = 20000) {
    const sourcePath = path.join(FILES_DIR, sourceName);
    const expectedSize = fs.statSync(sourcePath).size;
    const expectedHash = sha256File(sourcePath);
    // 本地 Node 服务使用中文展示名；Vercel 静态文件服务会采用仓库中的 ASCII
    // 文件名（gt.zip、chybee.jpg）。两种都是浏览器实际给出的下载名。
    const candidateNames = [...new Set([fileName, sourceName])];

    const result = await waitFor(
      () => {
        for (const candidateName of candidateNames) {
          const targetPath = path.join(DOWNLOADS, candidateName);
          if (!fs.existsSync(targetPath)) continue;
          if (fs.existsSync(`${targetPath}.crdownload`)) continue;
          const stat = fs.statSync(targetPath);
          if (stat.size !== expectedSize) continue;
          if (sha256File(targetPath) !== expectedHash) continue;
          return {
            filePath: targetPath,
            name: candidateName,
            size: stat.size,
            sha256: expectedHash,
          };
        }
        return null;
      },
      { label: `下载完成：${fileName}`, timeout, interval: 120 },
    );

    report.downloads.push({
      name: result.name,
      size: result.size,
      sha256: result.sha256,
      matchesSource: true,
    });
    return result;
  }

  async function ensureNoDownload(ms = 400) {
    await delay(ms);
    assert.deepEqual(listDownloads(), [], '这个操作不应该开始任何下载');
  }

  async function statusText() {
    return evaluate("document.getElementById('status').textContent.trim()");
  }

  console.log(`Cloudisk 极简版浏览器点击验证：${app.baseUrl}`);
  await setViewport(1440, 900, false);
  await page.send('Page.navigate', { url: `${app.baseUrl}/` });

  await waitFor(
    () =>
      evaluate(
        "document.readyState === 'complete' && document.querySelectorAll('#fileList a[data-file]').length === 8",
      ),
    { label: '文件列表加载完成', timeout: 15000 },
  );
  await delay(250);

  const initial = await evaluate(`(() => {
    const links = [...document.querySelectorAll('#fileList a[data-file]')];
    const buttons = [...document.querySelectorAll('button')];
    const css = getComputedStyle(document.body);
    return {
      title: document.title,
      heading: document.querySelector('h2').textContent.trim(),
      rows: document.querySelectorAll('.file-item').length,
      links: links.length,
      names: links.map((link) => link.textContent.trim()),
      realAnchors: links.every((link) => link.tagName === 'A' && link.hasAttribute('href') && link.hasAttribute('download')),
      linkTargets: links.map((link) => link.getAttribute('href')),
      privateHints: document.querySelectorAll('.password-hint').length,
      buttons: buttons.length,
      buttonText: buttons[0] ? buttons[0].textContent.trim() : null,
      audios: document.querySelectorAll('audio').length,
      images: document.images.length,
      svgs: document.querySelectorAll('svg').length,
      sections: document.querySelectorAll('section, article, main').length,
      bodyBackground: css.backgroundColor,
      htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
      notes: [...document.querySelectorAll('.note')].map((node) => node.textContent.trim()),
      externalOrigins: [...new Set(
        performance.getEntriesByType('resource').map((entry) => new URL(entry.name).origin)
      )].filter((origin) => origin !== location.origin),
      overflow: document.documentElement.scrollWidth - innerWidth
    };
  })()`);

  assert.match(initial.title, /Cloudisk/);
  assert.equal(initial.heading, '文件列表：');
  assert.equal(initial.rows, 8);
  assert.equal(initial.links, 8);
  assert.deepEqual(initial.names, [
    '鬼图.zip',
    '鬼图-2.zip',
    '长号宇蜂神.jpg',
    '鬼图-3.zip',
    '神图.zip',
    '正常.zip',
    'zzh.zip',
    '676767.zip',
  ]);
  assert.equal(initial.realAnchors, true);
  assert.equal(initial.privateHints, 7);
  assert.ok(
    initial.linkTargets.every(
      (href) =>
        href.startsWith('/api/download?file=') &&
        href.endsWith('&download=1') &&
        !/password|chy15cmdick|zzhnb/i.test(href),
    ),
  );
  assert.equal(initial.buttons, 0, '页面不应再有按钮');
  assert.equal(initial.buttonText, null);
  assert.equal(initial.audios, 0, '按钮移除后不应再加载音效元素');
  assert.equal(initial.images, 0, '页面不应再有插画或图标图片');
  assert.equal(initial.svgs, 0, '页面不应再使用 SVG 装饰');
  assert.equal(initial.sections, 0, '页面不应再有卡片或营销区块');
  assert.equal(initial.bodyBackground, 'rgb(255, 255, 255)');
  assert.equal(initial.htmlBackground, 'rgb(255, 255, 255)');
  assert.equal(initial.notes.length, 2);
  assert.deepEqual(initial.externalOrigins, []);
  assert.ok(initial.overflow <= 1, '桌面宽度不应出现横向滚动条');
  pass('极简首页：白底、八条文字超链接、七个密码提示、没有按钮', {
    rows: initial.rows,
    links: initial.links,
    buttons: initial.buttons,
  });
  await screenshot('01-home-desktop');

  clearDownloads();
  const gt = metadataByFile.get('gt.zip');
  const gtPassword = gt.password;
  assert.ok(gtPassword);

  let click = await clickSelector('a[data-file="gt.zip"]', {
    dialog: { accept: true, promptText: '' },
  });
  assert.equal(click.dialog.type, 'prompt');
  assert.match(click.dialog.message, /请输入「鬼图\.zip」的下载密码/);
  await waitFor(async () => (await statusText()) === '请输入密码！', {
    label: '空密码提示文字',
  });
  assert.match(
    await evaluate("document.getElementById('status').className"),
    /error/,
  );
  await ensureNoDownload(250);
  pass('点击受保护的「鬼图.zip」：弹出密码输入，空密码只显示文字提示且不下载');

  click = await clickSelector('a[data-file="gt.zip"]', {
    dialog: { accept: true, promptText: 'not-the-right-password' },
  });
  assert.equal(click.dialog.type, 'prompt');
  await waitFor(async () => (await statusText()).includes('密码错误'), {
    label: '错误密码后的文字提示',
  });
  await ensureNoDownload(350);
  await screenshot('02-password-error');
  pass('输入错误密码：页面显示服务端返回的「密码错误，无法下载！」且不产生任何下载');

  click = await clickSelector('a[data-file="gt.zip"]', {
    dialog: { accept: true, promptText: gtPassword },
  });
  const gtSize = fs.statSync(path.join(FILES_DIR, gt.file)).size;
  assert.equal((await waitForDownload(gt.name, gt.file)).size, gtSize);
  await waitFor(async () => (await statusText()).includes('密码正确'), {
    label: '正确密码后的成功提示',
  });
  assert.equal(
    await evaluate("document.getElementById('status').className.includes('ok')"),
    true,
  );
  pass('输入正确密码：文字提示成功，并通过超链接实际下载「鬼图.zip」，大小和 SHA-256 与源文件一致', {
    downloaded: gt.name,
    size: gtSize,
  });
  await screenshot('03-download-success');

  const added = metadataByFile.get('676767.zip');
  assert.equal(added.password, gtPassword);
  clearDownloads();
  click = await clickSelector('a[data-file="676767.zip"]', {
    dialog: { accept: true, promptText: gtPassword },
  });
  await waitFor(
    async () => {
      const text = await statusText();
      return text.includes('676767.zip') && text.includes('密码正确');
    },
    { label: '新文件 676767.zip 的密码通过提示' },
  );
  assert.equal(
    (await waitForDownload(added.name, added.file, 60000)).size,
    44430916,
  );
  pass('新增的「676767.zip」：输入密码后实际下载成功，44,430,916 字节与源文件 SHA-256 一致', {
    downloaded: added.name,
    size: 44430916,
  });
  clearDownloads();

  click = await clickSelector('a[data-file="gt-2.zip"]', {
    dialog: { accept: false },
  });
  assert.equal(click.dialog.accepted, false);
  await waitFor(async () => (await statusText()) === '已取消下载。', {
    label: '取消后的文字提示',
  });
  await ensureNoDownload(400);
  pass('在密码输入框点取消：只显示「已取消下载。」，不产生任何下载');

  const zzh = metadataByFile.get('zzhf.zip');
  assert.notEqual(zzh.password, gtPassword);
  click = await clickSelector('a[data-file="zzhf.zip"]', {
    dialog: { accept: true, promptText: gtPassword },
  });
  await waitFor(async () => (await statusText()).includes('密码错误'), {
    label: 'zzh.zip 拒绝通用密码',
  });
  await ensureNoDownload(300);
  click = await clickSelector('a[data-file="zzhf.zip"]', {
    dialog: { accept: true, promptText: zzh.password },
  });
  await waitForDownload(zzh.name, zzh.file);
  pass('不同文件使用自己的密码：通用密码被 zzh.zip 拒绝，输入它自己的密码后成功下载', {
    downloaded: zzh.name,
    size: fs.statSync(path.join(FILES_DIR, zzh.file)).size,
  });
  clearDownloads();

  const image = metadataByFile.get('chybee.jpg');
  assert.equal(image.password, null);
  const dialogCountBeforePublic = report.dialogs.length;
  await clickSelector('a[data-file="chybee.jpg"]');
  await delay(100);
  assert.equal(report.dialogs.length, dialogCountBeforePublic, '公开文件不应弹出密码框');
  await waitForDownload(image.name, image.file);
  await waitFor(async () => (await statusText()).includes('已开始下载'), {
    label: '公开文件直接下载的文字反馈',
  });
  pass('点击公开的「长号宇蜂神.jpg」：不弹密码框，直接下载且内容完全一致', {
    downloaded: image.name,
    size: fs.statSync(path.join(FILES_DIR, image.file)).size,
  });
  clearDownloads();

  await setViewport(390, 844, true);
  await page.send('Page.reload', { ignoreCache: true });
  await waitFor(
    () =>
      evaluate(
        "document.readyState === 'complete' && document.querySelectorAll('.file-item').length === 8 && document.getElementById('status').textContent === ''",
      ),
    { label: '移动端刷新后的干净页面', timeout: 12000 },
  );
  await delay(250);
  const mobile = await evaluate(`(() => ({
    innerWidth,
    rows: document.querySelectorAll('.file-item').length,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth
  }))()`);
  assert.equal(mobile.innerWidth, 390);
  assert.equal(mobile.rows, 8);
  assert.ok(mobile.scrollWidth <= 391);
  assert.ok(mobile.bodyScrollWidth <= 391);
  await evaluate('window.scrollTo(0, 0)');
  await screenshot('04-home-mobile');

  const responsiveChecks = [];
  for (const [width, height] of [
    [320, 700],
    [360, 780],
    [480, 800],
    [768, 900],
    [1024, 900],
    [1440, 900],
  ]) {
    await setViewport(width, height, width < 600);
    const metrics = await evaluate(`(() => ({
      innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      rows: document.querySelectorAll('.file-item').length,
      buttons: document.querySelectorAll('button').length
    }))()`);
    assert.equal(metrics.innerWidth, width);
    assert.equal(metrics.rows, 8);
    assert.equal(metrics.buttons, 0);
    assert.ok(metrics.scrollWidth <= width + 1, `${width}px 出现横向滚动`);
    responsiveChecks.push({ width, passed: true });
  }
  pass('390px 移动端与 320 / 360 / 480 / 768 / 1024 / 1440px 视口均无横向溢出', {
    responsiveChecks,
  });

  assert.equal(report.dialogs.every((dialog) => dialog.expected), true, '出现了未预期的浏览器对话框');
  assert.equal(report.dialogs.every((dialog) => dialog.type === 'prompt'), true, '只应使用原生密码输入框');
  assert.equal(report.dialogs.length, 7, '应发生七次由点击超链接触发的密码输入');

  // 两次故意输入错误密码会得到语义正确的 HTTP 403；Chromium 会把非 2xx 的
  // fetch 自动记为资源日志，这是预期行为，不是脚本异常。
  report.expected403ResourceLogs = report.consoleErrors.filter(
    (message) => message.includes('status of 403') && message.includes('/api/download'),
  );
  report.consoleErrors = report.consoleErrors.filter(
    (message) => !report.expected403ResourceLogs.includes(message),
  );
  assert.equal(report.expected403ResourceLogs.length, 2);
  assert.deepEqual(report.pageErrors, [], `页面出现未捕获异常：${report.pageErrors.join(' | ')}`);
  assert.deepEqual(report.consoleErrors, [], `浏览器控制台出现错误：${report.consoleErrors.join(' | ')}`);
  assert.ok(downloadEvents.some((event) => event.phase === 'begin'));
  assert.ok(downloadEvents.some((event) => event.phase === 'completed'));
  report.downloadEvents = downloadEvents;
  pass('只出现预期的密码输入框：没有原生 alert/confirm，没有页面异常，下载事件正常完成');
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
  writeReport('failed');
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
