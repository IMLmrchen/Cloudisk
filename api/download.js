// 文件 → 密码 映射表
// 密码为 null 表示该文件无需密码即可下载
const FILE_PASSWORDS = {
  'gt.zip':        'chy15cmdick',
  'gt-2.zip':      'chy15cmdick',
  'gt3.zip':       'chy15cmdick',
  'nb.zip':        'chy15cmdick',
  'nom.zip':       'chy15cmdick',
  'chybee.jpg':    null,
  'duck.mp3':      null,
  'zzhf.zip':      'zzhnb',
  'nb-2.zip':      'chy15cmdick',

};

module.exports = (req, res) => {
  const { file, password } = req.query;

  if (!file) {
    res.status(400).send('缺少 file 参数');
    return;
  }

  // 防止路径穿越
  if (file.includes('..') || file.includes('/') || file.includes('\\')) {
    res.status(400).send('非法文件名');
    return;
  }

  // 文件必须在白名单中
  if (!Object.prototype.hasOwnProperty.call(FILE_PASSWORDS, file)) {
    res.status(403).send('文件不存在或不可下载');
    return;
  }

  const requiredPassword = FILE_PASSWORDS[file];

  // 无密码文件：直接重定向
  if (requiredPassword === null) {
    res.statusCode = 302;
    res.setHeader('Location', `/files/${file}`);
    res.end();
    return;
  }

  // 需要密码的文件
  if (!password) {
    res.status(403).send('未提供密码');
    return;
  }

  if (password !== requiredPassword) {
    res.status(403).send('密码错误，无法下载！');
    return;
  }

  res.statusCode = 302;
  res.setHeader('Location', `/files/${file}`);
  res.end();
};
