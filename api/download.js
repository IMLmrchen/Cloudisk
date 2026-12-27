'use strict';

const { evaluateDownload } = require('../lib/download-service');

const MAX_BODY_BYTES = 16 * 1024;

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function wantsJson(req, query) {
  return (
    firstValue(query.format) === 'json' ||
    String(req.headers?.accept || '').includes('application/json')
  );
}

function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function sendText(res, status, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(message);
}

async function readJsonBody(req) {
  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) {
      return JSON.parse(req.body.toString('utf8'));
    }
    if (typeof req.body === 'string') {
      return JSON.parse(req.body);
    }
    return req.body;
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      const error = new Error('请求体过大');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buffer);
  }

  if (total === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Vercel 兼容入口。
 *
 * GET 保留原有的 302 下载协议；POST 返回 JSON，让页面能用自定义密码框安全校验，
 * 不把密码放进地址栏、历史记录或 Referer。
 */
module.exports = async function handler(req, res) {
  setNoStore(res);

  const method = String(req.method || 'GET').toUpperCase();
  const query = req.query || {};

  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '不支持的请求方法' });
    return;
  }

  let input;
  if (method === 'GET') {
    input = {
      file: firstValue(query.file),
      password: firstValue(query.password),
      download: firstValue(query.download) !== '0',
    };
  } else {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      if (error && error.code === 'BODY_TOO_LARGE') {
        sendJson(res, 413, { ok: false, code: 'BODY_TOO_LARGE', message: '请求内容过大' });
      } else {
        sendJson(res, 400, { ok: false, code: 'INVALID_JSON', message: '请求格式不正确' });
      }
      return;
    }
    input = {
      file: body && typeof body === 'object' ? body.file : undefined,
      password: body && typeof body === 'object' ? body.password : undefined,
    };
  }

  let outcome;
  try {
    outcome = evaluateDownload(input);
  } catch (error) {
    console.error('[Cloudisk] 无法签发下载链接：', error.message);
    sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', message: '服务暂时不可用，请稍后再试' });
    return;
  }

  if (method === 'GET' && !wantsJson(req, query)) {
    if (!outcome.ok) {
      sendText(res, outcome.status, outcome.message);
      return;
    }
    res.statusCode = 302;
    res.setHeader('Location', outcome.location);
    res.end();
    return;
  }

  if (!outcome.ok) {
    sendJson(res, outcome.status, {
      ok: false,
      code: outcome.code,
      message: outcome.message,
    });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    file: outcome.entry.file,
    name: outcome.entry.name,
    downloadUrl: outcome.location,
    expiresIn: outcome.expiresIn,
  });
};
