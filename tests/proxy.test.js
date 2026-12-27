'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createDownloadToken } = require('../lib/auth');
const proxy = require('../proxy');

const SECRET = 'cloudisk-proxy-test-secret-0123456789abcdef';

function withSecret(t) {
  const previous = process.env.CLOUDISK_TOKEN_SECRET;
  process.env.CLOUDISK_TOKEN_SECRET = SECRET;
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDISK_TOKEN_SECRET;
    else process.env.CLOUDISK_TOKEN_SECRET = previous;
  });
}

function request(path) {
  return new Request(`https://cloudisk.example${path}`, { method: 'GET' });
}

test('Vercel 入口保留 next() 约定并继续到静态文件', async (t) => {
  withSecret(t);
  const response = proxy(request('/files/chybee.jpg'));

  assert.ok(response instanceof Response);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-middleware-next'), '1');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  await response.arrayBuffer();
});

test('Vercel 入口在静态文件之前拦截无令牌的受保护文件', async (t) => {
  withSecret(t);
  for (const path of [
    '/files/gt.zip',
    '/files/gt.zip?download=1',
    '/files/gt.zip?token=broken',
    '/files/gt.zip?token=a.b',
  ]) {
    const response = proxy(request(path));
    assert.equal(response.status, 403, path);
    assert.equal(response.headers.get('x-middleware-next'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /下载链接无效或已过期/);
  }
});

test('Vercel 入口只放行密码校验后签发的同文件令牌', async (t) => {
  withSecret(t);
  const token = createDownloadToken('gt.zip', { ttlSeconds: 300 });
  const allowed = proxy(
    request(`/files/gt.zip?token=${encodeURIComponent(token)}&download=1`),
  );

  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('x-middleware-next'), '1');
  assert.equal(allowed.headers.get('cache-control'), 'private, no-store');
  assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff');
  await allowed.arrayBuffer();

  const crossFile = proxy(
    request(`/files/gt-2.zip?token=${encodeURIComponent(token)}&download=1`),
  );
  assert.equal(crossFile.status, 403);

  const tampered = `${token.slice(0, -1)}${token.endsWith('x') ? 'y' : 'x'}`;
  const rejected = proxy(
    request(`/files/gt.zip?token=${encodeURIComponent(tampered)}&download=1`),
  );
  assert.equal(rejected.status, 403);
});

test('Vercel 入口不把未知路径或编码穿越交给静态目录', async (t) => {
  withSecret(t);
  for (const path of [
    '/files/not-found.zip',
    '/files/..%2Fpackage.json',
    '/files/%2e%2e%2fserver.js',
    '/files/gt.zip%5C..%5Cnb.zip',
  ]) {
    const response = proxy(request(path));
    assert.ok([400, 404].includes(response.status), path);
    assert.equal(response.headers.get('x-middleware-next'), null);
  }
});

test('Vercel 入口允许无需密码的彩蛋音效', async (t) => {
  withSecret(t);
  const response = proxy(request('/files/duck.mp3'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-middleware-next'), '1');
  await response.arrayBuffer();
});

test('生产环境未配置独立密钥时使用兼容派生密钥，仍拒绝无令牌或跨文件访问', async (t) => {
  const previousSecret = process.env.CLOUDISK_TOKEN_SECRET;
  const previousNodeEnv = process.env.NODE_ENV;
  delete process.env.CLOUDISK_TOKEN_SECRET;
  process.env.NODE_ENV = 'production';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.CLOUDISK_TOKEN_SECRET;
    else process.env.CLOUDISK_TOKEN_SECRET = previousSecret;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });

  t.mock.method(console, 'warn', () => {});
  const denied = proxy(request('/files/gt.zip?token=payload.signature'));
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('x-middleware-next'), null);
  await denied.text();

  const token = createDownloadToken('gt.zip', { ttlSeconds: 300 });
  const allowed = proxy(
    request(`/files/gt.zip?token=${encodeURIComponent(token)}&download=1`),
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('x-middleware-next'), '1');
  await allowed.arrayBuffer();

  const crossFile = proxy(
    request(`/files/gt-2.zip?token=${encodeURIComponent(token)}&download=1`),
  );
  assert.equal(crossFile.status, 403);
  await crossFile.text();
});
