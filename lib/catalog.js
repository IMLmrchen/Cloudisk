'use strict';

/**
 * 文件目录的唯一数据源。
 *
 * password 只在服务端使用，getCatalog() 永远会把它们剔除。
 * 密码保持仓库原作者设置的值，不在此处做任何改写。
 *
 * 文件大小直接列在元数据里，不在本模块读取磁盘：Vercel 的 Node 文件追踪会
 * 把文件系统读取指向的整个 files/ 目录打进每个函数（约 267MB，超过 250MB
 * 上限）。本地 server.js 只在真正下载文件时才读取 files/。
 */
const FILE_ENTRIES = Object.freeze([
  Object.freeze({
    file: 'gt.zip',
    name: '鬼图.zip',
    kind: 'archive',
    category: '图片归档',
    description: '一册「鬼图」合集，16 张 PNG 图片。',
    itemCount: 16,
    size: 1740158,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: 'gt-2.zip',
    name: '鬼图-2.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「鬼图」续册，18 张 PNG 图片。',
    itemCount: 18,
    size: 2139076,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: 'chybee.jpg',
    name: '长号宇蜂神.jpg',
    kind: 'image',
    category: '单张图片',
    description: '一张有故事的照片，可预览，也可保存原图。',
    itemCount: 1,
    size: 189114,
    password: null,
    mimeType: 'image/jpeg',
  }),
  Object.freeze({
    file: 'gt3.zip',
    name: '鬼图-3.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「鬼图」第三册，收录 40 张 JPG 图片。',
    itemCount: 40,
    size: 75507467,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: 'nb.zip',
    name: '神图.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「神图」收藏，共 34 张 JPG 图片。',
    itemCount: 34,
    size: 101380442,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: 'nom.zip',
    name: '正常.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「正常」图片合集，共 37 张 JPG 图片。',
    itemCount: 37,
    size: 72905772,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: 'zzhf.zip',
    name: 'zzh.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「zzh」的图片合集，共 9 张 JPG 与 PNG 图片。',
    itemCount: 9,
    size: 13421973,
    password: 'zzhnb',
    mimeType: 'application/zip',
  }),
  Object.freeze({
    file: '676767.zip',
    name: '676767.zip',
    kind: 'archive',
    category: '图片归档',
    description: '「676767」的图片合集，共 22 张 JPG 图片。',
    itemCount: 22,
    size: 44430916,
    password: 'chy15cmdick',
    mimeType: 'application/zip',
  }),
]);

// 原仓库保留的隐藏音效文件，不出现在文件库列表中，页面也不再显示音效按钮。
const HIDDEN_ENTRIES = Object.freeze([
  Object.freeze({
    file: 'duck.mp3',
    name: 'duck.mp3',
    kind: 'audio',
    category: '彩蛋音效',
    description: '原仓库保留的隐藏音效文件，页面不再显示彩蛋按钮。',
    itemCount: 1,
    size: 18213,
    password: null,
    mimeType: 'audio/mpeg',
    hidden: true,
  }),
]);

const ALL_ENTRIES = Object.freeze([...FILE_ENTRIES, ...HIDDEN_ENTRIES]);
const ENTRY_BY_FILE = new Map(ALL_ENTRIES.map((entry) => [entry.file, entry]));

function getEntry(file) {
  if (typeof file !== 'string' || file.length === 0) return null;
  return ENTRY_BY_FILE.get(file) || null;
}

function isProtected(entry) {
  return typeof entry.password === 'string' && entry.password.length > 0;
}

function getCatalog() {
  return FILE_ENTRIES.map((entry) => ({
      file: entry.file,
      name: entry.name,
      kind: entry.kind,
      category: entry.category,
      description: entry.description,
      itemCount: entry.itemCount,
      size: entry.size,
      protected: isProtected(entry),
      previewable: entry.kind === 'image' && !isProtected(entry),
  }));
}

function getStats(catalog = getCatalog()) {
  return {
    fileCount: catalog.length,
    protectedCount: catalog.filter((item) => item.protected).length,
    totalBytes: catalog.reduce((sum, item) => sum + item.size, 0),
  };
}

module.exports = {
  ALL_ENTRIES,
  FILE_ENTRIES,
  HIDDEN_ENTRIES,
  getCatalog,
  getEntry,
  getStats,
  isProtected,
};
