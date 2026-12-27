'use strict';

const crypto = require('node:crypto');

const DEFAULT_TTL_SECONDS = 5 * 60;
const MAX_TTL_SECONDS = 60 * 60;

let ephemeralSecret = null;

function getSigningSecret() {
  const configured = process.env.CLOUDISK_TOKEN_SECRET;
  if (typeof configured === 'string' && configured.length > 0) {
    if (process.env.NODE_ENV === 'production' && configured.length < 32) {
      throw new Error('CLOUDISK_TOKEN_SECRET 至少需要 32 个字符');
    }
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('生产环境缺少 CLOUDISK_TOKEN_SECRET，无法签发下载链接');
  }

  // 开发环境免配置即可运行；每个进程使用独立随机密钥，旧链接会在重启后失效。
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32);
  }
  return ephemeralSecret;
}

function signPayload(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

/**
 * 生成与单个文件绑定的短期 HMAC 下载令牌。
 * 令牌中不包含密码，只包含文件名与过期时间。
 */
function createDownloadToken(file, options = {}) {
  if (typeof file !== 'string' || file.length === 0) {
    throw new TypeError('file 必须是非空字符串');
  }

  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const requestedTtl = Number.isFinite(options.ttlSeconds)
    ? Math.floor(options.ttlSeconds)
    : DEFAULT_TTL_SECONDS;
  const ttlSeconds = Math.min(MAX_TTL_SECONDS, Math.max(1, requestedTtl));
  const payload = Buffer.from(
    JSON.stringify({ f: file, exp: Math.floor(now / 1000) + ttlSeconds }),
    'utf8',
  ).toString('base64url');

  return `${payload}.${signPayload(payload, getSigningSecret())}`;
}

function verifyDownloadToken(token, file, options = {}) {
  if (typeof token !== 'string' || typeof file !== 'string') return false;

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;

  // 密钥配置错误必须交给调用方处理，不能伪装成“令牌无效”，否则线上无密钥
  // 时会被误判为普通的 403，排障信息也会丢失。
  const expectedSignature = signPayload(parts[0], getSigningSecret());

  try {
    const expected = Buffer.from(expectedSignature, 'base64url');
    const received = Buffer.from(parts[1], 'base64url');
    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received) ||
      parts[1] !== expectedSignature
    ) {
      return false;
    }

    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const now = Number.isFinite(options.now) ? options.now : Date.now();

    return (
      payload !== null &&
      typeof payload === 'object' &&
      payload.f === file &&
      Number.isSafeInteger(payload.exp) &&
      payload.exp > Math.floor(now / 1000)
    );
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_TTL_SECONDS,
  MAX_TTL_SECONDS,
  createDownloadToken,
  getSigningSecret,
  verifyDownloadToken,
};
