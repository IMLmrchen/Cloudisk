'use strict';

const path = require('node:path');

// 只有本地 Node 服务读取真实文件；Vercel 函数只使用纯元数据，不会把 files/ 打进函数包。
const FILES_DIR = path.join(__dirname, '..', 'files');

module.exports = { FILES_DIR };
