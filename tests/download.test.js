'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { createDownloadToken, verifyDownloadToken } = require('../lib/auth');
const { getCatalog, getEntry, getStats } = require('../lib/catalog');
const { evaluateDownload } = require('../lib/download-service');
const { FILES_DIR } = require('../lib/storage');

test('文件目录列出全部真实文件，且不泄露密码', () => {
  const catalog = getCatalog();
  const stats = getStats(catalog);
  const serialized = JSON.stringify(catalog);

  assert.equal(catalog.length, 8);
  assert.equal(stats.fileCount, 8);
  assert.equal(stats.protectedCount, 7);
  assert.equal(stats.totalBytes, 311714918);
  assert.equal(catalog.some((item) => item.file === 'nb-2.zip'), false);
  assert.equal(serialized.includes('password'), false);
  assert.equal(serialized.includes('chy15cmdick'), false);
  assert.equal(serialized.includes('zzhnb'), false);

  for (const item of catalog) {
    const stat = fs.statSync(path.join(FILES_DIR, item.file));
    assert.equal(item.size, stat.size);
    assert.equal(typeof item.protected, 'boolean');
  }
});

test('目录元数据不读磁盘，避免 Vercel 函数打包整个大文件目录', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'catalog.js'), 'utf8');
  assert.equal(source.includes("require('node:fs')"), false);
  assert.equal(source.includes("require('node:path')"), false);
  assert.equal(source.includes('statSync'), false);
  assert.equal(source.includes('FILES_DIR'), false);
});

test('原作者的密码映射保持不变', () => {
  const expected = {
    'gt.zip': 'chy15cmdick',
    'gt-2.zip': 'chy15cmdick',
    'gt3.zip': 'chy15cmdick',
    'nb.zip': 'chy15cmdick',
    'nom.zip': 'chy15cmdick',
    'zzhf.zip': 'zzhnb',
    '676767.zip': 'chy15cmdick',
    'chybee.jpg': null,
    'duck.mp3': null,
  };

  for (const [file, password] of Object.entries(expected)) {
    assert.equal(getEntry(file).password, password);
  }
});

test('参数、白名单与路径穿越校验', () => {
  assert.equal(evaluateDownload({}).status, 400);
  assert.equal(evaluateDownload({ file: '' }).code, 'MISSING_FILE');

  for (const file of ['../package.json', 'files/gt.zip', 'files\\gt.zip', 'a..b', 'gt.zip\0']) {
    const result = evaluateDownload({ file });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400, file);
    assert.equal(result.code, 'ILLEGAL_FILE_NAME');
  }

  const missing = evaluateDownload({ file: 'not-listed.zip' });
  assert.equal(missing.status, 403);
  assert.equal(missing.code, 'FILE_NOT_AVAILABLE');
});

test('受保护文件必须先通过正确密码', () => {
  const noPassword = evaluateDownload({ file: 'gt.zip' });
  assert.equal(noPassword.ok, false);
  assert.equal(noPassword.status, 403);
  assert.equal(noPassword.code, 'PASSWORD_REQUIRED');

  for (const password of ['', null, undefined, 'wrong', 'CHY15CMDICK', 123456]) {
    const result = evaluateDownload({ file: 'gt.zip', password });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.ok(['PASSWORD_REQUIRED', 'INVALID_PASSWORD'].includes(result.code));
  }

  const correct = evaluateDownload({ file: 'gt.zip', password: 'chy15cmdick' });
  assert.equal(correct.ok, true);
  assert.equal(correct.expiresIn, 300);
  assert.match(correct.location, /^\/files\/gt\.zip\?token=[^&]+&download=1$/);
  assert.equal(correct.location.includes('chy15cmdick'), false);

  const token = new URL(correct.location, 'http://localhost').searchParams.get('token');
  assert.equal(verifyDownloadToken(token, 'gt.zip'), true);
  assert.equal(verifyDownloadToken(token, 'gt-2.zip'), false);
});

test('不同文件使用各自密码', () => {
  assert.equal(
    evaluateDownload({ file: 'zzhf.zip', password: 'chy15cmdick' }).code,
    'INVALID_PASSWORD',
  );
  assert.equal(evaluateDownload({ file: 'zzhf.zip', password: 'zzhnb' }).ok, true);
});

test('公开文件不需要密码，也不会拿到多余令牌', () => {
  const image = evaluateDownload({ file: 'chybee.jpg' });
  assert.equal(image.ok, true);
  assert.equal(image.expiresIn, null);
  assert.equal(image.location, '/files/chybee.jpg?download=1');

  const preview = evaluateDownload({ file: 'chybee.jpg', download: false });
  assert.equal(preview.location, '/files/chybee.jpg');

  const audio = evaluateDownload({ file: 'duck.mp3', password: 'anything' });
  assert.equal(audio.ok, true);
  assert.equal(audio.location, '/files/duck.mp3?download=1');
});

test('下载令牌会过期、拒绝篡改，并且只属于一个文件', () => {
  const now = 1_800_000_000_000;
  const token = createDownloadToken('gt.zip', { now, ttlSeconds: 60 });

  assert.equal(verifyDownloadToken(token, 'gt.zip', { now }), true);
  assert.equal(verifyDownloadToken(token, 'gt.zip', { now: now + 59_000 }), true);
  assert.equal(verifyDownloadToken(token, 'gt.zip', { now: now + 61_000 }), false);
  assert.equal(verifyDownloadToken(token, 'gt-2.zip', { now }), false);
  assert.equal(verifyDownloadToken(`${token}x`, 'gt.zip', { now }), false);
  const replacement = token.endsWith('A') ? 'B' : 'A';
  assert.equal(
    verifyDownloadToken(`${token.slice(0, -1)}${replacement}`, 'gt.zip', { now }),
    false,
  );
  assert.equal(verifyDownloadToken('not-a-token', 'gt.zip', { now }), false);
  assert.equal(verifyDownloadToken('', 'gt.zip', { now }), false);

  const payload = token.split('.')[0];
  const forgedPayload = Buffer.from(
    JSON.stringify({ f: 'gt.zip', exp: Math.floor(now / 1000) + 999999 }),
    'utf8',
  ).toString('base64url');
  assert.equal(verifyDownloadToken(`${forgedPayload}.${token.split('.')[1]}`, 'gt.zip', { now }), false);

  const oneSecond = createDownloadToken('gt.zip', { now, ttlSeconds: 1 });
  assert.equal(verifyDownloadToken(oneSecond, 'gt.zip', { now: now + 1000 }), false);
});

test('令牌有效期对输入做上限限制', () => {
  const now = 1_800_000_000_000;
  const token = createDownloadToken('gt.zip', { now, ttlSeconds: 999999 });
  assert.equal(verifyDownloadToken(token, 'gt.zip', { now: now + 3600_000 }), false);
  assert.equal(verifyDownloadToken(token, 'gt.zip', { now: now + 3599_000 }), true);
});
