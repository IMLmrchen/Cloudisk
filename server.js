'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const downloadHandler = require('./api/download');
const filesHandler = require('./api/files');
const { getSigningSecret, verifyDownloadToken } = require('./lib/auth');
const { FILES_DIR, getEntry, isProtected } = require('./lib/catalog');

const ROOT_DIR = __dirname;

const STATIC_ROUTES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/assets/styles.css', { file: path.join('assets', 'styles.css'), type: 'text/css; charset=utf-8' }],
  ['/assets/app.js', { file: path.join('assets', 'app.js'), type: 'text/javascript; charset=utf-8' }],
  [
    '/assets/jelly-cloud.svg',
    { file: path.join('assets', 'jelly-cloud.svg'), type: 'image/svg+xml; charset=utf-8' },
  ],
]);

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function applySecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function sendText(res, status, message, extraHeaders = {}) {
  const body = Buffer.from(message, 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  for (const [name, value] of Object.entries(extraHeaders)) {
    res.setHeader(name, value);
  }
  res.end(body);
}

function etagFor(stat) {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function isNotModified(req, etag) {
  const header = req.headers['if-none-match'];
  if (typeof header !== 'string') return false;
  return header
    .split(',')
    .map((item) => item.trim())
    .some((item) => item === '*' || item === etag);
}

function encodeRFC5987(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(name, asAttachment) {
  const fallback =
    name
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\]/g, '_')
      .trim() || 'download';
  return `${asAttachment ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encodeRFC5987(name)}`;
}

function parseRange(header, size) {
  if (header === undefined) return null;
  if (typeof header !== 'string') return { invalid: true };

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { invalid: true };

  const [, startText, endText] = match;
  if (startText === '' && endText === '') return { invalid: true };
  if (size === 0) return { invalid: true };

  let start;
  let end;

  if (startText === '') {
    const suffixLength = Number(endText);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText === '' ? size - 1 : Number(endText);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= size ||
      end < start
    ) {
      return { invalid: true };
    }
    end = Math.min(end, size - 1);
  }

  return { start, end };
}

function streamFile(req, res, filePath, options) {
  const { size, contentType, attachmentName, cacheControl, etag, lastModified } = options;
  const range = parseRange(req.headers.range, size);

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', lastModified.toUTCString());
  res.setHeader('Content-Disposition', contentDisposition(attachmentName, options.asAttachment));

  if (range && range.invalid) {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${size}`);
    res.end();
    return;
  }

  if (!range && isNotModified(req, etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }

  let start = 0;
  let end = size - 1;
  if (range) {
    start = range.start;
    end = range.end;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  } else {
    res.statusCode = 200;
  }

  res.setHeader('Content-Length', end - start + 1);

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', () => {
    if (!res.headersSent) {
      sendText(res, 500, '读取文件失败，请稍后再试');
    } else {
      res.destroy();
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function serveStatic(req, res, route) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendText(res, 405, '不支持的请求方法');
    return;
  }

  const filePath = path.join(ROOT_DIR, route.file);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendText(res, 404, '页面资源不存在');
    return;
  }

  streamFile(req, res, filePath, {
    size: stat.size,
    contentType: route.type,
    attachmentName: path.basename(route.file),
    asAttachment: false,
    cacheControl: 'no-cache',
    etag: etagFor(stat),
    lastModified: stat.mtime,
  });
}

function serveCatalogFile(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendText(res, 405, '不支持的请求方法');
    return;
  }

  let requestedFile;
  try {
    requestedFile = decodeURIComponent(url.pathname.slice('/files/'.length));
  } catch {
    sendText(res, 400, '非法文件名');
    return;
  }

  const entry = getEntry(requestedFile);
  if (!entry) {
    sendText(res, 404, '文件不存在');
    return;
  }

  const protectedFile = isProtected(entry);
  if (protectedFile) {
    // 受保护文件只有携带密码校验后签发的短期令牌才可读取。
    res.setHeader('Cache-Control', 'no-store');
    const token = url.searchParams.get('token');
    if (!verifyDownloadToken(token, entry.file)) {
      sendText(res, 403, '下载链接无效或已过期，请返回文件库重新验证密码');
      return;
    }
  }

  const filePath = path.join(FILES_DIR, entry.file);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendText(res, 404, '文件不存在或已被移除');
    return;
  }

  if (!stat.isFile()) {
    sendText(res, 404, '文件不存在或已被移除');
    return;
  }

  const asAttachment = url.searchParams.get('download') === '1';
  streamFile(req, res, filePath, {
    size: stat.size,
    contentType: entry.mimeType,
    attachmentName: entry.name,
    asAttachment,
    cacheControl: protectedFile ? 'private, no-store' : 'public, max-age=300',
    etag: etagFor(stat),
    lastModified: stat.mtime,
  });
}

async function handleRequest(req, res) {
  applySecurityHeaders(res);

  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendText(res, 400, '请求地址不正确');
    return;
  }

  if (url.pathname === '/api/health') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, message: '不支持的请求方法' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const body = JSON.stringify({ ok: true, service: 'Cloudisk' });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === '/api/files') {
    filesHandler(req, res);
    return;
  }

  if (url.pathname === '/api/download') {
    req.query = Object.fromEntries(url.searchParams);
    await downloadHandler(req, res);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: '接口不存在' });
    return;
  }

  if (url.pathname.startsWith('/files/')) {
    serveCatalogFile(req, res, url);
    return;
  }

  if (url.pathname === '/favicon.ico') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const staticRoute = STATIC_ROUTES.get(url.pathname);
  if (staticRoute) {
    serveStatic(req, res, staticRoute);
    return;
  }

  sendText(res, 404, '页面不存在，请返回首页');
}

function createServer() {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      console.error('[Cloudisk] 请求处理失败：', error.message);
      if (!res.headersSent) {
        applySecurityHeaders(res);
        sendText(res, 500, '服务暂时不可用，请稍后再试');
      } else {
        res.destroy();
      }
    });
  });
}

function readPort(rawPort) {
  if (rawPort === undefined || rawPort === '') return 3000;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT 必须是 0 到 65535 之间的整数');
  }
  return port;
}

function startServer() {
  // 生产环境缺少签名密钥时立即失败，避免带着不安全的临时密钥上线。
  getSigningSecret();

  const port = readPort(process.env.PORT);
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();

  server.on('error', (error) => {
    console.error(`[Cloudisk] 启动失败：${error.message}`);
    process.exitCode = 1;
  });

  server.listen(port, host, () => {
    const address = server.address();
    const visibleHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    console.log(`Cloudisk 已启动：http://${visibleHost}:${address.port}`);
    console.log('按 Ctrl+C 停止服务。');
  });

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createServer, handleRequest, parseRange, startServer };
