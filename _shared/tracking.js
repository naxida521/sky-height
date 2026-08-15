/**
 * 统计上报脚本 - 用户端访问和扫码使用统计
 */

(function() {
  "use strict";

  var TRACK_URL = "/api/track";
  var SCAN_TRACK_URL = "/api/track/scan";
  var tracked = false;

  // 上报页面访问
  function trackVisit() {
    if (tracked) return;
    tracked = true;
    try {
      fetch(TRACK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: window.location.pathname,
          referer: document.referrer || ""
        })
      }).catch(function() {});
    } catch (e) {}
  }

  // 上报扫码使用
  window.trackScan = function(scale, height, cur, hi, lo) {
    try {
      fetch(SCAN_TRACK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scale: scale,
          height: height,
          cur: cur,
          hi: hi,
          lo: lo
        })
      }).catch(function() {});
    } catch (e) {}
  };

  // 页面加载完成后上报
  if (document.readyState === "complete") {
    trackVisit();
  } else {
    window.addEventListener("load", trackVisit);
  }
})();
