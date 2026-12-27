'use strict';

/**
 * Vercel Routing Middleware：在静态文件命中前检查 /files/* 的下载令牌。
 *
 * 本地服务器在 server.js 内完成同样的检查；这个入口用于让 Vercel 部署也不会
 * 因为 /files 是静态目录而绕过密码。匹配规则见 vercel.json。
 */
const { next } = require('@vercel/functions');

const { verifyDownloadToken } = require('./lib/auth');
const { getEntry, isProtected } = require('./lib/catalog');

const FILE_PREFIX = '/files/';
const CACHE_POLICY = 'no-store';

function textResponse(status, message, headers = {}) {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': CACHE_POLICY,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function proxy(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return textResponse(400, '请求地址不正确');
  }

  if (!url.pathname.startsWith(FILE_PREFIX)) {
    return next();
  }

  let requestedFile;
  try {
    requestedFile = decodeURIComponent(url.pathname.slice(FILE_PREFIX.length));
  } catch {
    return textResponse(400, '非法文件名');
  }

  const entry = getEntry(requestedFile);
  if (!entry || requestedFile.includes('/') || requestedFile.includes('\\')) {
    return textResponse(404, '文件不存在');
  }

  if (isProtected(entry)) {
    const token = url.searchParams.get('token');
    let authorized = false;
    try {
      authorized = verifyDownloadToken(token, entry.file);
    } catch (error) {
      // 生产环境缺少密钥或密钥不合法时拒绝放行，而不是退化成公开静态文件。
      console.error('[Cloudisk] 下载令牌校验配置错误：', error.message);
      return textResponse(503, '服务尚未完成安全配置，请稍后再试');
    }

    if (!authorized) {
      return textResponse(403, '下载链接无效或已过期，请返回文件库重新验证密码');
    }

    return next({
      headers: {
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  return next({
    headers: {
      'Cache-Control': 'public, max-age=300',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

module.exports = proxy;
// 兼容把该入口按 ES Module 默认导出加载的构建器。
module.exports.default = proxy;
