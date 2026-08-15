/**
 * IP 地理位置查询模块
 * - 使用 ip-api.com 免费接口查询 IP 地理位置
 * - 查询结果缓存到数据库 ip_geo_cache 表，避免对同一 IP 重复请求
 * - 本地/内网 IP 直接返回默认值，不发起外部请求
 */

const axios = require('axios');
const { get, run } = require('./db');

// 缓存有效期（毫秒）：30 天，避免长期不变的旧数据
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 判断是否为本地/内网/保留 IP，这些 IP 无需也无法查询地理位置
 */
function isLocalIP(ip) {
  if (!ip) return true;
  // 去除 IPv6 前缀 "::ffff:"
  const cleanIp = ip.replace(/^::ffff:/, '');
  if (cleanIp === '::1' || cleanIp === 'unknown') return true;
  if (cleanIp.startsWith('127.')) return true;          // 127.0.0.0/8
  if (cleanIp.startsWith('10.')) return true;           // 10.0.0.0/8
  if (cleanIp.startsWith('192.168.')) return true;      // 192.168.0.0/16
  if (cleanIp.startsWith('169.254.')) return true;      // 169.254.0.0/16 链路本地
  if (cleanIp.startsWith('172.')) {
    const parts = cleanIp.split('.');
    const second = parseInt(parts[1], 10);
    if (second >= 16 && second <= 31) return true;      // 172.16.0.0/12
  }
  if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true; // IPv6 ULA
  if (cleanIp === '0.0.0.0') return true;
  return false;
}

/**
 * 查询 IP 的地理位置信息
 * 优先从数据库缓存读取，缓存不存在或过期时调用 ip-api.com
 *
 * @param {string} ip - 客户端 IP 地址
 * @returns {Promise<{country: string, region: string, city: string, isp: string}>}
 */
async function getGeoInfo(ip) {
  const empty = { country: '', region: '', city: '', isp: '' };

  // 本地/内网 IP 不查询
  if (isLocalIP(ip)) {
    return { country: '本地网络', region: '', city: '', isp: '' };
  }

  // 去除 IPv6 映射前缀
  const cleanIp = ip.replace(/^::ffff:/, '');

  // 1. 查询缓存
  try {
    const cached = await get(
      'SELECT country, region, city, isp, updated_at FROM ip_geo_cache WHERE ip = ?',
      [cleanIp]
    );
    if (cached && cached.updated_at) {
      const age = Date.now() - new Date(cached.updated_at + 'Z').getTime();
      if (age < CACHE_TTL_MS) {
        return {
          country: cached.country || '',
          region: cached.region || '',
          city: cached.city || '',
          isp: cached.isp || ''
        };
      }
    }
  } catch (err) {
    // 缓存查询失败不阻断流程，继续走在线查询
    console.error('[geo] 缓存读取失败:', err.message);
  }

  // 2. 调用 ip-api.com 在线查询
  try {
    const response = await axios.get(`http://ip-api.com/json/${cleanIp}`, {
      params: {
        fields: 'status,country,regionName,city,isp',
        lang: 'zh-CN'
      },
      timeout: 5000
    });

    const data = response.data;

    if (data && data.status === 'success') {
      const geo = {
        country: data.country || '未知',
        region: data.regionName || '',
        city: data.city || '',
        isp: data.isp || ''
      };

      // 3. 写入缓存
      try {
        await run(
          `INSERT OR REPLACE INTO ip_geo_cache (ip, country, region, city, isp, updated_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))`,
          [cleanIp, geo.country, geo.region, geo.city, geo.isp]
        );
      } catch (cacheErr) {
        console.error('[geo] 缓存写入失败:', cacheErr.message);
      }

      return geo;
    }

    return { country: '未知', region: '', city: '', isp: '' };
  } catch (err) {
    console.error('[geo] ip-api 查询失败:', err.message);
    return { country: '未知', region: '', city: '', isp: '' };
  }
}

module.exports = { getGeoInfo, isLocalIP };
