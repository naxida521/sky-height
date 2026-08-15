/**
 * 光遇身高测量工具 - 统计后台 API 服务
 *
 * 端口: 3000
 *
 * API 路由:
 *   [公开]
 *     POST /api/track          - 记录页面访问
 *     POST /api/track/scan     - 记录扫码使用
 *     POST /api/admin/login    - 管理员登录，返回 JWT
 *
 *   [需 JWT 认证]
 *     GET  /api/admin/stats    - 总览统计
 *     GET  /api/admin/visits   - 访问记录列表（分页）
 *     GET  /api/admin/scans    - 扫码记录列表（分页）
 *     GET  /api/admin/geo      - 地理分布统计
 *     GET  /api/admin/trend    - 访问趋势（按天）
 *     GET  /api/admin/export   - 导出数据（CSV / JSON）
 *
 * 安全:
 *   - 所有 SQL 均使用参数化查询
 *   - 全局限流：每 IP 每 15 分钟 100 次请求
 *   - 管理端接口需 JWT 验证
 *   - CORS 允许所有来源
 */

const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const path = require('path');

// 前端静态文件根目录（server 的上级目录）
const STATIC_ROOT = path.join(__dirname, '..');

const { db, run, get, all, initDB } = require('./db');
const { generateToken, authMiddleware } = require('./auth');
const { getGeoInfo } = require('./geo');

const app = express();
const PORT = process.env.PORT || 3001;

// ============ 中间件 ============

// CORS 允许所有来源（生产环境可通过 nginx 进一步限制）
app.use(cors({ origin: true, credentials: true }));

// 解析 JSON 请求体
app.use(express.json({ limit: '1mb' }));

// 解析 URL-encoded 请求体
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 信任代理（nginx 反向代理场景下正确获取真实 IP）
app.set('trust proxy', 1);

// 全局限流：每 IP 每 15 分钟 100 次请求
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,   // 15 分钟
  max: 100,                    // 每 IP 最多 100 次请求
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: '请求过于频繁，请稍后再试'
  }
});
app.use('/api/', limiter);

// ============ 工具函数 ============

/**
 * 获取客户端真实 IP
 * 优先从反向代理头部读取
 */
function getClientIP(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  const realIP = req.headers['x-real-ip'];
  if (realIP) return realIP.trim();
  return req.ip || (req.connection && req.connection.remoteAddress) || '';
}

/**
 * 解析分页参数，返回安全的 offset / limit
 */
function parsePagination(req) {
  let page = parseInt(req.query.page, 10);
  let limit = parseInt(req.query.limit, 10);

  if (!page || page < 1) page = 1;
  if (!limit || limit < 1) limit = 20;
  if (limit > 200) limit = 200;   // 防止请求过大分页

  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

/**
 * 将数组转换为 CSV 字符串
 */
function arrayToCSV(rows, columns) {
  const escape = (val) => {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };

  const header = columns.map((c) => escape(c.label)).join(',');
  const lines = rows.map((row) =>
    columns.map((c) => escape(row[c.key])).join(',')
  );
  return [header, ...lines].join('\n');
}

// ============ 公开 API ============

/**
 * POST /api/track
 * 记录页面访问
 * Body: { path?: string, referer?: string }
 * 自动获取 IP、User-Agent、Referer 并查询地理位置
 */
app.post('/api/track', async (req, res) => {
  try {
    const ip = getClientIP(req);
    const userAgent = req.headers['user-agent'] || '';
    const referer = req.body.referer || req.headers['referer'] || '';
    const visitPath = req.body.path || '/';

    // 异步查询地理位置（不阻塞响应过久，但等待结果以存储完整数据）
    const geo = await getGeoInfo(ip);

    await run(
      `INSERT INTO visits (ip, user_agent, referer, path, country, region, city, isp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ip,
        userAgent.substring(0, 500),
        (referer || '').substring(0, 500),
        (visitPath || '/').substring(0, 255),
        geo.country || '',
        geo.region || '',
        geo.city || '',
        geo.isp || ''
      ]
    );

    res.json({ success: true, message: '访问已记录' });
  } catch (err) {
    console.error('[track] 记录访问失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * POST /api/track/scan
 * 记录扫码使用
 * Body: { scale: string, height: string, cur: string, hi: string, lo: string }
 */
app.post('/api/track/scan', async (req, res) => {
  try {
    const ip = getClientIP(req);
    const { scale, height, cur, hi, lo } = req.body;

    // 基本参数校验：至少提供 scale 或 height
    if (scale === undefined && height === undefined) {
      return res.status(400).json({ error: '缺少必要参数 scale 或 height' });
    }

    await run(
      `INSERT INTO scans (ip, scale, height, cur, hi, lo)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        ip,
        String(scale ?? ''),
        String(height ?? ''),
        String(cur ?? ''),
        String(hi ?? ''),
        String(lo ?? '')
      ]
    );

    res.json({ success: true, message: '扫码记录已保存' });
  } catch (err) {
    console.error('[track/scan] 记录扫码失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * POST /api/admin/login
 * 管理员登录
 * Body: { username: string, password: string }
 * 返回: { success, token }
 */
app.post('/api/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: '请输入用户名和密码' });
    }

    // 参数化查询查找管理员
    const admin = await get(
      'SELECT id, username, password_hash FROM admins WHERE username = ?',
      [username]
    );

    if (!admin) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    // 使用 bcrypt 校验密码
    const isMatch = await bcrypt.compare(password, admin.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    // 生成 JWT token（有效期 24 小时）
    const token = generateToken({ id: admin.id, username: admin.username });

    res.json({
      success: true,
      message: '登录成功',
      token,
      user: { id: admin.id, username: admin.username }
    });
  } catch (err) {
    console.error('[admin/login] 登录失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// ============ 以下接口均需 JWT 认证 ============

/**
 * GET /api/admin/stats
 * 总览统计
 * 返回: { totalVisits, todayVisits, totalScans, uniqueIPs }
 */
app.get('/api/admin/stats', authMiddleware, async (req, res) => {
  try {
    const totalVisitsRow = await get('SELECT COUNT(*) AS count FROM visits');
    const todayVisitsRow = await get(
      `SELECT COUNT(*) AS count FROM visits WHERE date(created_at) = date('now', 'localtime')`
    );
    const totalScansRow = await get('SELECT COUNT(*) AS count FROM scans');
    const uniqueIPsRow = await get('SELECT COUNT(DISTINCT ip) AS count FROM visits');

    res.json({
      totalVisits: totalVisitsRow.count,
      todayVisits: todayVisitsRow.count,
      totalScans: totalScansRow.count,
      uniqueIPs: uniqueIPsRow.count
    });
  } catch (err) {
    console.error('[admin/stats] 统计查询失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * GET /api/admin/visits
 * 访问记录列表（分页）
 * Query: ?page=1&limit=20
 * 返回: { data, total, page, limit, totalPages }
 */
app.get('/api/admin/visits', authMiddleware, async (req, res) => {
  try {
    const { page, limit, offset } = parsePagination(req);

    const totalRow = await get('SELECT COUNT(*) AS count FROM visits');
    const rows = await all(
      `SELECT id, ip, user_agent, referer, path, country, region, city, isp, created_at
       FROM visits
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );

    const total = totalRow.count;
    res.json({
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    });
  } catch (err) {
    console.error('[admin/visits] 查询失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * GET /api/admin/scans
 * 扫码记录列表（分页）
 * Query: ?page=1&limit=20
 * 返回: { data, total, page, limit, totalPages }
 */
app.get('/api/admin/scans', authMiddleware, async (req, res) => {
  try {
    const { page, limit, offset } = parsePagination(req);

    const totalRow = await get('SELECT COUNT(*) AS count FROM scans');
    const rows = await all(
      `SELECT id, ip, scale, height, cur, hi, lo, created_at
       FROM scans
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );

    const total = totalRow.count;
    res.json({
      data: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    });
  } catch (err) {
    console.error('[admin/scans] 查询失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * GET /api/admin/geo
 * 地理分布统计
 * 返回: [{ country, count }]
 */
app.get('/api/admin/geo', authMiddleware, async (req, res) => {
  try {
    const rows = await all(
      `SELECT country, COUNT(*) AS count
       FROM visits
       WHERE country IS NOT NULL AND country != ''
       GROUP BY country
       ORDER BY count DESC
       LIMIT 50`
    );

    res.json({ data: rows });
  } catch (err) {
    console.error('[admin/geo] 查询失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * GET /api/admin/trend
 * 访问趋势（按天）
 * Query: ?days=7
 * 返回: { days, data: [{ date, count }] }
 */
app.get('/api/admin/trend', authMiddleware, async (req, res) => {
  try {
    let days = parseInt(req.query.days, 10);
    if (!days || days < 1) days = 7;
    if (days > 90) days = 90;

    const rows = await all(
      `SELECT date(created_at) AS date, COUNT(*) AS count
       FROM visits
       WHERE created_at >= datetime('now', 'localtime', ?)
       GROUP BY date(created_at)
       ORDER BY date ASC`,
      [`-${days} days`]
    );

    res.json({ days, data: rows });
  } catch (err) {
    console.error('[admin/trend] 查询失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

/**
 * GET /api/admin/export
 * 导出数据
 * Query: ?type=visits|scans&format=csv|json
 */
app.get('/api/admin/export', authMiddleware, async (req, res) => {
  try {
    const type = (req.query.type || 'visits').toLowerCase();
    const format = (req.query.format || 'json').toLowerCase();

    if (type !== 'visits' && type !== 'scans') {
      return res.status(400).json({ error: 'type 参数无效，可选 visits 或 scans' });
    }

    let rows;
    let columns;

    if (type === 'visits') {
      rows = await all(
        `SELECT id, ip, user_agent, referer, path, country, region, city, isp, created_at
         FROM visits
         ORDER BY created_at DESC
         LIMIT 10000`
      );
      columns = [
        { key: 'id', label: 'ID' },
        { key: 'ip', label: 'IP' },
        { key: 'user_agent', label: 'UserAgent' },
        { key: 'referer', label: 'Referer' },
        { key: 'path', label: 'Path' },
        { key: 'country', label: '国家' },
        { key: 'region', label: '地区' },
        { key: 'city', label: '城市' },
        { key: 'isp', label: 'ISP' },
        { key: 'created_at', label: '时间' }
      ];
    } else {
      rows = await all(
        `SELECT id, ip, scale, height, cur, hi, lo, created_at
         FROM scans
         ORDER BY created_at DESC
         LIMIT 10000`
      );
      columns = [
        { key: 'id', label: 'ID' },
        { key: 'ip', label: 'IP' },
        { key: 'scale', label: 'Scale' },
        { key: 'height', label: 'Height' },
        { key: 'cur', label: 'Cur' },
        { key: 'hi', label: 'Hi' },
        { key: 'lo', label: 'Lo' },
        { key: 'created_at', label: '时间' }
      ];
    }

    if (format === 'csv') {
      const csv = arrayToCSV(rows, columns);
      const bom = '\uFEFF'; // UTF-8 BOM，确保 Excel 正确识别中文
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${type}_${Date.now()}.csv"`
      );
      res.send(bom + csv);
    } else {
      // JSON 格式
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${type}_${Date.now()}.json"`
      );
      res.json({
        type,
        total: rows.length,
        exported_at: new Date().toISOString(),
        data: rows
      });
    }
  } catch (err) {
    console.error('[admin/export] 导出失败:', err.message);
    res.status(500).json({ error: '服务器内部错误' });
  }
});

// ============ 健康检查 & 根路由 ============

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ============ 静态文件服务 ============

// 管理后台首页（必须在 static 中间件之前，避免 301 重定向）
app.get('/admin', (req, res) => {
  res.sendFile(path.join(STATIC_ROOT, 'admin', 'index.html'));
});

// 管理后台静态文件（/admin/ → admin/ 目录，禁止自动重定向）
app.use('/admin', express.static(path.join(STATIC_ROOT, 'admin'), {
  fallthrough: true,
  redirect: false
}));

// 图标目录（长缓存）
app.use('/icons', express.static(path.join(STATIC_ROOT, 'icons'), {
  maxAge: '30d',
  immutable: true
}));

// 其他静态文件（JS/CSS/HTML 等）— 禁止缓存确保始终最新
app.use(express.static(STATIC_ROOT, {
  index: 'index.html',
  extensions: ['html'],
  etag: false,
  lastModified: false,
  setHeaders: (res, filepath) => {
    // 所有文件禁止缓存
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    // 移除 ETag
    res.removeHeader('ETag');
    res.removeHeader('Last-Modified');
  }
}));

// 用户端首页 — 动态注入时间戳，彻底绕过代理缓存
const fs = require('fs');
app.get('/', (req, res) => {
  let html = fs.readFileSync(path.join(STATIC_ROOT, 'index.html'), 'utf8');
  // 注入时间戳到所有 .js 和 .css 引用
  const ts = Date.now();
  html = html.replace(/\.js"/g, '.js?_t=' + ts + '"');
  html = html.replace(/\.css"/g, '.css?_t=' + ts + '"');
  // 添加 cache-control meta 标签（如果没有的话）
  if (html.indexOf('http-equiv="Cache-Control"') === -1) {
    html = html.replace('<head>', '<head>\n  <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate">\n  <meta http-equiv="Pragma" content="no-cache">\n  <meta http-equiv="Expires" content="0">');
  }
  res.setHeader('Content-Type', 'text/html; charset=UTF-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.removeHeader('ETag');
  res.removeHeader('Last-Modified');
  res.send(html);
});

// SPA 回退：非 API、非已存在文件的请求全部返回 index.html
app.get('*', (req, res) => {
  // 排除 API 路径
  if (req.path.startsWith('/api/') || req.path === '/health') {
    return res.status(404).json({ error: '接口不存在' });
  }
  // 也注入时间戳
  let html = fs.readFileSync(path.join(STATIC_ROOT, 'index.html'), 'utf8');
  const ts = Date.now();
  html = html.replace(/\.js"/g, '.js?_t=' + ts + '"');
  html = html.replace(/\.css"/g, '.css?_t=' + ts + '"');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(html);
});

// ============ 全局错误处理 ============

app.use((err, req, res, next) => {
  console.error('[server] 未捕获错误:', err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务器内部错误' });
});

// ============ 优雅关闭 ============

function gracefulShutdown(signal) {
  console.log(`\n[server] 收到 ${signal} 信号，正在关闭服务...`);
  server.close(() => {
    console.log('[server] HTTP 服务已关闭');
    db.close((err) => {
      if (err) {
        console.error('[server] 数据库关闭失败:', err.message);
      } else {
        console.log('[server] 数据库连接已关闭');
      }
      process.exit(0);
    });
  });

  // 5 秒后强制退出
  setTimeout(() => {
    console.error('[server] 强制退出');
    process.exit(1);
  }, 5000);
}

// ============ 启动服务 ============

let server;

async function start() {
  // 初始化数据库
  await initDB();

  server = app.listen(PORT, '0.0.0.0', () => {
    console.log('============================================');
    console.log('  光遇身高测量工具 - 一体化部署');
    console.log('============================================');
    console.log(`  端口: ${PORT}`);
    console.log(`  环境: ${process.env.NODE_ENV || 'development'}`);
    console.log(`  数据保留: ${require('./db').RETENTION_DAYS} 天`);
    console.log(`  限流: 100 次/15分钟/IP`);
    console.log('--------------------------------------------');
    console.log(`  用户端:  http://localhost:${PORT}/`);
    console.log(`  管理端:  http://localhost:${PORT}/admin`);
    console.log(`  健康检查: http://localhost:${PORT}/health`);
    console.log('============================================');
    console.log('');
  });

  // 注册关闭信号
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[server] 启动失败:', err.message);
  process.exit(1);
});
