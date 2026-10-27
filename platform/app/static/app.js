const state = {
  token: localStorage.getItem("ros_token") || "",
  user: null,
  sites: [],
  siteId: null,
  stations: [],
  view: "overview",
  taskId: null,
  forecast: { hours: 24, rain: "", coeff: 0.55, outflow: "", gate: 50, rehearsalHours: 12 },
  knowledgeQuery: "",
  knowledgeResults: [],
  assistantLog: [
    {
      role: "bot",
      mode: "local",
      text: "你好，我是水库运行安全助手。可以问我：当前水位、未闭环预警、巡检待办、隐患情况、测站状态或矩阵进度。回答基于平台数据库；配置大模型后可扩展自然语言问答。",
    },
  ],
};

const $ = (sel) => document.querySelector(sel);
const viewEl = $("#view");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function safeMediaUrl(value) {
  const text = String(value || "");
  return /^(\/uploads\/|https?:\/\/)/.test(text) ? text : "";
}
function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtDate(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => (el.className = "toast"), 2800);
}

let activeModal = null;
let activeModalCleanup = null;
function closeModal() {
  if (activeModalCleanup) {
    try { activeModalCleanup(); } catch (_) {}
    activeModalCleanup = null;
  }
  if (activeModal) {
    activeModal.remove();
    activeModal = null;
  }
}
function openModal(title, bodyHtml, onMount) {
  closeModal();
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">
    <h3><span>${esc(title)}</span><button class="ghost small-btn" data-close>关闭</button></h3>
    <div class="modal-body">${bodyHtml}</div>
  </div>`;
  document.body.appendChild(overlay);
  activeModal = overlay;
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay || event.target.closest("[data-close]")) closeModal();
  });
  if (onMount) {
    const cleanup = onMount(overlay);
    activeModalCleanup = typeof cleanup === "function" ? cleanup : null;
  }
  return overlay;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { ...options, headers, body });
  if (res.status === 401) {
    logout();
    throw new Error("登录已过期");
  }
  if (!res.ok) {
    let detail = "";
    try {
      const data = await res.json();
      detail = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail);
    } catch (_) {
      detail = await res.text();
    }
    throw new Error(detail || `请求失败 ${res.status}`);
  }
  return res;
}
const apiJson = async (path, options) => (await api(path, options)).json();

async function download(path, filename) {
  try {
    const res = await api(path);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("已开始下载");
  } catch (err) {
    toast(err.message, true);
  }
}

function levelBadge(level) {
  const map = { 1: ["l1", "Ⅰ级"], 2: ["l2", "Ⅱ级"], 3: ["l3", "Ⅲ级"], 4: ["l4", "Ⅳ级"] };
  const [cls, text] = map[level] || ["muted", `${level}级`];
  return `<span class="badge ${cls}">${text}</span>`;
}
function alarmStatus(status) {
  const map = { open: ["bad", "未处置"], acked: ["warn", "已确认"], closed: ["muted", "已关闭"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}
function notificationStatus(status) {
  const map = { sent: ["ok", "已发送"], failed: ["bad", "失败"], skipped: ["muted", "未发送"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}
function taskStatus(status) {
  const map = { pending: ["muted", "待开始"], in_progress: ["warn", "进行中"], done: ["ok", "已完成"], overdue: ["bad", "已逾期"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}

const RISK_LEVELS = {
  major: ["l1", "重大"],
  high: ["l2", "较大"],
  medium: ["l3", "一般"],
  low: ["l4", "低"],
};
function riskBadge(level) {
  const [cls, text] = RISK_LEVELS[level] || ["muted", level || "-"];
  return `<span class="badge ${cls}">${text}</span>`;
}
function riskStatusBadge(status) {
  const map = { open: ["bad", "未闭环"], controlled: ["warn", "已管控"], closed: ["ok", "已关闭"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}
function simpleBadge(status, map) {
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}
function dikeStatusBadge(status) {
  return simpleBadge(status, { normal: ["ok", "正常"], watch: ["warn", "观察"], abnormal: ["bad", "异常"] });
}
function assetStatusBadge(status) {
  return simpleBadge(status, { normal: ["ok", "正常"], fault: ["bad", "故障"], maintenance: ["warn", "检修"], retired: ["muted", "报废"] });
}
function orderStatusBadge(status) {
  return simpleBadge(status, { pending: ["muted", "待开始"], in_progress: ["warn", "进行中"], done: ["ok", "已完成"], overdue: ["bad", "已逾期"] });
}
function reviewBadge(result) {
  return simpleBadge(result, { resolved: ["ok", "已解决"], ongoing: ["warn", "处置中"], escalated: ["l2", "已上报"], failed: ["bad", "处置失败"] });
}
function todayInput() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function fmtMoney(value) {
  if (value === null || value === undefined || value === "") return "-";
  return Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}
function canEdit() {
  return ["admin", "manager"].includes(state.user?.role);
}
function uuid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `q-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
function currentLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => resolve(null), 2600);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        clearTimeout(timer);
        resolve({ lon: position.coords.longitude, lat: position.coords.latitude });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 2500, maximumAge: 60000 },
    );
  });
}
function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const value =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(value)));
}
function trackSvg(points) {
  if (!points.length) return "";
  const width = 640, height = 190, pad = 26;
  const lons = points.map((point) => point.lon);
  const lats = points.map((point) => point.lat);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const spanLon = maxLon - minLon || 1e-6;
  const spanLat = maxLat - minLat || 1e-6;
  const x = (lon) => pad + ((lon - minLon) / spanLon) * (width - pad * 2);
  const y = (lat) => height - pad - ((lat - minLat) / spanLat) * (height - pad * 2);
  const path = points.map((point, index) => `${index ? "L" : "M"}${x(point.lon).toFixed(1)},${y(point.lat).toFixed(1)}`).join(" ");
  const dots = points.map((point, index) =>
    `<circle cx="${x(point.lon).toFixed(1)}" cy="${y(point.lat).toFixed(1)}" r="${index === 0 || index === points.length - 1 ? 5 : 3.2}" fill="${point.status === "normal" ? "#1f9d63" : "#c9403a"}" stroke="#fff" stroke-width="1.5"><title>${esc(point.name || "")} ${fmtTime(point.ts)}</title></circle>`,
  ).join("");
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="巡查轨迹">
    <rect x="${pad}" y="${pad}" width="${width - pad * 2}" height="${height - pad * 2}" fill="#f8fafc" stroke="#e3e9ef"/>
    <path d="${path}" fill="none" stroke="#127a9c" stroke-width="2.2" stroke-dasharray="${points.length > 1 ? "0" : "4 4"}"/>
    ${dots}
    <text x="${pad}" y="${height - 6}" fill="#8b9aa7" font-size="10">轨迹按巡查点坐标绘制，非 GIS 底图</text>
  </svg>`;
}

function chart(points, unit, opts = {}) {
  if (!points.length) return `<div class="empty">暂无数据</div>`;
  const W = 820, H = 260, P = { l: 58, r: 18, t: 18, b: 34 };
  const values = points.map((p) => p.value);
  let min = Math.min(...values), max = Math.max(...values);
  if (opts.zeroBase) min = Math.min(0, min);
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.12 || 1;
  min -= pad; max += pad;
  const n = points.length;
  const x = (i) => P.l + (W - P.l - P.r) * (n === 1 ? 0.5 : i / (n - 1));
  const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - min) / (max - min));

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const value = min + ((max - min) * i) / 4;
    const yy = y(value);
    grid += `<line class="axis" x1="${P.l}" y1="${yy}" x2="${W - P.r}" y2="${yy}"></line>`;
    grid += `<text class="axis-label" x="${P.l - 8}" y="${yy + 3}" text-anchor="end">${value.toFixed(1)}</text>`;
  }
  const xTicks = [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i);
  const xLabels = xTicks.map((i) => `<text class="axis-label" x="${x(i)}" y="${H - 10}" text-anchor="middle">${fmtTime(points[i].ts)}</text>`).join("");

  let shape = "";
  if (opts.type === "bar") {
    const bw = Math.max(2, ((W - P.l - P.r) / Math.max(n, 1)) * 0.66);
    const base = y(Math.max(0, min));
    shape = points.map((p, i) => {
      const yy = y(p.value);
      const h = Math.max(1, base - yy);
      return `<rect class="area" x="${x(i) - bw / 2}" y="${yy}" width="${bw}" height="${h}"><title>${fmtTime(p.ts)}  ${p.value}${unit}</title></rect>`;
    }).join("");
  } else {
    const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    const area = `${path} L${x(n - 1).toFixed(1)},${(H - P.b).toFixed(1)} L${x(0).toFixed(1)},${(H - P.b).toFixed(1)} Z`;
    shape = `<path class="area" d="${area}"></path><path class="line" d="${path}"></path>`;
    if (n <= 80) {
      shape += points.map((p, i) => `<circle class="dot" cx="${x(i)}" cy="${y(p.value)}" r="2.2"><title>${fmtTime(p.ts)}  ${p.value}${unit}</title></circle>`).join("");
    }
  }

  return `<div class="chart-wrap"><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="监测过程线">
    ${grid}${shape}${xLabels}
    <text class="axis-label" x="${W - P.r}" y="${P.t - 4}" text-anchor="end">${esc(unit)}</text>
  </svg></div>`;
}

function statLine(points, unit) {
  if (!points.length) return "";
  const values = points.map((p) => p.value);
  const latest = values[values.length - 1];
  return `<div class="cards four" style="margin-top:12px">
    <div class="card"><div class="label">最新值</div><div class="value">${latest.toFixed(2)}<small>${esc(unit)}</small></div></div>
    <div class="card"><div class="label">最小值</div><div class="value">${Math.min(...values).toFixed(2)}<small>${esc(unit)}</small></div></div>
    <div class="card"><div class="label">最大值</div><div class="value">${Math.max(...values).toFixed(2)}<small>${esc(unit)}</small></div></div>
    <div class="card"><div class="label">样本数</div><div class="value">${values.length}</div></div>
  </div>`;
}

// ---------------- auth ----------------
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const data = await apiJson("/api/auth/login", {
      method: "POST",
      body: { username: form.get("username"), password: form.get("password") },
    });
    state.token = data.access_token;
    state.user = data.user;
    localStorage.setItem("ros_token", state.token);
    $("#login-error").textContent = "";
    await boot();
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
});

$("#logout").addEventListener("click", logout);
$("#user-admin").addEventListener("click", openUserAdmin);

async function openUserAdmin() {
  if (state.user?.role !== "admin") {
    toast("仅管理员可管理用户", true);
    return;
  }
  let users = [];
  try {
    users = await apiJson("/api/auth/users");
  } catch (err) {
    toast(err.message, true);
    return;
  }
  const roleLabels = { admin: "管理员", manager: "水库管理员", inspector: "巡查员", viewer: "查看" };
  const siteNames = new Map(state.sites.map((site) => [site.id, site.name]));
  const rows = users.map((user) => `<tr>
      <td>${esc(user.username)}</td>
      <td>${esc(user.full_name || "-")}</td>
      <td>${esc(roleLabels[user.role] || user.role)}</td>
      <td>${(user.site_ids || []).map((id) => esc(siteNames.get(id) || `#${id}`)).join("、") || "全部"}</td>
      <td><div class="table-actions">
        <input class="score-input" id="reset-${user.id}" type="password" placeholder="新密码" style="width:110px">
        <button class="ghost" data-reset="${user.id}" data-username="${esc(user.username)}">重置密码</button>
      </div></td>
    </tr>`).join("");
  const siteOptions = state.sites.map((site) => `<option value="${site.id}">${esc(site.name)}</option>`).join("");
  openModal(
    "用户管理",
    `<p class="muted small" style="line-height:1.6">密码至少 10 位，需同时包含字母和数字。角色权限：管理员全部；水库管理员业务写操作/验收/上报；巡查员巡检与处置；查看只读。</p>
     <table><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>水库范围</th><th>重置密码</th></tr></thead><tbody>${rows || '<tr><td colspan="5"><div class="empty">暂无用户</div></td></tr>'}</tbody></table>
     <h3 style="margin-top:18px">新建账号</h3>
     <div class="inline-form">
       <label>账号<input id="new-user-name" placeholder="zhangsan" required></label>
       <label>姓名<input id="new-user-full" placeholder="张三"></label>
       <label>角色<select id="new-user-role">
         <option value="viewer">查看</option><option value="inspector">巡查员</option>
         <option value="manager">水库管理员</option><option value="admin">管理员</option>
       </select></label>
       <label>水库范围<select id="new-user-sites" multiple size="3" style="min-width:150px">${siteOptions}</select></label>
       <label>初始密码<input id="new-user-password" type="password" placeholder="至少10位"></label>
       <button class="primary" id="new-user-save" type="button">创建账号</button>
     </div>
     <p id="user-admin-error" class="error"></p>`,
    (overlay) => {
      overlay.querySelectorAll("[data-reset]").forEach((button) => {
        button.onclick = async () => {
          const input = overlay.querySelector(`#reset-${button.dataset.reset}`);
          const password = input.value;
          if (password.length < 10) {
            overlay.querySelector("#user-admin-error").textContent = "新密码至少 10 位，且需字母和数字";
            return;
          }
          try {
            await apiJson(`/api/auth/users/${button.dataset.reset}/reset-password`, {
              method: "POST",
              body: { new_password: password },
            });
            toast(`已重置 ${button.dataset.username} 的密码`);
            input.value = "";
          } catch (err) {
            overlay.querySelector("#user-admin-error").textContent = err.message;
          }
        };
      });
      overlay.querySelector("#new-user-save").onclick = async () => {
        const siteSelect = overlay.querySelector("#new-user-sites");
        const siteIds = [...siteSelect.selectedOptions].map((option) => Number(option.value));
        try {
          await apiJson("/api/auth/users", {
            method: "POST",
            body: {
              username: overlay.querySelector("#new-user-name").value.trim(),
              password: overlay.querySelector("#new-user-password").value,
              full_name: overlay.querySelector("#new-user-full").value.trim(),
              role: overlay.querySelector("#new-user-role").value,
              site_ids: siteIds,
            },
          });
          toast("账号已创建");
          closeModal();
          openUserAdmin();
        } catch (err) {
          overlay.querySelector("#user-admin-error").textContent = err.message;
        }
      };
    },
  );
}
$("#change-password").addEventListener("click", () => {
  openModal(
    "修改密码",
    `<p class="muted small">密码至少 ${10} 位，需同时包含字母和数字。修改后其他会话需重新登录。</p>
     <label>原密码<input id="pwd-old" type="password" autocomplete="current-password"></label>
     <label>新密码<input id="pwd-new" type="password" autocomplete="new-password"></label>
     <label>确认新密码<input id="pwd-confirm" type="password" autocomplete="new-password"></label>
     <p id="pwd-error" class="error"></p>
     <div class="actions"><button class="primary" id="pwd-save" type="button">保存</button></div>`,
    (overlay) => {
      overlay.querySelector("#pwd-save").onclick = async () => {
        const oldPassword = overlay.querySelector("#pwd-old").value;
        const newPassword = overlay.querySelector("#pwd-new").value;
        const confirm = overlay.querySelector("#pwd-confirm").value;
        const errorEl = overlay.querySelector("#pwd-error");
        if (newPassword !== confirm) {
          errorEl.textContent = "两次输入的新密码不一致";
          return;
        }
        try {
          await apiJson("/api/auth/change-password", {
            method: "POST",
            body: { old_password: oldPassword, new_password: newPassword },
          });
          closeModal();
          toast("密码已修改，请重新登录");
          setTimeout(logout, 800);
        } catch (err) {
          errorEl.textContent = err.message;
        }
      };
    },
  );
});
function logout() {
  void fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  state.token = "";
  state.user = null;
  state.sites = [];
  localStorage.removeItem("ros_token");
  $("#app").classList.add("hidden");
  $("#login").classList.remove("hidden");
}

async function restore() {
  if (!state.token) return;
  try {
    state.user = await apiJson("/api/auth/me");
    await boot();
  } catch (err) {
    // 只有认证失败才清会话；断网时保留 token，恢复网络后可继续/同步
    if (/401|登录已过期|无效凭证|密码已变更/.test(String(err?.message || ""))) {
      logout();
      return;
    }
    const errorEl = $("#login-error");
    if (errorEl) errorEl.textContent = "网络不可用，登录状态已保留；恢复网络后刷新页面";
  }
}

async function boot() {
  if (!state.user) state.user = await apiJson("/api/auth/me");
  state.sites = await apiJson("/api/sites");
  state.siteId = state.siteId || state.sites[0]?.id || null;
  $("#user-box").innerHTML = `<b>${esc(state.user.full_name || state.user.username)}</b>${esc(state.user.role)}`;
  $("#user-admin").classList.toggle("hidden", state.user.role !== "admin");
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  renderSiteSelect();
  if (!state.siteId) {
    renderSiteSetup();
    return;
  }
  await loadStations();
  await renderView(state.view);
  flushInspectionQueue().then((result) => {
    if (result.synced && state.view === "inspection") renderInspection();
  });
}

function renderSiteSetup() {
  viewEl.innerHTML = `
    <div class="panel" style="max-width:720px">
      <h3>首次使用：登记水库</h3>
      <p class="muted small" style="line-height:1.7">当前账号下还没有水库。请先登记一个水库，再录入测站和监测数据。带 * 为必填；其余信息可后续在接口或台账中完善。</p>
      <form id="site-setup-form" class="inline-form">
        <label>水库编码 *<input id="setup-code" placeholder="QS001" required></label>
        <label>水库名称 *<input id="setup-name" placeholder="青山水库" required></label>
        <label>所在地区<input id="setup-region" placeholder="浙江 杭州"></label>
        <label>所在河流<input id="setup-river" placeholder="钱塘江支流"></label>
        <label>工程规模<select id="setup-type">
          <option value="small2">小(2)型</option><option value="small1">小(1)型</option>
          <option value="medium">中型</option><option value="large2">大(2)型</option><option value="large1">大(1)型</option>
        </select></label>
        <label>总库容(万m³)<input id="setup-capacity" type="number" step="0.1"></label>
        <label>汛限水位(m)<input id="setup-flood" type="number" step="0.01"></label>
        <label>坝顶高程(m)<input id="setup-crest" type="number" step="0.01"></label>
        <label>经度<input id="setup-lon" type="number" step="0.000001" placeholder="119.95"></label>
        <label>纬度<input id="setup-lat" type="number" step="0.000001" placeholder="30.25"></label>
        <button class="primary" type="submit">创建水库</button>
      </form>
    </div>`;
  $("#site-setup-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/sites", {
        method: "POST",
        body: {
          code: $("#setup-code").value.trim(),
          name: $("#setup-name").value.trim(),
          region: $("#setup-region").value.trim(),
          river: $("#setup-river").value.trim(),
          reservoir_type: $("#setup-type").value,
          total_capacity: $("#setup-capacity").value ? Number($("#setup-capacity").value) : null,
          flood_limit_level: $("#setup-flood").value ? Number($("#setup-flood").value) : null,
          crest_elevation: $("#setup-crest").value ? Number($("#setup-crest").value) : null,
          lon: $("#setup-lon").value ? Number($("#setup-lon").value) : null,
          lat: $("#setup-lat").value ? Number($("#setup-lat").value) : null,
        },
      });
      toast("水库已创建");
      state.siteId = null;
      await boot();
    } catch (err) {
      toast(err.message, true);
    }
  };
}

function renderSiteSelect() {
  const sel = $("#site-select");
  sel.innerHTML = state.sites.map((s) => `<option value="${s.id}" ${s.id === state.siteId ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  sel.onchange = async () => {
    state.siteId = Number(sel.value);
    await loadStations();
    await renderView(state.view);
  };
}

async function loadStations() {
  state.stations = await apiJson(`/api/stations?site_id=${state.siteId}`);
}

// ---------------- navigation ----------------
const mobileNavToggle = $("#mobile-nav-toggle");
const nav = $("#nav");
function setNavOpen(open) {
  if (!mobileNavToggle || !nav) return;
  nav.classList.toggle("open", open);
  mobileNavToggle.setAttribute("aria-expanded", String(open));
  mobileNavToggle.textContent = open ? "收起功能" : "全部功能";
}
if (mobileNavToggle) mobileNavToggle.onclick = () => setNavOpen(!nav.classList.contains("open"));
nav.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-view]");
  if (!btn) return;
  document.querySelectorAll("#nav button[data-view]").forEach((b) => {
    const active = b === btn;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  state.view = btn.dataset.view;
  btn.scrollIntoView({ block: "nearest", inline: "nearest" });
  setNavOpen(false);
  renderView(state.view);
});
$("#refresh").addEventListener("click", () => renderView(state.view));

const TITLES = {
  overview: ["总览", "水库运行态势"],
  twin: ["数字孪生", "平台实时数据 + 三维示意场景"],
  gis: ["一张图", "离线矢量底图与测点态势"],
  matrix: ["运行管理矩阵", "四全 · 四制 · 四预 · 四管 · 六项机制"],
  risk: ["风险防控", "六项机制 · 危险源 · 研判 · 队伍物资 · 处置闭环"],
  dike: ["堤防运管", "分段台账 · 风险 · 责任人 · 巡查"],
  ops: ["管护运维", "工情资产 · 物业化管护 · 档案鉴定 · 流量"],
  forecast: ["预报预演", "简化水量平衡 · 闸门情景预演 · 非调度依据"],
  knowledge: ["知识库", "制度 · 预案 · 规范 · 检索增强问答"],
  management: ["管理台账", "制度 · 培训 · 资金 · 预案 · 演练"],
  assistant: ["AI 助手", "基于平台数据的问答；未配置大模型也可用"],
  rain: ["雨水情", "水位与雨量过程"],
  safety: ["安全监测", "渗流与变形"],
  alarms: ["预警", "阈值、级别与处置"],
  inspection: ["巡检", "任务、轨迹与隐患闭环"],
  reports: ["报表", "月报、安全汇总与整编报告"],
};

async function renderView(view) {
  document.body.classList.toggle("twin-mode", view === "twin");
  if (view !== "twin") {
    if (twinAuthTimer) {
      clearInterval(twinAuthTimer);
      twinAuthTimer = null;
    }
    twinIframe = null;
  }
  if (view !== "gis" && gisMap) {
    gisMap.remove();
    gisMap = null;
  }
  const [title, sub] = TITLES[view] || ["", ""];
  $("#view-title").textContent = title;
  $("#view-sub").textContent = sub;
  viewEl.innerHTML = `<div class="empty">加载中…</div>`;
  try {
    if (view === "overview") await renderOverview();
    if (view === "twin") renderTwin();
    if (view === "gis") await renderGis();
    if (view === "matrix") await renderMatrix();
    if (view === "risk") await renderRisk();
    if (view === "dike") await renderDike();
    if (view === "ops") await renderOps();
    if (view === "forecast") await renderForecast();
    if (view === "knowledge") await renderKnowledge();
    if (view === "management") await renderManagement();
    if (view === "assistant") renderAssistant();
    if (view === "rain") await renderRain();
    if (view === "safety") await renderSafety();
    if (view === "alarms") await renderAlarms();
    if (view === "inspection") await renderInspection();
    if (view === "reports") await renderReports();
  } catch (err) {
    viewEl.innerHTML = `<div class="panel"><div class="empty">${esc(err.message)}</div></div>`;
  }
}

// ---------------- overview ----------------
async function renderOverview() {
  const q = `site_id=${state.siteId}`;
  const [ov, alarms] = await Promise.all([
    apiJson(`/api/dashboard/overview?${q}`),
    apiJson(`/api/alarms?${q}&status=open&limit=6`),
  ]);
  const levels = ov.alarms_by_level || {};
  const levelBars = [1, 2, 3, 4].map((lv) => {
    const count = levels[String(lv)] || 0;
    const max = Math.max(1, ...Object.values(levels).map(Number));
    return `<div style="display:flex;align-items:center;gap:10px;margin:8px 0">
      ${levelBadge(lv)}
      <div style="flex:1;height:8px;background:#eef2f5;border-radius:999px;overflow:hidden"><i style="display:block;height:100%;width:${(count / max) * 100}%;background:${lv === 1 ? "#c9403a" : lv === 2 ? "#d98b16" : lv === 3 ? "#c9a227" : "#2f5f9e"}"></i></div>
      <b style="width:24px;text-align:right">${count}</b>
    </div>`;
  }).join("");

  const water = ov.latest_water_level;
  const rain = ov.latest_rainfall;
  const rows = alarms.length
    ? alarms.map((a) => `<tr><td>${levelBadge(a.level)}</td><td>${esc(a.message)}</td><td>${fmtTime(a.triggered_at)}</td><td>${alarmStatus(a.status)}</td></tr>`).join("")
    : `<tr><td colspan="4"><div class="empty">当前无未处置预警</div></td></tr>`;

  viewEl.innerHTML = `
    <div class="cards six">
      <div class="card"><div class="label">当前水位</div><div class="value">${water ? water.value.toFixed(2) : "—"}<small>${water ? esc(water.unit) : "m"}</small></div><div class="foot">${water ? esc(water.station_name) + " · " + fmtTime(water.ts) : "暂无数据"}</div></div>
      <div class="card"><div class="label">最新雨量</div><div class="value">${rain ? rain.value.toFixed(1) : "—"}<small>mm</small></div><div class="foot">${rain ? esc(rain.station_name) + " · " + fmtTime(rain.ts) : "暂无数据"}</div></div>
      <div class="card"><div class="label">未闭环预警</div><div class="value" style="color:${ov.open_alarms ? "#c9403a" : "#1f9d63"}">${ov.open_alarms}</div><div class="foot">Ⅰ级 ${levels["1"] || 0} · Ⅱ级 ${levels["2"] || 0} · Ⅲ级 ${levels["3"] || 0}</div></div>
      <div class="card"><div class="label">测站在线</div><div class="value">${ov.online_station_count}<small>/ ${ov.station_count}</small></div><div class="foot">在线率 ${(ov.online_rate * 100).toFixed(0)}%</div></div>
      <div class="card"><div class="label">今日观测</div><div class="value">${ov.measurements_today}</div><div class="foot">条有效记录</div></div>
      <div class="card"><div class="label">巡检待办</div><div class="value" style="color:${ov.inspection_overdue_tasks ? "#c9403a" : "#172b3a"}">${ov.inspection_open_tasks}<small>逾期 ${ov.inspection_overdue_tasks}</small></div><div class="foot">未闭环隐患 ${ov.hazards_open}</div></div>
    </div>
    <div class="grid-2">
      <div class="panel"><h3>未处置预警 <span class="muted">${alarms.length} 条</span></h3>
        <table><thead><tr><th>级别</th><th>内容</th><th>时间</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
      <div class="panel"><h3>预警级别分布</h3>${levelBars}
        <p class="muted small" style="margin-top:14px">阈值规则在「预警」页维护；预警确认与关闭会写入审计日志。</p>
      </div>
    </div>`;
}

// ---------------- management ----------------
const MANAGEMENT_CATEGORIES = { system: "制度", training: "培训", funding: "资金", plan: "预案", drill: "演练" };

function managementStatus(status) {
  const map = { registered: ["ok", "已登记"], expired: ["warn", "已过期"], missing: ["muted", "缺失"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}

async function renderManagement() {
  const records = await apiJson(`/api/management-records?site_id=${state.siteId}`);
  const filter = viewEl.dataset.mgmtCategory || "all";
  const visible = filter === "all" ? records : records.filter((record) => record.category === filter);
  const categoryOptions = Object.entries(MANAGEMENT_CATEGORIES)
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join("");
  const filterOptions = [["all", "全部"], ...Object.entries(MANAGEMENT_CATEGORIES)]
    .map(([value, label]) => `<option value="${value}" ${value === filter ? "selected" : ""}>${label}</option>`)
    .join("");
  const rows = visible.length
    ? visible.map((record) => `<tr>
        <td>${esc(MANAGEMENT_CATEGORIES[record.category] || record.category)}</td>
        <td>${esc(record.title)}</td>
        <td>${managementStatus(record.status)}</td>
        <td>${record.occurred_on || "-"}</td>
        <td>${esc(record.note || "-")}</td>
        <td><button class="danger small-btn" data-delete="${record.id}">删除</button></td>
      </tr>`).join("")
    : `<tr><td colspan="6"><div class="empty">暂无台账记录</div></td></tr>`;

  viewEl.innerHTML = `
    <div class="panel">
      <h3>台账登记 <span class="muted">${records.length} 条</span></h3>
      <form id="mgmt-form" class="mgmt-form">
        <select id="mgmt-category">${categoryOptions}</select>
        <input id="mgmt-title" placeholder="名称，如：水库调度规程" required>
        <select id="mgmt-status">
          <option value="registered">已登记</option>
          <option value="expired">已过期</option>
          <option value="missing">缺失</option>
        </select>
        <input id="mgmt-date" type="date">
        <input id="mgmt-note" placeholder="备注">
        <button class="primary" type="submit" style="width:auto;margin:0">登记</button>
      </form>
      <p class="muted small" style="margin-top:8px">登记制度/培训/资金/预案/演练后，运行管理矩阵页对应项会自动从“未接入”变为“已具备/部分”。</p>
    </div>
    <div class="panel" style="margin-top:16px">
      <div class="toolbar"><label>类别<select id="mgmt-filter">${filterOptions}</select></label><span class="muted small">${visible.length} 条</span></div>
      <table><thead><tr><th>类别</th><th>名称</th><th>状态</th><th>日期</th><th>备注</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;

  $("#mgmt-filter").onchange = (event) => {
    viewEl.dataset.mgmtCategory = event.target.value;
    renderManagement();
  };
  $("#mgmt-form").onsubmit = async (event) => {
    event.preventDefault();
    const title = $("#mgmt-title").value.trim();
    if (!title) return;
    try {
      await apiJson("/api/management-records", {
        method: "POST",
        body: {
          site_id: state.siteId,
          category: $("#mgmt-category").value,
          title,
          status: $("#mgmt-status").value,
          occurred_on: $("#mgmt-date").value || null,
          note: $("#mgmt-note").value.trim(),
        },
      });
      toast("台账已登记");
      renderManagement();
    } catch (err) {
      toast(err.message, true);
    }
  };
  viewEl.querySelectorAll("[data-delete]").forEach((button) => {
    button.onclick = async () => {
      try {
        await apiJson(`/api/management-records/${button.dataset.delete}`, { method: "DELETE" });
        toast("已删除");
        renderManagement();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
}

// ---------------- assistant ----------------
function renderAssistantMessage(message) {
  const mode = message.role === "bot" && message.mode
    ? `<span class="badge ${message.mode === "llm" ? "ok" : "muted"}">${message.mode === "llm" ? "大模型" : "本地数据"}</span>`
    : "";
  const sources = message.sources?.length
    ? `<span class="muted">引用：${message.sources.map((item) => `《${esc(item.title)}》`).join("、")}</span>`
    : "";
  return `<div class="assistant-row ${message.role}">
    <div class="assistant-msg ${message.role}">${esc(message.text)}</div>
    <div class="assistant-meta">${mode} ${sources}${message.error ? ` <span class="error">${esc(message.error)}</span>` : ""}</div>
  </div>`;
}

function renderAssistant() {
  const quick = ["当前水位是多少", "有哪些未闭环预警", "巡检待办情况", "隐患情况", "堤防风险", "六项机制进度", "汛限水位怎么控制"];
  viewEl.innerHTML = `
    <div class="panel assistant-shell">
      <div class="assistant-head">
        <div><h3>AI 助手</h3><p class="muted small">回答基于平台数据；未配置大模型时不会编造未接入能力。</p></div>
        <button class="ghost small-btn" id="assistant-clear">清空对话</button>
      </div>
      <div class="assistant-quick">${quick.map((question) => `<button class="ghost small-btn" data-question="${esc(question)}">${esc(question)}</button>`).join("")}</div>
      <div class="assistant-log" id="assistant-log">${state.assistantLog.map(renderAssistantMessage).join("")}</div>
      <form class="assistant-form" id="assistant-form">
        <input id="assistant-input" placeholder="例如：当前水位是多少？" autocomplete="off">
        <button class="primary" type="submit" style="width:auto;margin:0">发送</button>
      </form>
    </div>`;
  const form = $("#assistant-form");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const input = $("#assistant-input");
    const question = input.value.trim();
    if (!question) return;
    input.value = "";
    await askAssistant(question);
  };
  viewEl.querySelectorAll("[data-question]").forEach((button) => {
    button.onclick = () => askAssistant(button.dataset.question);
  });
  $("#assistant-clear").onclick = () => {
    state.assistantLog = [state.assistantLog[0]];
    renderAssistant();
  };
  setTimeout(() => {
    const log = $("#assistant-log");
    if (log) log.scrollTop = log.scrollHeight;
  }, 40);
}

async function askAssistant(question) {
  state.assistantLog.push({ role: "user", text: question });
  renderAssistant();
  try {
    const result = await apiJson("/api/assistant/ask", {
      method: "POST",
      body: { site_id: state.siteId, question },
    });
    state.assistantLog.push({ role: "bot", text: result.answer, mode: result.mode, error: result.error, sources: result.sources || [] });
  } catch (err) {
    state.assistantLog.push({ role: "bot", text: `请求失败：${err.message}`, mode: "local", error: "" });
  }
  renderAssistant();
}

// ---------------- matrix ----------------
function matrixBadge(status) {
  const map = { ok: ["ok", "已具备"], partial: ["warn", "部分"], gap: ["bad", "未接入"] };
  const [cls, text] = map[status] || ["muted", status];
  return `<span class="badge ${cls}">${text}</span>`;
}

function matrixCard(item) {
  return `<div class="matrix-card" data-status="${esc(item.status || "gap")}">
    <div class="matrix-card-head"><span>${esc(item.label || "")}</span>${matrixBadge(item.status)}</div>
    <div class="matrix-card-value">${esc(item.value ?? "—")}</div>
    <p>${esc(item.note || "")}</p>
  </div>`;
}

async function renderMatrix() {
  const data = await apiJson(`/api/matrix/overview?site_id=${state.siteId}`);
  const s = data.summary;
  const levelText = [1, 2, 3, 4]
    .map((level) => `${level}级 ${s.alarm_by_level[String(level)] || 0}`)
    .join(" · ");
  const responsibilityRows = data.sizhi.responsibilities.map((item) => `<tr>
      <td>${esc(item.role)}</td>
      <td>${esc(item.name)} ${matrixBadge(item.status)}</td>
      <td>${esc(item.title || "-")}</td>
      <td>${esc(item.phone || "-")}</td>
    </tr>`).join("");
  const systemRows = data.sizhi.systems.map((item) => `<div class="matrix-system">
      <span>${esc(item.name)}</span>${matrixBadge(item.status)}
    </div>`).join("");

  viewEl.innerHTML = `
    <div class="cards six">
      <div class="card"><div class="label">测站在线</div><div class="value">${s.station_online}<small>/ ${s.station_total}</small></div><div class="foot">在线率 ${(s.online_rate * 100).toFixed(0)}%</div></div>
      <div class="card"><div class="label">近 24h 观测</div><div class="value">${s.measurement_24h}</div><div class="foot">条有效记录</div></div>
      <div class="card"><div class="label">未闭环预警</div><div class="value" style="color:${s.alarm_open ? "#c9403a" : "#1f9d63"}">${s.alarm_open}</div><div class="foot">${levelText}</div></div>
      <div class="card"><div class="label">未闭环隐患</div><div class="value">${s.hazard_open}</div><div class="foot">已销号 ${s.hazard_closed}</div></div>
      <div class="card"><div class="label">巡检待办</div><div class="value">${s.inspection_open}<small>逾期 ${s.inspection_overdue}</small></div><div class="foot">任务闭环情况</div></div>
      <div class="card"><div class="label">活跃账号</div><div class="value">${s.active_users}</div><div class="foot">角色/权限已建</div></div>
    </div>
    <p class="muted small matrix-note">按《构建现代化水库运行管理矩阵试点水库建设技术要求》的四全/四制/四预/四管组织现有数据；未接入项明确标注，不冒充已建成能力。</p>
    <div class="matrix-grid">
      <section class="panel"><h3>四全管理 <span class="muted">全覆盖 · 全要素 · 全过程 · 全天候</span></h3>
        <div class="matrix-cards">${Object.values(data.siquan).map(matrixCard).join("")}</div>
      </section>
      <section class="panel"><h3>四制（治）体系</h3>
        <table><thead><tr><th>责任角色</th><th>姓名</th><th>职务</th><th>电话</th></tr></thead><tbody>${responsibilityRows}</tbody></table>
        <div class="matrix-systems">${systemRows}</div>
        ${matrixCard(data.sizhi.training)}
      </section>
      <section class="panel"><h3>四预措施</h3>
        <div class="matrix-cards">${Object.values(data.siyu).map(matrixCard).join("")}</div>
      </section>
      <section class="panel"><h3>四管工作</h3>
        <div class="matrix-cards">${Object.values(data.siguan).map(matrixCard).join("")}</div>
      </section>
      <section class="panel" style="grid-column:1/-1"><h3>六项机制</h3>
        <div class="matrix-mechanisms">${data.mechanisms.map((item) => matrixCard({ label: item.name, value: item.value, note: item.note, status: item.status })).join("")}</div>
      </section>
      <section class="panel" style="grid-column:1/-1"><h3>差距清单 <span class="muted">${data.gaps.length} 项</span></h3>
        <ul class="matrix-gaps">${data.gaps.map((gap) => `<li>${esc(gap)}</li>`).join("")}</ul>
      </section>
    </div>`;
}

// ---------------- risk / six mechanisms ----------------
const RISK_CATEGORIES = {
  dam: "大坝", dike: "堤防", spillway: "溢洪道", outlet: "放水设施",
  power: "供电", communication: "通信", fire: "消防", termite: "白蚁", other: "其他",
};
const RESOURCE_CATEGORIES = { team: "应急队伍", material: "应急物资" };
const RESOURCE_STATUSES = { ready: ["ok", "可用"], shortage: ["bad", "短缺"], expired: ["warn", "过期"], unavailable: ["muted", "不可用"] };

async function renderRisk() {
  const [board, sources, resources, disposals] = await Promise.all([
    apiJson(`/api/risk/board?site_id=${state.siteId}`),
    apiJson(`/api/risk/sources?site_id=${state.siteId}`),
    apiJson(`/api/risk/resources?site_id=${state.siteId}`),
    apiJson(`/api/risk/disposals?site_id=${state.siteId}`),
  ]);
  const s = board.summary;
  const editable = canEdit();
  const inspector = ["admin", "manager", "inspector"].includes(state.user?.role);
  const sourceRows = sources.length
    ? sources.map((source) => `<tr>
        <td>${esc(source.code)}</td><td>${esc(source.name)}<div class="muted small">${esc(source.location || "-")}</div></td>
        <td>${esc(RISK_CATEGORIES[source.category] || source.category)}</td>
        <td>${source.likelihood}×${source.consequence}</td>
        <td>${riskBadge(source.risk_level)}</td>
        <td>${riskStatusBadge(source.status)}</td>
        <td>${esc(source.responsible || "-")}</td>
        <td>${fmtDate(source.review_due_at)}</td>
        <td>${inspector && source.status !== "closed" ? `<button class="ghost small-btn" data-dispose="${source.id}" data-title="${esc(source.name)}">登记处置</button>` : ""}</td>
      </tr>`).join("")
    : `<tr><td colspan="9"><div class="empty">暂无危险源，先登记或在巡检中生成隐患</div></td></tr>`;
  const resourceRows = resources.length
    ? resources.map((item) => `<tr>
        <td>${esc(RESOURCE_CATEGORIES[item.category] || item.category)}</td>
        <td>${esc(item.name)}</td><td>${item.quantity} ${esc(item.unit)}</td>
        <td>${esc(item.location || "-")}</td><td>${esc(item.contact || "-")}</td>
        <td>${simpleBadge(item.status, RESOURCE_STATUSES)}</td>
      </tr>`).join("")
    : `<tr><td colspan="6"><div class="empty">暂无应急队伍/物资</div></td></tr>`;
  const disposalRows = disposals.length
    ? disposals.map((item) => `<tr>
        <td>${fmtTime(item.created_at)}</td><td>${esc(item.title)}</td>
        <td>${esc(item.team || "-")}</td><td>${reviewBadge(item.result)}</td>
      </tr>`).join("")
    : `<tr><td colspan="4"><div class="empty">暂无处置记录</div></td></tr>`;

  viewEl.innerHTML = `
    <div class="cards six">
      <div class="card"><div class="label">危险源</div><div class="value">${s.risk_sources}</div><div class="foot">重大 ${s.by_level.major} · 较大 ${s.by_level.high}</div></div>
      <div class="card"><div class="label">已管控/关闭</div><div class="value">${s.controlled}</div><div class="foot">复核超期 ${s.review_overdue}</div></div>
      <div class="card"><div class="label">应急队伍</div><div class="value">${s.teams}</div><div class="foot">物资 ${s.materials} 项</div></div>
      <div class="card"><div class="label">资源短缺</div><div class="value" style="color:${s.resource_shortage ? "#c9403a" : "#1f9d63"}">${s.resource_shortage}</div><div class="foot">需补充/更换</div></div>
      <div class="card"><div class="label">处置记录</div><div class="value">${s.disposals}</div><div class="foot">已解决 ${s.resolved} · 进行中 ${s.ongoing}</div></div>
      <div class="card"><div class="label">未闭环隐患</div><div class="value">${s.hazard_open}</div><div class="foot">研判会商 ${s.reviews} 次</div></div>
    </div>
    <div class="info-banner">风险分级模型：${esc(board.risk_model)}。风险一张图位置在「一张图」页展示；未接入项在差距清单中明示。</div>
    <div class="panel" style="margin-top:16px"><h3>六项机制 <span class="muted">${board.gaps.length} 项差距</span></h3>
      <div class="matrix-mechanisms">${board.mechanisms.map((item) => matrixCard({ label: item.name, value: item.value, note: item.note, status: item.status })).join("")}</div>
    </div>
    ${board.gaps.length ? `<div class="warn-banner"><b>差距清单：</b>${board.gaps.map((gap) => esc(gap)).join("；")}</div>` : ""}
    <div class="section-grid">
      <section class="panel">
        <h3>危险源清单 <span class="muted">${sources.length} 项</span></h3>
        <table><thead><tr><th>编号</th><th>名称/位置</th><th>类别</th><th>L×C</th><th>等级</th><th>状态</th><th>责任人</th><th>复核到期</th><th>操作</th></tr></thead><tbody>${sourceRows}</tbody></table>
        ${editable ? `<form id="risk-form" class="inline-form">
          <label>编号<input id="risk-code" placeholder="FX-07" required></label>
          <label>名称<input id="risk-name" placeholder="危险源名称" required></label>
          <label>类别<select id="risk-category">${Object.entries(RISK_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
          <label>位置<input id="risk-location" placeholder="桩号/部位"></label>
          <label>可能性<select id="risk-l">${[1,2,3,4,5].map((n) => `<option value="${n}" ${n === 2 ? "selected" : ""}>${n}</option>`).join("")}</select></label>
          <label>后果<select id="risk-c">${[1,2,3,4,5].map((n) => `<option value="${n}" ${n === 2 ? "selected" : ""}>${n}</option>`).join("")}</select></label>
          <label>责任人<input id="risk-owner" placeholder="姓名"></label>
          <label>电话<input id="risk-phone" placeholder="手机号"></label>
          <label>复核日期<input id="risk-review" type="date" value="${todayInput()}"></label>
          <label>管控措施<textarea id="risk-control" placeholder="工程/管理/监测措施"></textarea></label>
          <button class="primary" type="submit">登记危险源</button>
        </form>` : ""}
      </section>
      <section class="panel">
        <h3>应急队伍与物资 <span class="muted">${resources.length} 项</span></h3>
        <table><thead><tr><th>类别</th><th>名称</th><th>数量</th><th>位置</th><th>联系人</th><th>状态</th></tr></thead><tbody>${resourceRows}</tbody></table>
        ${editable ? `<form id="resource-form" class="inline-form">
          <label>类别<select id="res-category"><option value="team">应急队伍</option><option value="material">应急物资</option></select></label>
          <label>名称<input id="res-name" placeholder="编织袋/抢险队" required></label>
          <label>数量<input id="res-qty" type="number" step="0.1" value="0" style="width:80px"></label>
          <label>单位<input id="res-unit" value="件" style="width:64px"></label>
          <label>位置<input id="res-location" placeholder="仓库/驻点"></label>
          <label>联系人<input id="res-contact" placeholder="姓名"></label>
          <label>电话<input id="res-phone" placeholder="手机号"></label>
          <label>状态<select id="res-status"><option value="ready">可用</option><option value="shortage">短缺</option><option value="expired">过期</option></select></label>
          <button class="primary" type="submit">登记资源</button>
        </form>` : ""}
      </section>
    </div>
    <div class="panel" style="margin-top:16px"><h3>处置记录 <span class="muted">${disposals.length} 次</span></h3>
      <table><thead><tr><th>时间</th><th>事项</th><th>队伍</th><th>结果</th></tr></thead><tbody>${disposalRows}</tbody></table>
    </div>`;

  const riskForm = $("#risk-form");
  if (riskForm) riskForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/risk/sources", {
        method: "POST",
        body: {
          site_id: state.siteId,
          code: $("#risk-code").value.trim(),
          name: $("#risk-name").value.trim(),
          category: $("#risk-category").value,
          location: $("#risk-location").value.trim(),
          likelihood: Number($("#risk-l").value),
          consequence: Number($("#risk-c").value),
          responsible: $("#risk-owner").value.trim(),
          phone: $("#risk-phone").value.trim(),
          control_measures: $("#risk-control").value.trim(),
          review_due_at: $("#risk-review").value || null,
        },
      });
      toast("危险源已登记");
      renderRisk();
    } catch (err) { toast(err.message, true); }
  };
  const resourceForm = $("#resource-form");
  if (resourceForm) resourceForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/risk/resources", {
        method: "POST",
        body: {
          site_id: state.siteId,
          category: $("#res-category").value,
          name: $("#res-name").value.trim(),
          quantity: Number($("#res-qty").value || 0),
          unit: $("#res-unit").value.trim() || "件",
          location: $("#res-location").value.trim(),
          contact: $("#res-contact").value.trim(),
          phone: $("#res-phone").value.trim(),
          status: $("#res-status").value,
        },
      });
      toast("应急资源已登记");
      renderRisk();
    } catch (err) { toast(err.message, true); }
  };
  viewEl.querySelectorAll("[data-dispose]").forEach((button) => {
    button.onclick = () => {
      const sourceId = Number(button.dataset.dispose);
      openModal(
        `登记处置：${button.dataset.title}`,
        `<label>处置措施<textarea id="disp-action" placeholder="现场采取的措施、投入力量"></textarea></label>
         <label>处置队伍<input id="disp-team" placeholder="队伍名称"></label>
         <label>结果<select id="disp-result"><option value="ongoing">处置中</option><option value="resolved">已解决</option><option value="escalated">已上报</option><option value="failed">处置失败</option></select></label>
         <label>说明<input id="disp-note" placeholder="补充说明"></label>
         <p id="disp-error" class="error"></p>
         <div class="actions"><button class="primary" id="disp-save" type="button">提交处置</button></div>`,
        (overlay) => {
          overlay.querySelector("#disp-save").onclick = async () => {
            try {
              await apiJson("/api/risk/disposals", {
                method: "POST",
                body: {
                  site_id: state.siteId,
                  source_type: "risk",
                  source_id: sourceId,
                  title: button.dataset.title,
                  action: overlay.querySelector("#disp-action").value.trim(),
                  team: overlay.querySelector("#disp-team").value.trim(),
                  result: overlay.querySelector("#disp-result").value,
                  note: overlay.querySelector("#disp-note").value.trim(),
                },
              });
              closeModal();
              toast("处置记录已保存");
              renderRisk();
            } catch (err) {
              overlay.querySelector("#disp-error").textContent = err.message;
            }
          };
        },
      );
    };
  });
}

// ---------------- dike ----------------
async function renderDike() {
  const [segments, summary, risks, points, hazards] = await Promise.all([
    apiJson(`/api/dike/segments?site_id=${state.siteId}`),
    apiJson(`/api/dike/summary?site_id=${state.siteId}`),
    apiJson(`/api/risk/sources?site_id=${state.siteId}&category=dike`),
    apiJson(`/api/inspection/points?site_id=${state.siteId}`),
    apiJson(`/api/inspection/hazards?site_id=${state.siteId}`),
  ]);
  const pointById = new Map(points.map((point) => [point.id, point]));
  const editable = canEdit();
  const segmentRows = segments.length
    ? segments.map((segment) => `<tr>
        <td>${esc(segment.code)}</td>
        <td>${esc(segment.name)}<div class="muted small">${esc(segment.dike_type)} · ${esc(segment.grade)} 级</div></td>
        <td>${esc(segment.start_station)}~${esc(segment.end_station)}<div class="muted small">${segment.length_km} km</div></td>
        <td>${riskBadge(segment.risk_level)}</td>
        <td>${dikeStatusBadge(segment.status)}</td>
        <td>${esc(segment.responsible || "-")}<div class="muted small">${esc(segment.phone || "")}</div></td>
        <td>${fmtTime(segment.last_inspection_at)}<div class="muted small">下次 ${fmtTime(segment.next_inspection_at)}</div></td>
        <td>${esc(pointById.get(segment.inspection_point_id)?.name || "-")}</td>
        <td>${editable ? `<div class="table-actions">
          <button class="ghost" data-dike-status="${segment.id}" data-status="normal">正常</button>
          <button class="ghost" data-dike-status="${segment.id}" data-status="watch">观察</button>
          <button class="danger" data-dike-status="${segment.id}" data-status="abnormal">异常</button>
        </div>` : ""}</td>
      </tr>`).join("")
    : `<tr><td colspan="9"><div class="empty">暂无堤防分段</div></td></tr>`;
  const riskRows = risks.length
    ? risks.map((risk) => `<tr><td>${esc(risk.code)}</td><td>${esc(risk.name)}</td><td>${riskBadge(risk.risk_level)}</td><td>${riskStatusBadge(risk.status)}</td><td>${esc(risk.responsible || "-")}</td><td>${fmtDate(risk.review_due_at)}</td></tr>`).join("")
    : `<tr><td colspan="6"><div class="empty">暂无堤防危险源</div></td></tr>`;
  const openHazards = hazards.filter((hazard) => hazard.status !== "closed");
  const hazardRows = openHazards.length
    ? openHazards.map((hazard) => `<tr><td>${esc(hazard.title)}</td><td>${esc(hazard.severity)}</td><td>${fmtTime(hazard.created_at)}</td></tr>`).join("")
    : `<tr><td colspan="3"><div class="empty">无未闭环隐患</div></td></tr>`;

  viewEl.innerHTML = `
    <div class="cards six">
      <div class="card"><div class="label">堤防分段</div><div class="value">${summary.segment_count}</div><div class="foot">总长 ${summary.total_length_km} km</div></div>
      <div class="card"><div class="label">较大以上风险</div><div class="value" style="color:${summary.by_risk.high + summary.by_risk.major ? "#c9403a" : "#1f9d63"}">${summary.by_risk.high + summary.by_risk.major}</div><div class="foot">重大 ${summary.by_risk.major} · 较大 ${summary.by_risk.high}</div></div>
      <div class="card"><div class="label">巡查超期</div><div class="value" style="color:${summary.inspection_overdue ? "#c9403a" : "#1f9d63"}">${summary.inspection_overdue}</div><div class="foot">近 7 天已巡 ${summary.recently_inspected} 段</div></div>
      <div class="card"><div class="label">巡查覆盖率</div><div class="value">${(summary.coverage_rate * 100).toFixed(0)}<small>%</small></div><div class="foot">按 7 天窗口</div></div>
      <div class="card"><div class="label">堤防危险源</div><div class="value">${summary.risk_source_open}</div><div class="foot">较大以上 ${summary.risk_source_major}</div></div>
      <div class="card"><div class="label">未闭环隐患</div><div class="value">${summary.open_hazards}</div><div class="foot">含全工程隐患</div></div>
    </div>
    ${summary.gaps.length ? `<div class="warn-banner"><b>差距清单：</b>${summary.gaps.map((gap) => esc(gap)).join("；")}</div>` : `<div class="info-banner">堤防台账、责任人、风险与巡查均已登记；现场影像与真实坐标待接入。</div>`}
    <div class="panel" style="margin-top:16px">
      <h3>堤防分段台账 <span class="muted">${segments.length} 段 · ${summary.total_length_km} km</span></h3>
      <table><thead><tr><th>编码</th><th>名称</th><th>桩号/长度</th><th>风险</th><th>状态</th><th>责任人</th><th>巡查</th><th>巡查点</th><th>操作</th></tr></thead><tbody>${segmentRows}</tbody></table>
      ${editable ? `<form id="dike-form" class="inline-form">
        <label>编码<input id="dike-code" placeholder="QS-DK-04" required></label>
        <label>名称<input id="dike-name" placeholder="堤防段名称" required></label>
        <label>起点桩号<input id="dike-start" placeholder="2+200"></label>
        <label>终点桩号<input id="dike-end" placeholder="2+800"></label>
        <label>长度(km)<input id="dike-length" type="number" step="0.01" value="0.6" style="width:84px"></label>
        <label>级别<select id="dike-grade">${[1,2,3,4,5].map((n) => `<option value="${n}" ${n === 5 ? "selected" : ""}>${n} 级</option>`).join("")}</select></label>
        <label>风险<select id="dike-risk"><option value="low">低</option><option value="medium">一般</option><option value="high">较大</option><option value="major">重大</option></select></label>
        <label>状态<select id="dike-status"><option value="normal">正常</option><option value="watch">观察</option><option value="abnormal">异常</option></select></label>
        <label>责任人<input id="dike-owner" placeholder="姓名"></label>
        <label>电话<input id="dike-phone" placeholder="手机号"></label>
        <label>巡查点<select id="dike-point"><option value="">不关联</option>${points.map((point) => `<option value="${point.id}">${esc(point.name)}</option>`).join("")}</select></label>
        <button class="primary" type="submit">登记堤段</button>
      </form>` : ""}
    </div>
    <div class="section-grid equal">
      <section class="panel"><h3>堤防危险源 <span class="muted">${risks.length}</span></h3>
        <table><thead><tr><th>编号</th><th>名称</th><th>等级</th><th>状态</th><th>责任人</th><th>复核</th></tr></thead><tbody>${riskRows}</tbody></table>
      </section>
      <section class="panel"><h3>未闭环隐患 <span class="muted">${openHazards.length}</span></h3>
        <table><thead><tr><th>隐患</th><th>等级</th><th>发现时间</th></tr></thead><tbody>${hazardRows}</tbody></table>
        <p class="muted small" style="margin-top:8px">巡检发现异常会自动生成隐患；堤防巡查点在「巡检」页按路线执行。</p>
      </section>
    </div>`;

  const form = $("#dike-form");
  if (form) form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/dike/segments", {
        method: "POST",
        body: {
          site_id: state.siteId,
          code: $("#dike-code").value.trim(),
          name: $("#dike-name").value.trim(),
          start_station: $("#dike-start").value.trim(),
          end_station: $("#dike-end").value.trim(),
          length_km: Number($("#dike-length").value || 0),
          grade: $("#dike-grade").value,
          risk_level: $("#dike-risk").value,
          status: $("#dike-status").value,
          responsible: $("#dike-owner").value.trim(),
          phone: $("#dike-phone").value.trim(),
          inspection_point_id: $("#dike-point").value ? Number($("#dike-point").value) : null,
        },
      });
      toast("堤防分段已登记");
      renderDike();
    } catch (err) { toast(err.message, true); }
  };
  viewEl.querySelectorAll("[data-dike-status]").forEach((button) => {
    button.onclick = async () => {
      try {
        await apiJson(`/api/dike/segments/${button.dataset.dikeStatus}`, {
          method: "PATCH",
          body: { status: button.dataset.status },
        });
        toast("堤防状态已更新");
        renderDike();
      } catch (err) { toast(err.message, true); }
    };
  });
}

// ---------------- operations ----------------
const ASSET_CATEGORIES = { gate: "闸门/启闭机", power: "供电", communication: "通信", lightning: "防雷", video: "视频", termite: "白蚁防治", civil: "土建", other: "其他" };
const ORDER_CATEGORIES = { repair: "维修", clean: "保洁清淤", mow: "割草", duty: "值守", termite: "白蚁防治", other: "其他" };
const APPRAISAL_CATEGORIES = { registration: "注册登记", appraisal: "安全鉴定", identification: "安全认定", reinforcement: "除险加固", archive: "档案" };

async function renderOps() {
  const [summary, assets, orders, appraisals, discharge, gate, parts, contracts, instruments] = await Promise.all([
    apiJson(`/api/ops/summary?site_id=${state.siteId}`),
    apiJson(`/api/ops/assets?site_id=${state.siteId}`),
    apiJson(`/api/ops/maintenance?site_id=${state.siteId}`),
    apiJson(`/api/ops/appraisals?site_id=${state.siteId}`),
    apiJson(`/api/ops/discharge?site_id=${state.siteId}`),
    apiJson(`/api/ops/gate?site_id=${state.siteId}`),
    apiJson(`/api/ops/spare-parts?site_id=${state.siteId}`),
    apiJson(`/api/ops/contracts?site_id=${state.siteId}`),
    apiJson(`/api/instruments?site_id=${state.siteId}`),
  ]);
  const editable = canEdit();
  const assetRows = assets.length
    ? assets.map((asset) => `<tr>
        <td>${esc(ASSET_CATEGORIES[asset.category] || asset.category)}</td>
        <td>${esc(asset.name)}<div class="muted small">${esc(asset.code)} · ${esc(asset.model || "-")}</div></td>
        <td>${assetStatusBadge(asset.status)}</td>
        <td>${fmtTime(asset.last_check_at)}</td>
        <td>${fmtTime(asset.next_check_at)}</td>
        <td>${esc(asset.responsible || "-")}</td>
        <td>${editable ? `<button class="ghost small-btn" data-asset-check="${asset.id}">登记检查</button>` : ""}</td>
      </tr>`).join("")
    : `<tr><td colspan="7"><div class="empty">暂无工程资产</div></td></tr>`;
  const orderRows = orders.length
    ? orders.map((order) => `<tr>
        <td>${esc(order.code || `#${order.id}`)}</td>
        <td>${esc(ORDER_CATEGORIES[order.category] || order.category)}</td>
        <td>${esc(order.title)}<div class="muted small">${esc(order.assignee || "-")} · 计划 ${fmtTime(order.planned_at)}</div></td>
        <td>${orderStatusBadge(order.status)}</td>
        <td>${order.score ?? "-"}</td>
        <td>${fmtMoney(order.cost)}</td>
        <td><div class="table-actions">
          ${["admin","manager","inspector"].includes(state.user?.role) && ["pending","overdue"].includes(order.status) ? `<button class="ghost" data-order-start="${order.id}">开始</button>` : ""}
          ${editable && order.status !== "done" ? `<input class="score-input" id="score-${order.id}" type="number" min="0" max="100" placeholder="评分"><button class="primary" data-order-complete="${order.id}">验收</button>` : ""}
        </div></td>
      </tr>`).join("")
    : `<tr><td colspan="7"><div class="empty">暂无管护工单</div></td></tr>`;
  const appraisalRows = appraisals.length
    ? appraisals.map((item) => `<tr>
        <td>${esc(APPRAISAL_CATEGORIES[item.category] || item.category)}</td>
        <td>${esc(item.title)}<div class="muted small">${esc(item.organization || "-")}</div></td>
        <td>${item.appraisal_date || "-"}</td><td>${item.valid_until || "-"}</td>
        <td>${esc(item.conclusion || "-")}</td>
      </tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无档案/鉴定记录</div></td></tr>`;
  const partRows = parts.length
    ? parts.map((part) => `<tr>
        <td>${esc(part.name)}<div class="muted small">${esc(part.model || "-")}</div></td>
        <td>${part.quantity} ${esc(part.unit)}</td>
        <td>${part.min_quantity} ${esc(part.unit)}</td>
        <td>${simpleBadge(part.status, { ok: ["ok", "正常"], low: ["bad", "低库存"] })}</td>
        <td>${esc(part.location || "-")}</td>
      </tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无备件库存</div></td></tr>`;
  const contractRows = contracts.length
    ? contracts.map((contract) => `<tr>
        <td>${esc(contract.provider)}<div class="muted small">${esc(contract.contact || "-")} ${esc(contract.phone || "")}</div></td>
        <td>${esc(contract.scope || "-")}</td>
        <td>${contract.end_date || "-"}</td>
        <td>${contract.response_hours} 小时</td>
        <td>${simpleBadge(contract.status, { active: ["ok", "有效"], expiring: ["warn", "临近到期"], expired: ["bad", "已过期"] })}</td>
      </tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无运维/SLA 合同</div></td></tr>`;
  const stationNameById = new Map(state.stations.map((station) => [station.id, station.name]));
  const instrumentRows = instruments.length
    ? instruments.map((item) => `<tr>
        <td>${esc(stationNameById.get(item.station_id) || `#${item.station_id}`)}</td>
        <td>${esc(item.name)}<div class="muted small">${esc(item.model || "-")} · ${esc(item.serial_no || "-")}</div></td>
        <td>${item.last_calibrated_on || "-"}</td>
        <td>${item.calibration_valid_until || "-"}</td>
        <td>${simpleBadge(item.status, { active: ["ok", "有效"], expired: ["bad", "过期"], retired: ["muted", "停用"] })}</td>
        <td>${safeMediaUrl(item.certificate_url) ? `<a href="${esc(safeMediaUrl(item.certificate_url))}" target="_blank" rel="noopener">证书</a>` : `<input type="file" id="cert-${item.id}" accept=".pdf,image/*" style="width:130px;font-size:10px"><button class="ghost small-btn" data-cert="${item.id}">上传</button>`}</td>
      </tr>`).join("")
    : `<tr><td colspan="6"><div class="empty">暂无仪器履历</div></td></tr>`;
  const planRows = (summary.platform_checks.items || []).length
    ? summary.platform_checks.items.map((plan) => `<tr>
        <td>${esc(plan.name)}<div class="muted small">${esc({ daily: "每日", weekly: "每周", monthly: "每月" }[plan.frequency] || plan.frequency)}</div></td>
        <td>${fmtTime(plan.last_run_at)}</td>
        <td>${fmtTime(plan.next_run_at)}</td>
        <td>${plan.status === "active" ? '<span class="badge ok">启用</span>' : '<span class="badge muted">暂停</span>'}</td>
        <td><button class="ghost small-btn" data-plan-run="${plan.id}" data-plan-name="${esc(plan.name)}">登记巡检</button></td>
      </tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无平台巡检计划</div></td></tr>`;
  const runRows = (summary.platform_checks.recent_runs || []).length
    ? summary.platform_checks.recent_runs.map((run) => `<tr>
        <td>${fmtTime(run.run_at)}</td><td>${run.result === "ok" ? '<span class="badge ok">正常</span>' : '<span class="badge warn">发现问题</span>'}</td>
        <td>${run.duration_minutes} 分钟</td><td>${esc(run.findings || "-")}</td>
      </tr>`).join("")
    : `<tr><td colspan="4"><div class="empty">暂无平台巡检记录</div></td></tr>`;
  const healthClass = summary.health_level === "risk" ? "risk" : summary.health_level === "watch" ? "watch" : "";
  const issueList = summary.issues.length
    ? summary.issues.map((issue) => `<li>${esc(issue)}</li>`).join("")
    : `<li>未发现运维问题。</li>`;

  viewEl.innerHTML = `
    <div class="panel">
      <div class="health">
        <div class="health-score ${healthClass}"><b>${summary.health_score}</b><small>运维健康分</small></div>
        <div style="flex:1;min-width:0">
          <h3 style="margin:0 0 6px">运维体检 <span class="muted">${summary.issues.length} 项待处理</span></h3>
          <ul class="issue-list">${issueList}</ul>
        </div>
      </div>
    </div>
    <div class="cards six" style="margin-top:16px">
      <div class="card"><div class="label">闸门开度</div><div class="value">${gate.configured && gate.value !== null ? gate.value.toFixed(1) : "—"}<small>${gate.configured ? "%" : ""}</small></div><div class="foot">${gate.configured ? esc(gate.station_name) + " · " + fmtTime(gate.ts) : "未接入测点"}</div></div>
      <div class="card"><div class="label">推算流量</div><div class="value">${discharge.configured && discharge.flow !== null ? Number(discharge.flow).toFixed(2) : "—"}<small>m³/s</small></div><div class="foot">${discharge.configured ? (discharge.calibrated ? "曲线已率定" : "曲线未率定") : "未配置曲线"}</div></div>
      <div class="card"><div class="label">工程资产</div><div class="value">${summary.assets.total}</div><div class="foot">检查超期 ${summary.assets.check_due}</div></div>
      <div class="card"><div class="label">管护工单</div><div class="value" style="color:${summary.maintenance.overdue ? "#c9403a" : "#1f9d63"}">${summary.maintenance.pending}<small>逾期 ${summary.maintenance.overdue}</small></div><div class="foot">已完成 ${summary.maintenance.done} · 均分 ${summary.maintenance.average_score ?? "-"}</div></div>
      <div class="card"><div class="label">档案/鉴定</div><div class="value">${summary.appraisals.total}</div><div class="foot">临近/已过期 ${summary.appraisals.expiring}</div></div>
      <div class="card"><div class="label">测站离线</div><div class="value" style="color:${summary.stations.offline ? "#c9403a" : "#1f9d63"}">${summary.stations.offline}</div><div class="foot">共 ${summary.stations.total} 个测站</div></div>
    </div>
    <div class="cards four" style="margin-top:14px">
      <div class="card"><div class="label">SLA 目标</div><div class="value">${summary.sla.target_hours ?? "—"}<small>小时</small></div><div class="foot">按有效合同最短响应时限</div></div>
      <div class="card"><div class="label">平均响应</div><div class="value">${summary.sla.average_response_minutes ?? "—"}<small>分钟</small></div><div class="foot">已响应工单 ${summary.sla.responded_orders} 个</div></div>
      <div class="card"><div class="label">SLA 达标率</div><div class="value" style="color:${summary.sla.compliance_rate !== null && summary.sla.compliance_rate < 0.9 ? "#c9403a" : "#1f9d63"}">${summary.sla.compliance_rate === null ? "—" : (summary.sla.compliance_rate * 100).toFixed(0)}<small>%</small></div><div class="foot">达标 ${summary.sla.compliant ?? "—"}/${summary.sla.responded_orders}</div></div>
      <div class="card"><div class="label">平台巡检逾期</div><div class="value" style="color:${summary.platform_checks.overdue ? "#c9403a" : "#1f9d63"}">${summary.platform_checks.overdue}</div><div class="foot">计划 ${summary.platform_checks.total} 项</div></div>
    </div>
    ${discharge.configured && !discharge.calibrated ? `<div class="warn-banner">${esc(discharge.warning || "水位-流量曲线未率定，流量为推算值。")}</div>` : ""}
    <div class="section-grid">
      <section class="panel"><h3>工情与资产台账 <span class="muted">${assets.length}</span></h3>
        <table><thead><tr><th>类别</th><th>名称</th><th>状态</th><th>上次检查</th><th>下次检查</th><th>责任人</th><th>操作</th></tr></thead><tbody>${assetRows}</tbody></table>
        ${editable ? `<form id="asset-form" class="inline-form">
          <label>编码<input id="asset-code" placeholder="ZM-02" required></label>
          <label>名称<input id="asset-name" placeholder="启闭机/通信终端" required></label>
          <label>类别<select id="asset-category">${Object.entries(ASSET_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
          <label>型号<input id="asset-model" placeholder="型号"></label>
          <label>位置<input id="asset-location" placeholder="部位"></label>
          <label>状态<select id="asset-status"><option value="normal">正常</option><option value="fault">故障</option><option value="maintenance">检修</option></select></label>
          <label>责任人<input id="asset-owner" placeholder="姓名"></label>
          <label>电话<input id="asset-phone" placeholder="手机号"></label>
          <button class="primary" type="submit">登记资产</button>
        </form>` : ""}
      </section>
      <section class="panel"><h3>物业化管护 <span class="muted">${orders.length}</span></h3>
        <table><thead><tr><th>工单</th><th>类别</th><th>内容</th><th>状态</th><th>评分</th><th>费用</th><th>操作</th></tr></thead><tbody>${orderRows}</tbody></table>
        <form id="order-form" class="inline-form">
          <label>类别<select id="order-category">${Object.entries(ORDER_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
          <label>标题<input id="order-title" placeholder="排水沟清淤" required></label>
          <label>负责人<input id="order-assignee" placeholder="班组/单位"></label>
          <label>计划时间<input id="order-planned" type="date" value="${todayInput()}"></label>
          <label>预算<input id="order-cost" type="number" step="0.01" placeholder="元" style="width:90px"></label>
          <button class="primary" type="submit">新建工单</button>
        </form>
      </section>
    </div>
    <div class="panel" style="margin-top:16px"><h3>注册登记与安全鉴定 <span class="muted">${appraisals.length}</span></h3>
      <table><thead><tr><th>类别</th><th>名称</th><th>日期</th><th>有效期至</th><th>结论</th></tr></thead><tbody>${appraisalRows}</tbody></table>
      ${editable ? `<form id="appraisal-form" class="inline-form">
        <label>类别<select id="appraisal-category">${Object.entries(APPRAISAL_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
        <label>名称<input id="appraisal-title" placeholder="大坝安全鉴定" required></label>
        <label>鉴定单位<input id="appraisal-org" placeholder="单位"></label>
        <label>日期<input id="appraisal-date" type="date"></label>
        <label>有效期至<input id="appraisal-valid" type="date"></label>
        <label>结论<input id="appraisal-conclusion" placeholder="一类坝/通过"></label>
        <button class="primary" type="submit">登记档案</button>
      </form>` : ""}
    </div>
    <div class="section-grid equal" style="margin-top:16px">
      <section class="panel"><h3>备件库存 <span class="muted">${parts.length} 项 · 低库存 ${summary.spare_parts.low}</span></h3>
        <table><thead><tr><th>备件</th><th>库存</th><th>最低</th><th>状态</th><th>位置</th></tr></thead><tbody>${partRows}</tbody></table>
        ${editable ? `<form id="part-form" class="inline-form">
          <label>名称<input id="part-name" placeholder="渗压计" required></label>
          <label>型号<input id="part-model" placeholder="型号"></label>
          <label>数量<input id="part-qty" type="number" step="0.1" value="0" style="width:76px"></label>
          <label>最低量<input id="part-min" type="number" step="0.1" value="1" style="width:76px"></label>
          <label>单位<input id="part-unit" value="件" style="width:60px"></label>
          <label>位置<input id="part-location" placeholder="备件柜"></label>
          <button class="primary" type="submit">登记备件</button>
        </form>` : ""}
      </section>
      <section class="panel"><h3>运维/SLA 合同 <span class="muted">${contracts.length} 项 · 临近到期 ${summary.contracts.expiring}</span></h3>
        <table><thead><tr><th>服务方</th><th>范围</th><th>到期</th><th>响应</th><th>状态</th></tr></thead><tbody>${contractRows}</tbody></table>
        ${editable ? `<form id="contract-form" class="inline-form">
          <label>服务方<input id="contract-provider" placeholder="运维单位" required></label>
          <label>范围<input id="contract-scope" placeholder="平台巡检/故障响应" style="min-width:180px"></label>
          <label>联系人<input id="contract-contact" placeholder="姓名"></label>
          <label>电话<input id="contract-phone" placeholder="手机号"></label>
          <label>到期日<input id="contract-end" type="date"></label>
          <label>响应(小时)<input id="contract-hours" type="number" min="1" value="24" style="width:80px"></label>
          <button class="primary" type="submit">登记合同</button>
        </form>` : ""}
      </section>
    </div>
    <div class="section-grid equal" style="margin-top:16px">
      <section class="panel"><h3>测点台账与仪器履历 <span class="muted">${instruments.length} 台仪器</span></h3>
        <div class="inline-form" style="border-top:0;padding-top:0;margin-top:0">
          <label>CSV 批量导入<input id="station-csv" type="file" accept=".csv" style="width:210px"></label>
          <label style="flex-direction:row;align-items:center;gap:6px;margin-top:16px"><input id="station-dry" type="checkbox" style="width:auto"> 仅校验</label>
          <button class="primary" id="station-import" type="button">导入测点</button>
          <button class="ghost" id="station-template" type="button">下载模板</button>
        </div>
        <p class="muted small" style="margin:6px 0 10px">CSV 支持新增或按 code 更新；校验失败的行会在结果中列出行号和原因。</p>
        <table><thead><tr><th>测站</th><th>仪器</th><th>上次检定</th><th>有效期至</th><th>状态</th><th>证书</th></tr></thead><tbody>${instrumentRows}</tbody></table>
        ${editable ? `<form id="instrument-form" class="inline-form">
          <label>测站<select id="instrument-station">${state.stations.map((station) => `<option value="${station.id}">${esc(station.name)}</option>`).join("")}</select></label>
          <label>仪器名称<input id="instrument-name" placeholder="雷达水位计" required></label>
          <label>型号<input id="instrument-model" placeholder="RD-800"></label>
          <label>出厂编号<input id="instrument-serial" placeholder="SN-001"></label>
          <label>上次检定<input id="instrument-last" type="date"></label>
          <label>有效期至<input id="instrument-valid" type="date"></label>
          <label>证书编号<input id="instrument-cert" placeholder="JL-2026-001"></label>
          <button class="primary" type="submit">登记仪器</button>
        </form>` : ""}
      </section>
      <section class="panel"><h3>平台巡检计划 <span class="muted">${summary.platform_checks.total} 项 · 逾期 ${summary.platform_checks.overdue}</span></h3>
        <table><thead><tr><th>计划</th><th>上次</th><th>下次</th><th>状态</th><th>操作</th></tr></thead><tbody>${planRows}</tbody></table>
        ${editable ? `<form id="plan-form" class="inline-form">
          <label>名称<input id="plan-name" placeholder="平台周巡检" required></label>
          <label>频率<select id="plan-frequency"><option value="daily">每日</option><option value="weekly" selected>每周</option><option value="monthly">每月</option></select></label>
          <label>检查项<input id="plan-checklist" placeholder="在线率,备份,证书" style="min-width:170px"></label>
          <label>负责人<input id="plan-assignee" placeholder="运维单位"></label>
          <label>下次日期<input id="plan-next" type="date"></label>
          <button class="primary" type="submit">新建计划</button>
        </form>` : ""}
        <h3 style="margin-top:16px">最近巡检记录</h3>
        <table><thead><tr><th>时间</th><th>结果</th><th>耗时</th><th>发现</th></tr></thead><tbody>${runRows}</tbody></table>
      </section>
    </div>
    <div class="section-grid equal">
      <section class="panel"><h3>流量推算</h3>
        <div class="kv-grid">
          <div><span>水位</span><b>${discharge.level ?? "-"} m</b></div>
          <div><span>推算流量</span><b>${discharge.flow ?? "-"} m³/s</b></div>
          <div><span>曲线</span><b>${esc(discharge.curve_name || "未配置")}</b></div>
          <div><span>率定状态</span><b>${discharge.configured ? (discharge.calibrated ? "已率定" : "未率定") : "-"}</b></div>
        </div>
        <p class="muted small" style="margin-top:8px">${discharge.configured ? esc(discharge.formula || "") + "；" + esc(discharge.warning || "曲线已率定，可用于流量推算。") : esc(discharge.warning || "")}</p>
      </section>
      <section class="panel"><h3>档案与运维说明</h3>
        <p class="small muted" style="line-height:1.7">资产覆盖闸门启闭机、供电、通信、防雷、视频、白蚁防治与土建；管护工单覆盖维修、保洁清淤、割草、值守与白蚁防治。视频资产仅登记，GB28181 通道仍需摄像头与流媒体平台接入。流量按水位-流量曲线推算，未率定曲线不得用于计量或调度。</p>
      </section>
    </div>`;

  const orderForm = $("#order-form");
  if (orderForm) orderForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/maintenance", {
        method: "POST",
        body: {
          site_id: state.siteId,
          category: $("#order-category").value,
          title: $("#order-title").value.trim(),
          assignee: $("#order-assignee").value.trim(),
          planned_at: $("#order-planned").value ? `${$("#order-planned").value}T09:00:00` : null,
          cost: $("#order-cost").value ? Number($("#order-cost").value) : null,
        },
      });
      toast("管护工单已创建");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const assetForm = $("#asset-form");
  if (assetForm) assetForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/assets", {
        method: "POST",
        body: {
          site_id: state.siteId,
          code: $("#asset-code").value.trim(),
          name: $("#asset-name").value.trim(),
          category: $("#asset-category").value,
          model: $("#asset-model").value.trim(),
          location: $("#asset-location").value.trim(),
          status: $("#asset-status").value,
          responsible: $("#asset-owner").value.trim(),
          phone: $("#asset-phone").value.trim(),
        },
      });
      toast("资产已登记");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const appraisalForm = $("#appraisal-form");
  if (appraisalForm) appraisalForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/appraisals", {
        method: "POST",
        body: {
          site_id: state.siteId,
          category: $("#appraisal-category").value,
          title: $("#appraisal-title").value.trim(),
          organization: $("#appraisal-org").value.trim(),
          appraisal_date: $("#appraisal-date").value || null,
          valid_until: $("#appraisal-valid").value || null,
          conclusion: $("#appraisal-conclusion").value.trim(),
        },
      });
      toast("档案已登记");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const partForm = $("#part-form");
  if (partForm) partForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/spare-parts", {
        method: "POST",
        body: {
          site_id: state.siteId,
          name: $("#part-name").value.trim(),
          model: $("#part-model").value.trim(),
          quantity: Number($("#part-qty").value || 0),
          min_quantity: Number($("#part-min").value || 0),
          unit: $("#part-unit").value.trim() || "件",
          location: $("#part-location").value.trim(),
        },
      });
      toast("备件已登记");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const contractForm = $("#contract-form");
  if (contractForm) contractForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/contracts", {
        method: "POST",
        body: {
          site_id: state.siteId,
          provider: $("#contract-provider").value.trim(),
          scope: $("#contract-scope").value.trim(),
          contact: $("#contract-contact").value.trim(),
          phone: $("#contract-phone").value.trim(),
          end_date: $("#contract-end").value || null,
          response_hours: Number($("#contract-hours").value || 24),
        },
      });
      toast("运维合同已登记");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const instrumentForm = $("#instrument-form");
  if (instrumentForm) instrumentForm.onsubmit = async (event) => {
    event.preventDefault();
    const stationId = Number($("#instrument-station").value);
    try {
      await apiJson(`/api/stations/${stationId}/instruments`, {
        method: "POST",
        body: {
          site_id: state.siteId,
          station_id: stationId,
          name: $("#instrument-name").value.trim(),
          model: $("#instrument-model").value.trim(),
          serial_no: $("#instrument-serial").value.trim(),
          last_calibrated_on: $("#instrument-last").value || null,
          calibration_valid_until: $("#instrument-valid").value || null,
          certificate_no: $("#instrument-cert").value.trim(),
        },
      });
      toast("仪器履历已登记");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  const importBtn = $("#station-import");
  if (importBtn) importBtn.onclick = async () => {
    const fileInput = $("#station-csv");
    if (!fileInput.files?.length) {
      toast("请先选择 CSV 文件", true);
      return;
    }
    const form = new FormData();
    form.append("file", fileInput.files[0]);
    importBtn.disabled = true;
    importBtn.textContent = "导入中…";
    try {
      const result = await apiJson(`/api/stations/import?site_id=${state.siteId}&dry_run=${$("#station-dry").checked}`, {
        method: "POST",
        body: form,
      });
      if (result.errors?.length) {
        openModal(
          "导入结果",
          `<p class="small">${result.dry_run ? "仅校验" : "已导入"}：新增 ${result.created}，更新 ${result.updated}，失败 ${result.errors.length} 行。</p>
           <table><thead><tr><th>行号</th><th>原因</th></tr></thead><tbody>${result.errors.map((item) => `<tr><td>${item.row}</td><td>${esc(item.message)}</td></tr>`).join("")}</tbody></table>
           <div class="actions"><button class="primary" data-close>关闭</button></div>`,
        );
      } else {
        toast(`${result.dry_run ? "校验通过" : "导入完成"}：新增 ${result.created}，更新 ${result.updated}`);
      }
      if (!result.dry_run) {
        await loadStations();
        renderOps();
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      importBtn.disabled = false;
      importBtn.textContent = "导入测点";
    }
  };
  const templateBtn = $("#station-template");
  if (templateBtn) templateBtn.onclick = async () => {
    try {
      const data = await apiJson("/api/stations/import-template");
      const blob = new Blob([data.content], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = data.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { toast(err.message, true); }
  };
  viewEl.querySelectorAll("[data-cert]").forEach((button) => {
    button.onclick = async () => {
      const input = $(`#cert-${button.dataset.cert}`);
      if (!input?.files?.length) {
        toast("请先选择 PDF 或图片证书", true);
        return;
      }
      const form = new FormData();
      form.append("file", input.files[0]);
      try {
        await apiJson(`/api/instruments/${button.dataset.cert}/certificate`, { method: "POST", body: form });
        toast("检定证书已上传");
        renderOps();
      } catch (err) { toast(err.message, true); }
    };
  });
  const planForm = $("#plan-form");
  if (planForm) planForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/ops/platform-checks", {
        method: "POST",
        body: {
          site_id: state.siteId,
          name: $("#plan-name").value.trim(),
          frequency: $("#plan-frequency").value,
          checklist: $("#plan-checklist").value.split(",").map((item) => item.trim()).filter(Boolean),
          assignee: $("#plan-assignee").value.trim(),
          next_run_at: $("#plan-next").value ? `${$("#plan-next").value}T09:00:00` : null,
        },
      });
      toast("平台巡检计划已创建");
      renderOps();
    } catch (err) { toast(err.message, true); }
  };
  viewEl.querySelectorAll("[data-plan-run]").forEach((button) => {
    button.onclick = () => {
      openModal(
        `登记平台巡检：${button.dataset.planName}`,
        `<label>结果<select id="check-result"><option value="ok">正常</option><option value="issue">发现问题</option></select></label>
         <label>发现问题/处理情况<textarea id="check-findings" placeholder="在线率、备份、证书、告警处理等"></textarea></label>
         <label>耗时（分钟）<input id="check-duration" type="number" min="0" value="15"></label>
         <p id="check-error" class="error"></p>
         <div class="actions"><button class="primary" id="check-save" type="button">保存巡检</button></div>`,
        (overlay) => {
          overlay.querySelector("#check-save").onclick = async () => {
            try {
              await apiJson(`/api/ops/platform-checks/${button.dataset.planRun}/run`, {
                method: "POST",
                body: {
                  result: overlay.querySelector("#check-result").value,
                  findings: overlay.querySelector("#check-findings").value.trim(),
                  duration_minutes: Number(overlay.querySelector("#check-duration").value || 0),
                },
              });
              closeModal();
              toast("平台巡检已登记");
              renderOps();
            } catch (err) {
              overlay.querySelector("#check-error").textContent = err.message;
            }
          };
        },
      );
    };
  });
  viewEl.querySelectorAll("[data-asset-check]").forEach((button) => {
    button.onclick = async () => {
      try {
        await apiJson(`/api/ops/assets/${button.dataset.assetCheck}/check`, { method: "POST" });
        toast("已登记检查");
        renderOps();
      } catch (err) { toast(err.message, true); }
    };
  });
  viewEl.querySelectorAll("[data-order-start]").forEach((button) => {
    button.onclick = async () => {
      try {
        await apiJson(`/api/ops/maintenance/${button.dataset.orderStart}/start`, { method: "POST" });
        toast("工单已开始");
        renderOps();
      } catch (err) { toast(err.message, true); }
    };
  });
  viewEl.querySelectorAll("[data-order-complete]").forEach((button) => {
    button.onclick = async () => {
      const scoreInput = $(`#score-${button.dataset.orderComplete}`);
      try {
        await apiJson(`/api/ops/maintenance/${button.dataset.orderComplete}/complete`, {
          method: "POST",
          body: {
            score: scoreInput?.value ? Number(scoreInput.value) : null,
            acceptance_note: "平台验收",
          },
        });
        toast("工单已验收");
        renderOps();
      } catch (err) { toast(err.message, true); }
    };
  });
}

// ---------------- forecast ----------------
async function renderForecast() {
  const params = state.forecast;
  const forecastQuery = new URLSearchParams({ site_id: state.siteId, hours: params.hours, runoff_coeff: params.coeff });
  if (params.rain !== "") forecastQuery.set("rain_mm", params.rain);
  if (params.outflow !== "") forecastQuery.set("outflow_m3s", params.outflow);
  const [forecastResult, rehearsal] = await Promise.all([
    apiJson(`/api/forecast/reservoir?${forecastQuery}`),
    apiJson(`/api/forecast/rehearsal?site_id=${state.siteId}&gate_pct=${params.gate}&hours=${params.rehearsalHours}`),
  ]);
  const hasForecast = forecastResult.configured;
  const summary = forecastResult.summary || {};
  const points = (forecastResult.series || []).map((item) => ({ ts: item.ts, value: item.level }));
  const rehearsalPoints = (rehearsal.series || []).map((item) => ({ ts: item.ts, value: item.level }));
  const rehearsalSummary = rehearsal.summary || {};

  viewEl.innerHTML = `
    <div class="danger-banner"><b>使用限制：</b>${esc((forecastResult.warnings || []).join(" "))}</div>
    <div class="panel">
      <h3>预报参数 <span class="muted">简化水量平衡外推</span></h3>
      <form id="forecast-form" class="inline-form">
        <label>预见期<select id="fc-hours">${[6,12,24,48,72].map((h) => `<option value="${h}" ${Number(params.hours) === h ? "selected" : ""}>${h} 小时</option>`).join("")}</select></label>
        <label>预报面雨量(mm)<input id="fc-rain" type="number" min="0" step="1" value="${esc(params.rain)}" placeholder="空=实测延续" style="width:110px"></label>
        <label>径流系数<input id="fc-coeff" type="number" min="0" max="1" step="0.05" value="${params.coeff}" style="width:84px"></label>
        <label>出库流量(m³/s)<input id="fc-outflow" type="number" min="0" step="0.1" value="${esc(params.outflow)}" placeholder="空=按曲线" style="width:110px"></label>
        <button class="primary" type="submit">重新计算</button>
      </form>
    </div>
    <div class="cards six" style="margin-top:16px">
      <div class="card"><div class="label">当前水位</div><div class="value">${hasForecast ? forecastResult.current.level.toFixed(2) : "—"}<small>m</small></div><div class="foot">${hasForecast ? esc(forecastResult.current.station) + " · " + fmtTime(forecastResult.current.ts) : "无数据"}</div></div>
      <div class="card"><div class="label">期末水位</div><div class="value">${hasForecast ? summary.final_level.toFixed(2) : "—"}<small>m</small></div><div class="foot">变化 ${hasForecast ? (summary.change >= 0 ? "+" : "") + summary.change.toFixed(2) : "—"} m</div></div>
      <div class="card"><div class="label">最高水位</div><div class="value">${hasForecast ? summary.max_level.toFixed(2) : "—"}<small>m</small></div><div class="foot">汛限 ${forecastResult.thresholds?.flood_limit_level ?? "-"} m</div></div>
      <div class="card"><div class="label">距汛限</div><div class="value">${hasForecast && summary.time_to_flood_limit_h ? summary.time_to_flood_limit_h + " h" : "未触及"}</div><div class="foot">按当前情景</div></div>
      <div class="card"><div class="label">距坝顶</div><div class="value">${hasForecast && summary.time_to_crest_h ? summary.time_to_crest_h + " h" : "未触及"}</div><div class="foot">坝顶 ${forecastResult.thresholds?.crest_elevation ?? "-"} m</div></div>
      <div class="card"><div class="label">体积变化</div><div class="value">${hasForecast ? summary.volume_change_wan_m3 : "—"}<small>万m³</small></div><div class="foot">${hasForecast ? esc(forecastResult.assumptions.rain_source) : "-"}</div></div>
    </div>
    <div class="section-grid">
      <section class="panel"><h3>库水位预报过程 <span class="muted">${hasForecast ? forecastResult.assumptions.hours + " 小时" : ""}</span></h3>
        ${hasForecast ? chart(points, "m") : `<div class="empty">暂无近 6 小时水位数据</div>`}
        <p class="muted small" style="margin-top:8px">阴影带按每小时 ±(0.05+0.012t) m 扩展，仅示意不确定性，不是置信区间。</p>
      </section>
      <section class="panel"><h3>模型假设与阈值</h3>
        ${hasForecast ? `<div class="kv-grid">
          <div><span>集水面积</span><b>${forecastResult.assumptions.catchment_area_km2} km²</b></div>
          <div><span>库面面积</span><b>${forecastResult.assumptions.surface_area_km2} km²</b></div>
          <div><span>径流系数</span><b>${forecastResult.assumptions.runoff_coeff}</b></div>
          <div><span>面雨量</span><b>${forecastResult.assumptions.rain_total_mm} mm</b></div>
          <div><span>基础入库</span><b>${forecastResult.assumptions.base_inflow_m3s} m³/s</b></div>
          <div><span>出库流量</span><b>${forecastResult.assumptions.base_outflow_m3s} m³/s</b></div>
          <div><span>出库来源</span><b>${esc(forecastResult.assumptions.outflow_source)}</b></div>
          <div><span>曲线率定</span><b>${forecastResult.assumptions.curve_calibrated ? "已率定" : "未率定"}</b></div>
          <div><span>死水位</span><b>${forecastResult.thresholds.dead_level} m</b></div>
        </div>` : `<div class="empty">暂无水位观测</div>`}
        <p class="muted small" style="margin-top:8px">模型：${esc(forecastResult.model || "-")}。未考虑区间来水、洪水演进、闸门操作与调度规则。</p>
      </section>
    </div>
    <div class="panel" style="margin-top:16px">
      <h3>闸门情景预演 <span class="muted">非调度依据</span></h3>
      <form id="rehearsal-form" class="inline-form">
        <label>闸门开度(%)<input id="rh-gate" type="number" min="0" max="100" step="5" value="${params.gate}" style="width:90px"></label>
        <label>预演时长<select id="rh-hours">${[6,12,24,48].map((h) => `<option value="${h}" ${Number(params.rehearsalHours) === h ? "selected" : ""}>${h} 小时</option>`).join("")}</select></label>
        <button class="primary" type="submit">运行预演</button>
      </form>
      ${rehearsal.configured ? `
        <div class="cards four" style="margin-top:14px">
          <div class="card"><div class="label">期末水位</div><div class="value">${rehearsalSummary.final_level.toFixed(2)}<small>m</small></div></div>
          <div class="card"><div class="label">水位降幅</div><div class="value">${rehearsalSummary.drop.toFixed(2)}<small>m</small></div></div>
          <div class="card"><div class="label">下泄水量</div><div class="value">${rehearsalSummary.released_wan_m3}<small>万m³</small></div></div>
          <div class="card"><div class="label">起始流量</div><div class="value">${rehearsal.scenario.max_outflow_m3s}<small>m³/s</small></div><div class="foot">${rehearsal.scenario.curve_calibrated ? "曲线已率定" : "曲线未率定"}</div></div>
        </div>
        <div class="forecast-chart">${chart(rehearsalPoints, "m")}</div>
        <div class="warn-banner">${(rehearsal.warnings || []).map((warning) => esc(warning)).join(" ")}</div>
      ` : `<div class="empty">${esc((rehearsal.warnings || ["无法预演"]).join(" "))}</div>`}
    </div>`;

  $("#forecast-form").onsubmit = (event) => {
    event.preventDefault();
    state.forecast = {
      ...state.forecast,
      hours: Number($("#fc-hours").value),
      rain: $("#fc-rain").value,
      coeff: Number($("#fc-coeff").value || 0.55),
      outflow: $("#fc-outflow").value,
    };
    renderForecast();
  };
  $("#rehearsal-form").onsubmit = (event) => {
    event.preventDefault();
    state.forecast = {
      ...state.forecast,
      gate: Number($("#rh-gate").value || 0),
      rehearsalHours: Number($("#rh-hours").value),
    };
    renderForecast();
  };
}

// ---------------- knowledge ----------------
const KNOWLEDGE_CATEGORIES = { regulation: "规范/制度", system: "制度", plan: "预案", drill: "演练", manual: "手册", other: "其他" };

async function renderKnowledge() {
  const docs = await apiJson(`/api/knowledge/docs?site_id=${state.siteId}`);
  let searchResults = [];
  if (state.knowledgeQuery) {
    const search = await apiJson(`/api/knowledge/search?site_id=${state.siteId}&limit=8&q=${encodeURIComponent(state.knowledgeQuery)}`);
    searchResults = search.results || [];
  }
  const editable = canEdit();
  const isAdmin = state.user?.role === "admin";
  const docCards = docs.length
    ? docs.map((doc) => `<div class="doc-card">
        <div class="doc-card-head"><b>${esc(doc.title)}</b><span>${doc.site_id === null ? '<span class="badge l4">全局</span>' : '<span class="badge muted">本站</span>'}</span></div>
        <div class="meta">${esc(KNOWLEDGE_CATEGORIES[doc.category] || doc.category)} · ${esc(doc.source || "来源未登记")} · ${(doc.tags || []).map((tag) => `#${esc(tag)}`).join(" ") || "无标签"}</div>
        <details><summary class="small muted">查看正文（${(doc.content || "").length} 字）</summary><p>${esc(doc.content)}</p></details>
        ${editable && (doc.site_id !== null || isAdmin) ? `<div class="table-actions" style="margin-top:8px"><button class="danger small-btn" data-doc-delete="${doc.id}">删除</button></div>` : ""}
      </div>`).join("")
    : `<div class="empty">知识库为空。登记制度、预案或规范后，AI 助手可检索引用。</div>`;
  const resultCards = state.knowledgeQuery
    ? `<div class="panel" style="margin-bottom:16px"><h3>检索结果 <span class="muted">“${esc(state.knowledgeQuery)}” · ${searchResults.length} 条</span></h3>
        ${searchResults.length ? searchResults.map((item) => `<div class="search-hit"><span class="score">score ${item.score}</span><b>${esc(item.title)}</b><div class="muted small">${esc(KNOWLEDGE_CATEGORIES[item.category] || item.category)} · 命中 ${item.matched_terms} 个词</div><div>${esc(item.content)}</div></div>`).join("") : `<div class="empty">未检索到相关文档</div>`}
      </div>`
    : "";

  viewEl.innerHTML = `
    <div class="info-banner">检索采用中文字符双字切分 + IDF 加权，完全离线；配置 LLM 后会把命中原文作为事实上下文，减少编造。演示文档来源标为“平台演示文档”，不冒充正式规范。</div>
    <div class="panel">
      <h3>知识检索</h3>
      <form id="knowledge-search" class="inline-form">
        <label style="flex:1">问题/关键词<input id="knowledge-query" value="${esc(state.knowledgeQuery)}" placeholder="例如：汛限水位怎么控制？超标准洪水如何处置？" style="width:100%;min-width:260px"></label>
        <button class="primary" type="submit">检索</button>
        <button class="ghost" type="button" id="knowledge-clear">清空</button>
      </form>
    </div>
    ${resultCards}
    <div class="section-grid">
      <section class="panel"><h3>文档库 <span class="muted">${docs.length} 篇</span></h3><div class="doc-list">${docCards}</div></section>
      <section class="panel">
        <h3>登记文档</h3>
        <form id="knowledge-form" class="knowledge-form">
          <label class="small muted">类别<select id="doc-category">${Object.entries(KNOWLEDGE_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
          <label class="small muted">标题<input id="doc-title" placeholder="青山水库调度规程" required></label>
          <label class="small muted">正文<textarea id="doc-content" placeholder="粘贴制度/预案/规范原文，检索与助手引用均基于此正文"></textarea></label>
          <label class="small muted">标签（逗号分隔）<input id="doc-tags" placeholder="调度,汛限水位"></label>
          <label class="small muted">来源<input id="doc-source" placeholder="文件号/发布单位"></label>
          ${isAdmin ? `<label class="knowledge-form-global"><input id="doc-global" type="checkbox"> 全局文档（所有水库可用）</label>` : ""}
          <div class="actions" style="display:flex;gap:8px;margin-top:14px"><button class="primary" type="submit" style="flex:1">登记</button></div>
          <p class="muted small" style="margin-top:8px">提示：只登记有权使用的文本；平台不自动抓取外部资料。</p>
        </form>
      </section>
    </div>`;

  $("#knowledge-search").onsubmit = (event) => {
    event.preventDefault();
    state.knowledgeQuery = $("#knowledge-query").value.trim();
    renderKnowledge();
  };
  $("#knowledge-clear").onclick = () => {
    state.knowledgeQuery = "";
    state.knowledgeResults = [];
    renderKnowledge();
  };
  $("#knowledge-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await apiJson("/api/knowledge/docs", {
        method: "POST",
        body: {
          site_id: isAdmin && $("#doc-global")?.checked ? null : state.siteId,
          category: $("#doc-category").value,
          title: $("#doc-title").value.trim(),
          content: $("#doc-content").value,
          tags: $("#doc-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
          source: $("#doc-source").value.trim(),
        },
      });
      toast("文档已登记");
      state.knowledgeQuery = "";
      renderKnowledge();
    } catch (err) { toast(err.message, true); }
  };
  viewEl.querySelectorAll("[data-doc-delete]").forEach((button) => {
    button.onclick = async () => {
      try {
        await apiJson(`/api/knowledge/docs/${button.dataset.docDelete}`, { method: "DELETE" });
        toast("文档已删除");
        renderKnowledge();
      } catch (err) { toast(err.message, true); }
    };
  });
}

// ---------------- gis ----------------
let gisMap = null;

function toneColorName(tone, value) {
  if (value === null || value === undefined) return "#8b9aa7";
  if (tone === "danger") return "#c9403a";
  if (tone === "warn") return "#d98b16";
  return "#1f9d63";
}

async function renderGis() {
  if (gisMap) {
    gisMap.remove();
    gisMap = null;
  }
  const site = state.sites.find((s) => s.id === state.siteId);
  if (!site) {
    viewEl.innerHTML = `<div class="panel"><div class="empty">请先选择水库</div></div>`;
    return;
  }
  const snapshot = await apiJson(`/api/twin/snapshot?site_id=${state.siteId}&points=2`);
  const [dikes, risks] = await Promise.all([
    apiJson(`/api/dike/segments?site_id=${state.siteId}`).catch(() => []),
    apiJson(`/api/risk/sources?site_id=${state.siteId}`).catch(() => []),
  ]);
  const stationById = new Map(state.stations.map((s) => [s.id, s]));
  const base = [site.lat ?? 30.25, site.lon ?? 119.95];
  const interval = snapshot.stations.length ? (Math.PI * 2) / snapshot.stations.length : 0;
  const positioned = snapshot.stations.map((station, index) => {
    const geo = stationById.get(station.id);
    let lat = geo?.lat ?? base[0];
    let lon = geo?.lon ?? base[1];
    if (Math.abs(lat - base[0]) < 1e-6 && Math.abs(lon - base[1]) < 1e-6) {
      lat += Math.sin(interval * index) * 0.0016;
      lon += Math.cos(interval * index) * 0.0016;
    }
    return { ...station, lat, lon };
  });

  const stationRows = positioned.map((station) => `
    <div class="gis-station" data-station="${station.id}" data-search="${esc(station.name)} ${esc(station.metric_label || station.metric)}">
      <span class="gis-dot" style="background:${toneColorName(station.tone, station.value)}"></span>
      <span class="gis-station-name">${esc(station.name)}<small>${esc(station.metric_label || station.metric)} · ${esc(station.source)}</small></span>
      <span class="gis-station-value">${station.value === null || station.value === undefined ? "—" : Number(station.value).toFixed(station.decimals ?? 2)}<small>${esc(station.unit)}</small></span>
    </div>`).join("");

  const alarmRows = snapshot.alarms.length
    ? snapshot.alarms.map((alarm) => `<div class="gis-alarm">${levelBadge(alarm.level)}<span>${esc(alarm.message)}</span></div>`).join("")
    : `<div class="empty">暂无未闭环预警</div>`;

  viewEl.innerHTML = `
    <div class="gis-layout">
      <div class="gis-main">
        <div class="gis-head"><b>一张图</b><span class="muted small">离线矢量底图 · 测点为示意布点</span></div>
        <div id="gis-map" class="gis-map" role="application" aria-label="水库一张图"></div>
      </div>
      <aside class="gis-side">
        <div class="panel">
          <h3>${esc(site.name)}</h3>
          <div class="gis-kv"><span>编码</span><b>${esc(site.code)}</b></div>
          <div class="gis-kv"><span>地区</span><b>${esc(site.region || "-")}</b></div>
          <div class="gis-kv"><span>汛限水位</span><b>${site.flood_limit_level ?? "-"} m</b></div>
          <div class="gis-kv"><span>坝顶高程</span><b>${site.crest_elevation ?? "-"} m</b></div>
        </div>
        <div class="panel">
          <h3>图层与检索</h3>
          <input id="gis-search" class="gis-search" placeholder="搜索测站 / 堤防 / 危险源">
          <div class="gis-layer-bar">
            <label><input type="checkbox" id="layer-stations" checked> 测站</label>
            <label><input type="checkbox" id="layer-dikes" checked> 堤防</label>
            <label><input type="checkbox" id="layer-risks" checked> 危险源</label>
          </div>
          <p class="gis-nearest">点击地图任意位置，查询最近的测站/堤防/危险源及直线距离（示意分析，非测绘成果）。</p>
        </div>
        <div class="panel"><h3>测点 <span class="muted">${positioned.length}</span></h3><div class="gis-station-list">${stationRows}</div></div>
        <div class="panel"><h3>未闭环预警 <span class="muted">${snapshot.alarms.length}</span></h3><div class="gis-alarm-list">${alarmRows}</div></div>
        <div class="panel"><h3>堤防与危险源 <span class="muted">${dikes.length} 段 / ${risks.length} 项</span></h3>
          <div class="gis-alarm-list">
            ${dikes.length ? dikes.map((dike) => `<div class="gis-alarm" data-search="${esc(dike.name)} ${esc(dike.code)}"><span class="gis-dot" style="background:${dike.risk_level === "major" ? "#c9403a" : dike.risk_level === "high" ? "#d98b16" : "#c9a227"}"></span><span>${esc(dike.name)} · ${esc(dike.responsible || "未登记")}</span></div>`).join("") : ""}
            ${risks.length ? risks.slice(0, 8).map((risk) => `<div class="gis-alarm" data-search="${esc(risk.name)} ${esc(risk.code)}">${riskBadge(risk.risk_level)}<span>${esc(risk.name)}</span></div>`).join("") : ""}
            ${!dikes.length && !risks.length ? '<div class="empty">暂无堤防/危险源数据</div>' : ""}
          </div>
        </div>
      </aside>
    </div>
    <p class="muted small gis-note">底图：Natural Earth 1:50m 省界 + 1:10m 河流/道路/城镇（公共领域），已裁剪到站址周边。现场影像与真实测点坐标待接入；库区与管理范围为示意，不用于调度决策。</p>`;

  if (!window.L) {
    $("#gis-map").innerHTML = `<div class="empty">Leaflet 未加载，请检查 /vendor/leaflet/leaflet.js</div>`;
    return;
  }

  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const map = L.map("gis-map", { zoomControl: true, attributionControl: true, renderer: L.svg() }).setView(base, 12);
  gisMap = map;
  map.invalidateSize();
  map.attributionControl.addAttribution("省界/河流/道路/城镇：Natural Earth（公共领域）");
  L.control.scale({ metric: true, imperial: false, position: "bottomright" }).addTo(map);

  try {
    const [province, local] = await Promise.all([
      fetch("/geo/china-provinces.geojson").then((r) => r.json()),
      fetch("/geo/local-context.geojson").then((r) => r.json()),
    ]);
    L.geoJSON(province, {
      style: { color: "#b9c8d4", weight: 1, fillColor: "#f1f5f8", fillOpacity: 1 },
    }).addTo(map);
    const order = { urban: 0, lake: 1, river: 2, road: 3 };
    const localSorted = {
      ...local,
      features: [...(local.features || [])].sort(
        (a, b) => (order[a.properties?.layer] ?? 9) - (order[b.properties?.layer] ?? 9),
      ),
    };
    L.geoJSON(localSorted, {
      style: (feature) => {
        const layer = feature.properties?.layer;
        if (layer === "urban") return { color: "#e4e9ee", weight: 0, fillColor: "#e8edf1", fillOpacity: 0.9 };
        if (layer === "lake") return { color: "#9cc7dd", weight: 1, fillColor: "#cfe6f2", fillOpacity: 1 };
        if (layer === "river") return { color: "#7fb8d4", weight: 1.6, fillOpacity: 0 };
        if (layer === "road") return { color: "#c9b79a", weight: 1, opacity: 0.85 };
        return {};
      },
      onEachFeature: (feature, layer) => {
        if (feature.properties?.name) layer.bindTooltip(feature.properties.name, { sticky: true });
      },
    }).addTo(map);
  } catch (_) {
    // 底图缺失时仍显示测点，不阻塞业务
  }

  L.circle(base, {
    radius: 2600, color: "#127a9c", weight: 1.2, dashArray: "6 6", fillColor: "#127a9c", fillOpacity: 0.05,
  }).addTo(map).bindTooltip("管理范围示意", { direction: "top" });
  L.circle([base[0] - 0.0014, base[1] + 0.0011], {
    radius: 620, color: "#127a9c", weight: 1, fillColor: "#127a9c", fillOpacity: 0.18,
  }).addTo(map).bindTooltip("库区示意", { direction: "top" });

  const stationLayer = L.layerGroup().addTo(map);
  const dikeLayer = L.layerGroup().addTo(map);
  const riskLayer = L.layerGroup().addTo(map);
  const markerById = new Map();
  const searchItems = [];
  for (const station of positioned) {
    const color = toneColorName(station.tone, station.value);
    const marker = L.circleMarker([station.lat, station.lon], {
      radius: 8, color: "#ffffff", weight: 2, fillColor: color, fillOpacity: 0.95, bubblingMouseEvents: false,
    }).addTo(stationLayer);
    marker.bindTooltip(station.name, { direction: "top", offset: [0, -6] });
    marker.bindPopup(
      `<div class="gis-popup"><b>${esc(station.name)}</b>
        <div>${esc(station.metric_label || station.metric)}：${station.value === null || station.value === undefined ? "—" : Number(station.value).toFixed(station.decimals ?? 2)} ${esc(station.unit)}</div>
        <div class="muted">${esc(station.source)} · ${fmtTime(station.ts)}</div></div>`,
    );
    marker.on("click", () => map.panTo([station.lat, station.lon]));
    markerById.set(station.id, marker);
    searchItems.push({ type: "测站", name: station.name, lat: station.lat, lon: station.lon, marker });
  }

  const extraPoints = [];
  for (const dike of dikes) {
    if (dike.lat === null || dike.lon === null) continue;
    extraPoints.push([dike.lat, dike.lon]);
    const marker = L.circleMarker([dike.lat, dike.lon], {
      radius: 7, color: "#7a5c2e", weight: 2, fillColor: "#c9a227", fillOpacity: 0.85, bubblingMouseEvents: false,
    }).addTo(dikeLayer);
    marker.bindPopup(
      `<div class="gis-popup"><b>${esc(dike.name)}</b><div>堤防 ${esc(dike.code)} · ${dike.length_km} km</div><div>风险：${esc((RISK_LEVELS[dike.risk_level] || [0, dike.risk_level])[1])} · ${esc(dike.responsible || "未登记")}</div></div>`,
    ).bindTooltip(dike.name, { direction: "top" });
    searchItems.push({ type: "堤防", name: dike.name, lat: dike.lat, lon: dike.lon, marker });
  }
  for (const risk of risks) {
    if (risk.lat === null || risk.lon === null) continue;
    extraPoints.push([risk.lat, risk.lon]);
    const color = risk.risk_level === "major" ? "#c9403a" : risk.risk_level === "high" ? "#d98b16" : "#8a6a00";
    const marker = L.circleMarker([risk.lat, risk.lon], {
      radius: 6, color, weight: 2, fillColor: "#fff", fillOpacity: 0.9, bubblingMouseEvents: false,
    }).addTo(riskLayer);
    marker.bindPopup(
      `<div class="gis-popup"><b>${esc(risk.name)}</b><div>${esc(RISK_CATEGORIES[risk.category] || risk.category)} · ${esc((RISK_LEVELS[risk.risk_level] || [0, risk.risk_level])[1])}</div><div class="muted">${esc(risk.location || "")} · ${esc(risk.responsible || "")}</div></div>`,
    ).bindTooltip(risk.name, { direction: "top" });
    searchItems.push({ type: "危险源", name: risk.name, lat: risk.lat, lon: risk.lon, marker });
  }

  const allPoints = positioned.map((station) => [station.lat, station.lon]).concat(extraPoints);
  const bounds = L.latLngBounds(allPoints);
  if (bounds.isValid()) map.fitBounds(bounds.pad(0.9), { maxZoom: 14 });
  else map.setView(base, 13);

  const legend = L.control({ position: "bottomleft" });
  legend.onAdd = () => {
    const div = L.DomUtil.create("div", "gis-legend");
    div.innerHTML = `<b>图层</b>
      <div><i style="background:#1f9d63"></i>测点正常</div>
      <div><i style="background:#d98b16"></i>预警关注</div>
      <div><i style="background:#c9403a"></i>预警严重</div>
      <div><i style="background:#c9a227"></i>堤防分段</div>
      <div><i style="background:#fff;border:1px solid #c9403a"></i>危险源</div>`;
    return div;
  };
  legend.addTo(map);

  viewEl.querySelectorAll(".gis-station").forEach((row) => {
    row.onclick = () => {
      const marker = markerById.get(Number(row.dataset.station));
      if (!marker) return;
      map.setView(marker.getLatLng(), 15);
      marker.openPopup();
    };
  });
  const bindLayer = (selector, layer) => {
    const input = $(selector);
    if (!input) return;
    input.onchange = () => {
      if (input.checked) layer.addTo(map);
      else map.removeLayer(layer);
    };
  };
  bindLayer("#layer-stations", stationLayer);
  bindLayer("#layer-dikes", dikeLayer);
  bindLayer("#layer-risks", riskLayer);

  const searchInput = $("#gis-search");
  if (searchInput) {
    searchInput.oninput = () => {
      const query = searchInput.value.trim().toLowerCase();
      document.querySelectorAll(".gis-station, .gis-alarm[data-search]").forEach((row) => {
        row.style.display = !query || row.innerText.toLowerCase().includes(query) ? "" : "none";
      });
      let first = null;
      searchItems.forEach((item) => {
        const matched = !query || item.name.toLowerCase().includes(query);
        item.marker.setStyle({ opacity: matched ? 1 : 0.12, fillOpacity: matched ? 0.9 : 0.08 });
        if (matched && query && !first) first = item;
      });
      if (first) {
        map.setView([first.lat, first.lon], 15);
        first.marker.openPopup();
      }
    };
  }

  map.on("click", (event) => {
    let nearest = null;
    searchItems.forEach((item) => {
      const distance = haversineKm(
        { lat: event.latlng.lat, lon: event.latlng.lng },
        { lat: item.lat, lon: item.lon },
      );
      if (!nearest || distance < nearest.distance) nearest = { ...item, distance };
    });
    if (!nearest) return;
    L.popup()
      .setLatLng(event.latlng)
      .setContent(
        `<div class="gis-popup"><b>最近对象：${esc(nearest.name)}</b><div>${esc(nearest.type)} · 直线距离 ${nearest.distance.toFixed(2)} km</div><div class="muted">点击地图示意分析，非测绘成果</div></div>`,
      )
      .openOn(map);
  });
  setTimeout(() => map.invalidateSize(), 60);
}

// ---------------- twin ----------------
const TWIN_URL = localStorage.getItem("ros_twin_url") || "http://127.0.0.1:8100/#/plugins/reservoir/reservoir";
let twinIframe = null;
let twinAuthTimer = null;
const twinTokenCache = { token: "", expiresAt: 0, siteId: null };

function twinOrigin() {
  try {
    const url = new URL(TWIN_URL);
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch (_) {
    return null;
  }
}

async function twinAccessToken() {
  if (
    twinTokenCache.token
    && twinTokenCache.siteId === state.siteId
    && twinTokenCache.expiresAt > Date.now() + 30_000
  ) {
    return twinTokenCache.token;
  }
  const issued = await apiJson(`/api/auth/twin-token?site_id=${state.siteId}`);
  twinTokenCache.token = issued.token;
  twinTokenCache.siteId = state.siteId;
  twinTokenCache.expiresAt = Date.now() + Math.max(30, Number(issued.expires_in || 300) - 30) * 1000;
  return issued.token;
}

async function sendTwinAuth() {
  const origin = twinOrigin();
  if (!origin || !twinIframe || !twinIframe.isConnected || !twinIframe.contentWindow) return;
  if (!state.token || !state.siteId) return;
  let token = "";
  try {
    token = await twinAccessToken();
  } catch (_) {
    return;
  }
  twinIframe.contentWindow.postMessage(
    { type: "ros:auth", platformUrl: location.origin, token, siteId: state.siteId },
    origin,
  );
}

function renderTwin() {
  if (!twinOrigin()) {
    viewEl.innerHTML = `<div class="panel"><div class="empty">数字孪生地址不合法，请在 localStorage 的 ros_twin_url 中配置 http(s) 地址。</div></div>`;
    return;
  }
  viewEl.innerHTML = `
    <div class="twin-shell">
      <div class="twin-bar">
        <div><b>数字孪生</b><span class="muted small">平台实时数据 · 三维场景为示意</span></div>
        <div class="twin-actions">
          <span class="badge ${state.token ? "ok" : "muted"}">${state.token ? "已授权" : "未登录"}</span>
          <button class="ghost small-btn" id="twin-reload">重载三维</button>
          <button class="ghost small-btn" id="twin-open">新窗口打开</button>
        </div>
      </div>
      <iframe id="twin-frame" class="twin-frame" src="${esc(TWIN_URL)}" title="水库数字孪生三维场景" referrerpolicy="no-referrer"></iframe>
      <p class="muted small twin-note" title="若页面空白，请先在 TvT.js 基座启动三维服务：npx cross-env FES_ENV=predev fes dev --port 8100">三维场景为程序化示意 · 读数来自平台 API · 未接入点位标注“示意”</p>
    </div>`;
  twinIframe = $("#twin-frame");
  twinIframe.addEventListener("load", () => {
    sendTwinAuth();
    setTimeout(sendTwinAuth, 800);
    setTimeout(sendTwinAuth, 2200);
    setTimeout(sendTwinAuth, 4000);
  });
  if (twinAuthTimer) clearInterval(twinAuthTimer);
  twinAuthTimer = setInterval(sendTwinAuth, 4 * 60 * 1000);
  $("#twin-reload").onclick = () => { twinIframe.src = TWIN_URL; };
  $("#twin-open").onclick = () => window.open(TWIN_URL, "_blank", "noopener");
}

window.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "ros:twin-ready") return;
  const origin = twinOrigin();
  if (!origin || event.origin !== origin || event.source !== twinIframe?.contentWindow) return;
  sendTwinAuth();
});

// ---------------- rain / safety ----------------
async function seriesView(metrics, title, unitDefault, chartOpts = {}) {
  const stations = state.stations.filter((s) => metrics.includes(s.metric));
  if (!stations.length) {
    viewEl.innerHTML = `<div class="panel"><div class="empty">暂无对应测站</div></div>`;
    return;
  }
  const current = Number(viewEl.dataset.stationId) || stations[0].id;
  const station = stations.find((s) => s.id === current) || stations[0];
  const metricList = await apiJson(`/api/stations/${station.id}/metrics`);
  const metric = metricList.find((m) => m.metric === viewEl.dataset.metric)?.metric
    || metricList.find((m) => m.metric === station.metric)?.metric
    || metricList[0]?.metric
    || station.metric;
  const selected = metricList.find((m) => m.metric === metric) || { metric, label: metric, unit: station.unit };
  const data = await apiJson(`/api/dashboard/timeseries?station_id=${station.id}&metric=${encodeURIComponent(metric)}`);
  const [quality, batches] = await Promise.all([
    apiJson(`/api/ingest/quality?station_id=${station.id}&metric=${encodeURIComponent(metric)}&hours=24`),
    apiJson(`/api/ingest/batches?site_id=${state.siteId}&limit=5`),
  ]);
  const unit = data.unit || selected.unit || station.unit || unitDefault;
  const options = stations.map((s) => `<option value="${s.id}" ${s.id === station.id ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  const metricOptions = metricList.length > 1
    ? `<label>指标<select id="metric-pick">${metricList.map((m) => `<option value="${m.metric}" ${m.metric === metric ? "selected" : ""}>${esc(m.label)}（${esc(m.unit)}）</option>`).join("")}</select></label>`
    : "";
  const qualityPanel = `
    <div class="panel" style="margin-top:16px">
      <h3>数据完整性（近 24 小时） <span class="muted">${esc(selected.label)} · 单位 ${esc(quality.unit || unit)} · 采样间隔 ${quality.expected_interval_minutes ?? "-"} 分钟</span></h3>
      <div class="cards four" style="margin-top:8px">
        <div class="card"><div class="label">实际样本</div><div class="value">${quality.count}</div></div>
        <div class="card"><div class="label">应有样本</div><div class="value">${quality.expected}</div></div>
        <div class="card"><div class="label">缺失</div><div class="value" style="color:${quality.missing ? "#c9403a" : "#1f9d63"}">${quality.missing}</div></div>
        <div class="card"><div class="label">缺口段</div><div class="value">${quality.gaps.length}</div></div>
      </div>
      ${quality.gaps.length
        ? `<p class="muted small" style="margin-top:8px">最大缺口：${esc(quality.gaps[0].from)} → ${esc(quality.gaps[0].to)}（${quality.gaps[0].minutes} 分钟）${quality.extra ? ` · 超采样 ${quality.extra} 条` : ""}</p>`
        : `<p class="muted small" style="margin-top:8px">近 24 小时无超过阈值的采样缺口。${quality.extra ? ` · 超采样 ${quality.extra} 条` : ""}</p>`}
    </div>`;
  const batchRows = batches.length
    ? batches.map((batch) => `<tr><td>${esc(batch.batch_id)}</td><td>${batch.accepted}</td><td>${batch.duplicates}</td><td>${fmtTime(batch.created_at)}</td></tr>`).join("")
    : `<tr><td colspan="4"><div class="empty">暂无补传批次</div></td></tr>`;
  viewEl.dataset.stationId = station.id;
  viewEl.dataset.metric = metric;
  viewEl.innerHTML = `
    <div class="toolbar">
      <label>测站<select id="station-pick">${options}</select></label>
      ${metricOptions}
      <span class="muted small">近 7 天 · ${esc(station.manufacturer || "")} ${esc(station.model || "")}</span>
    </div>
    <div class="panel"><h3>${esc(title)} <span class="muted">${esc(station.name)} · ${esc(selected.label)} · 单位 ${esc(unit)}</span></h3>
      ${chart(data.points, unit, chartOpts)}
      ${statLine(data.points, unit)}
    </div>
    ${qualityPanel}
    <div class="panel" style="margin-top:16px">
      <h3>异常值处理 <span class="muted">量程越界 · 突跳 · 长时间不变</span></h3>
      <div class="toolbar">
        <button class="ghost" id="scan-quality" type="button">扫描近 7 天</button>
        <button class="ghost" id="apply-quality" type="button">自动标记为可疑</button>
        <span class="muted small">统计与过程线只使用质量标记为 ok 的数据</span>
      </div>
      <div id="quality-scan-result"><div class="empty">点击“扫描近 7 天”检查异常值；也可在下方直接标记。</div></div>
    </div>
    <div class="panel" style="margin-top:16px"><h3>最近补传批次 <span class="muted">${batches.length}</span></h3>
      <table><thead><tr><th>批次号</th><th>接收</th><th>重复</th><th>时间</th></tr></thead><tbody>${batchRows}</tbody></table>
    </div>`;
  const renderQualityIssues = (result) => {
    const container = $("#quality-scan-result");
    if (!container) return;
    if (!result.issue_count) {
      container.innerHTML = `<div class="empty">近 ${result.hours} 小时未发现规则命中的异常值（扫描 ${result.scanned} 条）。</div>`;
      return;
    }
    const rows = result.issues.slice(0, 40).map((item) => `<tr>
      <td>${fmtTime(item.ts)}</td><td>${esc(item.station_name)}</td><td>${esc(item.metric)}</td>
      <td>${item.value} ${esc(item.unit || "")}</td>
      <td>${simpleBadge(item.quality, { ok: ["ok", "正常"], suspect: ["warn", "可疑"], bad: ["bad", "剔除"] })}</td>
      <td>${item.reasons.map((reason) => esc(reason)).join("；")}</td>
      <td><div class="table-actions">
        <button class="ghost" data-mark="${item.measurement_id}" data-quality="suspect">标可疑</button>
        <button class="danger" data-mark="${item.measurement_id}" data-quality="bad">剔除</button>
      </div></td>
    </tr>`).join("");
    container.innerHTML = `<p class="small muted">命中 ${result.issue_count} 条，显示前 ${Math.min(40, result.issue_count)} 条。规则：${esc(result.rule)}</p>
      <table><thead><tr><th>时间</th><th>测站</th><th>指标</th><th>数值</th><th>质量</th><th>命中原因</th><th>处理</th></tr></thead><tbody>${rows}</tbody></table>`;
    container.querySelectorAll("[data-mark]").forEach((button) => {
      button.onclick = async () => {
        try {
          await apiJson(`/api/measurements/${button.dataset.mark}/quality`, {
            method: "PATCH",
            body: {
              quality: button.dataset.quality,
              note: button.dataset.quality === "bad" ? "人工复核后剔除" : "人工复核标记可疑",
            },
          });
          toast("质量标记已更新");
          renderView(state.view);
        } catch (err) { toast(err.message, true); }
      };
    });
  };
  const scanBtn = $("#scan-quality");
  if (scanBtn) scanBtn.onclick = async () => {
    scanBtn.disabled = true;
    try {
      const result = await apiJson(`/api/quality/scan?site_id=${state.siteId}&hours=168&apply=false`, { method: "POST" });
      renderQualityIssues(result);
    } catch (err) { toast(err.message, true); }
    finally { scanBtn.disabled = false; }
  };
  const applyQualityBtn = $("#apply-quality");
  if (applyQualityBtn) applyQualityBtn.onclick = async () => {
    applyQualityBtn.disabled = true;
    try {
      const result = await apiJson(`/api/quality/scan?site_id=${state.siteId}&hours=168&apply=true`, { method: "POST" });
      toast(`已标记 ${result.applied} 条可疑数据`);
      renderView(state.view);
    } catch (err) { toast(err.message, true); }
    finally { applyQualityBtn.disabled = false; }
  };
  $("#station-pick").onchange = (e) => {
    viewEl.dataset.stationId = e.target.value;
    delete viewEl.dataset.metric;
    renderView(state.view);
  };
  const metricPick = $("#metric-pick");
  if (metricPick) metricPick.onchange = (e) => {
    viewEl.dataset.metric = e.target.value;
    renderView(state.view);
  };
}

const renderRain = () => seriesView(["water_level", "water_level_down", "rainfall"], "雨水情过程线", "m", {});
const renderSafety = () => seriesView(["pore_pressure", "displacement"], "安全监测过程线", "kPa", {});

// ---------------- alarms ----------------
const ALARM_RULE_TYPES = {
  threshold: "阈值",
  rate: "变化率",
  trend: "趋势",
  forecast: "外推预警",
  compound: "复合条件",
};
const ALARM_KIND_LABELS = { threshold: "阈值", rate: "变化率", trend: "趋势", forecast: "外推", compound: "复合" };
const OPERATOR_LABELS = { gt: "＞", ge: "≥", lt: "＜", le: "≤", outside: "区间外", inside: "区间内" };

function ruleCondition(rule) {
  const op = OPERATOR_LABELS[rule.operator] || rule.operator;
  const type = rule.rule_type || "threshold";
  const range = rule.threshold_b != null ? ` ~ ${rule.threshold_b}` : "";
  if (type === "rate") return `变化率 ${op} ${rule.threshold_a}/h（${rule.window_minutes} 分钟）`;
  if (type === "trend") return `斜率 ${op} ${rule.threshold_a}/h（${rule.trend_points} 点）`;
  if (type === "forecast") return `${rule.lead_minutes} 分钟内外推 ${op} ${rule.threshold_a}${range}`;
  if (type === "compound") return `值 ${op} ${rule.threshold_a}${range} 且变化率 ${OPERATOR_LABELS[rule.rate_operator] || rule.rate_operator} ${rule.rate_threshold ?? "-"}/h`;
  return `${op} ${rule.threshold_a}${range}`;
}

const METRIC_LABELS = {
  water_level: "水位",
  water_level_up: "坝上水位",
  water_level_down: "下游水位",
  rainfall: "雨量",
  rainfall_1h: "1小时雨量",
  rainfall_24h: "24小时雨量",
  pore_pressure: "渗压",
  displacement: "位移",
  flow: "流量",
  outflow_total: "总出库流量",
  battery_voltage: "电池电压",
  gate: "闸门开度",
};

function metricLabel(metric) {
  const station = (state.stations || []).find((item) => item.metric === metric);
  return METRIC_LABELS[metric] || station?.metric_label || metric;
}

function alarmKindBadge(kind) {
  const label = ALARM_KIND_LABELS[kind] || kind || "阈值";
  const color = kind === "forecast" ? "background:#eef4ff;color:#2554a6" : kind === "rate" || kind === "trend" ? "background:#fff4e5;color:#9a5b00" : "";
  return `<span class="badge" style="${color}">${esc(label)}</span>`;
}

function openRuleForm() {
  const stations = state.stations || [];
  const stationOptions = stations
    .map((station) => `<option value="${station.id}" data-metric="${esc(station.metric)}">${esc(station.name)}</option>`)
    .join("");
  const defaultMetric = stations[0]?.metric || "water_level";
  const operatorOptions = Object.entries(OPERATOR_LABELS)
    .map(([value, label]) => `<option value="${value}"${value === "ge" ? " selected" : ""}>${label}</option>`)
    .join("");
  const rateOperatorOptions = Object.entries(OPERATOR_LABELS)
    .filter(([value]) => ["gt", "ge", "lt", "le"].includes(value))
    .map(([value, label]) => `<option value="${value}"${value === "ge" ? " selected" : ""}>${label}</option>`)
    .join("");
  openModal(
    "新增预警规则",
    `<form id="rule-form" class="form-grid">
      <label>规则名称<input name="name" required placeholder="如：水位快速上涨"></label>
      <label>测站<select name="station_id">${stationOptions}</select></label>
      <label>指标<input name="metric" value="${esc(defaultMetric)}" required></label>
      <label>规则类型<select name="rule_type">${Object.entries(ALARM_RULE_TYPES).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
      <label>比较符<select name="operator">${operatorOptions}</select></label>
      <label>阈值 / 变化率阈值<input name="threshold_a" type="number" step="any" required></label>
      <label>阈值上限（区间外/内用）<input name="threshold_b" type="number" step="any"></label>
      <label data-kind="rate trend forecast compound">统计窗口（分钟）<input name="window_minutes" type="number" min="1" value="60"></label>
      <label data-kind="trend">趋势点数<input name="trend_points" type="number" min="3" max="100" value="6"></label>
      <label data-kind="forecast">预见期（分钟）<input name="lead_minutes" type="number" min="1" value="60"></label>
      <label data-kind="compound">复合变化率比较符<select name="rate_operator">${rateOperatorOptions}</select></label>
      <label data-kind="compound">复合变化率阈值（/h）<input name="rate_threshold" type="number" step="any"></label>
      <label>级别<select name="level">${[1, 2, 3, 4].map((level) => `<option value="${level}"${level === 3 ? " selected" : ""}>${level} 级</option>`).join("")}</select></label>
      <label>冷却（分钟）<input name="cooldown_minutes" type="number" min="0" value="30"></label>
      <label>升级叫应（分钟，0=关闭）<input name="escalate_minutes" type="number" min="0" value="0"></label>
      <label class="full">消息模板<input name="message_template" value="{station} {metric} 触发预警：{value}"></label>
      <label class="full check"><input type="checkbox" name="suppress_lower" checked> 已有更高级别预警时抑制本条</label>
      <p class="muted small full" style="margin:4px 0 0">变化率/趋势/外推规则需要历史数据；外推为线性趋势，仅用于提前提示，不等同专业洪水预报。</p>
      <div class="actions full"><button type="button" class="ghost" data-close>取消</button><button class="primary" type="submit">保存规则</button></div>
    </form>`,
    (root) => {
      const form = root.querySelector("#rule-form");
      const sync = () => {
        const type = form.rule_type.value;
        form.querySelectorAll("[data-kind]").forEach((element) => {
          element.style.display = element.dataset.kind.split(" ").includes(type) ? "" : "none";
        });
      };
      form.rule_type.onchange = sync;
      sync();
      form.station_id.onchange = () => {
        const option = form.station_id.selectedOptions[0];
        if (option?.dataset.metric) form.metric.value = option.dataset.metric;
      };
      form.onsubmit = async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const num = (key, fallback = null) => {
          const raw = data.get(key);
          return raw === null || raw === "" ? fallback : Number(raw);
        };
        const payload = {
          site_id: state.siteId,
          station_id: num("station_id"),
          metric: String(data.get("metric") || "").trim(),
          operator: data.get("operator"),
          threshold_a: num("threshold_a"),
          threshold_b: num("threshold_b"),
          level: num("level", 3),
          name: String(data.get("name") || "").trim(),
          message_template: String(data.get("message_template") || "").trim() || "{station} {metric} 触发预警：{value}",
          enabled: true,
          cooldown_minutes: num("cooldown_minutes", 30),
          rule_type: data.get("rule_type"),
          window_minutes: num("window_minutes", 60),
          trend_points: num("trend_points", 6),
          lead_minutes: num("lead_minutes", 60),
          rate_operator: data.get("rate_operator") || "ge",
          rate_threshold: num("rate_threshold"),
          suppress_lower: data.get("suppress_lower") === "on",
          escalate_minutes: num("escalate_minutes", 0),
        };
        if (!payload.name || payload.threshold_a === null || Number.isNaN(payload.threshold_a)) {
          toast("请填写规则名称和阈值", true);
          return;
        }
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
          await apiJson("/api/alarm-rules", { method: "POST", body: payload });
          closeModal();
          toast("规则已创建");
          renderAlarms();
        } catch (err) {
          toast(err.message, true);
          button.disabled = false;
        }
      };
    },
  );
}

async function renderAlarms() {
  const [alarms, rules, notifications, channels] = await Promise.all([
    apiJson(`/api/alarms?site_id=${state.siteId}&limit=200`),
    apiJson(`/api/alarm-rules?site_id=${state.siteId}`),
    apiJson(`/api/notifications?site_id=${state.siteId}&limit=20`),
    apiJson(`/api/notifications/channels?site_id=${state.siteId}`),
  ]);
  const canHandle = ["admin", "manager", "inspector"].includes(state.user.role);
  const canClose = ["admin", "manager"].includes(state.user.role);
  const canManage = ["admin", "manager"].includes(state.user.role);
  const alarmRows = alarms.length
    ? alarms.map((a) => `<tr>
        <td>${levelBadge(a.level)}</td>
        <td>${alarmKindBadge(a.trigger_kind)} ${esc(a.message)}
          ${a.projected_value != null ? `<div class="muted small">外推值 ${a.projected_value}${a.projected_at ? ` · ${fmtTime(a.projected_at)}` : ""}</div>` : ""}
          ${a.escalation_count ? `<div class="muted small">已升级叫应 ${a.escalation_count} 次</div>` : ""}</td>
        <td>${a.value}</td>
        <td>${fmtTime(a.triggered_at)}</td><td>${alarmStatus(a.status)}</td>
        <td>${a.status === "open" && canHandle ? `<button class="ghost small-btn" data-action="ack" data-id="${a.id}">确认</button>` : ""}
            ${a.status !== "closed" && canClose ? `<button class="danger small-btn" data-action="close" data-id="${a.id}">关闭</button>` : ""}</td>
      </tr>`).join("")
    : `<tr><td colspan="6"><div class="empty">暂无预警</div></td></tr>`;
  const ruleRows = rules.length
    ? rules.map((r) => `<tr>
        <td>${esc(r.name)}</td>
        <td>${esc(ALARM_RULE_TYPES[r.rule_type] || r.rule_type)}</td>
        <td>${esc(metricLabel(r.metric))}</td>
        <td>${esc(ruleCondition(r))}</td>
        <td>${levelBadge(r.level)}</td>
        <td>${r.cooldown_minutes} 分钟${r.escalate_minutes ? ` · 升级 ${r.escalate_minutes} 分钟` : ""}</td>
        <td>${r.enabled ? '<span class="badge ok">启用</span>' : '<span class="badge muted">停用</span>'}</td>
        <td>${canManage ? `<button class="ghost small-btn" data-rule-toggle="${r.id}" data-enabled="${r.enabled}">${r.enabled ? "停用" : "启用"}</button>` : ""}</td>
      </tr>`).join("")
    : `<tr><td colspan="8"><div class="empty">暂无规则</div></td></tr>`;
  const notificationRows = notifications.length
    ? notifications.map((item) => `<tr><td>${fmtTime(item.created_at)}</td><td>${levelBadge(item.level)}</td><td>${esc(item.channel)}</td><td>${notificationStatus(item.status)}</td><td>${esc(item.error || "-")}</td></tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">未配置叫应通道，或暂无记录</div></td></tr>`;
  viewEl.innerHTML = `
    <div class="panel"><h3>预警列表 <span class="muted">${alarms.length} 条</span></h3>
      <table><thead><tr><th>级别</th><th>内容</th><th>触发值</th><th>时间</th><th>状态</th><th>操作</th></tr></thead><tbody>${alarmRows}</tbody></table>
    </div>
    <div class="panel" style="margin-top:16px"><h3><span>预警规则 <span class="muted">${rules.length} 条</span></span>
      ${canManage ? '<button class="primary small-btn" id="add-rule" style="width:auto;margin:0">新增规则</button>' : ""}</h3>
      <table><thead><tr><th>规则</th><th>类型</th><th>指标</th><th>条件</th><th>级别</th><th>冷却 / 升级</th><th>状态</th><th>操作</th></tr></thead><tbody>${ruleRows}</tbody></table>
      <p class="muted small" style="margin-top:8px">阈值之外支持变化率、趋势斜率、外推预警和复合条件；外推为线性趋势提示，不作为专业洪水预报或调度依据。</p>
    </div>
    <div class="panel" style="margin-top:16px"><h3>叫应通道</h3>
      <div class="channel-grid">
        <div class="channel-card"><b>Webhook ${channels.webhook.configured ? '<span class="badge ok">已配置</span>' : '<span class="badge muted">未配置</span>'}</b>
          类型：${esc(channels.webhook.type || "-")} · 最低级别 ${channels.webhook.min_level}<br>用于企业微信/钉钉/通用 HTTP 网关。
        </div>
        <div class="channel-card"><b>短信 ${channels.sms.configured ? '<span class="badge ok">已配置</span>' : '<span class="badge muted">未配置</span>'}</b>
          通道：${esc(channels.sms.provider || "-")} · 接收人 ${channels.sms.receivers} 人<br>${channels.sms.configured ? `签名 ${esc(channels.sms.sign_name || "-")} · 模板 ${esc(channels.sms.template_code || "-")}` : "配置 SMS_PROVIDER 与网关/阿里云参数后启用。"}
        </div>
      </div>
      ${["admin", "manager"].includes(state.user.role) ? `<form id="sms-test-form" class="inline-form">
        <label style="flex:1">测试短信内容<input id="sms-test-content" value="【测试】水库运行安全平台短信通道测试，收到即表示配置可用。" style="width:100%;min-width:280px"></label>
        <button class="primary" type="submit">发送测试短信</button>
      </form>` : ""}
    </div>
    <div class="panel" style="margin-top:16px"><h3>叫应记录 <span class="muted">${notifications.length}</span></h3>
      <table><thead><tr><th>时间</th><th>级别</th><th>通道</th><th>状态</th><th>说明</th></tr></thead><tbody>${notificationRows}</tbody></table>
      <p class="muted small" style="margin-top:8px">配置 ALARM_WEBHOOK_URL 后，新预警自动推送企业微信/钉钉；未配置时记录为“未发送”，不会伪装成已通知。</p>
    </div>`;
  viewEl.querySelectorAll("button[data-action]").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (btn.dataset.action === "ack") {
          await apiJson(`/api/alarms/${btn.dataset.id}/ack`, { method: "POST" });
          toast("已确认");
        } else {
          await apiJson(`/api/alarms/${btn.dataset.id}/close`, { method: "POST", body: { note: "后台手动关闭" } });
          toast("已关闭");
        }
        renderAlarms();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    };
  });
  viewEl.querySelectorAll("button[data-rule-toggle]").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await apiJson(`/api/alarm-rules/${btn.dataset.ruleToggle}`, {
          method: "PATCH",
          body: { enabled: btn.dataset.enabled !== "true" },
        });
        toast(btn.dataset.enabled === "true" ? "规则已停用" : "规则已启用");
        renderAlarms();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    };
  });
  const addRule = $("#add-rule");
  if (addRule) addRule.onclick = openRuleForm;
  const smsForm = $("#sms-test-form");
  if (smsForm) smsForm.onsubmit = async (event) => {
    event.preventDefault();
    const button = smsForm.querySelector("button");
    button.disabled = true;
    try {
      const result = await apiJson("/api/notifications/sms-test", {
        method: "POST",
        body: { site_id: state.siteId, content: $("#sms-test-content").value.trim() },
      });
      if (result.status === "sent") toast(`测试短信已发送至 ${result.target}`);
      else toast(`发送失败：${result.error || result.status}`, true);
    } catch (err) {
      toast(err.message, true);
    } finally {
      button.disabled = false;
    }
  };
}

// ---------------- inspection ----------------
const INSPECTION_QUEUE_KEY = "ros_inspection_queue_v1";
const INSPECTION_CACHE_KEY = "ros_inspection_cache_v1";

function readInspectionCache() {
  try {
    const value = JSON.parse(localStorage.getItem(INSPECTION_CACHE_KEY) || "null");
    return value && Array.isArray(value.tasks) ? value : null;
  } catch (_) {
    return null;
  }
}
function writeInspectionCache(patch) {
  const current = readInspectionCache() || { recordsByTask: {} };
  const next = { ...current, ...patch, savedAt: new Date().toISOString() };
  next.recordsByTask = { ...(current.recordsByTask || {}), ...(patch.recordsByTask || {}) };
  try {
    localStorage.setItem(INSPECTION_CACHE_KEY, JSON.stringify(next));
  } catch (_) {
    // 缓存失败不影响在线流程
  }
}

function readInspectionQueue() {
  try {
    const value = JSON.parse(localStorage.getItem(INSPECTION_QUEUE_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch (_) {
    return [];
  }
}
function writeInspectionQueue(items) {
  try {
    localStorage.setItem(INSPECTION_QUEUE_KEY, JSON.stringify(items));
    return true;
  } catch (err) {
    console.warn("离线队列写入失败（可能超出 localStorage 配额）", err);
    return false;
  }
}
function isNetworkError(err) {
  return !navigator.onLine || /Failed to fetch|NetworkError|Load failed|fetch failed|网络/i.test(String(err?.message || ""));
}
function readFileAsDataUrl(file) {
  const readRaw = () => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  if (!file.type.startsWith("image/") || file.size <= 800 * 1024) return readRaw();
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    image.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    image.src = url;
  });
}
function dataUrlToBlob(dataUrl) {
  const [meta, data] = dataUrl.split(",");
  const mime = (meta.match(/data:([^;]+)/) || [])[1] || "image/jpeg";
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
function queueInspection(item) {
  const queue = readInspectionQueue();
  queue.push(item);
  return writeInspectionQueue(queue);
}

async function flushInspectionQueue(announce = false) {
  const queue = readInspectionQueue();
  if (!queue.length) return { synced: 0, failed: 0, remaining: 0 };
  if (!navigator.onLine) return { synced: 0, failed: 0, remaining: queue.length };
  let synced = 0;
  let failed = 0;
  const remaining = [];
  for (const item of queue) {
    try {
      let photoUrl = item.photo_url || "";
      if (item.photo_data && !photoUrl) {
        const form = new FormData();
        form.append("file", dataUrlToBlob(item.photo_data), "offline.jpg");
        const uploaded = await apiJson(`/api/inspection/tasks/${item.task_id}/photos`, { method: "POST", body: form });
        photoUrl = uploaded.url;
      }
      await apiJson(`/api/inspection/tasks/${item.task_id}/records`, {
        method: "POST",
        body: {
          point_id: item.point_id,
          status: item.status,
          note: item.note,
          photo_url: photoUrl,
          lon: item.lon ?? null,
          lat: item.lat ?? null,
          recorded_at: item.recorded_at,
          client_uuid: item.client_uuid,
          create_hazard: item.create_hazard === true,
        },
      });
      synced += 1;
    } catch (err) {
      if (isNetworkError(err)) {
        remaining.push(item);
        remaining.push(...queue.slice(queue.indexOf(item) + 1));
        break;
      }
      failed += 1;
      item.last_error = err.message;
      item.attempts = (item.attempts || 0) + 1;
      // 业务错误保留在队列中，避免静默丢失；连续失败仍保留供人工处理
      remaining.push(item);
      console.warn("离线巡检同步失败（已保留在队列）", item, err);
    }
  }
  writeInspectionQueue(remaining);
  if (announce && synced) toast(`已同步 ${synced} 条离线巡检记录`);
  if (announce && failed) toast(`${failed} 条离线记录同步失败，请重新录入`, true);
  return { synced, failed, remaining: remaining.length };
}

window.addEventListener("online", async () => {
  const result = await flushInspectionQueue(true);
  if (result.synced && state.view === "inspection") renderInspection();
});

function openQrScanner(_task, routePoints) {
  openModal(
    "扫码定位巡检点",
    `<p class="qr-hint">将巡检点二维码放入画面；浏览器不支持自动识别时可手动输入二维码内容或点位编码（如 P-07）。</p>
     <video id="qr-video" class="qr-video" playsinline muted></video>
     <label>二维码内容 / 点位编码<input id="qr-token" placeholder="QS001-P-07 或 P-07"></label>
     <p id="qr-error" class="error"></p>
     <div class="actions"><button class="primary" id="qr-resolve" type="button">定位</button><button class="ghost" id="qr-stop" type="button">停止摄像头</button></div>`,
    (overlay) => {
      const video = overlay.querySelector("#qr-video");
      const statusEl = overlay.querySelector("#qr-error");
      let stream = null;
      let timer = null;
      const stop = () => {
        if (timer) clearInterval(timer);
        timer = null;
        if (stream) stream.getTracks().forEach((track) => track.stop());
        stream = null;
        if (video) video.srcObject = null;
      };
      const selectPoint = async (input) => {
        const raw = String(input || "").trim();
        if (!raw) return;
        const site = state.sites.find((item) => item.id === state.siteId);
        try {
          let point;
          try {
            point = await apiJson(`/api/inspection/points/qr/${encodeURIComponent(raw)}`);
          } catch (err) {
            if (site && !raw.startsWith(`${site.code}-`)) {
              point = await apiJson(`/api/inspection/points/qr/${encodeURIComponent(`${site.code}-${raw}`)}`);
            } else {
              throw err;
            }
          }
          if (!routePoints.some((item) => item.id === point.id)) {
            throw new Error("该巡检点不在当前任务路线内");
          }
          const select = $("#rec-point");
          if (select) select.value = String(point.id);
          closeModal();
          toast(`已定位：${point.name}`);
        } catch (err) {
          statusEl.textContent = err.message;
        }
      };
      overlay.querySelector("#qr-resolve").onclick = () => selectPoint(overlay.querySelector("#qr-token").value);
      overlay.querySelector("#qr-token").addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          selectPoint(event.target.value);
        }
      });
      overlay.querySelector("#qr-stop").onclick = stop;
      (async () => {
        try {
          if (!navigator.mediaDevices?.getUserMedia) {
            statusEl.textContent = "当前环境不支持摄像头，请手动输入二维码内容";
            return;
          }
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
          video.srcObject = stream;
          await video.play();
          if ("BarcodeDetector" in window) {
            const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
            timer = setInterval(async () => {
              try {
                const codes = await detector.detect(video);
                if (codes.length) {
                  stop();
                  await selectPoint(codes[0].rawValue);
                }
              } catch (_) {
                /* 识别帧失败继续 */
              }
            }, 650);
          } else {
            statusEl.textContent = "浏览器不支持自动识别，请手动输入二维码内容";
          }
        } catch (err) {
          statusEl.textContent = `摄像头不可用：${err.message}，可手动输入`;
        }
      })();
      return stop;
    },
  );
}


async function renderInspection() {
  let tasks;
  let routes;
  let points;
  let hazards;
  let offlineMode = false;
  try {
    [tasks, routes, points, hazards] = await Promise.all([
      apiJson(`/api/inspection/tasks?site_id=${state.siteId}`),
      apiJson(`/api/inspection/routes?site_id=${state.siteId}`),
      apiJson(`/api/inspection/points?site_id=${state.siteId}`),
      apiJson(`/api/inspection/hazards?site_id=${state.siteId}`),
    ]);
    writeInspectionCache({ tasks, routes, points, hazards });
  } catch (err) {
    const cache = readInspectionCache();
    if (!cache || !isNetworkError(err)) throw err;
    tasks = cache.tasks;
    routes = cache.routes || [];
    points = cache.points || [];
    hazards = cache.hazards || [];
    offlineMode = true;
  }
  const current = tasks.find((t) => t.id === state.taskId) || tasks[0];
  if (current) state.taskId = current.id;
  const route = routes.find((r) => r.id === current?.route_id);
  let records = [];
  if (current) {
    try {
      records = await apiJson(`/api/inspection/tasks/${current.id}/records`);
      writeInspectionCache({ recordsByTask: { [current.id]: records } });
    } catch (err) {
      const cache = readInspectionCache();
      if (!cache || !isNetworkError(err)) throw err;
      records = cache.recordsByTask?.[current.id] || [];
      offlineMode = true;
    }
  }
  const recordedPointIds = new Set(records.map((r) => r.point_id));
  const routePoints = (route?.point_ids || []).map((id) => points.find((p) => p.id === id)).filter(Boolean);
  const progress = routePoints.length ? Math.round((recordedPointIds.size / routePoints.length) * 100) : 0;
  const queue = readInspectionQueue();

  const taskCards = tasks.length
    ? tasks.map((t) => `<div class="task ${t.id === current?.id ? "active" : ""}" data-task="${t.id}">
        <div class="row"><span class="title">${esc({ daily: "日常巡查", annual: "年度检查", flood: "汛期特别检查" }[t.type] || t.type)}</span>${taskStatus(t.status)}</div>
        <div class="meta">负责人 ${esc(t.assignee || "-")} · 截止 ${fmtTime(t.due_at)}</div>
      </div>`).join("")
    : `<div class="empty">暂无巡检任务</div>`;

  const pointChips = routePoints.map((p) => {
    const rec = records.filter((r) => r.point_id === p.id).slice(-1)[0];
    const cls = rec ? (rec.status === "normal" ? "done" : "abnormal") : "";
    return `<span class="point ${cls}" title="${esc(p.qr_token)}">${esc(p.name)}${rec ? " · " + (rec.status === "normal" ? "正常" : "异常") : ""}</span>`;
  }).join("");

  const recordRows = records.length
    ? records.map((r) => {
        const p = points.find((x) => x.id === r.point_id);
        const photoUrl = safeMediaUrl(r.photo_url);
        return `<tr><td>${esc(p?.name || r.point_id)}</td><td>${r.status === "normal" ? '<span class="badge ok">正常</span>' : '<span class="badge bad">异常</span>'}</td><td>${esc(r.note)}</td><td>${photoUrl ? `<a href="${esc(photoUrl)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(photoUrl)}" alt="巡检照片"></a>` : "-"}</td><td>${fmtTime(r.recorded_at)}</td><td>${esc(r.recorded_by)}</td></tr>`;
      }).join("")
    : `<tr><td colspan="6"><div class="empty">尚无巡检记录</div></td></tr>`;

  const hazardRows = hazards.length
    ? hazards.map((h) => `<tr><td>${esc(h.title)}</td><td>${esc(h.severity)}</td><td>${esc(h.status)}</td><td>${fmtTime(h.created_at)}</td>
        <td>${h.status !== "closed" && ["admin", "manager"].includes(state.user.role) ? `<button class="ghost small-btn" data-hazard="${h.id}">销号</button>` : ""}</td></tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无隐患</div></td></tr>`;

  const canRecord = current && current.status !== "done" && ["admin", "manager", "inspector"].includes(state.user.role);
  const pointOptions = routePoints.filter((p) => !recordedPointIds.has(p.id)).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  const cacheSavedAt = readInspectionCache()?.savedAt;
  const geoRecords = records
    .filter((record) => record.lon !== null && record.lat !== null)
    .sort((a, b) => new Date(a.recorded_at) - new Date(b.recorded_at));
  const trackPoints = geoRecords.map((record) => ({
    lon: Number(record.lon),
    lat: Number(record.lat),
    status: record.status,
    ts: record.recorded_at,
    name: points.find((point) => point.id === record.point_id)?.name || "",
  }));
  const trackKm = trackPoints.slice(1).reduce((sum, point, index) => sum + haversineKm(trackPoints[index], point), 0);
  const trackMinutes = geoRecords.length > 1
    ? Math.max(0, Math.round((new Date(geoRecords[geoRecords.length - 1].recorded_at) - new Date(geoRecords[0].recorded_at)) / 60000))
    : 0;

  viewEl.innerHTML = `
    ${offlineMode ? `<div class="queue-banner"><span>当前离线，正在使用 ${fmtTime(cacheSavedAt)} 缓存的任务数据；提交的巡检记录会暂存并在联网后自动同步。</span></div>` : ""}
    ${queue.length ? `<div class="queue-banner"><span>有 ${queue.length} 条离线巡检记录待同步${navigator.onLine ? "" : "（当前离线）"}，联网后自动上传；同一记录使用幂等键，不会重复入库。</span><button class="ghost small-btn" id="sync-queue">立即同步</button></div>` : ""}
    <div class="grid-2-equal">
      <div class="panel"><h3>巡检任务</h3><div class="task-list">${taskCards}</div></div>
      <div class="panel">
        <h3>任务详情 <span class="muted">${current ? taskStatus(current.status) : ""}</span></h3>
        ${current ? `
          <div class="small muted">路线：${esc(route?.name || "-")} · 截止 ${fmtTime(current.due_at)}</div>
          <div class="progress"><i style="width:${progress}%"></i></div>
          <div class="small muted" style="margin-top:6px">点位完成 ${recordedPointIds.size}/${routePoints.length} · 支持离线暂存与扫码定位</div>
          <div class="point-list">${pointChips || '<span class="muted small">路线无点位</span>'}</div>
          ${current.status === "pending" ? `<button class="primary" style="width:auto;margin-top:14px" id="start-task">开始任务</button>` : ""}
          ${canRecord && pointOptions ? `<div class="form-row">
              <select id="rec-point">${pointOptions}</select>
              <select id="rec-status"><option value="normal">正常</option><option value="abnormal">异常</option></select>
              <input id="rec-note" placeholder="现场情况说明">
              <input id="rec-photo" type="file" accept="image/*" capture="environment" aria-label="上传现场照片">
              <button class="ghost" style="width:auto;margin:0" id="scan-qr" type="button">扫码定位</button>
              <button class="primary" style="width:auto;margin:0" id="save-record">提交记录</button>
            </div>` : ""}
        ` : '<div class="empty">暂无任务</div>'}
      </div>
    </div>
    <div class="grid-2-equal" style="margin-top:16px">
      <div class="panel"><h3>巡检记录</h3>
        <table><thead><tr><th>点位</th><th>结果</th><th>说明</th><th>照片</th><th>时间</th><th>记录人</th></tr></thead><tbody>${recordRows}</tbody></table>
      </div>
      <div class="panel"><h3>隐患台账</h3>
        <table><thead><tr><th>隐患</th><th>等级</th><th>状态</th><th>发现时间</th><th>操作</th></tr></thead><tbody>${hazardRows}</tbody></table>
      </div>
    </div>
    <div class="panel" style="margin-top:16px">
      <h3>巡查轨迹 <span class="muted">${geoRecords.length} 个定位点</span></h3>
      ${geoRecords.length ? `
        ${trackSvg(trackPoints)}
        <div class="cards four" style="margin-top:10px">
          <div class="card"><div class="label">轨迹点</div><div class="value">${geoRecords.length}</div></div>
          <div class="card"><div class="label">累计里程</div><div class="value">${trackKm.toFixed(2)}<small>km</small></div></div>
          <div class="card"><div class="label">时间跨度</div><div class="value">${trackMinutes}<small>分钟</small></div></div>
          <div class="card"><div class="label">异常点</div><div class="value" style="color:${geoRecords.some((record) => record.status !== "normal") ? "#c9403a" : "#1f9d63"}">${geoRecords.filter((record) => record.status !== "normal").length}</div></div>
        </div>
        <p class="muted small" style="margin-top:8px">轨迹由移动端提交记录时采集的坐标绘制，仅用于巡查过程佐证；未取得定位授权的记录不计入轨迹。</p>
      ` : `<div class="empty">暂无带坐标的巡查记录。移动端授权定位后，提交记录会自动保存坐标并在此还原轨迹。</div>`}
    </div>`;

  viewEl.querySelectorAll("[data-task]").forEach((el) => {
    el.onclick = () => { state.taskId = Number(el.dataset.task); renderInspection(); };
  });
  const startBtn = $("#start-task");
  if (startBtn) startBtn.onclick = async () => {
    try { await apiJson(`/api/inspection/tasks/${current.id}/start`, { method: "POST" }); toast("任务已开始"); renderInspection(); }
    catch (err) { toast(err.message, true); }
  };
  const saveBtn = $("#save-record");
  if (saveBtn) saveBtn.onclick = async () => {
    const pointId = Number($("#rec-point").value);
    const point = points.find((p) => p.id === pointId);
    const status = $("#rec-status").value;
    const note = $("#rec-note").value.trim();
    const photoInput = $("#rec-photo");
    const clientUuid = uuid();
    const recordedAt = new Date().toISOString();
    saveBtn.textContent = "定位中…";
    const location = await currentLocation();
    const baseItem = {
      client_uuid: clientUuid,
      site_id: state.siteId,
      task_id: current.id,
      point_id: pointId,
      point_name: point?.name || "巡检点",
      status,
      note,
      lon: location?.lon ?? null,
      lat: location?.lat ?? null,
      photo_url: "",
      create_hazard: status === "abnormal",
      recorded_at: recordedAt,
    };
    let photoUrl = "";
    let photoData = "";
    try {
      if (photoInput?.files?.length) {
        saveBtn.disabled = true;
        saveBtn.textContent = "上传中…";
        const file = photoInput.files[0];
        if (!navigator.onLine) {
          photoData = await readFileAsDataUrl(file);
        } else {
          try {
            const form = new FormData();
            form.append("file", file);
            const uploaded = await apiJson(`/api/inspection/tasks/${current.id}/photos`, { method: "POST", body: form });
            photoUrl = uploaded.url;
          } catch (err) {
            if (!isNetworkError(err)) throw err;
            photoData = await readFileAsDataUrl(file);
          }
        }
      }
      if (photoData) {
        if (!queueInspection({ ...baseItem, photo_data: photoData })) {
          toast("本地存储空间不足，照片未能暂存；请先同步队列或清理浏览器存储", true);
          saveBtn.disabled = false;
          saveBtn.textContent = "提交记录";
          return;
        }
        toast("当前离线，巡检记录与照片已暂存，联网后自动同步");
        renderInspection();
        return;
      }
      saveBtn.textContent = "提交中…";
      await apiJson(`/api/inspection/tasks/${current.id}/records`, {
        method: "POST",
        body: {
          point_id: pointId,
          status,
          note,
          photo_url: photoUrl,
          lon: location?.lon ?? null,
          lat: location?.lat ?? null,
          recorded_at: recordedAt,
          client_uuid: clientUuid,
          create_hazard: status === "abnormal",
        },
      });
      if (status === "abnormal") {
        toast("已记录异常并生成隐患");
      } else {
        toast(photoUrl ? "巡检记录与照片已保存" : "巡检记录已保存");
      }
      await flushInspectionQueue();
      renderInspection();
    } catch (err) {
      if (isNetworkError(err)) {
        if (!queueInspection({ ...baseItem, photo_url: photoUrl, photo_data: photoData })) {
          toast("网络中断且本地存储空间不足，记录未能暂存；请保留页面并重试", true);
          saveBtn.disabled = false;
          saveBtn.textContent = "提交记录";
          return;
        }
        toast("网络中断，巡检记录已暂存，联网后自动同步");
        renderInspection();
        return;
      }
      toast(err.message, true);
      saveBtn.disabled = false;
      saveBtn.textContent = "提交记录";
    }
  };
  const queueBtn = $("#sync-queue");
  if (queueBtn) queueBtn.onclick = async () => {
    queueBtn.disabled = true;
    queueBtn.textContent = "同步中…";
    const result = await flushInspectionQueue(true);
    if (result.remaining) {
      queueBtn.disabled = false;
      queueBtn.textContent = "立即同步";
    } else {
      renderInspection();
    }
  };
  const scanBtn = $("#scan-qr");
  if (scanBtn) scanBtn.onclick = () => openQrScanner(current, routePoints);
  viewEl.querySelectorAll("[data-hazard]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await apiJson(`/api/inspection/hazards/${btn.dataset.hazard}/close`, { method: "POST", body: { note: "整改完成，销号" } });
        toast("隐患已销号");
        renderInspection();
      } catch (err) { toast(err.message, true); }
    };
  });
}

// ---------------- reports ----------------
async function renderReports() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const waterStations = state.stations.filter((s) => ["water_level", "water_level_down"].includes(s.metric));
  const rainStations = state.stations.filter((s) => s.metric === "rainfall");
  const opts = (list) => list.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
  const reporting = await apiJson(`/api/reporting/status?site_id=${state.siteId}`);
  const reportingRows = (reporting.recent || []).length
    ? reporting.recent.map((row) => `<tr><td>${esc(row.batch_id.slice(0, 10))}…</td><td>${simpleBadge(row.status, { sent: ["ok", "已上报"], failed: ["bad", "失败"], skipped: ["muted", "未配置"], pending: ["warn", "待发送"] })}</td><td>${row.item_count}</td><td>${fmtTime(row.last_attempt_at || row.created_at)}</td><td>${esc(row.error || "-")}</td></tr>`).join("")
    : `<tr><td colspan="5"><div class="empty">暂无上报记录</div></td></tr>`;
  viewEl.innerHTML = `
    <div class="panel">
      <h3>报表参数</h3>
      <div class="form-row">
        <label class="small muted">年份<input id="rep-year" type="number" value="${year}" style="width:100px"></label>
        <label class="small muted">月份<input id="rep-month" type="number" min="1" max="12" value="${month}" style="width:80px"></label>
      </div>
      <div class="form-row">
        <label class="small muted">水位测站<select id="rep-water">${opts(waterStations)}</select></label>
        <label class="small muted">雨量测站<select id="rep-rain">${opts(rainStations)}</select></label>
      </div>
    </div>
    <div class="cards" style="margin-top:16px">
      <div class="card"><div class="label">水位月报</div><div class="foot" style="margin:0 0 12px">日最低/最高/平均/日末</div><button class="primary" style="margin:0" id="dl-water">下载 XLSX</button></div>
      <div class="card"><div class="label">雨量月报</div><div class="foot" style="margin:0 0 12px">日雨量与月合计</div><button class="primary" style="margin:0" id="dl-rain">下载 XLSX</button></div>
      <div class="card"><div class="label">安全监测汇总</div><div class="foot" style="margin:0 0 12px">近 30 天渗压/位移</div><button class="primary" style="margin:0" id="dl-safety">下载 XLSX</button></div>
      <div class="card"><div class="label">整编报告</div><div class="foot" style="margin:0 0 12px">考证表/过程线/附录/签署</div><button class="primary" style="margin:0" id="dl-integrity">下载 HTML</button></div>
      <div class="card"><div class="label">整编报告 Word</div><div class="foot" style="margin:0 0 12px">可编辑交付版</div><button class="primary" style="margin:0" id="dl-integrity-docx">下载 DOCX</button></div>
    </div>
    <div class="panel" style="margin-top:16px">
      <h3>省市平台上报 <span class="muted">${reporting.reconciled ? "已对账" : "待对账"}</span></h3>
      <div class="channel-grid">
        <div class="channel-card"><b>通道配置</b>
          启用：${reporting.enabled ? "是" : "否"} · 地址：${reporting.url_configured ? "已配置" : "未配置"} · 签名：${reporting.signed ? "HMAC-SHA256" : "未配置密钥"}
        </div>
        <div class="channel-card"><b>最近成功</b>
          ${fmtTime(reporting.last_success_at)} · ${reporting.last_success_items} 条<br>滞后 ${reporting.lag_minutes ?? "-"} 分钟
        </div>
        <div class="channel-card"><b>批次状态</b>
          成功 ${reporting.sent} · 失败 ${reporting.failed} · 待发 ${reporting.pending}<br>
          ${reporting.reconciled ? "本地最新观测已包含在成功批次中" : "最近成功批次早于本地最新观测，建议重新上报"}
        </div>
      </div>
      ${["admin", "manager"].includes(state.user.role) ? `<div class="form-row">
        <button class="primary" style="width:auto;margin:0" id="report-push">立即上报</button>
        <button class="ghost" style="width:auto;margin:0" id="report-retry">重试失败批次</button>
      </div>` : ""}
      <table style="margin-top:12px"><thead><tr><th>批次</th><th>状态</th><th>条数</th><th>时间</th><th>说明</th></tr></thead><tbody>${reportingRows}</tbody></table>
      <p class="muted small" style="margin-top:8px">${esc(reporting.note || "")} 未配置地址时只记录“未配置”，不会伪造上报成功。</p>
    </div>
    <p class="muted small" style="margin-top:14px">报表数据来自平台接入测站；整编结论需人工复核。整编报告已含 SL/T 551-2024 主要表式、附图与签署页，正式归档需补检定证书与单位盖章。</p>`;

  const yearVal = () => Number($("#rep-year").value);
  const monthVal = () => Number($("#rep-month").value);
  $("#dl-water").onclick = () => download(`/api/reports/water-level.xlsx?site_id=${state.siteId}&station_id=${$("#rep-water").value}&year=${yearVal()}&month=${monthVal()}`, `水位月报_${yearVal()}_${monthVal()}.xlsx`);
  $("#dl-rain").onclick = () => download(`/api/reports/rainfall.xlsx?site_id=${state.siteId}&station_id=${$("#rep-rain").value}&year=${yearVal()}&month=${monthVal()}`, `雨量月报_${yearVal()}_${monthVal()}.xlsx`);
  $("#dl-safety").onclick = () => download(`/api/reports/safety.xlsx?site_id=${state.siteId}`, `安全监测汇总_${yearVal()}${String(monthVal()).padStart(2, "0")}.xlsx`);
  $("#dl-integrity").onclick = () => download(`/api/reports/integrity.html?site_id=${state.siteId}&year=${yearVal()}&month=${monthVal()}`, `整编报告_${yearVal()}_${monthVal()}.html`);
  $("#dl-integrity-docx").onclick = () => download(`/api/reports/integrity.docx?site_id=${state.siteId}&year=${yearVal()}&month=${monthVal()}`, `整编报告_${yearVal()}_${monthVal()}.docx`);
  const pushBtn = $("#report-push");
  if (pushBtn) pushBtn.onclick = async () => {
    pushBtn.disabled = true;
    try {
      const result = await apiJson(`/api/reporting/push?site_id=${state.siteId}`, { method: "POST" });
      toast(result.status === "sent" ? `上报成功，${result.item_count} 条` : `上报未完成：${result.error || result.status}`, result.status !== "sent");
      renderReports();
    } catch (err) { toast(err.message, true); pushBtn.disabled = false; }
  };
  const retryBtn = $("#report-retry");
  if (retryBtn) retryBtn.onclick = async () => {
    retryBtn.disabled = true;
    try {
      const result = await apiJson(`/api/reporting/retry?site_id=${state.siteId}`, { method: "POST" });
      toast(`已重试 ${result.retried} 个批次`);
      renderReports();
    } catch (err) { toast(err.message, true); retryBtn.disabled = false; }
  };
}

restore();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
