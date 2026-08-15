/**
 * SQLite 数据库初始化与管理模块
 *
 * 数据表：
 *   visits      - 页面访问记录
 *   scans       - 扫码使用记录
 *   admins      - 管理员账号（密码 bcrypt 哈希存储）
 *   ip_geo_cache - IP 地理位置查询缓存
 *
 * 数据保留策略：30 天，自动清理超过 30 天的 visits / scans 记录
 *
 * 安全：所有对外暴露的查询均使用参数化查询（? 占位符）
 */

const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcryptjs');

// 数据库文件路径
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');

// 数据保留天数
const RETENTION_DAYS = 30;

// 创建数据库连接
const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('[db] 数据库连接失败:', err.message);
  } else {
    console.log('[db] 数据库已连接:', DB_PATH);
  }
});

// 开启 WAL 模式提升并发读性能
db.configure('busyTimeout', 5000);

// ============ Promise 封装 ============

/**
 * 执行 SQL（INSERT / UPDATE / DELETE），返回 { lastID, changes }
 */
function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

/**
 * 查询单行
 */
function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

/**
 * 查询多行
 */
function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// ============ 表结构初始化 ============

async function createTables() {
  // 页面访问记录表
  await run(`
    CREATE TABLE IF NOT EXISTS visits (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ip          TEXT,
      user_agent  TEXT,
      referer     TEXT,
      path        TEXT,
      country     TEXT,
      region      TEXT,
      city        TEXT,
      isp         TEXT,
      created_at  TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  // 扫码使用记录表
  await run(`
    CREATE TABLE IF NOT EXISTS scans (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ip          TEXT,
      scale       TEXT,
      height      TEXT,
      cur         TEXT,
      hi          TEXT,
      lo          TEXT,
      created_at  TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  // 管理员账号表
  await run(`
    CREATE TABLE IF NOT EXISTS admins (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  // IP 地理位置缓存表
  await run(`
    CREATE TABLE IF NOT EXISTS ip_geo_cache (
      ip          TEXT PRIMARY KEY,
      country     TEXT,
      region      TEXT,
      city        TEXT,
      isp         TEXT,
      updated_at  TEXT
    )
  `);

  // 创建索引以加速查询
  await run(`CREATE INDEX IF NOT EXISTS idx_visits_created_at ON visits(created_at)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_visits_ip ON visits(ip)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_scans_ip ON scans(ip)`);
}

// ============ 数据清理 ============

/**
 * 清理超过保留期限的记录（visits 和 scans）
 */
async function cleanupOldRecords() {
  try {
    const visitResult = await run(
      `DELETE FROM visits WHERE created_at < datetime('now', 'localtime', ?)`,
      [`-${RETENTION_DAYS} days`]
    );
    const scanResult = await run(
      `DELETE FROM scans WHERE created_at < datetime('now', 'localtime', ?)`,
      [`-${RETENTION_DAYS} days`]
    );
    if (visitResult.changes > 0 || scanResult.changes > 0) {
      console.log(`[db] 数据清理完成: 删除 ${visitResult.changes} 条访问记录, ${scanResult.changes} 条扫码记录`);
    }
  } catch (err) {
    console.error('[db] 数据清理失败:', err.message);
  }
}

// ============ 默认管理员创建 ============

/**
 * 首次启动时自动创建默认管理员账号
 * 管理员凭据通过环境变量配置，仅在数据库中无管理员时创建
 * 密码使用 bcrypt 哈希存储，明文绝不入库
 *
 * 环境变量:
 *   ADMIN_USERNAME - 管理员用户名（必须在环境变量中设置）
 *   ADMIN_PASSWORD - 管理员密码（必须在环境变量中设置）
 */
async function createDefaultAdmin() {
  try {
    const adminUsername = process.env.ADMIN_USERNAME;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminUsername || !adminPassword) {
      console.warn('[db] 未设置 ADMIN_USERNAME/ADMIN_PASSWORD 环境变量，跳过管理员创建');
      return;
    }

    // 检查是否已有管理员
    const existing = await get('SELECT id FROM admins WHERE username = ?', [adminUsername]);

    if (existing) {
      console.log('[db] 管理员账号已存在，跳过创建');
      return;
    }

    // 使用 bcrypt 哈希密码
    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(adminPassword, saltRounds);

    await run(
      `INSERT INTO admins (username, password_hash) VALUES (?, ?)`,
      [adminUsername, passwordHash]
    );

    console.log(`[db] 默认管理员账号已创建: ${adminUsername}`);
  } catch (err) {
    console.error('[db] 创建默认管理员失败:', err.message);
  }
}

// ============ 初始化入口 ============

async function initDB() {
  await createTables();
  await cleanupOldRecords();
  await createDefaultAdmin();

  // 每天定时清理一次过期数据
  const CLEANUP_INTERVAL = 24 * 60 * 60 * 1000; // 24 小时
  setInterval(() => {
    cleanupOldRecords().catch((err) => {
      console.error('[db] 定时清理异常:', err.message);
    });
  }, CLEANUP_INTERVAL);

  // 启动时也延迟 1 分钟执行一次清理（避免与启动流程冲突）
  setTimeout(() => {
    cleanupOldRecords().catch(() => {});
  }, 60 * 1000);

  console.log('[db] 数据库初始化完成');
}

// 导出数据库实例和辅助函数
module.exports = {
  db,
  run,
  get,
  all,
  initDB,
  cleanupOldRecords,
  RETENTION_DAYS
};
