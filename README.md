# Cloudisk

一个好看、好用的私人云端文件架：文件列表、搜索筛选、图片预览、下载密码校验，以及原来那朵会 Q 弹的小云朵，都在这里。

项目原来只有一张静态列表和一个把密码放在 GET 参数里的重定向接口；受保护的压缩包实际上还能通过 `/files/...` 直接访问。本次修复把下载链路补齐为可运行的完整应用，同时保留原文件、原密码映射和原彩蛋。

## 功能

- **真实超链接下载**：文件名、“输密码下载 / 直接下载”和预览里的“保存原图”都是真正的 `<a href="/api/download?...">` 链接，点击即走下载流程。
- **页面内密码校验**：点击受保护文件会弹出可访问的密码框，而不是浏览器原生 `prompt`；支持显示 / 隐藏密码、回车提交、取消、Esc 和点击遮罩关闭。
- **明确的状态反馈**：空密码提示“请先输入密码”；错误密码显示服务端校验结果；校验期间有加载状态；成功后提示并自动开始下载。取消或 Esc 不会产生下载。
- **密码不进入地址栏**：页面通过 POST JSON 校验密码；校验成功后只把与单个文件绑定、5 分钟有效的 HMAC 令牌放进下载链接。密码不会出现在 URL、历史记录或 Referer 中。
- **受保护文件不可绕过**：本地 `server.js` 会检查 `/files/*` 的令牌；部署到 Vercel 时，根目录的 `proxy.js` 与 `vercel.json` 会在静态文件命中之前执行同样的检查。
- **保留原密码映射**：`lib/catalog.js` 沿用 `api/download.js` 里原有的文件密码（包括 `zzh.zip` 自己的密码），并移除了指向不存在文件的 `nb-2.zip` 条目。
- **文件浏览体验**：按文件名搜索、按类型筛选、多种排序、空结果状态、加载骨架屏、失败重试、文件大小与“需要密码”标识。
- **图片预览**：公开的图片可以在页面内预览原图；“保存原图”使用独立下载链接。内容仅用于预览时不会偷偷下载。
- **流式下载**：支持 `HEAD`、`Range`（断点续传所需）、`Content-Length`、ETag、`Last-Modified`，下载大文件时不会把整个文件读进内存；中文文件名使用 `filename*=UTF-8''...`。
- **原版小彩蛋**：点击云朵仍有原来的弹簧变形动画，并播放本地 `files/duck.mp3`，不依赖外部图片或字体服务。
- **响应式与可访问性**：桌面双栏 Hero、移动端单栏布局、语义化按钮与链接、清晰的键盘焦点、跳转链接；尊重 `prefers-reduced-motion`。

## 快速开始

环境：Node.js 20 及以上（仅本地服务零外部依赖；Vercel 入口依赖已写入 `package.json`，浏览器测试建议 Node.js 22+）。不需要数据库。

```powershell
npm install
npm start
```

打开 <http://127.0.0.1:3000>。默认只监听本机 `127.0.0.1:3000`；按 `Ctrl+C` 停止。

开发时可使用：

```powershell
npm run dev
```

### 环境变量

可复制 `.env.example` 作为参考（服务不会自动读取 `.env`，请在你的启动环境或部署平台里设置变量）。

| 变量 | 说明 |
| --- | --- |
| `PORT` | 监听端口，默认 `3000`。 |
| `HOST` | 监听地址，默认 `127.0.0.1`；要让局域网访问可设为 `0.0.0.0`（请自行确保网络可信）。 |
| `CLOUDISK_TOKEN_SECRET` | 下载令牌的 HMAC 密钥。**指定 `NODE_ENV=production` 时必填且至少 32 个字符**；缺失时服务启动失败 / 请求被拒绝，不会退回到临时密钥。开发环境不填会自动生成仅本进程有效的随机密钥，重启后旧下载链接失效。 |
| `NODE_ENV` | 设为 `production` 时启用上面的严格密钥检查。 |

生成一个生产密钥：

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 使用方式

1. 在文件库点击带锁文件的名字，或点击右侧的 **输密码下载**。
2. 在页面内密码框中输入该文件的密码，点 **验证并下载** 或按 `Enter`。
3. 校验成功后密码框关闭，页面显示下载提示，并真的下载压缩包；文件大小和内容与仓库里的源文件一致。
4. 公开文件（图片和彩蛋音效）直接点击即可下载，不会弹密码框。图片还可以先点眼睛按钮预览。
5. 取消、Esc 或点击遮罩只会关闭密码框，不会触发下载。

密码沿用原作者在 `lib/catalog.js` 中设置的映射：`gt.zip`、`gt-2.zip`、`gt3.zip`、`nb.zip`、`nom.zip` 使用同一个通用密码，`zzhf.zip` 使用自己的密码，`chybee.jpg` 与 `duck.mp3` 无需密码。为不把密钥集中抄到文档里，这里不重复列出具体值；开发时请直接查看该文件。需要对外长期使用时，建议把明文密码迁移到密钥管理 / 哈希存储，并启用 HTTPS。

## 测试

### 单元与 HTTP 集成测试

```powershell
npm test
```

使用 Node 内置测试运行器，不需要额外测试框架。覆盖：

- 目录、真实文件大小、原密码映射、不存在条目的清理；
- 缺失参数、非法文件名、路径穿越、白名单、公开文件；
- 空 / 错密码、每文件独立密码、令牌绑定、到期、篡改与跨文件使用；
- `HEAD`、`Range`、`416`、中文文件名、公开文件预览 / 下载；
- 直接访问 `/files/*` 被拒绝，只有校验后的下载链接能拿到完整原文件；
- Vercel 入口在静态文件前执行同样的令牌检查，缺少生产密钥时 fail closed；
- 静态资源白名单、安全响应头和错误请求方法。

### 真实浏览器点击验证

```powershell
npm run test:browser
```

这个脚本**不是只调接口**：它通过 Chrome DevTools Protocol 向真实 Edge 发送鼠标按下 / 松开、键盘输入、Enter、Esc。测试流程包括：

- 打开首页，确认 7 个文件都渲染成真实下载超链接；
- 用鼠标点击受保护的 `鬼图.zip`，确认先弹出页面内密码框而不是原生 prompt，且此时没有任何下载；
- 空密码提交、故意输入错误密码，检查错误提示且不产生文件；
- 输入正确密码并按 Enter，确认密码框关闭，实际下载文件名、大小、SHA-256 与源文件完全一致；
- 点取消和按 Esc，确认不会下载；换 `zzh.zip` 验证它拒绝通用密码并接受自己的密码；
- 点击公开图片的超链接，确认不弹密码框并直接下载到内容一致的原图；
- 打开图片预览，点击“保存原图”下载，并确认搜索、筛选、空状态、重置和移动端布局；
- 验证原版云朵点击动画仍被触发，且浏览器控制台没有未预期的异常。

第一次运行会在 `.test-artifacts/edge-profile` 启动隔离的 headless Edge（不接触日常浏览器配置）；如果 `http://127.0.0.1:9333` 已经有可用的调试浏览器，会复用它。非 Windows 环境可通过 `EDGE_PATH` 指向 Edge/Chromium 可执行文件，或先自行启动带 `--remote-debugging-port` 的浏览器并设置 `CDP_PORT`。设置 `TEST_BASE_URL` 可以让脚本测试一个已运行的 Cloudisk 服务；不设置时会用随机端口自动启动临时测试服务。

验证产物位于 `.test-artifacts/`（已加入 `.gitignore`）：

- `.test-artifacts/browser-click-report.json`：逐步结果、真实下载的文件大小和哈希、预期内的两次错误密码 403 网络日志；
- `.test-artifacts/screenshots/`：桌面、密码框错误态、成功下载提示、图片预览和 390px 移动端截图；
- `.test-artifacts/downloads/`：点击下载得到的文件；每个场景结束或重跑前会清空。

## 目录结构

```text
Cloudisk/
├── index.html                 # 页面结构、SVG 图标与语义弹窗
├── assets/
│   ├── app.js                 # 目录渲染、搜索筛选、密码/预览弹窗、原版云朵动画
│   ├── styles.css             # 完整响应式 UI
│   └── jelly-cloud.svg        # 本地云朵插画（不再依赖外部图片）
├── files/                     # 原有全部文件，原样保留
├── lib/
│   ├── catalog.js             # 唯一文件目录与密码映射（仅服务端）
│   ├── auth.js                # HMAC 下载令牌的签发 / 校验
│   └── download-service.js    # 与框架无关的下载判定
├── server.js                  # 零外部依赖的本地 Node HTTP 服务（API + 静态资源 + 受保护流式下载）
├── api/                       # Vercel 风格函数入口（保留旧 GET 协议，增加 POST JSON）
├── proxy.js + vercel.json     # Vercel Routing Middleware：在静态目录前做令牌校验
├── tests/
│   ├── download.test.js
│   ├── server.test.js
│   ├── proxy.test.js
│   └── browser-click.mjs
├── package.json / package-lock.json
├── .env.example
└── README.md
```

## 下载协议

| 方法与地址 | 用途 |
| --- | --- |
| `GET /api/files` | 返回文件元数据、总大小、受保护数量；**永不返回密码**。 |
| `POST /api/download`，JSON `{ "file": "gt.zip", "password": "..." }` | 页面使用的校验方式。成功 `200 { ok: true, downloadUrl, expiresIn }`；缺失参数 `400`；空 / 错密码 `403 { ok: false, code, message }`。响应 `Cache-Control: no-store`。 |
| `GET /api/download?file=...&password=...` | 保留旧版调用方式：成功 `302 Location: /files/<name>?token=...&download=1`；失败仍是纯文本和原状态码（缺少 file `400`、未提供 / 错误密码 `403`）。 |
| `GET/HEAD /files/<name>?download=1` | 公开文件直接可读；受保护文件必须带同文件的 `token`，否则 `403`。支持单段 `Range` 并返回 `206` / `416`。 |

受保护文件的下载令牌默认有效 **5 分钟**，只对签发的那个文件名有效；令牌不包含密码，也不能用于其它文件。校验失败或过期后需要重新回到文件库输入密码。

## 部署

### 推荐的 Node 托管

在任意支持 Node.js 20+ 的平台运行：

```powershell
npm ci --omit=dev
$env:NODE_ENV = "production"
$env:CLOUDISK_TOKEN_SECRET = "<至少 32 个字符的随机密钥>"
npm start
```

将 `HOST` 设为平台要求的地址（常见为 `0.0.0.0`），在反向代理 / 平台侧启用 HTTPS。`server.js` 已经负责对静态资源和受保护文件分流，不要额外把 `files/` 作为公开静态目录暴露。

### Vercel

仓库保留了原有的 `api/` 无服务器函数，并增加：

- `vercel.json`：`proxy.entrypoint = "proxy.js"`，仅拦截 `/files/:path*`；
- `proxy.js`：在静态文件之前验证 HMAC 令牌；无令牌、过期、篡改、跨文件均拒绝；未知文件和编码路径穿越也不会被交给静态目录；
- `CLOUDISK_TOKEN_SECRET`：必须在 Vercel 项目环境变量中配置，否则生产模式下下载校验返回 `500`、中间件拒绝放行（fail closed）。

`api/download.js` 与 `api/files.js` 是 Vercel 兼容入口；本地和 Vercel 共用 `lib/` 中的校验逻辑。`vercel.json` 的中间件只在 Vercel 平台生效，本地由 `server.js` 提供相同保护。

> GitHub Pages 只能托管静态文件，不能运行 `/api` 或中间的密码校验；原来的 `CNAME` 文件未作改动，但不要把本版本当作纯静态站部署到 GitHub Pages。

## 安全说明

- **修复了原来的绕过**：原实现校验后重定向到 `/files/gt.zip`，但任何知道地址的人都可以无密码直接打开该静态路径；现在本地与 Vercel 都在文件读取前验证短期令牌。
- 密码只在 POST 请求体中发送，前端不保存、不写 localStorage，也不拼接到下载地址；密码框关闭时会清空输入并恢复焦点。
- 真正的文件密码映射只存在于服务端 `lib/catalog.js`；`/api/files`、页面、错误响应、令牌、日志和测试报告都不包含密码。
- 文件读取只接受目录白名单中的名字，避免任意路径读取；静态资源也只暴露页面所需的显式白名单。
- 响应头包含 CSP、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 与受限的 `Permissions-Policy`。
- 原项目的密码采用明文映射是既有设计；此实现没有修改密码值，但如果要作为真实私人网盘长期对外运行，建议进一步迁移到环境变量 / 哈希并做好 HTTPS、访问频率限制和运维备份。

## 许可

沿用原仓库的 [GPL-3.0](LICENSE)。
