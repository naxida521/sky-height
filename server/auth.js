/**
 * JWT 认证中间件
 * - Token 有效期 24 小时
 * - 提供 generateToken 生成令牌
 * - 提供 authMiddleware 校验管理端请求
 */

const jwt = require('jsonwebtoken');

// JWT 密钥，必须通过环境变量 JWT_SECRET 设置
const JWT_SECRET = process.env.JWT_SECRET || '';

// Token 有效期：24 小时
const JWT_EXPIRES_IN = '24h';

/**
 * 生成 JWT Token
 * @param {Object} payload - 负载数据，例如 { id, username }
 * @returns {string} JWT token
 */
function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

/**
 * JWT 认证中间件
 * 从 Authorization: Bearer <token> 头部提取并校验 token
 * 校验通过后将用户信息挂载到 req.user
 */
function authMiddleware(req, res, next) {
  // 优先从 Authorization 头部获取 token
  const authHeader = req.headers['authorization'];
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  } else if (req.query && req.query.token) {
    // 支持通过 query 参数传递 token（用于文件下载场景）
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({ error: '未提供认证令牌，请先登录' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: '认证令牌已过期，请重新登录' });
    }
    return res.status(401).json({ error: '认证令牌无效' });
  }
}

module.exports = {
  generateToken,
  authMiddleware,
  JWT_SECRET,
  JWT_EXPIRES_IN
};
