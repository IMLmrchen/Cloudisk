'use strict';

const { getCatalog, getStats } = require('../lib/catalog');

module.exports = function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.end(JSON.stringify({ ok: false, message: '不支持的请求方法' }));
    return;
  }

  const files = getCatalog();
  const body = JSON.stringify({ ok: true, files, stats: getStats(files) });
  res.statusCode = 200;
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(method === 'HEAD' ? undefined : body);
};
