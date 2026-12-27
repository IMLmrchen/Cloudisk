'use strict';

const crypto = require('node:crypto');

const { createDownloadToken, DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS } = require('./auth');
const { getEntry, isProtected } = require('./catalog');

const MAX_PASSWORD_LENGTH = 256;

function isIllegalFileName(file) {
  return (
    file.length > 255 ||
    file.includes('..') ||
    file.includes('/') ||
    file.includes('\\') ||
    file.includes('\0')
  );
}

function passwordsMatch(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  if (candidate.length > MAX_PASSWORD_LENGTH) return false;

  // 比较定长摘要，避免按字符提前返回带来的时序差异。
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

function fail(status, code, message) {
  return Object.freeze({ ok: false, status, code, message });
}

/**
 * 只负责判断“这个文件能不能下载、应跳去哪里”，不依赖具体 HTTP 框架。
 * 成功时返回的 location 才是唯一能读取受保护文件的入口。
 */
function evaluateDownload(input = {}) {
  const { file } = input;
  const password = input.password;
  const asAttachment = input.download !== false;
  const requestedTtl = Number.isFinite(input.ttlSeconds)
    ? input.ttlSeconds
    : DEFAULT_TTL_SECONDS;
  const ttlSeconds = Math.min(MAX_TTL_SECONDS, Math.max(1, Math.floor(requestedTtl)));

  if (typeof file !== 'string' || file.length === 0) {
    return fail(400, 'MISSING_FILE', '缺少 file 参数');
  }

  if (isIllegalFileName(file)) {
    return fail(400, 'ILLEGAL_FILE_NAME', '非法文件名');
  }

  const entry = getEntry(file);
  if (!entry) {
    return fail(403, 'FILE_NOT_AVAILABLE', '文件不存在或不可下载');
  }

  const encodedFile = encodeURIComponent(entry.file);
  const attachmentQuery = asAttachment ? 'download=1' : '';

  if (!isProtected(entry)) {
    return Object.freeze({
      ok: true,
      entry,
      location: `/files/${encodedFile}${attachmentQuery ? `?${attachmentQuery}` : ''}`,
      expiresIn: null,
    });
  }

  if (password === undefined || password === null || password === '') {
    return fail(403, 'PASSWORD_REQUIRED', '未提供密码');
  }

  if (typeof password !== 'string' || !passwordsMatch(password, entry.password)) {
    return fail(403, 'INVALID_PASSWORD', '密码错误，无法下载！');
  }

  const token = createDownloadToken(entry.file, { ttlSeconds });
  const query = `token=${encodeURIComponent(token)}${attachmentQuery ? `&${attachmentQuery}` : ''}`;

  return Object.freeze({
    ok: true,
    entry,
    location: `/files/${encodedFile}?${query}`,
    expiresIn: ttlSeconds,
  });
}

module.exports = { evaluateDownload };
