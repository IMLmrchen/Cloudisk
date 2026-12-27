# Cloudisk

一个简简单单的私人文件列表：白底、文字，点击文件名即可下载。界面保持原项目的极简风格，页面上没有任何按钮。

后端修复了原下载链路中受保护文件可以被 `/files/...` 直接访问的问题，保留原文件、原密码映射和旧版 GET 下载协议。

## 页面

- 白色背景，没有卡片、插画、图标、搜索框、筛选器或营销区块。
- 只有“文件列表：”、八个文件名超链接、两行灰色说明文字和下载结果提示，没有任何按钮。
- 带密码的文件名后标有“（需要密码）”，点击后由浏览器原生输入框提示输入密码。
- 无需密码的文件点击后直接下载，不弹密码框。
- 页面只有 `index.html`、`assets/styles.css`、`assets/app.js` 三个界面文件，不依赖任何外部字体或图片。

## 使用

环境：Node.js 20 及以上。Vercel 入口使用了 `@vercel/functions`，依赖已写入 `package.json`；本地 HTTP 服务本身只需要 Node 内置模块。

```powershell
npm install
npm start
```

打开 <http://127.0.0.1:3000>。默认只监听本机 `127.0.0.1:3000`，按 `Ctrl+C` 停止。

1. 点击带“(需要密码)”的文件名，例如 **鬼图.zip**。
2. 在浏览器输入框里填写该文件的下载密码，点“确定”或按 `Enter`。
3. 输入为空时页面显示“请输入密码！”；密码错误时显示“密码错误，无法下载！”；这两种情况都不会下载。
4. 密码正确时显示“密码正确，开始下载「文件名」…”，并实际下载压缩包；文件大小和内容与 `files/` 里的源文件一致。
5. 点浏览器输入框的“取消”会显示“已取消下载。”，不会下载。
6. 点击无需密码的 **长号宇蜂神.jpg** 会直接下载，不弹输入框。

密码沿用原作者在 `lib/catalog.js` 中设置的映射：`gt.zip`、`gt-2.zip`、`gt3.zip`、`nb.zip`、`nom.zip`、`676767.zip` 共用一个密码，`zzhf.zip` 使用自己的密码，`chybee.jpg` 无需密码。这里不重复抄写密码；开发时直接查看该文件。原代码里的 `nb-2.zip` 没有对应文件，已从目录移除，不再显示为可下载文件。原仓库的 `files/duck.mp3` 仍保留为无需密码的隐藏音效文件，但页面已不再显示“点我”按钮，也不会加载音频元素。

本地 Node 服务下载时会使用页面上的中文展示名（如 `鬼图.zip`）。Vercel 的静态文件服务会沿用仓库中的 ASCII 文件名（如 `gt.zip`）；页面展示和下载内容不变，测试对两种实际下载名都会核对大小与 SHA-256。

## 环境变量

可参考 `.env.example`（服务不会自动读取 `.env`，请在启动环境或部署平台里设置）。

| 变量 | 说明 |
| --- | --- |
| `PORT` | 监听端口，默认 `3000`。 |
| `HOST` | 监听地址，默认 `127.0.0.1`；局域网访问可设 `0.0.0.0`。 |
| `CLOUDISK_TOKEN_SECRET` | 下载令牌的 HMAC 密钥；生产环境建议配置且至少 32 个字符。未配置时生产环境使用由服务端目录映射派生的兼容密钥（API 与 Vercel 中间件一致，开箱可用，但该密钥来自公开仓库，安全性较弱）；开发环境不填会生成本进程随机密钥，重启后旧下载链接失效。 |
| `NODE_ENV` | 设为 `production` 时启用生产密钥策略（配置了 `CLOUDISK_TOKEN_SECRET` 时优先使用它）。 |

生成生产密钥：

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 下载链路与安全

原实现会把请求重定向到 `/files/<文件名>`，而 `/files` 是公开静态目录，任何人知道地址就能绕过密码。现在的流程是：

1. 点击文件链接。
2. 受保护文件通过 `window.prompt` 输入密码；页面用 `POST /api/download` 在请求体里发送 `{ file, password }`，不在 URL、历史记录或 Referer 里暴露密码。
3. 服务端按 `lib/catalog.js` 中的白名单和文件密码校验；成功只返回一个 **5 分钟有效、绑定该文件名** 的 HMAC 下载令牌。
4. 页面通过隐藏的 `<a href="/files/<name>?token=...&download=1">` 触发真实下载；`/files/*` 在读取文件前必须通过令牌校验。
5. 带令牌的下载链接无法用于其他文件，过期或篡改后需要重新输入密码；下载链接里不包含密码。

本地 `server.js` 和 Vercel 的 `proxy.js` 都会执行上述 `/files/*` 检查。响应包含 CSP、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。`/api/files`、页面、错误提示和令牌都不包含密码。静态资源只提供首页、`assets/styles.css` 和 `assets/app.js` 三个显式白名单文件。

安全限制：原项目的密码仍是 `lib/catalog.js` 里的明文映射；本版本没有改密码值。未配置 `CLOUDISK_TOKEN_SECRET` 时的兼容密钥也由该目录映射派生，因此只用于保证普通用户直接访问 `/files/*` 时不能绕过下载流程，不能抵御能读取公开源码的攻击者。如果作为真实私人网盘长期公开使用，请配置独立的 `CLOUDISK_TOKEN_SECRET`，进一步迁移到环境变量 / 哈希密码并启用 HTTPS、访问频率控制和备份。

## 测试

### 单元与 HTTP 集成测试

```powershell
npm test
```

使用 Node 内置测试运行器，不需要额外测试框架。当前覆盖：

- 目录、真实文件大小、原密码映射、移除不存在的旧条目；
- 缺失参数、非法文件名、路径穿越、白名单、公开文件；
- 空 / 错密码、逐文件密码、令牌绑定、过期、篡改和跨文件使用；
- `HEAD`、`Range`、`416`、中文文件名、公开文件直接预览 / 下载；
- 直接访问 `/files/*` 被拒绝，只有校验后的下载链接能读完整原文件；
- Vercel 入口在静态文件前执行令牌检查，生产环境未配置独立密钥时使用目录派生的兼容密钥且仍拒绝无令牌 / 跨文件访问；
- 静态资源白名单、首页保持极简（无图片 / SVG / 卡片 / 按钮）、安全响应头和错误方法。

### 真实浏览器点击验证

```powershell
npm run test:browser
```

脚本通过 Chrome DevTools Protocol 向真实 Edge 发送鼠标按下 / 松开和键盘输入，并处理浏览器原生 `prompt`，不是只调接口：

- 确认首页白底、八个真实 `<a href="/api/download?...">` 超链接、七个“需要密码”提示、无图片 / SVG / 卡片、没有任何按钮或音效元素；
- 用鼠标点击受保护的 **鬼图.zip**，确认真的弹出密码输入框，并且空密码只显示提示、不下载；
- 输入错误密码，确认页面显示服务端错误提示且没有任何下载；
- 输入正确密码并按确认，确认提示成功，实际下载的 `鬼图.zip` 大小和 SHA-256 与源文件完全一致；
- 点击新增的 `676767.zip` 并输入正确密码，确认实际下载的 44,430,916 字节文件与源文件 SHA-256 一致；
- 在输入框点取消，确认“已取消下载。”且没有下载；换 `zzh.zip` 验证它拒绝通用密码并接受自己的密码；
- 点击公开的 **长号宇蜂神.jpg**，确认不弹输入框、直接下载且内容一致；
- 在 390px 移动端以及 320 / 360 / 480 / 768 / 1024 / 1440px 视口检查无横向溢出；
- 确认只出现点击超链接触发的原生密码框，没有 alert / confirm、没有页面异常；故意输入错误密码产生的 403 网络日志会单独记录为预期行为。

第一次运行会在 `.test-artifacts/edge-profile` 启动隔离的 headless Edge（不接触日常浏览器），结束后关闭。若 `http://127.0.0.1:9333` 已有可用的调试浏览器则复用；非 Windows 环境可用 `EDGE_PATH` 指定 Edge / Chromium，或自己启动带 `--remote-debugging-port` 的浏览器并设置 `CDP_PORT`。设置 `TEST_BASE_URL` 可测试已运行的 Cloudisk 服务；不设置时会用随机端口启动临时测试服务。

验证产物位于 `.test-artifacts/`（已加入 `.gitignore`）：

- `.test-artifacts/browser-click-report.json`：逐步结果、七次原生密码框记录、实际下载的文件大小和哈希、预期内的错误密码 403 网络日志；
- `.test-artifacts/screenshots/`：桌面白底页面、密码错误文字提示、下载成功提示、390px 移动端截图；
- `.test-artifacts/downloads/`：真实点击下载得到的文件，每个场景结束或重跑前会清空。

## 目录结构

```text
Cloudisk/
├── index.html                 # 纯文字白底页面：标题、文件列表容器、说明和状态
├── assets/
│   ├── app.js                 # 拉取目录、渲染文字链接、prompt 密码校验、真实下载
│   └── styles.css             # 白底、黑字、蓝色链接、灰色说明的极简样式
├── files/                     # 原有全部文件，原样保留
├── lib/
│   ├── catalog.js             # 唯一文件目录、固定大小元数据与密码映射（纯数据，仅服务端）
│   ├── storage.js             # 本地文件路径；只被 server.js 和本地测试使用
│   ├── auth.js                # HMAC 下载令牌签发 / 校验
│   └── download-service.js    # 与框架无关的下载判定
├── server.js                  # 本地 Node HTTP 服务：静态白名单、API、受保护流式下载
├── api/                       # Vercel 风格函数入口（保留旧 GET 协议，增加 POST JSON）
├── proxy.js + vercel.json     # Vercel Routing Middleware：在静态目录前做令牌校验
├── tests/
│   ├── download.test.js
│   ├── server.test.js
│   ├── proxy.test.js
│   └── browser-click.mjs      # 真实鼠标点击 + 原生密码输入框 + 下载哈希验证
├── package.json / package-lock.json
├── .env.example
└── README.md
```

## 接口

| 方法与地址 | 用途 |
| --- | --- |
| `GET /api/files` | 返回文件元数据、总大小、受保护数量；**永不返回密码**。 |
| `POST /api/download`，JSON `{ "file": "gt.zip", "password": "..." }` | 页面使用的校验方式。成功 `200 { ok: true, downloadUrl, expiresIn }`；缺少参数 `400`；空 / 错密码 `403 { ok: false, code, message }`；`Cache-Control: no-store`。 |
| `GET /api/download?file=...&password=...` | 保留旧版调用方式：成功 `302 Location: /files/<name>?token=...&download=1`；失败仍返回原纯文本和状态码。 |
| `GET/HEAD /files/<name>?download=1` | 公开文件直接可读；受保护文件必须带同文件 `token`，否则 `403`。支持单段 `Range`（`206` / `416`）。 |

受保护文件的下载令牌默认有效 5 分钟，只对签发的文件名有效；令牌不包含密码，也不能用于其它文件。校验失败或过期时需要重新点击超链接输入密码。

## 部署

### Node 托管

```powershell
npm ci --omit=dev
$env:NODE_ENV = "production"
$env:CLOUDISK_TOKEN_SECRET = "<至少 32 个字符的随机密钥>"
npm start
```

按平台要求设置 `HOST`（常见为 `0.0.0.0`），在反向代理 / 平台侧启用 HTTPS。`server.js` 已负责静态资源白名单和受保护文件分流，不要额外把 `files/` 作为公开静态目录暴露。

### Vercel

仓库保留原有的 `api/` 无服务器函数，并增加：

- `vercel.json`：`proxy.entrypoint = "proxy.js"`，只拦截 `/files/:path*`；
- `proxy.js`：静态文件命中前验证 HMAC 令牌；无令牌、过期、篡改、跨文件均拒绝；未知文件和编码路径穿越也不会交给静态目录；
- 可以不配置额外环境变量直接使用：生产环境缺少 `CLOUDISK_TOKEN_SECRET` 时，下载接口与中间件会使用同一份由服务端目录映射派生的兼容密钥，点击下载可正常工作。建议在 Vercel 项目环境变量里配置独立的 `CLOUDISK_TOKEN_SECRET`（至少 32 个字符）以提升令牌安全性。

`api/download.js` 与 `api/files.js` 是 Vercel 兼容入口；本地和 Vercel 共用 `lib/` 的校验逻辑。`vercel.json` 中间件只在 Vercel 平台生效，本地由 `server.js` 提供同样的保护。GitHub Pages 只能托管静态文件，不能运行 `/api` 或做密码校验；不要把本版本当作纯静态站部署到 GitHub Pages。

`lib/catalog.js` 不导入 `fs` 或 `path`，文件大小直接保存在元数据中（本地测试会逐项与 `files/` 的真实大小核对）。这样 Vercel 的函数依赖追踪不会把约 267MB 的 `files/` 打进 `api/*` 和 `proxy.js` 的函数包；实际文件读取只发生在本地 `server.js` 流式下载时，或用静态文件服务承载 `/files/*` 并由 `proxy.js` 做令牌门禁。

## 许可

沿用原仓库的 [GPL-3.0](LICENSE)。
