/**
 * 管理后台逻辑 - 光遇身高测量工具
 * 管理员凭据通过后端环境变量配置，前端不存储任何密码
 * JWT token 存储在 localStorage，有效期 24 小时
 */

const { createApp, ref, reactive, onMounted, computed } = Vue;

const TOKEN_KEY = "sky_admin_token";

const app = createApp({
  setup() {
    // ===== 登录状态 =====
    const loggedIn = ref(false);
    const loginForm = reactive({ username: "", password: "" });
    const loginLoading = ref(false);
    const loginError = ref("");

    // Token 管理
    const getToken = () => localStorage.getItem(TOKEN_KEY);
    const setToken = (token) => localStorage.setItem(TOKEN_KEY, token);
    const clearToken = () => localStorage.removeItem(TOKEN_KEY);

    // API 请求封装
    async function api(url, options = {}) {
      const token = getToken();
      const headers = { "Content-Type": "application/json", ...options.headers };
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch(url, { ...options, headers });

      // 401 → 清除 token，返回登录页
      if (resp.status === 401) {
        clearToken();
        loggedIn.value = false;
        throw new Error("登录已过期，请重新登录");
      }

      return resp;
    }

    // ===== 统计概览 =====
    const stats = ref({});

    async function loadStats() {
      try {
        const resp = await api("/api/admin/stats");
        const data = await resp.json();
        stats.value = data;
      } catch (e) {
        console.error("加载统计失败:", e);
      }
    }

    // ===== 访问趋势 =====
    const trendData = ref([]);

    async function loadTrend() {
      try {
        const resp = await api("/api/admin/trend?days=14");
        const data = await resp.json();
        trendData.value = data.data || [];
        renderTrendChart();
      } catch (e) {
        console.error("加载趋势失败:", e);
      }
    }

    function renderTrendChart() {
      const container = document.getElementById("trendChart");
      if (!container || !trendData.value.length) return;

      const maxCount = Math.max(...trendData.value.map((d) => d.count), 1);
      const bars = trendData.value
        .map((d) => {
          const heightPct = Math.max((d.count / maxCount) * 100, 2);
          const dateLabel = d.date.substring(5); // MM-DD
          return (
            '<div class="trend-bar-item">' +
            '<div class="trend-bar-col">' +
            '<div class="trend-bar" style="height:' + heightPct + '%">' +
            '<span class="trend-bar-val">' + d.count + "</span>" +
            "</div>" +
            "</div>" +
            '<span class="trend-bar-date">' + dateLabel + "</span>" +
            "</div>"
          );
        })
        .join("");

      container.innerHTML = bars;
    }

    // ===== 地理分布 =====
    const geoData = ref([]);
    const geoMaxCount = computed(() =>
      Math.max(...geoData.value.map((d) => d.count), 1)
    );

    function geoBarWidth(count) {
      return Math.max((count / geoMaxCount.value) * 100, 3);
    }

    async function loadGeo() {
      try {
        const resp = await api("/api/admin/geo");
        const data = await resp.json();
        geoData.value = data.data || [];
      } catch (e) {
        console.error("加载地理分布失败:", e);
      }
    }

    // ===== 访问记录 =====
    const visitsData = ref([]);
    const visitsPage = ref(1);
    const visitsPerPage = ref(20);
    const visitsTotal = ref(0);
    const visitsTotalPages = ref(1);
    const visitsLoading = ref(false);

    async function loadVisits() {
      visitsLoading.value = true;
      try {
        const resp = await api(
          "/api/admin/visits?page=" + visitsPage.value + "&limit=" + visitsPerPage.value
        );
        const data = await resp.json();
        visitsData.value = data.data || [];
        visitsTotal.value = data.total || 0;
        visitsTotalPages.value = data.totalPages || 1;
      } catch (e) {
        console.error("加载访问记录失败:", e);
      } finally {
        visitsLoading.value = false;
      }
    }

    // ===== 扫码记录 =====
    const scansData = ref([]);
    const scansPage = ref(1);
    const scansPerPage = ref(20);
    const scansTotal = ref(0);
    const scansTotalPages = ref(1);
    const scansLoading = ref(false);

    async function loadScans() {
      scansLoading.value = true;
      try {
        const resp = await api(
          "/api/admin/scans?page=" + scansPage.value + "&limit=" + scansPerPage.value
        );
        const data = await resp.json();
        scansData.value = data.data || [];
        scansTotal.value = data.total || 0;
        scansTotalPages.value = data.totalPages || 1;
      } catch (e) {
        console.error("加载扫码记录失败:", e);
      } finally {
        scansLoading.value = false;
      }
    }

    // ===== 导出数据 =====
    function exportData(type, format) {
      const token = getToken();
      if (!token) return;
      // 使用带 token 的 URL 下载
      const url =
        "/api/admin/export?type=" + type + "&format=" + format + "&token=" + encodeURIComponent(token);
      window.open(url, "_blank");
    }

    // ===== 标签页 =====
    const activeTab = ref("visits");

    // ===== 登录 =====
    async function login() {
      if (!loginForm.username || !loginForm.password) {
        loginError.value = "请输入用户名和密码";
        return;
      }

      loginLoading.value = true;
      loginError.value = "";

      try {
        const resp = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: loginForm.username,
            password: loginForm.password,
          }),
        });

        const data = await resp.json();

        if (resp.ok && data.success) {
          setToken(data.token);
          loggedIn.value = true;
          loginForm.password = "";
          // 加载所有数据
          await loadAll();
        } else {
          loginError.value = data.error || "登录失败";
        }
      } catch (e) {
        loginError.value = "网络错误，请重试";
      } finally {
        loginLoading.value = false;
      }
    }

    // ===== 退出登录 =====
    function logout() {
      clearToken();
      loggedIn.value = false;
      loginForm.username = "";
      loginForm.password = "";
    }

    // ===== 加载所有数据 =====
    async function loadAll() {
      await Promise.all([loadStats(), loadTrend(), loadGeo(), loadVisits(), loadScans()]);
    }

    // ===== 工具函数 =====
    function formatTime(ts) {
      if (!ts) return "";
      const d = new Date(ts.replace(" ", "T"));
      if (isNaN(d)) return ts;
      const M = String(d.getMonth() + 1).padStart(2, "0");
      const D = String(d.getDate()).padStart(2, "0");
      const h = String(d.getHours()).padStart(2, "0");
      const m = String(d.getMinutes()).padStart(2, "0");
      return M + "/" + D + " " + h + ":" + m;
    }

    // ===== 初始化 =====
    onMounted(() => {
      // 检查是否有已保存的 token
      const token = getToken();
      if (token) {
        loggedIn.value = true;
        loadAll();
      }
    });

    return {
      // 登录
      loggedIn, loginForm, loginLoading, loginError, login, logout,
      // 统计
      stats,
      // 趋势
      trendData, renderTrendChart,
      // 地理
      geoData, geoBarWidth,
      // 访问记录
      visitsData, visitsPage, visitsPerPage, visitsTotal, visitsTotalPages, visitsLoading, loadVisits,
      // 扫码记录
      scansData, scansPage, scansPerPage, scansTotal, scansTotalPages, scansLoading, loadScans,
      // 导出
      exportData,
      // 标签页
      activeTab,
      // 工具
      formatTime,
    };
  },
});

app.use(Quasar);
app.mount("#app");
