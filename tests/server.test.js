'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { createServer } = require('../server');
const { FILES_DIR } = require('../lib/storage');

const SECRET = 'cloudisk-test-secret-0123456789abcdef';

async function startTestServer(t) {
  const previousSecret = process.env.CLOUDISK_TOKEN_SECRET;
  process.env.CLOUDISK_TOKEN_SECRET = SECRET;

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (previousSecret === undefined) delete process.env.CLOUDISK_TOKEN_SECRET;
    else process.env.CLOUDISK_TOKEN_SECRET = previousSecret;
  });

  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('首页、静态资源和安全响应头', async (t) => {
  const base = await startTestServer(t);
  const home = await fetch(`${base}/`);
  const html = await home.text();

  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /^text\/html/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.match(html, /<title>Cloudisk/);
  assert.match(html, /<link rel="icon" href="data:,">/);
  assert.match(html, /id="fileList"/);
  assert.match(html, /文件列表：/);
  assert.equal(/<button\b/i.test(html), false, '页面不应再有按钮');
  assert.equal(html.includes('duckButton'), false);
  assert.equal(html.includes('duckAudio'), false);
  assert.equal(html.includes('<audio'), false);
  assert.equal(html.includes('<img'), false, '页面应保持纯文字，不加载装饰图片');
  assert.match(html, /<script src="\/assets\/app\.js" defer><\/script>/);
  assert.equal(html.includes('chy15cmdick'), false);

  const css = await fetch(`${base}/assets/styles.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const cssText = await css.text();
  assert.match(cssText, /background: #fff/);
  assert.match(cssText, /#fileList/);
  assert.equal(cssText.includes('.library-card'), false);

  const js = await fetch(`${base}/assets/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  const jsText = await js.text();
  assert.match(jsText, /window\.prompt/);
  assert.match(jsText, /\/api\/download/);

  const svg = await fetch(`${base}/assets/jelly-cloud.svg`);
  assert.equal(svg.status, 404, '已移除的装饰插画不应再被提供');
});

test('/api/files 返回前端所需信息但绝不返回密码', async (t) => {
  const base = await startTestServer(t);
  const response = await fetch(`${base}/api/files`);
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(data.ok, true);
  assert.equal(data.files.length, 8);
  assert.equal(data.stats.fileCount, 8);
  assert.equal(data.stats.protectedCount, 7);
  assert.equal(data.files.find((item) => item.file === 'gt.zip').protected, true);
  assert.equal(data.files.find((item) => item.file === 'chybee.jpg').protected, false);
  const added = data.files.find((item) => item.file === '676767.zip');
  assert.equal(added.name, '676767.zip');
  assert.equal(added.protected, true);
  assert.equal(added.size, 44430916);
  assert.equal(JSON.stringify(data).includes('password'), false);
  assert.equal(JSON.stringify(data).includes('chy15cmdick'), false);
});

test('直接访问受保护文件会被拒绝，即使知道真实文件名', async (t) => {
  const base = await startTestServer(t);

  for (const fileName of ['gt.zip', 'gt3.zip', 'nb.zip', 'zzhf.zip', '676767.zip']) {
    const direct = await fetch(`${base}/files/${fileName}`);
    assert.equal(direct.status, 403, fileName);
    assert.match(await direct.text(), /下载链接无效或已过期/);
  }

  for (const query of ['?token=', '?token=nope', '?download=1', '?token=a.b.c']) {
    const response = await fetch(`${base}/files/gt.zip${query}`);
    assert.equal(response.status, 403, query);
  }
});

test('旧版 GET /api/download 仍可工作，重定向只携带短期令牌', async (t) => {
  const base = await startTestServer(t);

  const missing = await fetch(`${base}/api/download`);
  assert.equal(missing.status, 400);
  assert.equal(await missing.text(), '缺少 file 参数');

  const illegal = await fetch(`${base}/api/download?file=..%2Fpackage.json`);
  assert.equal(illegal.status, 400);
  assert.equal(await illegal.text(), '非法文件名');

  const unknown = await fetch(`${base}/api/download?file=missing.zip`);
  assert.equal(unknown.status, 403);

  const noPassword = await fetch(`${base}/api/download?file=gt.zip`);
  assert.equal(noPassword.status, 403);
  assert.equal(await noPassword.text(), '未提供密码');

  const wrong = await fetch(`${base}/api/download?file=gt.zip&password=wrong`);
  assert.equal(wrong.status, 403);
  assert.equal(await wrong.text(), '密码错误，无法下载！');

  const correct = await fetch(`${base}/api/download?file=gt.zip&password=chy15cmdick`, {
    redirect: 'manual',
  });
  assert.equal(correct.status, 302);
  assert.equal(correct.headers.get('cache-control'), 'no-store');
  const location = correct.headers.get('location');
  assert.match(location, /^\/files\/gt\.zip\?token=[^&]+&download=1$/);
  assert.equal(location.includes('chy15cmdick'), false);

  const publicImage = await fetch(`${base}/api/download?file=chybee.jpg`, { redirect: 'manual' });
  assert.equal(publicImage.status, 302);
  assert.equal(publicImage.headers.get('location'), '/files/chybee.jpg?download=1');
});

test('POST 密码校验成功时返回带令牌的下载链接', async (t) => {
  const base = await startTestServer(t);
  const call = (body) =>
    fetch(`${base}/api/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });

  const missingPassword = await call({ file: 'gt.zip' });
  assert.equal(missingPassword.status, 403);
  assert.deepEqual(await missingPassword.json(), {
    ok: false,
    code: 'PASSWORD_REQUIRED',
    message: '未提供密码',
  });

  const wrong = await call({ file: 'gt.zip', password: 'wrong' });
  assert.equal(wrong.status, 403);
  assert.deepEqual(await wrong.json(), {
    ok: false,
    code: 'INVALID_PASSWORD',
    message: '密码错误，无法下载！',
  });

  const correct = await call({ file: 'zzhf.zip', password: 'zzhnb' });
  const data = await correct.json();
  assert.equal(correct.status, 200);
  assert.equal(correct.headers.get('cache-control'), 'no-store');
  assert.equal(data.ok, true);
  assert.equal(data.name, 'zzh.zip');
  assert.equal(data.expiresIn, 300);
  assert.match(data.downloadUrl, /^\/files\/zzhf\.zip\?token=/);
  assert.equal(JSON.stringify(data).includes('zzhnb'), false);

  const publicFile = await call({ file: 'chybee.jpg' });
  assert.equal(publicFile.status, 200);
  assert.equal((await publicFile.json()).downloadUrl, '/files/chybee.jpg?download=1');
});

test('校验通过后的链接能下载原文件，且令牌不能串用到别的文件', async (t) => {
  const base = await startTestServer(t);
  const validation = await fetch(`${base}/api/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: 'gt.zip', password: 'chy15cmdick' }),
  });
  const { downloadUrl } = await validation.json();

  const download = await fetch(`${base}${downloadUrl}`);
  const bytes = Buffer.from(await download.arrayBuffer());
  const expectedPath = path.join(FILES_DIR, 'gt.zip');

  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/zip');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.match(download.headers.get('content-disposition'), /filename\*=UTF-8''%E9%AC%BC%E5%9B%BE\.zip/);
  assert.equal(download.headers.get('cache-control'), 'private, no-store');
  assert.equal(bytes.length, fs.statSync(expectedPath).size);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), sha256(expectedPath));

  const token = new URL(downloadUrl, base).searchParams.get('token');
  const crossFile = await fetch(`${base}/files/gt-2.zip?token=${encodeURIComponent(token)}&download=1`);
  assert.equal(crossFile.status, 403);
  await crossFile.text();

  const replacement = token.endsWith('x') ? 'y' : 'x';
  const tampered = await fetch(
    `${base}/files/gt.zip?token=${encodeURIComponent(token.slice(0, -1) + replacement)}&download=1`,
  );
  assert.equal(tampered.status, 403);
  await tampered.text();
});

test('下载接口支持 HEAD、Range 和中文文件名', async (t) => {
  const base = await startTestServer(t);
  const validation = await fetch(`${base}/api/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: 'zzhf.zip', password: 'zzhnb' }),
  });
  const { downloadUrl } = await validation.json();
  const expectedPath = path.join(FILES_DIR, 'zzhf.zip');
  const expectedSize = fs.statSync(expectedPath).size;

  const head = await fetch(`${base}${downloadUrl}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('content-length'), String(expectedSize));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.match(head.headers.get('content-disposition'), /filename\*=UTF-8''zzh\.zip/);

  const range = await fetch(`${base}${downloadUrl}`, {
    headers: { Range: 'bytes=0-15' },
  });
  const prefix = Buffer.from(await range.arrayBuffer());
  const expectedPrefix = fs.readFileSync(expectedPath).subarray(0, 16);
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 0-15/${expectedSize}`);
  assert.equal(range.headers.get('content-length'), '16');
  assert.deepEqual(prefix, expectedPrefix);

  const suffixRange = await fetch(`${base}${downloadUrl}`, {
    headers: { Range: 'bytes=-10' },
  });
  assert.equal(suffixRange.status, 206);
  assert.equal(suffixRange.headers.get('content-range'), `bytes ${expectedSize - 10}-${expectedSize - 1}/${expectedSize}`);
  assert.equal((await suffixRange.arrayBuffer()).byteLength, 10);

  for (const invalidRange of ['bytes=999999999-', 'bytes=10-5', 'bytes=0-1,4-5', 'items=0-4']) {
    const response = await fetch(`${base}${downloadUrl}`, {
      headers: { Range: invalidRange },
    });
    assert.equal(response.status, 416, invalidRange);
    assert.equal(response.headers.get('content-range'), `bytes */${expectedSize}`);
    await response.arrayBuffer();
  }
});

test('公开图片可预览和下载，无需令牌', async (t) => {
  const base = await startTestServer(t);
  const preview = await fetch(`${base}/files/chybee.jpg`);
  const previewBytes = Buffer.from(await preview.arrayBuffer());
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/jpeg');
  assert.match(preview.headers.get('content-disposition'), /^inline;/);
  assert.equal(preview.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(previewBytes.length, fs.statSync(path.join(FILES_DIR, 'chybee.jpg')).size);

  const download = await fetch(`${base}/files/chybee.jpg?download=1`);
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.match(download.headers.get('content-disposition'), /filename\*=UTF-8''%E9%95%BF%E5%8F%B7%E5%AE%87%E8%9C%82%E7%A5%9E\.jpg/);
  await download.arrayBuffer();
});

test('非白名单路径、敏感文件和错误方法被拒绝', async (t) => {
  const base = await startTestServer(t);

  for (const url of [
    '/package.json',
    '/server.js',
    '/lib/catalog.js',
    '/api/download.js',
    '/files/not-found.zip',
    '/files/..%2Fpackage.json',
    '/files/%2e%2e%2fpackage.json',
    '/.git/config',
    '/.env.example',
  ]) {
    const response = await fetch(`${base}${url}`);
    const body = await response.text();
    assert.equal(response.status, 404, url);
    assert.equal(body.includes('"dependencies"'), false);
    assert.equal(body.includes('chy15cmdick'), false);
  }

  const postFiles = await fetch(`${base}/api/files`, { method: 'POST' });
  assert.equal(postFiles.status, 405);
  await postFiles.arrayBuffer();

  const putHome = await fetch(`${base}/`, { method: 'PUT' });
  assert.equal(putHome.status, 405);
  await putHome.arrayBuffer();

  const deleteDownload = await fetch(`${base}/api/download`, { method: 'DELETE' });
  assert.equal(deleteDownload.status, 405);
  assert.equal(deleteDownload.headers.get('allow'), 'GET, POST');
  await deleteDownload.arrayBuffer();

  const malformed = await fetch(`${base}/api/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'INVALID_JSON');

  const tooLarge = await fetch(`${base}/api/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file: 'gt.zip', password: 'x'.repeat(20_000) }),
  });
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).code, 'BODY_TOO_LARGE');
});
