/**
 * 光遇身高测量工具
 * 核心逻辑来源: majiangla.space/sky 前端代码 + dream10325/sky-cotl-height-tool
 *
 * 核心逻辑:
 * 1. QR 扫码: jsQR + 多缩放(6种) + 多预处理(7种) + inversionAttempts:"attemptBoth"
 * 2. 数据解析: Base64url 解码 + LZ77 解压缩 + UTF-8 解码 + JSON 解析
 *    - 提取 o= 参数或原始数据
 *    - Base64url → Uint8Array (oe 函数)
 *    - LZ77 解压缩 → Uint8Array (rn 函数)
 *    - TextDecoder UTF-8 → JSON 字符串
 *    - JSON.parse 提取 scale/height/outfit
 * 3. 身高计算: 7.6 - 8.3*scale - 3*height
 * 4. 穿搭提取: JSON 解析提取 outfit slots + 染色颜色
 */

// ============ 常量定义 ============

const OUTFIT_SLOTS = ["body", "wing", "hair", "mask", "neck", "feet", "horn", "face", "prop", "hat"];

const SLOT_CN = {
  body: "裤子", wing: "斗篷", hair: "发型", mask: "面具",
  neck: "项链", feet: "鞋子", horn: "耳饰", face: "面饰",
  prop: "背饰", hat: "头饰"
};

const LAST_RESULT_KEY = "sky_height_last_result";
const HISTORY_KEY = "sky_height_history";


// ============ Base64url 解码 + LZ77 解压缩 (来源: majiangla.space) ============

/** Base64url 字母表 */
const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Base64url 解码 → Uint8Array (原 oe 函数) */
function decodeBase64Url(str) {
  const len = str.length;
  const out = [];
  for (let i = 0; i < len; i += 4) {
    const q = [0, 0, 0, 0];
    let pad = 0;
    for (let j = 0; j < 4; j++) {
      if (i + j < len) q[j] = B64URL_ALPHABET.indexOf(str[i + j]);
      else pad++;
    }
    const b0 = (q[0] << 2 | q[1] >> 4) & 255;
    const b1 = ((q[1] & 15) << 4 | q[2] >> 2) & 255;
    const b2 = ((q[2] & 3) << 6 | q[3]) & 255;
    if (pad < 3) out.push(b0);
    if (pad < 2) out.push(b1);
    if (pad < 1) out.push(b2);
  }
  return new Uint8Array(out);
}

/** LZ77 解压缩 → Uint8Array (原 rn 函数) */
function lz77Decompress(data) {
  const len = data.length;
  let pos = 0;
  const out = [];
  while (pos < len) {
    const token = data[pos];
    let literalLen = token >> 4 & 15;
    let matchLen = token & 15;
    pos++;
    // 扩展字面量长度
    if (literalLen === 15) {
      let ext = 0;
      for (;;) {
        const b = data[pos];
        ext += b;
        pos++;
        if (b !== 255) break;
      }
      literalLen += ext;
    }
    // 复制字面量
    for (let i = 0; i < literalLen; i++) out.push(data[pos++]);
    if (pos >= len) break;
    // 读取匹配偏移
    const matchOffset = data[pos] | data[pos + 1] << 8;
    pos += 2;
    matchLen += 4;
    // 扩展匹配长度
    if ((token & 15) === 15) {
      let ext = 0;
      for (;;) {
        const b = data[pos];
        ext += b;
        pos++;
        if (b !== 255) break;
      }
      matchLen += ext;
    }
    // 复制匹配
    let srcPos = out.length - matchOffset;
    for (let i = 0; i < matchLen; i++) out.push(out[srcPos]), srcPos++;
  }
  return new Uint8Array(out);
}


// ============ 核心解码函数 ============

/** 身高计算 */
function calculateStats(height, scale) {
  const currentHeight = 7.6 - (8.3 * scale) - (3 * height);
  if (currentHeight < -1 || currentHeight > 15) {
    return { error: '数值超出范围' };
  }
  const shortestHeight = 7.6 - (8.3 * scale) - (3 * -2.0);
  const tallestHeight = 7.6 - (8.3 * scale) - (3 * 2.0);
  return {
    current: currentHeight,
    tallest: tallestHeight,
    shortest: shortestHeight,
    scale: scale,
    height: height
  };
}

/** 解码并计算 (Base64url + LZ4 + JSON 解析) */
function decodeAndCalculate(rawData) {
  const debugLog = (msg) => { console.log(`[SkyTool Debug] ${msg}`); };
  try {
    debugLog("开始解析，原始数据长度: " + rawData.length);
    debugLog("原始数据前100字符: " + rawData.substring(0, 100));
    
    // 提取数据字符串 (o= 参数或原始数据)
    let dataStr = rawData;
    
    // 处理 URL 格式: https://sky.thatg.co/o=XXXX 或 https://majiangla.space/sky#o=XXXX
    const oIndex = dataStr.indexOf("o=");
    if (oIndex >= 0) {
      dataStr = dataStr.slice(oIndex + 2);
      // 截取到 & 或 # 之前
      const ampIdx = dataStr.indexOf("&");
      const hashIdx = dataStr.indexOf("#");
      if (ampIdx >= 0) dataStr = dataStr.slice(0, ampIdx);
      if (hashIdx >= 0) dataStr = dataStr.slice(0, hashIdx);
    }
    
    dataStr = dataStr.trim();
    if (!dataStr) return { error: '解析失败：数据为空' };
    
    debugLog("提取Base64数据: " + dataStr.substring(0, 80) + "...");
    
    // Base64url 解码
    const compressed = decodeBase64Url(dataStr);
    debugLog("Base64url 解码: " + compressed.length + " 字节");
    
    // 尝试 LZ4 解压缩 → UTF-8 → JSON
    // 如果失败则尝试直接 UTF-8 → JSON (未压缩格式)
    let decodedText = null;
    let data = null;
    
    // 方案A: LZ4 解压缩 (majiangla.space 实际使用的方式)
    try {
      const decompressed = lz77Decompress(compressed);
      debugLog("LZ4 解压: " + decompressed.length + " 字节");
      let text = new TextDecoder().decode(decompressed);
      debugLog("解码文本前200字符: " + text.substring(0, 200));
      if (text.startsWith("{") || text.startsWith("[")) {
        // 修复缩写格式中 "h" 键冲突:
        // 缩写格式中 "h" 出现两次: 第一次是发型 (数组或对象), 第二次是身高数字
        // JSON.parse 会取后者, 导致发型数据丢失
        // 安全: 完整字段名格式中不存在独立的 "h": 键 (用的是 "hair": 和 "height":)
        if (/"h"\s*:\s*[\[\{]/.test(text)) {
          text = text.replace(/"h"\s*:\s*([\[\{])/, '"hr": $1');
          debugLog("检测到缩写格式, 已修复 h 键冲突 (hair → hr)");
        }
        data = JSON.parse(text);
        decodedText = text;
        debugLog("JSON 解析成功 (LZ4)，字段: " + Object.keys(data).join(", "));
      }
    } catch (e) {
      debugLog("LZ4 方案失败: " + e.message);
    }
    
    // 方案B: 直接解码 (未压缩的 Base64url JSON)
    if (!data) {
      try {
        let text = new TextDecoder().decode(compressed);
        debugLog("直接解码文本前200字符: " + text.substring(0, 200));
        if (text.startsWith("{") || text.startsWith("[")) {
          if (/"h"\s*:\s*[\[\{]/.test(text)) {
            text = text.replace(/"h"\s*:\s*([\[\{])/, '"hr": $1');
            debugLog("检测到缩写格式, 已修复 h 键冲突 (hair)");
          }
          data = JSON.parse(text);
          decodedText = text;
          debugLog("JSON 解析成功 (直接)，字段: " + Object.keys(data).join(", "));
        }
      } catch (e) {
        debugLog("直接解码方案失败: " + e.message);
      }
    }
    
    if (!data) {
      return { error: '解析失败：数据格式无法识别' };
    }
    
    // 兼容两种字段名格式: h/s (sky.thatg.co 格式) 和 height/scale (旧格式)
    const scale = (typeof data.s === "number") ? data.s : data.scale;
    const height = (typeof data.h === "number") ? data.h : data.height;
    
    debugLog("提取数值: height=" + height + ", scale=" + scale);
    
    if (typeof scale !== "number" || typeof height !== "number") {
      return { error: '数据中未找到身高字段 (h/s 或 height/scale)' };
    }
    
    const result = calculateStats(height, scale);
    result.decodedText = decodedText;
    result.parsedData = data;
    return result;
  } catch (e) {
    console.error("[SkyTool] 解析异常:", e);
    return { error: '解析失败: ' + (e.message || '未知错误') };
  }
}


// ============ 穿搭提取 (扩展功能) ============

/** HSV → RGB */
function hsvToRgb(h, s, v) {
  s /= 100; v /= 100;
  h = (h % 360 + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(h / 60 % 2 - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60)       { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else               { r = c; b = x; }
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255)
  ];
}

/** 解析染色字符串 (来源: majiangla.space nt 函数)
 * 格式: "-" 无染色 | "(primary,secondary)" 如 "(black_none,white_none)"
 */
function parseDye(str) {
  if (!str) return null;
  const m = /\(([^,]*),([^)]*)\)/.exec(str);
  if (!m) return null;
  const p = m[1].trim();
  const s = m[2].trim();
  return (!p && !s) ? null : { p, s };
}

/** 颜色名 → rgb */
function colorNameToRgb(name) {
  const hsv = window.DYES_DB ? window.DYES_DB[name] : null;
  if (!hsv) return null;
  const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
  return "rgb(" + r + "," + g + "," + b + ")";
}

/** 短字段名 → 完整字段名映射 (sky.thatg.co QR 数据格式)
 * 注意: 不包含 "h" (因为 h 同时用于 hair 和 height, 容易冲突)
 * hair 通过 "hr" (正则修复后) 或 "hair" (完整名) 匹配 */
const SLOT_KEY_MAP = {
  // 标准缩写 (不含 h, 避免与 height 冲突)
  b: "body", w: "wing", m: "mask", n: "neck",
  f: "feet", ho: "horn", fa: "face", p: "prop", ht: "hat",
  // 其他缩写变体
  ms: "mask", mn: "mask", hto: "hat", hr: "hair",
  hn: "horn", fc: "face",
  // 完整字段名
  body: "body", wing: "wing", hair: "hair", mask: "mask",
  neck: "neck", feet: "feet", horn: "horn", face: "face",
  prop: "prop", hat: "hat"
};

/** 非穿搭字段 (身高/体型等数值字段, 需要跳过) */
const NON_OUTFIT_KEYS = {
  s: true, scale: true, h: true, height: true,
  hr: false  // hr 是 hair 的缩写, 不跳过
};

/** 提取穿搭数据 (支持短字段名和完整字段名, 支持对象和数组两种值格式)
 * 遍历 JSON 所有字段, 通过 SLOT_KEY_MAP 映射到完整槽位名
 * 值格式: 对象 {id, dye} 或数组 [itemID, 0, 0, 0, dyeString]
 */
function extractOutfit(data) {
  const result = [];
  const foundSlots = new Set();
  
  // 遍历 JSON 所有字段, 通过 SLOT_KEY_MAP 映射到完整槽位名
  for (const key in data) {
    if (!data.hasOwnProperty(key)) continue;
    
    // 跳过身高/体型等非穿搭数值字段
    if (key === "s" || key === "scale" || key === "h" || key === "height") continue;
    
    const slotName = SLOT_KEY_MAP[key];
    if (!slotName || foundSlots.has(slotName)) continue;
    
    const item = data[key];
    // 与 majiangla.space rt 函数一致: 只处理对象类型 (含数组)
    // 跳过数字、字符串、布尔值等
    if (!item || typeof item !== "object") continue;
    
    foundSlots.add(slotName);
    
    let itemId = 0;
    let dyeStr = "-";
    
    if (Array.isArray(item) && item.length >= 1) {
      // 数组格式: [itemID, 0, 0, 0, dyeString]
      itemId = item[0] >>> 0;
      dyeStr = (item.length >= 5 && item[4]) ? item[4] : "-";
    } else {
      // 对象格式: {id: ..., dye: ...}
      itemId = (item.id || 0) >>> 0;
      dyeStr = item.dye || "-";
    }
    
    const info = window.ITEMS_DB ? window.ITEMS_DB[itemId] : null;
    
    // 解析染色
    const dyes = [];
    const dye = parseDye(dyeStr);
    if (dye && dye.p && dye.p !== "none") {
      const dyeKey = (dye.s && dye.s !== "none") ? dye.p + "_" + dye.s : dye.p;
      let rgb = colorNameToRgb(dyeKey) || colorNameToRgb(dye.p) || "";
      if (rgb) dyes.push({ rgb, bg: rgb });
    }
    
    // 中文名称按图标ID查找
    const iconId = info && info.i ? info.i : "";
    const enName = info ? info.n : "未知物品";
    const cnName = (window.NAMES_CN && iconId && window.NAMES_CN[iconId]) ? window.NAMES_CN[iconId] : "";
    result.push({
      cn: SLOT_CN[slotName] || slotName,
      slot: slotName,
      id: iconId,
      icon: iconId ? "/icons/" + iconId + ".png" : "",
      iconFail: false,
      name: cnName || enName,
      nameEn: enName,
      nameCn: cnName,
      dyes
    });
  }
  
  console.log("[outfit] 提取结果:", result.length, "件, JSON字段:", Object.keys(data).join(","));
  return result;
}

/** 从解析后的JSON对象中提取穿搭 */
function tryExtractOutfit(decodedTextOrData) {
  // 如果传入的是对象，直接使用
  if (decodedTextOrData && typeof decodedTextOrData === "object" && !Array.isArray(decodedTextOrData)) {
    return extractOutfit(decodedTextOrData);
  }
  // 如果是字符串，尝试JSON解析
  if (typeof decodedTextOrData === "string") {
    try {
      const data = JSON.parse(decodedTextOrData);
      if (data && typeof data === "object") {
        return extractOutfit(data);
      }
    } catch (e) {
      // 尝试找到 JSON 起始和结束
      try {
        const jsonStart = decodedTextOrData.indexOf("{");
        const jsonEnd = decodedTextOrData.lastIndexOf("}");
        if (jsonStart >= 0 && jsonEnd > jsonStart) {
          const jsonStr = decodedTextOrData.substring(jsonStart, jsonEnd + 1);
          const data = JSON.parse(jsonStr);
          if (data && typeof data === "object") {
            return extractOutfit(data);
          }
        }
      } catch (e2) {}
    }
  }
  return [];
}


// ============ 图像预处理函数 (完全复刻 script.js) ============

/** 加载图片文件 → Image 对象 (原 loadImageToCanvas) */
function loadImageToCanvas(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** 图像预处理：灰度+对比度+亮度 (原 preprocessImageData) */
function preprocessImageData(imageData, contrast, brightness) {
  const data = new Uint8ClampedArray(imageData.data);
  const factor = (259 * (contrast + 255)) / (255 * (259 - contrast));
  for (let i = 0; i < data.length; i += 4) {
    let gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray = factor * (gray - 128) + 128 + brightness;
    gray = Math.max(0, Math.min(255, gray));
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
  }
  return new ImageData(data, imageData.width, imageData.height);
}

/** 二值化 (原 binarize) */
function binarize(imageData, threshold) {
  const data = new Uint8ClampedArray(imageData.data);
  for (let i = 0; i < data.length; i += 4) {
    let gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    let val = gray > threshold ? 255 : 0;
    data[i] = val;
    data[i + 1] = val;
    data[i + 2] = val;
  }
  return new ImageData(data, imageData.width, imageData.height);
}


// ============ jsQR 动态加载（本地 + 多源 CDN） ============

var _jsQRLoadingPromise = null;
var _jsQRReady = false;

/**
 * 加载 jsQR 库
 * 尝试顺序: 本地文件 → jsDelivr CDN → unpkg CDN → cdnjs CDN
 * 使用 Promise 缓存防止重复加载
 */
function loadJsQRFromCDN() {
  if (typeof jsQR !== "undefined") {
    _jsQRReady = true;
    return Promise.resolve();
  }
  if (_jsQRLoadingPromise) {
    return _jsQRLoadingPromise;
  }

  // 加载源列表：本地 → 多个 CDN
  var SOURCES = [
    "/jsQR.js",                                              // 本地文件
    "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",  // jsDelivr
    "https://unpkg.com/jsqr@1.4.0/dist/jsQR.js",             // unpkg
    "https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.js" // cdnjs
  ];

  function tryLoadScript(url) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = url;
      s.async = true;
      s.onload = function () {
        if (typeof jsQR !== "undefined") {
          console.log("[jsQR] 加载成功:", url);
          _jsQRReady = true;
          resolve();
        } else {
          console.warn("[jsQR] 加载了但全局变量不存在:", url);
          reject(new Error("global not found: " + url));
        }
      };
      s.onerror = function () {
        console.warn("[jsQR] 加载失败:", url);
        reject(new Error("load failed: " + url));
      };
      // 超时保护：10秒后自动失败
      var timeout = setTimeout(function () {
        console.warn("[jsQR] 加载超时:", url);
        reject(new Error("timeout: " + url));
      }, 10000);
      s.onload = (function (orig) {
        return function () { clearTimeout(timeout); orig(); };
      })(s.onload);
      s.onerror = (function (orig) {
        return function () { clearTimeout(timeout); orig(); };
      })(s.onerror);

      document.head.appendChild(s);
    });
  }

  console.log("[jsQR] 开始加载，共", SOURCES.length, "个源");

  _jsQRLoadingPromise = SOURCES.reduce(
    function (chain, url, idx) {
      return chain.catch(function () {
        console.log("[jsQR] 尝试第", idx + 1, "个源:", url);
        return tryLoadScript(url);
      });
    },
    Promise.reject(new Error("start"))
  ).then(function () {
    _jsQRLoadingPromise = null;
  }).catch(function (err) {
    _jsQRLoadingPromise = null;
    console.error("[jsQR] 所有源加载失败:", err.message);
    throw err;
  });

  return _jsQRLoadingPromise;
}

// 页面加载后立即预加载 jsQR（不等 Vue）
if (typeof window !== "undefined") {
  loadJsQRFromCDN().then(function () {
    console.log("[jsQR] 预加载完成，扫码功能就绪");
  }).catch(function () {
    console.error("[jsQR] 预加载失败，将在扫码时重试");
  });
}


// ============ Vue 应用 ============

const { createApp, ref, onMounted, computed } = Vue;

const app = createApp({
  setup() {
    // 状态
    const result = ref(null);
    const cameraActive = ref(false);
    const cameraLoading = ref(false);
    const facingMode = ref("environment");
    const statusText = ref("");
    const statusError = ref(false);
    const showHistory = ref(false);
    const showManualInput = ref(false);
    const manualInputText = ref("");
    const scanProgress = ref("");
    const history = ref([]);
    let scanner = null;
    let scanStream = null;

    // ===== 新增交互状态 =====
    const darkMode = ref(false);
    const statusSuccess = ref(false);
    const showCopyToast = ref(false);
    const showOutfitDialog = ref(false);
    const selectedOutfit = ref(null);

    // ===== 计算属性 =====

    // 身高类型标签 (值越小 = 越高)
    const heightTagText = computed(() => {
      if (!result.value) return "";
      const cur = result.value.cur;
      if (cur < 2) return "极高型";
      if (cur < 4) return "高个型";
      if (cur < 6) return "偏高型";
      if (cur < 8) return "标准型";
      if (cur < 10) return "偏矮型";
      if (cur < 12) return "矮人型";
      return "极矮型";
    });

    const heightTagClass = computed(() => {
      if (!result.value) return "";
      const cur = result.value.cur;
      if (cur < 4) return "tag-tall";
      if (cur < 8) return "tag-mid";
      return "tag-short";
    });

    // 身高可视化条位置 (hi=高/最小值在左, lo=矮/最大值在右)
    const heightBarPercent = computed(() => {
      if (!result.value) return 50;
      const hi = result.value.hi;
      const lo = result.value.lo;
      const cur = result.value.cur;
      if (lo === hi) return 50;
      let pct = ((cur - hi) / (lo - hi)) * 100;
      return Math.max(2, Math.min(98, pct));
    });

    // 统计数据
    const stats = computed(() => {
      if (!history.value.length) return { count: 0, avg: 0, tallest: 0 };
      const vals = history.value.map(h => h.cur);
      const sum = vals.reduce((a, b) => a + b, 0);
      // 值越小 = 越高，所以 tallest = min
      return {
        count: history.value.length,
        avg: sum / vals.length,
        tallest: Math.min(...vals)
      };
    });

    // 是否支持原生分享
    const canShare = computed(() => {
      return typeof navigator !== "undefined" && !!navigator.share;
    });

    // 加载上次结果 (重新应用最新中文名称)
    const loadLastResult = () => {
      try {
        const data = JSON.parse(localStorage.getItem(LAST_RESULT_KEY) || "null");
        if (data && typeof data.scale === "number" && typeof data.height === "number") {
          // 重新应用最新中文名称到穿搭数据
          if (data.outfit && data.outfit.length && window.ITEMS_DB && window.NAMES_CN) {
            for (const item of data.outfit) {
              const info = item.id ? window.ITEMS_DB[Object.keys(window.ITEMS_DB).find(k => window.ITEMS_DB[k].i === item.id)] : null;
              const iconId = item.id;
              const cnName = (iconId && window.NAMES_CN[iconId]) ? window.NAMES_CN[iconId] : "";
              if (cnName) {
                item.name = cnName;
                item.nameCn = cnName;
              }
              if (info) {
                item.nameEn = info.n;
                if (!cnName) item.name = info.n;
              }
            }
          }
          result.value = data;
        }
      } catch (e) {}
    };

    // 加载历史记录 (自动迁移旧格式 → 按身高值排序的扁平列表)
    const loadHistory = () => {
      try {
        const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
        if (raw.length && raw[0].records) {
          // 旧格式: 按体型分组 → 展平为按身高值排序的列表
          const flat = [];
          for (const entry of raw) {
            for (const rec of entry.records) {
              flat.push({
                id: rec.t + "",
                t: rec.t,
                scale: entry.scale,
                height: rec.height,
                hi: entry.hi,
                lo: entry.lo,
                cur: rec.cur
              });
            }
          }
          flat.sort((a, b) => b.cur - a.cur);
          history.value = flat;
          localStorage.setItem(HISTORY_KEY, JSON.stringify(flat));
        } else {
          history.value = raw;
        }
      } catch (e) {
        history.value = [];
      }
    };

    // 保存最近结果
    const saveLastResult = () => {
      if (!result.value) return;
      const data = { ...result.value, outfit: (result.value.outfit || []).map(n => ({ ...n, iconFail: undefined })) };
      localStorage.setItem(LAST_RESULT_KEY, JSON.stringify(data));
    };

    // 保存历史记录 (扁平列表，按身高值从高到矮排序)
    const saveHistoryRecord = (scale, height, hi, lo, cur) => {
      history.value.push({
        id: Date.now() + "",
        t: Date.now(),
        scale, height, hi, lo, cur
      });
      // 按身高值 (cur) 从高到矮排序
      history.value.sort((a, b) => b.cur - a.cur);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value));
    };

    const saveHistory = () => {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value));
    };

    // 删除单条历史记录
    const deleteHistoryItem = (idx) => {
      history.value.splice(idx, 1);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value));
    };

    // 清空所有历史记录
    const clearHistory = () => {
      history.value = [];
      localStorage.removeItem(HISTORY_KEY);
    };

    const setStatus = (text, isError) => {
      statusText.value = text;
      statusError.value = !!isError;
      statusSuccess.value = !isError && !!text;
    };

    const formatNum = (n, decimals) => {
      if (typeof n !== "number") return n;
      return n.toFixed(decimals || 2);
    };

    const formatTime = (ts) => {
      const d = new Date(ts);
      return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };

    // 处理扫码结果 — 使用原始工具的 decodeAndCalculate
    const handleScanResult = (decodedText) => {
      console.log("[scan] 扫码结果 (长度:" + decodedText.length + "):", decodedText);
      const calcResult = decodeAndCalculate(decodedText);
      
      if (calcResult.error) {
        setStatus("解析失败: " + calcResult.error, true);
        return;
      }

      // 尝试提取穿搭 — 优先使用已解析的JSON对象
      let outfit = [];
      if (calcResult.parsedData) {
        const keys = Object.keys(calcResult.parsedData);
        console.log("[scan] parsedData keys:", keys.join(", "));
        console.log("[scan] parsedData 完整内容:", JSON.stringify(calcResult.parsedData).substring(0, 500));
        outfit = tryExtractOutfit(calcResult.parsedData);
      } else if (calcResult.decodedText) {
        console.log("[scan] 无 parsedData, 尝试从 decodedText 提取");
        outfit = tryExtractOutfit(calcResult.decodedText);
      }
      console.log("[scan] 提取到穿搭:", outfit.length, "件");

      const res = {
        scale: calcResult.scale,
        height: calcResult.height,
        cur: calcResult.current,
        hi: calcResult.tallest,
        lo: calcResult.shortest,
        outfit: outfit
      };
      
      result.value = res;
      saveLastResult();
      saveHistoryRecord(res.scale, res.height, res.hi, res.lo, res.cur);
      setStatus("解析成功！当前身高: " + calcResult.current.toFixed(4));
      stopCamera();
      
      // 上报扫码使用统计
      if (window.trackScan) {
        window.trackScan(res.scale, res.height, res.cur, res.hi, res.lo);
      }
    };

    // 启动摄像头 (使用原生 getUserMedia + jsQR)
    const startCamera = async () => {
      cameraLoading.value = true;
      try {
        // 确保 jsQR 已加载
        if (typeof jsQR === "undefined") {
          setStatus("正在加载扫码库，请稍候...");
          try {
            await loadJsQRFromCDN();
          } catch (e) {
            setStatus("扫码库加载失败：网络异常，请检查网络连接后重试", true);
            cameraLoading.value = false;
            return;
          }
        }

        scanStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facingMode.value }
        });
        cameraActive.value = true;
        setStatus("摄像头已开启，对准二维码扫描");

        // 创建视频元素
        const video = document.createElement("video");
        video.srcObject = scanStream;
        video.setAttribute("playsinline", "true");
        video.style.width = "100%";
        video.style.height = "100%";
        video.style.objectFit = "cover";
        video.play();

        // 将视频元素显示在 reader 容器中
        const readerDiv = document.getElementById("tools-reader");
        if (readerDiv) {
          readerDiv.innerHTML = "";
          readerDiv.appendChild(video);
        }

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });

        const tick = () => {
          if (!cameraActive.value) return;
          if (video.readyState === video.HAVE_ENOUGH_DATA) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: "attemptBoth",
            });
            if (code && code.data) {
              handleScanResult(code.data);
              return;
            }
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } catch (e) {
        setStatus("摄像头启动失败: " + (e.message || e), true);
        console.error(e);
      } finally {
        cameraLoading.value = false;
      }
    };

    const stopCamera = () => {
      if (scanStream) {
        scanStream.getTracks().forEach(t => t.stop());
        scanStream = null;
      }
      const readerDiv = document.getElementById("tools-reader");
      if (readerDiv) readerDiv.innerHTML = "";
      cameraActive.value = false;
    };

    const toggleCamera = () => {
      if (cameraActive.value) {
        stopCamera();
        setStatus("");
      } else {
        startCamera();
      }
    };

    const switchCamera = async () => {
      facingMode.value = facingMode.value === "environment" ? "user" : "environment";
      await stopCamera();
      startCamera();
    };

    // ===== 手动输入解析 =====
    const onManualSubmit = () => {
      const text = (manualInputText.value || "").trim();
      if (!text) {
        setStatus("请输入二维码内容", true);
        return;
      }
      showManualInput.value = false;
      setStatus("正在解析...");
      console.log("[manual] 手动输入:", text.substring(0, 200));
      try {
        handleScanResult(text);
      } catch (err) {
        setStatus("解析失败: " + (err.message || "未知错误"), true);
        console.error("[manual] 解析异常:", err);
      }
    };

    // ===== 图片上传扫码 =====
    const onFileSelected = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      e.target.value = "";

      if (!file.type.startsWith("image/")) {
        setStatus("请选择图片文件", true);
        return;
      }

      if (typeof jsQR === "undefined") {
        setStatus("正在加载扫码库，请稍候...");
        try {
          await loadJsQRFromCDN();
        } catch (e) {
          setStatus("扫码库加载失败：网络异常，请检查网络连接后重试", true);
          return;
        }
      }

      setStatus("正在读取图片...");
      try {
        // 阶段1: 加载图片
        let img;
        try {
          img = await loadImageToCanvas(file);
        } catch (e1) {
          setStatus("图片读取失败: " + (e1.message || "无法加载图片"), true);
          console.error("[scan] 图片读取失败:", e1);
          return;
        }

        setStatus("正在扫描二维码...");

        // 阶段2: 创建 canvas 并扫描
        let code = null;
        try {
          const canvasEl = document.createElement("canvas");
          const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
          if (!ctx) {
            setStatus("无法创建画布上下文，请更换浏览器重试", true);
            return;
          }

          const scales = [1, 0.5, 0.25, 0.75, 1.5, 2.0];
          const processings = [
            (imgData) => imgData,
            (imgData) => preprocessImageData(imgData, 50, 0),
            (imgData) => preprocessImageData(imgData, 100, 20),
            (imgData) => preprocessImageData(imgData, 80, -20),
            (imgData) => binarize(imgData, 128),
            (imgData) => binarize(imgData, 100),
            (imgData) => binarize(imgData, 150),
          ];

          let attempts = 0;
          const totalAttempts = scales.length * processings.length;

          for (const scale of scales) {
            if (code) break;
            canvasEl.width = Math.max(1, Math.round(img.width * scale));
            canvasEl.height = Math.max(1, Math.round(img.height * scale));
            ctx.drawImage(img, 0, 0, canvasEl.width, canvasEl.height);
            const originalImageData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);

            for (const process of processings) {
              if (code) break;
              attempts++;
              scanProgress.value = "扫描中... " + attempts + "/" + totalAttempts;
              const processedData = process(originalImageData);
              code = jsQR(processedData.data, processedData.width, processedData.height, {
                inversionAttempts: "attemptBoth",
              });
              if (code && code.data) {
                console.log("[scan] 成功! scale=" + scale + ", attempt=" + attempts);
                break;
              }
            }
          }
        } catch (e2) {
          setStatus("扫描过程出错: " + (e2.message || "未知错误") + "，可尝试手动输入", true);
          console.error("[scan] 扫描过程出错:", e2);
          scanProgress.value = "";
          return;
        }

        scanProgress.value = "";

        if (code && code.data) {
          setStatus("二维码识别成功，正在解析...");
          try {
            handleScanResult(code.data);
          } catch (e3) {
            setStatus("解析失败: " + (e3.message || "数据格式异常") + "，可尝试手动输入", true);
            console.error("[scan] 解析失败:", e3);
          }
        } else {
          setStatus("未识别到二维码，请确保图片清晰完整，或点击\"手动输入\"粘贴网址", true);
        }
      } catch (err) {
        setStatus("扫描失败: " + (err.message || "未知错误"), true);
        console.error("[scan] 未知错误:", err);
        scanProgress.value = "";
      }
    };

    // ===== 暗色模式切换 =====
    const toggleDark = () => {
      darkMode.value = !darkMode.value;
      try {
        document.documentElement.setAttribute("data-theme", darkMode.value ? "dark" : "light");
        localStorage.setItem("sky_dark_mode", darkMode.value ? "1" : "0");
        if (typeof Quasar !== "undefined" && Quasar.Dark) {
          Quasar.Dark.set(darkMode.value);
        }
      } catch (e) {}
    };

    // ===== 复制结果到剪贴板 =====
    const copyResult = () => {
      if (!result.value) return;
      const text = [
        "光遇身高测量结果",
        "当前身高: " + formatNum(result.value.cur),
        "最高身高: " + formatNum(result.value.hi, 7),
        "最矮身高: " + formatNum(result.value.lo, 7),
        "体型比例: " + result.value.scale,
        "身高参数: " + result.value.height
      ].join("\n");
      if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => {
          showCopyToast.value = true;
          setTimeout(() => { showCopyToast.value = false; }, 2000);
        }).catch(() => { fallbackCopy(text); });
      } else {
        fallbackCopy(text);
      }
    };

    const fallbackCopy = (text) => {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        showCopyToast.value = true;
        setTimeout(() => { showCopyToast.value = false; }, 2000);
      } catch (e) {}
    };

    // ===== 分享结果 (Web Share API) =====
    const shareResult = async () => {
      if (!result.value) return;
      const text = "光遇身高: " + formatNum(result.value.cur) + " (" + heightTagText.value + ")";
      try {
        if (navigator.share) {
          await navigator.share({ title: "光遇身高测量", text: text });
        }
      } catch (e) {}
    };

    // ===== 穿搭详情弹窗 =====
    const showOutfitDetail = (item) => {
      selectedOutfit.value = item;
      showOutfitDialog.value = true;
    };

    onMounted(() => {
      // 初始化暗色模式
      try {
        const saved = localStorage.getItem("sky_dark_mode");
        if (saved === "1") {
          darkMode.value = true;
          document.documentElement.setAttribute("data-theme", "dark");
          if (typeof Quasar !== "undefined" && Quasar.Dark) {
            Quasar.Dark.set(true);
          }
        }
      } catch (e) {}

      loadLastResult();
      loadHistory();

      // 页面加载后预检测 jsQR，若未加载则尝试从 CDN 加载
      if (typeof jsQR === "undefined") {
        console.warn("[jsQR] 本地库未加载，尝试 CDN 回退...");
        loadJsQRFromCDN().then(function () {
          console.log("[jsQR] 预加载完成，扫码功能就绪");
        }).catch(function (e) {
          console.error("[jsQR] 所有 CDN 加载均失败:", e.message);
        });
      }
    });

    return {
      result, cameraActive, cameraLoading, facingMode,
      statusText, statusError, statusSuccess, showHistory, showManualInput,
      manualInputText, scanProgress, history,
      darkMode, showCopyToast, showOutfitDialog, selectedOutfit,
      heightTagText, heightTagClass, heightBarPercent, stats, canShare,
      toggleCamera, switchCamera, onFileSelected, onManualSubmit,
      formatNum, formatTime, saveHistory,
      deleteHistoryItem, clearHistory,
      toggleDark, copyResult, shareResult, showOutfitDetail,
      fileInput: null
    };
  }
});

// 注册组件 (Quasar UMD 模式)
app.use(Quasar);
app.mount("#app");
