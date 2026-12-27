'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILES_DIR = path.join(__dirname, '..', 'files');

/**
 * 文件目录的唯一数据源。
 *
 * password 只在服务端使用，getCatalog() 永远会把它们剔除。
 * 密码保持仓库原作者设置的值，不在此处做任何改写。
 */
const FILE_ENTRIES = Object.freeze([
  Object.freeze({
    file: 'gt.zip',
    name: '鬼图.zip',
    kind: 'archive',
    category: '图片归档',
    description: '一册「鬼图」合集，16 张 PNG 图片。',
    itemCount: 16,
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
    password: 'zzhnb',
    mimeType: 'application/zip',
  }),
]);

// 用于彩蛋音效，不出现在文件库列表中；直接访问 /files/duck.mp3 不需要密码。
const HIDDEN_ENTRIES = Object.freeze([
  Object.freeze({
    file: 'duck.mp3',
    name: 'duck.mp3',
    kind: 'audio',
    category: '彩蛋音效',
    description: '云朵被戳时播放的小鸭音效。',
    itemCount: 1,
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
  return FILE_ENTRIES.map((entry) => {
    let size = 0;
    try {
      size = fs.statSync(path.join(FILES_DIR, entry.file)).size;
    } catch {
      // 缺失文件仍会出现在目录里，便于健康检查与排查，前端下载时会得到明确错误。
    }

    return {
      file: entry.file,
      name: entry.name,
      kind: entry.kind,
      category: entry.category,
      description: entry.description,
      itemCount: entry.itemCount,
      size,
      protected: isProtected(entry),
      previewable: entry.kind === 'image' && !isProtected(entry),
    };
  });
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
  FILES_DIR,
  HIDDEN_ENTRIES,
  getCatalog,
  getEntry,
  getStats,
  isProtected,
};
