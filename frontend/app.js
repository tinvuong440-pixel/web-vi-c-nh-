(() => {
  "use strict";

  const STORAGE_THEME_KEY = "house_theme";

  const state = {
    tab: "schedule", // schedule | my_tasks | summary | settings
    filter: "all", // all | open | mine
    authMode: "register", // register | login
    theme: localStorage.getItem(STORAGE_THEME_KEY) || "auto", // auto | light | dark
    weekStart: null,
    selectedDay: 0,
    currentMemberId: null,
    expandedAreas: new Set(),
    data: null,
    sseConnected: false,
  };

  const els = {
    appRoot: document.getElementById("appRoot"),
    brandHouseName: document.getElementById("brandHouseName"),
    liveDot: document.getElementById("liveDot"),
    liveText: document.getElementById("liveText"),
    desktopTabs: document.getElementById("desktopTabs"),
    bottomTabs: document.getElementById("bottomTabs"),
    currentMemberBtn: document.getElementById("currentMemberBtn"),
    currentMemberAvatar: document.getElementById("currentMemberAvatar"),
    currentMemberLabel: document.getElementById("currentMemberLabel"),
    currentMemberRank: document.getElementById("currentMemberRank"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    shareBtn: document.getElementById("shareBtn"),
    sheetBackdrop: document.getElementById("sheetBackdrop"),
    sheetPanel: document.getElementById("sheetPanel"),
    toastEl: document.getElementById("toastEl"),
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function formatTimeHHMM(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr.slice(11, 16);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatDateTimeShort(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    return `${formatTimeHHMM(isoStr)} • ${String(d.getDate()).padStart(2, "0")}/${String(
      d.getMonth() + 1
    ).padStart(2, "0")}`;
  }

  function formatDateShort(yyyyMmDd) {
    const [, m, d] = yyyyMmDd.split("-");
    return `${d}/${m}`;
  }

  function addDaysIso(yyyyMmDd, delta) {
    const [y, m, d] = yyyyMmDd.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + delta);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
      dt.getDate()
    ).padStart(2, "0")}`;
  }

  let toastTimer = null;
  function showToast(msg, duration = 2900) {
    els.toastEl.textContent = msg;
    els.toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toastEl.classList.remove("show");
    }, duration);
  }

  // ---------- Theme Switcher (Per-Account Isolated) ----------

  function themeIconSvg(mode) {
    if (mode === "light") {
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;
    }
    if (mode === "dark") {
      return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
    }
    return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 8l5-3"/><path d="M12 13l6-3.5"/><path d="M12 18l4.5-2.5"/></svg>`;
  }

  function themeLabel(mode) {
    if (mode === "light") return "Sáng";
    if (mode === "dark") return "Tối";
    return "Tự động";
  }

  function applyTheme(mode, notify = false, persistToAccount = false) {
    const valid = ["auto", "light", "dark"].includes(mode) ? mode : "auto";
    state.theme = valid;
    localStorage.setItem(STORAGE_THEME_KEY, valid);
    if (valid === "auto") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", valid);
    }
    els.themeToggleBtn.innerHTML = themeIconSvg(valid);
    els.themeToggleBtn.title = `Giao diện riêng: ${themeLabel(valid)} (bấm để đổi)`;
    if (notify) showToast(`Giao diện tài khoản: ${themeLabel(valid)}`);
    if (persistToAccount && state.data?.authenticated) {
      api("/api/me/preferences", {
        method: "PATCH",
        body: JSON.stringify({ theme_preference: valid }),
      })
        .then((res) => {
          if (state.data?.current_user && res?.member) {
            state.data.current_user = res.member;
          }
        })
        .catch(() => {});
    }
    if (state.data && state.tab === "settings") renderAll();
  }

  // ---------- Icons & Rank Emblems ----------

  function rankEmblemSvg(tierKey, color, size = 16) {
    if (tierKey === "conqueror") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}"><path d="M12 2l2.6 5.2L20 6l-1.5 7.5L12 21 5.5 13.5 4 6l5.4 1.2L12 2zm0 6.2L9.8 12l2.2 4.2 2.2-4.2L12 8.2z"/></svg>`;
    }
    if (tierKey === "ace") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}"><path d="M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21 7 14.2 2 9.3l6.9-1L12 2z"/></svg>`;
    }
    if (tierKey === "crown") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}"><path d="M3 18h18v2H3v-2zm0-2l2-9 4.5 4L12 5l2.5 6L19 7l2 9H3z"/></svg>`;
    }
    if (tierKey === "diamond") {
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}"><path d="M6 3h12l4 6-10 12L2 9l4-6z"/></svg>`;
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}"><path d="M12 2l8 3.5v6.5c0 5-3.4 9.3-8 10.5C7.4 21.3 4 17 4 12V5.5L12 2z"/></svg>`;
  }

  function renderRankPill(rank, compact = false) {
    if (!rank) return "";
    return `
      <span class="rank-pill ${compact ? "compact" : ""}" style="background:${esc(rank.tier_bg)};color:${esc(rank.tier_color)};">
        <span class="rank-emblem">${rankEmblemSvg(rank.tier_key, rank.tier_color, compact ? 12 : 14)}</span>
        <span>${esc(rank.full_name)}</span>
      </span>
    `;
  }

  function renderAvatarHtml(name, color, sizeClass = "") {
    return `<span class="avatar ${sizeClass}" style="background:${esc(color)}">${esc(initials(name))}</span>`;
  }

  function choreIconSvg(icon) {
    switch (icon) {
      case "sunrise":
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"/><path d="m4.93 10.93 2.83 2.83"/><path d="M2 18h20"/><path d="M19.07 10.93l-2.83 2.83"/><path d="M17 18a5 5 0 0 0-10 0"/></svg>`;
      case "moon.stars":
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
      case "trash":
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
      case "fork.knife":
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>`;
      case "droplet":
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>`;
      default:
        return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>`;
    }
  }

  function checkMarkSvg() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  }

  // ---------- API ----------

  async function api(url, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    };
    const res = await fetch(url, { credentials: "same-origin", ...options, headers });
    const text = await res.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const msg = payload?.detail || `Lỗi (${res.status})`;
      if (res.status === 401 && state.data?.authenticated) {
        await loadBootstrap();
      }
      throw new Error(msg);
    }
    return payload;
  }

  async function loadBootstrap(weekStr = state.weekStart, autoPickDay = false) {
    const query = weekStr ? `?week=${encodeURIComponent(weekStr)}` : "";
    const payload = await api(`/api/bootstrap${query}`, { method: "GET" });
    state.data = payload;

    if (!payload.authenticated) {
      state.currentMemberId = null;
      renderAll();
      return;
    }

    state.weekStart = payload.week_start_date;
    state.currentMemberId = payload.current_user.id;
    if (payload.current_user.theme_preference) {
      applyTheme(payload.current_user.theme_preference, false, false);
    }

    if (autoPickDay) {
      const todayIdx = payload.days.findIndex((d) => d.is_today);
      state.selectedDay = todayIdx >= 0 ? todayIdx : 0;
    }
    renderAll();
  }

  function getCurrentMember() {
    if (!state.data?.authenticated || !state.currentMemberId) return null;
    return (
      state.data.members?.find((m) => m.id === state.currentMemberId) ||
      state.data.current_user ||
      null
    );
  }

  function updateShellChrome(authenticated) {
    els.desktopTabs.style.display = authenticated ? "" : "none";
    els.bottomTabs.style.display = authenticated ? "" : "none";
    els.currentMemberBtn.style.display = authenticated ? "" : "none";
    els.shareBtn.style.display = authenticated ? "" : "none";
    if (state.data?.settings?.house_name) {
      els.brandHouseName.textContent = state.data.settings.house_name;
    }
  }

  function renderTopMember() {
    const me = getCurrentMember();
    if (!me) return;
    els.currentMemberAvatar.textContent = initials(me.name);
    els.currentMemberAvatar.style.background = me.avatar_color;
    els.currentMemberLabel.textContent = me.name;
    els.currentMemberRank.innerHTML = renderRankPill(me.rank, true);
  }

  function syncNavTabs() {
    const pendingInCount = getIncomingPendingRequests().length;
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.tab);
      if (btn.dataset.tab === "my_tasks") {
        let badge = btn.querySelector(".tab-count-badge");
        if (pendingInCount > 0) {
          if (!badge) {
            badge = document.createElement("span");
            badge.className = "tab-count-badge";
            btn.appendChild(badge);
          }
          badge.textContent = String(pendingInCount);
        } else if (badge) {
          badge.remove();
        }
      }
    });
  }

  function getIncomingPendingRequests() {
    if (!state.data?.change_requests || !state.currentMemberId) return [];
    return state.data.change_requests.filter(
      (r) => r.status === "pending" && r.approver_id === state.currentMemberId
    );
  }

  function getOutgoingPendingRequests() {
    if (!state.data?.change_requests || !state.currentMemberId) return [];
    return state.data.change_requests.filter(
      (r) => r.status === "pending" && r.requester_id === state.currentMemberId
    );
  }

  function buildAssignmentIndex() {
    const map = new Map();
    if (!state.data?.assignments) return map;
    for (const a of state.data.assignments) {
      map.set(`${a.day_of_week}:${a.chore_id}`, a);
    }
    return map;
  }

  function weekHeadingLabel(data) {
    const hasToday = data.days.some((d) => d.is_today);
    if (hasToday) return "Tuần này";
    const diffMs =
      new Date(data.week_start_date + "T00:00:00") -
      new Date(data.today + "T00:00:00");
    const diffDays = Math.round(diffMs / 86400000);
    if (diffDays > 0 && diffDays <= 7) return "Tuần sau";
    if (diffDays < 0 && diffDays >= -7) return "Tuần trước";
    return `Tuần ${formatDateShort(data.week_start_date)}`;
  }

  // ---------- Auth Gate Screen (For Unregistered / Logged-out Users) ----------

  function renderAuthGate(data) {
    const isReg = state.authMode === "register";
    return `
      <div class="auth-gate-wrap">
        <div class="auth-gate-hero">
          <div class="auth-gate-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 10.5L12 3l9 7.5"></path>
              <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"></path>
              <path d="M9 15l2 2 4-4"></path>
            </svg>
          </div>
          <h1>${esc(data.settings?.house_name || "Nhà Chung")}</h1>
          <p>Bạn cần đăng ký tài khoản riêng (hoặc đăng nhập) để vào giao diện lịch phân công, check-in và theo dõi nợ nấu ăn.</p>
        </div>

        <div class="apple-card">
          <div class="auth-mode-tabs" role="tablist">
            <button type="button" class="auth-mode-btn ${isReg ? "active" : ""}" data-auth-mode="register">Đăng ký tài khoản</button>
            <button type="button" class="auth-mode-btn ${!isReg ? "active" : ""}" data-auth-mode="login">Đăng nhập</button>
          </div>

          ${
            isReg
              ? `
              <form id="authGateRegisterForm">
                <div class="form-field">
                  <label for="regDisplayName">Tên hiển thị của bạn</label>
                  <input class="apple-input" id="regDisplayName" placeholder="Ví dụ: Minh, Lan, Tín..." maxlength="40" required />
                </div>
                <div class="form-field">
                  <label for="regUsername">Tên đăng nhập (không dấu, không khoảng trắng)</label>
                  <input class="apple-input" id="regUsername" placeholder="Ví dụ: minh99" maxlength="30" required autocomplete="username" />
                </div>
                <div class="form-field">
                  <label for="regPassword">Mật khẩu (tối thiểu 4 ký tự)</label>
                  <input class="apple-input" id="regPassword" type="password" minlength="4" maxlength="80" placeholder="Nhập mật khẩu..." required autocomplete="new-password" />
                </div>
                <div class="form-field">
                  <label for="regPasswordConfirm">Nhập lại mật khẩu</label>
                  <input class="apple-input" id="regPasswordConfirm" type="password" minlength="4" maxlength="80" placeholder="Xác nhận mật khẩu..." required autocomplete="new-password" />
                </div>
                <button class="primary-btn" type="submit" style="width:100%;">Tạo tài khoản & Vào trang chính</button>
                <p style="font-size:12px;color:var(--text-secondary);margin:10px 0 0;text-align:center;">
                  Tài khoản đã đăng ký sẽ không thể đăng ký lại. Cài đặt của mỗi tài khoản hoàn toàn tách biệt.
                </p>
              </form>
              `
              : `
              <form id="authGateLoginForm">
                <div class="form-field">
                  <label for="loginUsername">Tên đăng nhập</label>
                  <input class="apple-input" id="loginUsername" placeholder="Nhập tên đăng nhập..." maxlength="40" required autocomplete="username" />
                </div>
                <div class="form-field">
                  <label for="loginPassword">Mật khẩu</label>
                  <input class="apple-input" id="loginPassword" type="password" placeholder="Nhập mật khẩu..." maxlength="80" required autocomplete="current-password" />
                </div>
                <button class="primary-btn" type="submit" style="width:100%;">Đăng nhập vào trang chính</button>
              </form>
              `
          }
        </div>
      </div>
    `;
  }

  // ---------- Reusable UI Blocks ----------

  function renderCheckinRing(assignment, mine, interactive = true) {
    if (!assignment) {
      return `
        <div class="checkin-hit" aria-hidden="true">
          <span class="checkin-ring unassigned"></span>
        </div>
      `;
    }
    let ringClass = "checkin-ring";
    if (assignment.status === "completed") {
      ringClass +=
        assignment.timeliness === "late" ? " checked-late" : " checked-on_time";
    } else {
      if (mine) ringClass += " mine";
      if (assignment.is_overdue) ringClass += " overdue";
    }
    const title =
      assignment.status === "completed"
        ? "Bấm để bỏ check-in"
        : "Đánh dấu vào ô khoanh tròn để check-in hoàn thành";
    return `
      <button class="checkin-hit" ${interactive ? `data-checkin="${assignment.id}"` : ""} title="${esc(title)}" aria-label="${esc(title)}">
        <span class="${ringClass}">
          ${assignment.status === "completed" ? checkMarkSvg() : ""}
        </span>
      </button>
    `;
  }

  function renderStatusBadge(assignment, chore) {
    if (!assignment) {
      return `<span class="badge badge-neutral">Hạn ${esc(chore.default_deadline_time)} • Trống</span>`;
    }
    if (assignment.status === "completed") {
      const timeStr = formatTimeHHMM(assignment.checked_in_at);
      if (assignment.timeliness === "on_time") {
        return `<span class="badge badge-green">✓ Trước hạn • ${esc(timeStr)}</span>`;
      }
      return `<span class="badge badge-orange">✓ Trễ hạn • ${esc(timeStr)}</span>`;
    }
    if (assignment.is_overdue) {
      return `<span class="badge badge-red">! Quá hạn (${esc(chore.default_deadline_time)})</span>`;
    }
    return `<span class="badge badge-neutral">Hạn ${esc(chore.default_deadline_time)}</span>`;
  }

  function renderAreaDetailsToggle(chore) {
    if (!chore.area_details) return "";
    const open = state.expandedAreas.has(chore.id);
    return `
      <div>
        <button type="button" class="area-note-toggle" data-toggle-area="${chore.id}">
          <span>${open ? "Thu gọn phạm vi ▴" : "Xem khu vực chi tiết ▾"}</span>
        </button>
        ${open ? `<div class="area-note-box">${esc(chore.area_details)}</div>` : ""}
      </div>
    `;
  }

  function renderChangeRequestBanners() {
    const incoming = getIncomingPendingRequests();
    const outgoing = getOutgoingPendingRequests();
    if (incoming.length === 0 && outgoing.length === 0) return "";

    const inHtml = incoming
      .map((r) => {
        let desc = "";
        if (r.request_type === "takeover") {
          desc = `<b>${esc(r.requester_name)}</b> xin nhận làm thay việc <b>${esc(r.a_chore_title)}</b> (${esc(r.a_day_label)} ${formatDateShort(r.a_date)}) của bạn`;
        } else if (r.request_type === "reassign") {
          const cookTag = r.a_chore_group === "Nấu ăn" ? " (bạn sẽ cộng +1 lượt nấu hộ)" : "";
          desc = `<b>${esc(r.requester_name)}</b> nhờ bạn làm thay việc <b>${esc(r.a_chore_title)}</b> (${esc(r.a_day_label)} ${formatDateShort(r.a_date)})${cookTag}`;
        } else {
          desc = `<b>${esc(r.requester_name)}</b> muốn đổi <b>${esc(r.a_chore_title)}</b> (${esc(r.a_day_label)}) lấy <b>${esc(r.b_chore_title)}</b> (${esc(r.b_day_label)})`;
        }
        return `
          <div class="request-card">
            <div style="flex:1;min-width:200px;">
              <div style="font-size:13px;">${desc}</div>
              ${r.message ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">Lời nhắn: "${esc(r.message)}"</div>` : ""}
            </div>
            <div class="request-actions">
              <button class="approve-btn" data-respond-req="${r.id}:approve">Đồng ý</button>
              <button class="reject-btn" data-respond-req="${r.id}:reject">Từ chối</button>
            </div>
          </div>
        `;
      })
      .join("");

    const outHtml = outgoing
      .map((r) => {
        const desc =
          r.request_type === "swap"
            ? `Chờ <b>${esc(r.approver_name)}</b> đồng ý đổi <b>${esc(r.a_chore_title)}</b> ↔ <b>${esc(r.b_chore_title)}</b>`
            : `Chờ <b>${esc(r.approver_name)}</b> đồng ý thay lịch <b>${esc(r.a_chore_title)}</b> (${esc(r.a_day_label)})`;
        return `
          <div class="request-card">
            <div style="font-size:13px;color:var(--text-secondary);">${desc}</div>
            <button class="reject-btn" data-respond-req="${r.id}:cancel">Thu hồi</button>
          </div>
        `;
      })
      .join("");

    return `
      <section class="request-banner">
        <div style="font-weight:700;font-size:14px;color:var(--blue);display:flex;align-items:center;justify-content:space-between;">
          <span>Yêu cầu thay đổi / đổi lịch cần xác nhận (${incoming.length} đến, ${outgoing.length} đã gửi)</span>
        </div>
        ${inHtml}
        ${outHtml}
      </section>
    `;
  }

  function renderCookingDebtsCard(data, filterMineOnly = false) {
    const allDebts = data.cooking_debts || [];
    const me = getCurrentMember();
    const debts = filterMineOnly && me
      ? allDebts.filter((d) => d.debtor_id === me.id || d.creditor_id === me.id)
      : allDebts;

    const owedCount = debts.filter((d) => d.status === "owed").length;

    const rowsHtml = debts
      .map((d) => {
        const isSettled = d.status === "settled";
        const canToggle = me && (me.id === d.debtor_id || me.id === d.creditor_id);
        return `
          <div class="debt-row">
            <button
              class="debt-hit"
              ${canToggle ? `data-toggle-debt="${d.id}"` : "disabled"}
              title="${canToggle ? (isSettled ? "Bấm để bỏ đánh dấu trả nợ" : "Đánh dấu vào ô riêng này khi đã trả lượt nấu ăn") : "Chỉ người nhờ nấu hoặc người nấu hộ mới đánh dấu được"}"
            >
              <span class="debt-ring ${isSettled ? "settled" : ""} ${!canToggle ? "locked" : ""}">
                ${isSettled ? checkMarkSvg() : ""}
              </span>
            </button>
            <div style="flex:1;min-width:0;">
              <div style="font-size:14px;font-weight:600;${isSettled ? "text-decoration:line-through;color:var(--text-secondary);" : ""}">
                <span style="color:var(--orange);">${esc(d.debtor_name)}</span> nợ
                <span style="color:var(--green);">${esc(d.creditor_name)}</span> 1 lượt nấu ăn
              </div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
                Từ lịch nhờ nấu: ${esc(d.source_label)}
              </div>
            </div>
            <span class="badge ${isSettled ? "badge-green" : "badge-orange"}">
              ${isSettled ? `Đã trả • ${formatTimeHHMM(d.settled_at)}` : "Chưa trả"}
            </span>
          </div>
        `;
      })
      .join("");

    return `
      <div class="apple-card" style="margin-bottom:16px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
          <h3 style="margin:0;">Nợ lượt nấu ăn (${owedCount} lượt chưa trả)</h3>
          <span class="covering-badge">Ô đánh dấu riêng</span>
        </div>
        <p style="font-size:12px;color:var(--text-secondary);margin:0 0 8px;">
          Khi nhờ người khác nấu ăn hộ và họ đồng ý, hệ thống tự ghi +1 lượt nợ nấu ăn. Chạm vào ô khoanh tròn riêng bên trái khi đã trả nợ lượt nấu.
        </p>
        ${
          rowsHtml ||
          `<div class="empty-state" style="padding:18px 8px;">Chưa có lượt nợ nấu ăn nào.</div>`
        }
      </div>
    `;
  }

  function matchesFilter(assignment) {
    if (state.filter === "open") return !assignment;
    if (state.filter === "mine") {
      return Boolean(assignment && assignment.member_id === state.currentMemberId);
    }
    return true;
  }

  // ---------- Main Tabs ----------

  function renderScheduleTab(data) {
    const assignMap = buildAssignmentIndex();
    const activeChores = data.chores.filter((c) => c.is_active);
    const dayObj = data.days[state.selectedDay] || data.days[0];
    const me = getCurrentMember();

    const groups = [];
    const groupMap = new Map();
    for (const chore of activeChores) {
      if (!groupMap.has(chore.group_name)) {
        const g = { name: chore.group_name, items: [] };
        groupMap.set(chore.group_name, g);
        groups.push(g);
      }
      groupMap.get(chore.group_name).items.push(chore);
    }

    const mobileGroupsHtml = groups
      .map((grp) => {
        const rowsHtml = grp.items
          .map((chore) => {
            const a = assignMap.get(`${dayObj.day_of_week}:${chore.id}`);
            if (!matchesFilter(a)) return "";
            const isMine = Boolean(a && a.member_id === state.currentMemberId);
            const titleDoneClass =
              a && a.status === "completed" ? "chore-title done" : "chore-title";

            return `
              <div class="chore-row">
                ${
                  a
                    ? renderCheckinRing(a, isMine, true)
                    : `<div class="checkin-hit" aria-hidden="true"><span class="checkin-ring unassigned"></span></div>`
                }
                <div class="chore-row-main" data-open-slot="${dayObj.day_of_week}:${chore.id}">
                  <div class="chore-title-line">
                    <span class="chore-icon-badge">${choreIconSvg(chore.icon)}</span>
                    <span class="${titleDoneClass}">${esc(chore.title)}</span>
                  </div>
                  <div class="chore-meta">
                    ${renderAreaDetailsToggle(chore)}
                    ${
                      a
                        ? `<span class="assignee-tag">
                            ${renderAvatarHtml(a.member_name, a.member_color, "sm")}
                            <span>${esc(a.member_name)}${isMine ? " (Bạn)" : ""}</span>
                           </span>`
                        : ""
                    }
                    ${
                      a && a.covering_for_name
                        ? `<span class="covering-badge">Nấu hộ ${esc(a.covering_for_name)}</span>`
                        : ""
                    }
                    ${renderStatusBadge(a, chore)}
                    ${a && a.note ? `<div class="note-preview">Ghi chú: ${esc(a.note)}</div>` : ""}
                  </div>
                </div>
                ${
                  !a
                    ? `<button class="register-btn" data-quick-register="${dayObj.day_of_week}:${chore.id}">+ Đăng ký</button>`
                    : ""
                }
              </div>
            `;
          })
          .filter(Boolean)
          .join("");

        if (!rowsHtml) return "";
        return `
          <section class="group-section">
            <div class="group-header">
              <span>${esc(grp.name)}</span>
              <span>${esc(dayObj.label)} (${formatDateShort(dayObj.date)})</span>
            </div>
            <div class="group-card">${rowsHtml}</div>
          </section>
        `;
      })
      .filter(Boolean)
      .join("");

    const dayPillsHtml = data.days
      .map((d) => {
        let doneCount = 0;
        let openCount = 0;
        for (const c of activeChores) {
          const a = assignMap.get(`${d.day_of_week}:${c.id}`);
          if (!a) openCount++;
          else if (a.status === "completed") doneCount++;
        }
        const cls = [
          "day-pill",
          d.day_of_week === state.selectedDay ? "selected" : "",
          d.is_today ? "is-today" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `
          <button class="${cls}" data-select-day="${d.day_of_week}">
            <span class="day-pill-short">${esc(d.short_label)}</span>
            <span class="day-pill-num">${d.day_num}</span>
            <span class="day-pill-dots">
              ${doneCount > 0 ? `<span class="dot-mini" title="${doneCount} đã xong"></span>` : ""}
              ${openCount > 0 ? `<span class="dot-mini empty" title="${openCount} còn trống"></span>` : ""}
            </span>
          </button>
        `;
      })
      .join("");

    const matrixRowsHtml = activeChores
      .map((chore) => {
        const cells = data.days
          .map((d) => {
            const a = assignMap.get(`${d.day_of_week}:${chore.id}`);
            const visible = matchesFilter(a);
            const todayCol = d.is_today ? "today-col" : "";
            if (!visible) {
              return `<td class="matrix-slot ${todayCol}"><div style="min-height:64px;display:grid;place-items:center;color:var(--text-tertiary);font-size:12px;">—</div></td>`;
            }
            if (!a) {
              return `
                <td class="matrix-slot ${todayCol}">
                  <button class="slot-empty-btn" data-quick-register="${d.day_of_week}:${chore.id}">+ Đăng ký</button>
                </td>
              `;
            }
            const isMine = a.member_id === state.currentMemberId;
            let cardClass = "slot-card";
            if (a.status === "completed") {
              cardClass += a.timeliness === "late" ? " is-completed-late" : " is-completed-on_time";
            } else if (isMine) {
              cardClass += " is-mine";
            }

            let statusText = `Hạn ${chore.default_deadline_time}`;
            let statusCls = "";
            if (a.status === "completed") {
              const t = formatTimeHHMM(a.checked_in_at);
              statusText = a.timeliness === "on_time" ? `✓ Trước hạn ${t}` : `✓ Trễ hạn ${t}`;
              statusCls = a.timeliness;
            } else if (a.is_overdue) {
              statusText = `! Quá hạn ${chore.default_deadline_time}`;
              statusCls = "overdue";
            }

            return `
              <td class="matrix-slot ${todayCol}">
                <div class="${cardClass}" data-open-slot="${d.day_of_week}:${chore.id}">
                  <div class="slot-card-top">
                    <span class="assignee-tag" style="min-width:0;">
                      ${renderAvatarHtml(a.member_name, a.member_color, "sm")}
                      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:74px;">${esc(a.member_name)}</span>
                    </span>
                    ${renderCheckinRing(a, isMine, true)}
                  </div>
                  ${
                    a.covering_for_name
                      ? `<span class="covering-badge" style="align-self:flex-start;">Nấu hộ ${esc(a.covering_for_name)}</span>`
                      : ""
                  }
                  <div class="slot-status-line ${statusCls}">${esc(statusText)}</div>
                  ${a.note ? `<div style="font-size:11px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.note)}</div>` : ""}
                </div>
              </td>
            `;
          })
          .join("");

        return `
          <tr>
            <td class="matrix-chore-cell">
              <div class="matrix-chore-group">${esc(chore.group_name)}</div>
              <div class="matrix-chore-name">${esc(chore.title)}</div>
              <div class="matrix-chore-deadline">Hạn trong ngày: ${esc(chore.default_deadline_time)}</div>
              ${renderAreaDetailsToggle(chore)}
            </td>
            ${cells}
          </tr>
        `;
      })
      .join("");

    const sum = data.summary;
    const overdueOpen = data.assignments.filter((a) => a.is_overdue).length;
    const myStat = sum.by_member.find((s) => s.member_id === me?.id);

    const myRankStrip = me
      ? `
        <div class="rank-hero-card" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
          <div style="display:flex;align-items:center;gap:10px;">
            ${renderAvatarHtml(me.name, me.avatar_color, "lg")}
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-weight:700;font-size:15px;">${esc(me.name)}</span>
                ${renderRankPill(me.rank)}
                ${
                  myStat?.cooking_owed_count
                    ? `<span class="badge badge-orange">Nợ nấu: ${myStat.cooking_owed_count} lượt</span>`
                    : ""
                }
                ${
                  myStat?.cooking_owed_to_count
                    ? `<span class="badge badge-green">Được trả nấu: ${myStat.cooking_owed_to_count} lượt</span>`
                    : ""
                }
              </div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
                ${me.rank_points} điểm • Chuỗi đúng hạn: ${me.on_time_streak}🔥
                ${me.rank.next_threshold ? `• Còn ${me.rank.points_to_next}đ lên ${esc(me.rank.next_rank_name)}` : "• Bậc cao nhất!"}
              </div>
            </div>
          </div>
          <div style="min-width:160px;flex:1;max-width:260px;">
            <div class="rank-progress-track" style="margin-top:0;">
              <div class="rank-progress-fill" style="width:${me.rank.progress_pct}%;background:${esc(me.rank.tier_color)};"></div>
            </div>
          </div>
        </div>
      `
      : "";

    return `
      <div class="week-bar">
        <div class="week-nav">
          <button class="week-nav-btn" id="prevWeekBtn" title="Tuần trước" aria-label="Tuần trước">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div class="week-title-wrap">
            <h1 class="week-title">${esc(weekHeadingLabel(data))}</h1>
            <div class="week-range">${formatDateShort(data.week_start_date)} – ${formatDateShort(data.week_end_date)}</div>
          </div>
          <button class="week-nav-btn" id="nextWeekBtn" title="Tuần sau" aria-label="Tuần sau">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          <button class="today-btn" id="todayWeekBtn">Hôm nay</button>
        </div>

        <div class="toolbar-right">
          <div class="segmented" role="group" aria-label="Lọc công việc">
            <button class="seg-btn ${state.filter === "all" ? "active" : ""}" data-filter="all">Tất cả</button>
            <button class="seg-btn ${state.filter === "open" ? "active" : ""}" data-filter="open">Còn trống</button>
            <button class="seg-btn ${state.filter === "mine" ? "active" : ""}" data-filter="mine">Của tôi</button>
          </div>
          <button class="pill-action" id="copyPrevWeekBtn" title="Sao chép lịch đăng ký từ tuần trước">Lặp tuần trước</button>
          <button class="pill-action" id="autoBalanceBtn" title="Chia đều các ô còn trống cho thành viên">Chia đều trống</button>
        </div>
      </div>

      ${myRankStrip}
      ${renderChangeRequestBanners()}

      <section class="progress-strip">
        <div class="stat-mini">
          <span class="stat-mini-val">${sum.assigned_slots}/${sum.total_slots}</span>
          <span class="stat-mini-lbl">Ô đã đăng ký</span>
        </div>
        <div class="stat-mini">
          <span class="stat-mini-val" style="color:var(--blue);">${sum.completed_slots}/${sum.assigned_slots || 0}</span>
          <span class="stat-mini-lbl">Đã check-in xong</span>
        </div>
        <div class="stat-mini">
          <span class="stat-mini-val" style="color:var(--green);">${sum.on_time_slots}</span>
          <span class="stat-mini-lbl">Xong trước hạn</span>
        </div>
        <div class="stat-mini">
          <span class="stat-mini-val" style="color:${sum.late_slots + overdueOpen > 0 ? "var(--orange)" : "var(--text-secondary)"};">${sum.late_slots} / ${overdueOpen}</span>
          <span class="stat-mini-lbl">Trễ hạn / Quá hạn</span>
        </div>
      </section>

      <div class="mobile-schedule-wrap">
        <div class="day-strip">${dayPillsHtml}</div>
        ${
          mobileGroupsHtml ||
          `<div class="apple-card empty-state">Không có công việc nào khớp bộ lọc trong ngày này.</div>`
        }
      </div>

      <div class="desktop-matrix-wrap">
        <table class="matrix-table">
          <thead>
            <tr>
              <th>Công việc (${activeChores.length})</th>
              ${data.days
                .map(
                  (d) => `
                  <th class="${d.is_today ? "today-col" : ""}">
                    <div>${esc(d.label)}</div>
                    <div style="font-size:12px;font-weight:500;opacity:0.78;">${formatDateShort(d.date)}</div>
                  </th>`
                )
                .join("")}
            </tr>
          </thead>
          <tbody>
            ${matrixRowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderMyTasksTab(data) {
    const me = getCurrentMember();
    if (!me) return "";

    const choreById = new Map(data.chores.map((c) => [c.id, c]));
    const dayByIdx = new Map(data.days.map((d) => [d.day_of_week, d]));
    const mine = data.assignments
      .filter((a) => a.member_id === me.id)
      .sort((a, b) => a.day_of_week - b.day_of_week || a.chore_id - b.chore_id);

    const byDay = new Map();
    for (const a of mine) {
      if (!byDay.has(a.day_of_week)) byDay.set(a.day_of_week, []);
      byDay.get(a.day_of_week).push(a);
    }

    const sectionsHtml = Array.from(byDay.entries())
      .map(([dayIdx, items]) => {
        const d = dayByIdx.get(dayIdx);
        const rows = items
          .map((a) => {
            const chore = choreById.get(a.chore_id);
            if (!chore) return "";
            const titleDoneClass =
              a.status === "completed" ? "chore-title done" : "chore-title";
            return `
              <div class="chore-row">
                ${renderCheckinRing(a, true, true)}
                <div class="chore-row-main" data-open-slot="${a.day_of_week}:${a.chore_id}">
                  <div class="chore-title-line">
                    <span class="chore-icon-badge">${choreIconSvg(chore.icon)}</span>
                    <span class="${titleDoneClass}">${esc(chore.title)}</span>
                  </div>
                  <div class="chore-meta">
                    ${renderAreaDetailsToggle(chore)}
                    <span class="badge badge-neutral">${esc(chore.group_name)}</span>
                    ${a.covering_for_name ? `<span class="covering-badge">Nấu hộ ${esc(a.covering_for_name)}</span>` : ""}
                    ${renderStatusBadge(a, chore)}
                    ${a.points_awarded ? `<span class="badge badge-green">+${a.points_awarded}đ Rank</span>` : ""}
                    ${a.note ? `<div class="note-preview">Ghi chú: ${esc(a.note)}</div>` : ""}
                  </div>
                </div>
              </div>
            `;
          })
          .join("");
        return `
          <section class="group-section">
            <div class="group-header">
              <span>${esc(d.label)} ${d.is_today ? "• Hôm nay" : ""}</span>
              <span>${formatDateShort(d.date)}</span>
            </div>
            <div class="group-card">${rows}</div>
          </section>
        `;
      })
      .join("");

    return `
      <div class="week-bar">
        <div class="week-nav">
          <button class="week-nav-btn" id="prevWeekBtn" aria-label="Tuần trước">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div class="week-title-wrap">
            <h1 class="week-title">Việc của ${esc(me.name)}</h1>
            <div class="week-range">${formatDateShort(data.week_start_date)} – ${formatDateShort(data.week_end_date)} • Chạm ô khoanh tròn để check-in</div>
          </div>
          <button class="week-nav-btn" id="nextWeekBtn" aria-label="Tuần sau">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
        </div>
      </div>

      ${renderChangeRequestBanners()}

      <div class="rank-hero-card">
        <div class="rank-hero-top">
          <div style="display:flex;align-items:center;gap:10px;">
            ${renderRankPill(me.rank)}
            <span style="font-weight:700;font-size:15px;">${me.rank_points} điểm</span>
          </div>
          <span style="font-size:12px;color:var(--text-secondary);font-weight:600;">Chuỗi đúng hạn: ${me.on_time_streak}🔥 (Kỷ lục: ${me.best_streak})</span>
        </div>
        <div class="rank-progress-track">
          <div class="rank-progress-fill" style="width:${me.rank.progress_pct}%;background:${esc(me.rank.tier_color)};"></div>
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:6px;">
          ${me.rank.next_threshold ? `Còn <b>${me.rank.points_to_next} điểm</b> nữa để thăng hạng <b>${esc(me.rank.next_rank_name)}</b>` : "Bạn đang ở bậc rank cao nhất: Chí Tôn!"}
        </div>
      </div>

      ${renderCookingDebtsCard(data, true)}

      ${
        sectionsHtml ||
        `<div class="apple-card empty-state">Tuần này bạn chưa đăng ký công việc nào. Chuyển sang mục <b>Lịch tuần</b> để đăng ký nhé.</div>`
      }
    `;
  }

  function renderSummaryTab(data) {
    const sum = data.summary;
    const choreById = new Map(data.chores.map((c) => [c.id, c]));
    const dayByIdx = new Map(data.days.map((d) => [d.day_of_week, d]));
    const leaderboard = data.leaderboard || [];
    const rankTiers = data.rank_tiers || [];

    const leaderboardHtml = leaderboard
      .map((m, idx) => {
        const posCls = idx === 0 ? "top-1" : idx === 1 ? "top-2" : idx === 2 ? "top-3" : "";
        return `
          <div class="leaderboard-row">
            <div class="rank-pos ${posCls}">${idx + 1}</div>
            ${renderAvatarHtml(m.name, m.avatar_color)}
            <div class="member-stat-info">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-weight:700;font-size:15px;">${esc(m.name)}</span>
                ${renderRankPill(m.rank)}
              </div>
              <div class="rank-progress-track" style="margin-top:7px;">
                <div class="rank-progress-fill" style="width:${m.rank.progress_pct}%;background:${esc(m.rank.tier_color)};"></div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-top:5px;">
                <span><b>${m.rank_points}đ</b> • Chuỗi: ${m.on_time_streak}🔥</span>
                <span>${m.rank.next_threshold ? `Lên ${esc(m.rank.next_rank_name)}: còn ${m.rank.points_to_next}đ` : "Đỉnh cao Chí Tôn"}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const membersHtml = sum.by_member
      .map((m) => {
        const pct = m.assigned_count
          ? Math.round((m.completed_count / m.assigned_count) * 100)
          : 0;
        return `
          <div class="member-stat-row">
            ${renderAvatarHtml(m.name, m.avatar_color, "lg")}
            <div class="member-stat-info">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <span style="font-weight:700;font-size:15px;">${esc(m.name)}</span>
                <span style="font-size:13px;color:var(--text-secondary);font-weight:600;">${m.completed_count}/${m.assigned_count} việc (${pct}%)</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${pct}%;"></div>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:7px;">
                <span class="badge badge-green">Trước hạn: ${m.on_time_count}</span>
                <span class="badge badge-orange">Trễ hạn: ${m.late_count}</span>
                ${m.overdue_count > 0 ? `<span class="badge badge-red">Đang quá hạn: ${m.overdue_count}</span>` : ""}
                ${m.cooking_owed_count > 0 ? `<span class="badge badge-orange">Nợ nấu: ${m.cooking_owed_count}</span>` : ""}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const checkins = data.assignments
      .filter((a) => a.status === "completed" && a.checked_in_at)
      .sort((a, b) => (b.checked_in_at || "").localeCompare(a.checked_in_at || ""));

    const logHtml = checkins
      .map((a) => {
        const chore = choreById.get(a.chore_id);
        const d = dayByIdx.get(a.day_of_week);
        if (!chore || !d) return "";
        const isOnTime = a.timeliness === "on_time";
        return `
          <div class="member-stat-row">
            ${renderAvatarHtml(a.member_name, a.member_color)}
            <div class="member-stat-info">
              <div style="font-size:14px;font-weight:600;">
                ${esc(a.member_name)}${a.covering_for_name ? ` (Nấu hộ ${esc(a.covering_for_name)})` : ""} • ${esc(chore.title)}
              </div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
                Lịch ${esc(d.label)} (${formatDateShort(d.date)}) • Hạn ${esc(chore.default_deadline_time)} ${a.points_awarded ? `• +${a.points_awarded}đ` : ""}
              </div>
            </div>
            <span class="badge ${isOnTime ? "badge-green" : "badge-orange"}">
              ${isOnTime ? "Trước hạn" : "Trễ hạn"} • ${formatDateTimeShort(a.checked_in_at)}
            </span>
          </div>
        `;
      })
      .join("");

    const legendHtml = rankTiers
      .map(
        (tier) => `
      <div class="rank-legend-item">
        <span class="rank-emblem">${rankEmblemSvg(tier.key, tier.color, 18)}</span>
        <div>
          <div style="font-weight:700;color:${tier.color};">${esc(tier.name)}</div>
          <div style="font-size:11px;color:var(--text-secondary);">${esc(tier.range)}</div>
          <div style="font-size:10px;color:var(--text-tertiary);">${esc(tier.step_hint)}</div>
        </div>
      </div>
    `
      )
      .join("");

    return `
      <div class="week-bar">
        <div class="week-nav">
          <button class="week-nav-btn" id="prevWeekBtn" aria-label="Tuần trước">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div class="week-title-wrap">
            <h1 class="week-title">Tổng kết & Bảng xếp hạng</h1>
            <div class="week-range">${formatDateShort(data.week_start_date)} – ${formatDateShort(data.week_end_date)}</div>
          </div>
          <button class="week-nav-btn" id="nextWeekBtn" aria-label="Tuần sau">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
        </div>
      </div>

      ${renderCookingDebtsCard(data, false)}

      <div class="panel-grid">
        <div class="apple-card">
          <h3>Bảng xếp hạng Rank (Mùa giải Nhà Chung)</h3>
          ${
            leaderboardHtml ||
            `<div class="empty-state">Chưa có thành viên nào tham gia xếp hạng.</div>`
          }
        </div>
        <div class="apple-card">
          <h3>Chia sẻ công việc & Tỷ lệ đúng hạn tuần</h3>
          ${
            membersHtml ||
            `<div class="empty-state">Chưa có thành viên nào trong tuần này.</div>`
          }
        </div>
        <div class="apple-card">
          <h3>Nhật ký Check-in gần đây</h3>
          ${
            logHtml ||
            `<div class="empty-state">Chưa có lượt check-in nào trong tuần này.</div>`
          }
        </div>
        <div class="apple-card">
          <h3>Mốc điểm leo hạng (Càng cao càng thử thách)</h3>
          <p style="font-size:13px;color:var(--text-secondary);margin-top:0;">
            Check-in <b>Trước hạn</b>: <b>+20đ</b> (+tối đa 15đ chuỗi đúng hạn 🔥). <b>Trễ hạn</b>: <b>+8đ</b>. Càng lên hạng cao, mỗi bậc cần nhiều lượt hoàn thành hơn.
          </p>
          <div class="rank-legend-grid">${legendHtml}</div>
        </div>
      </div>
    `;
  }

  function renderSettingsTab(data) {
    const me = getCurrentMember();
    const choresHtml = data.chores
      .map(
        (c) => `
        <div class="member-stat-row" style="align-items:center;">
          <span class="chore-icon-badge">${choreIconSvg(c.icon)}</span>
          <div class="member-stat-info">
            <div style="font-weight:600;font-size:15px;">${esc(c.title)}</div>
            <div style="font-size:12px;color:var(--text-secondary);">
              ${esc(c.group_name)} • Hạn ${esc(c.default_deadline_time)}
              ${c.area_details ? ` • ${esc(c.area_details)}` : ""}
            </div>
          </div>
          <button class="pill-action" data-edit-chore="${c.id}">Chỉnh</button>
        </div>
      `
      )
      .join("");

    return `
      <div class="week-bar">
        <div class="week-title-wrap">
          <h1 class="week-title">Cài đặt cá nhân & Danh sách việc</h1>
          <div class="week-range">Mỗi tài khoản có cài đặt riêng biệt, không làm thay đổi cài đặt của người khác</div>
        </div>
      </div>

      <div class="panel-grid">
        <div class="apple-card">
          <h3>Cài đặt cá nhân của ${esc(me.name)}</h3>
          <div class="rank-hero-card" style="margin-bottom:14px;">
            <div style="display:flex;align-items:center;gap:12px;">
              ${renderAvatarHtml(me.name, me.avatar_color, "lg")}
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-weight:700;font-size:16px;">${esc(me.name)}</span>
                  ${renderRankPill(me.rank)}
                </div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
                  Tên đăng nhập: <b>@${esc(me.username || "")}</b>
                </div>
              </div>
            </div>
          </div>

          <div class="form-field">
            <label>Giao diện riêng của tài khoản này</label>
            <div class="theme-segmented" role="group" aria-label="Chế độ giao diện">
              <button class="theme-seg-btn ${state.theme === "auto" ? "active" : ""}" data-set-theme="auto">Tự động</button>
              <button class="theme-seg-btn ${state.theme === "light" ? "active" : ""}" data-set-theme="light">Sáng</button>
              <button class="theme-seg-btn ${state.theme === "dark" ? "active" : ""}" data-set-theme="dark">Tối</button>
            </div>
          </div>

          <form id="personalSettingsForm">
            <div class="form-field">
              <label for="myDisplayNameInput">Tên hiển thị</label>
              <input class="apple-input" id="myDisplayNameInput" value="${esc(me.name)}" maxlength="40" required />
            </div>
            <div class="form-field">
              <label for="myNewPasswordInput">Đổi mật khẩu mới (bỏ trống nếu giữ nguyên)</label>
              <input class="apple-input" id="myNewPasswordInput" type="password" minlength="4" maxlength="80" placeholder="Nhập mật khẩu mới..." />
            </div>
            <div style="display:flex;gap:8px;">
              <button class="primary-btn" type="submit" style="flex:1;">Lưu cài đặt riêng</button>
              <button class="danger-btn" type="button" id="logoutBtn" style="flex:1;">Đăng xuất</button>
            </div>
          </form>
        </div>

        <div class="apple-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <h3 style="margin:0;">Danh sách công việc & Khu vực</h3>
            <button class="pill-action" id="addChoreBtn">+ Thêm việc</button>
          </div>
          ${choresHtml}
        </div>
      </div>
    `;
  }

  function renderAll() {
    if (!state.data) return;
    const isAuth = Boolean(state.data.authenticated);
    updateShellChrome(isAuth);
    els.themeToggleBtn.innerHTML = themeIconSvg(state.theme);

    if (!isAuth) {
      els.appRoot.innerHTML = renderAuthGate(state.data);
      return;
    }

    renderTopMember();
    syncNavTabs();

    if (state.tab === "schedule") {
      els.appRoot.innerHTML = renderScheduleTab(state.data);
    } else if (state.tab === "my_tasks") {
      els.appRoot.innerHTML = renderMyTasksTab(state.data);
    } else if (state.tab === "summary") {
      els.appRoot.innerHTML = renderSummaryTab(state.data);
    } else {
      els.appRoot.innerHTML = renderSettingsTab(state.data);
    }
  }

  // ---------- Sheets / Modals ----------

  function openSheet(html) {
    els.sheetPanel.innerHTML = `<div class="sheet-grabber"></div>${html}`;
    els.sheetBackdrop.classList.add("open");
    els.sheetBackdrop.setAttribute("aria-hidden", "false");
  }

  function closeSheet() {
    els.sheetBackdrop.classList.remove("open");
    els.sheetBackdrop.setAttribute("aria-hidden", "true");
  }

  async function performLogout() {
    try {
      await api("/api/auth/logout", { method: "POST" });
      state.currentMemberId = null;
      closeSheet();
      await loadBootstrap();
      showToast("Đã đăng xuất khỏi tài khoản.");
    } catch (err) {
      showToast(err.message);
    }
  }

  function openAccountSheet() {
    const me = getCurrentMember();
    if (!me) return;

    openSheet(`
      <div class="sheet-header">
        <h2 class="sheet-title">Tài khoản & Hạng của bạn</h2>
        <button class="pill-action" data-close-sheet>Đóng</button>
      </div>

      <div class="rank-hero-card">
        <div style="display:flex;align-items:center;gap:12px;">
          ${renderAvatarHtml(me.name, me.avatar_color, "lg")}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-weight:700;font-size:17px;">${esc(me.name)}</span>
              ${renderRankPill(me.rank)}
            </div>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">
              Tên đăng nhập: @${esc(me.username || "")}
            </div>
          </div>
        </div>
        <div class="rank-progress-track">
          <div class="rank-progress-fill" style="width:${me.rank.progress_pct}%;background:${esc(me.rank.tier_color)};"></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-secondary);margin-top:6px;">
          <span><b>${me.rank_points} điểm</b> • Chuỗi: ${me.on_time_streak}🔥</span>
          <span>${me.rank.next_threshold ? `Còn ${me.rank.points_to_next}đ lên ${esc(me.rank.next_rank_name)}` : "Chí Tôn"}</span>
        </div>
      </div>

      <div style="display:flex;gap:8px;">
        <button class="secondary-btn" id="gotoPersonalSettingsBtn" style="flex:1;">Cài đặt riêng</button>
        <button class="danger-btn" id="sheetLogoutBtn" style="flex:1;">Đăng xuất</button>
      </div>
    `);

    document.getElementById("gotoPersonalSettingsBtn")?.addEventListener("click", () => {
      closeSheet();
      state.tab = "settings";
      renderAll();
    });
    document.getElementById("sheetLogoutBtn")?.addEventListener("click", performLogout);
  }

  function openRequestChangeSheet(assignment, chore, dayObj) {
    const data = state.data;
    const me = getCurrentMember();
    if (!me || !data) return;

    const isMine = assignment.member_id === me.id;
    const otherMembers = (data.members || []).filter((m) => m.id !== me.id);
    const choreById = new Map(data.chores.map((c) => [c.id, c]));
    const dayByIdx = new Map(data.days.map((d) => [d.day_of_week, d]));
    const isCooking = chore.group_name === "Nấu ăn";

    const myOpenAssignments = data.assignments.filter(
      (a) => a.member_id === me.id && a.status === "assigned" && a.id !== assignment.id
    );
    const othersOpenAssignments = data.assignments.filter(
      (a) => a.member_id !== me.id && a.status === "assigned" && a.id !== assignment.id
    );

    if (!isMine) {
      let reqMode = "takeover";
      let chosenSwapId = myOpenAssignments[0]?.id || null;

      openSheet(`
        <div class="sheet-header">
          <div>
            <h2 class="sheet-title">Đề nghị thay / đổi lịch</h2>
            <div style="font-size:13px;color:var(--text-secondary);">
              ${esc(chore.title)} • ${esc(dayObj.label)} (${formatDateShort(dayObj.date)}) • Hiện tại: <b>${esc(assignment.member_name)}</b>
            </div>
          </div>
          <button class="pill-action" data-close-sheet>Đóng</button>
        </div>

        <p style="font-size:13px;color:var(--text-secondary);margin-top:0;">
          Bạn không thể tự hủy lịch của <b>${esc(assignment.member_name)}</b>. Hãy gửi đề nghị để <b>${esc(assignment.member_name)}</b> xác nhận đồng ý:
        </p>

        <div class="segmented" style="display:grid;grid-template-columns:1fr 1fr;margin-bottom:14px;">
          <button type="button" class="seg-btn active" data-req-mode="takeover">Xin nhận làm thay</button>
          <button type="button" class="seg-btn" data-req-mode="swap">Đổi ngang với việc của tôi</button>
        </div>

        <div id="swapSelectBox" style="display:none;margin-bottom:14px;">
          <label style="font-size:13px;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:6px;">Chọn việc của bạn để đổi ngang:</label>
          ${
            myOpenAssignments.length
              ? `<select class="apple-input" id="swapAssignmentSelect">
                  ${myOpenAssignments
                    .map((a) => {
                      const c = choreById.get(a.chore_id);
                      const d = dayByIdx.get(a.day_of_week);
                      return `<option value="${a.id}">${esc(c?.title || "")} — ${esc(d?.label || "")} (${formatDateShort(d?.date || "")})</option>`;
                    })
                    .join("")}
                </select>`
              : `<div style="font-size:13px;color:var(--orange);">Bạn chưa có việc nào còn mở trong tuần này để đổi ngang.</div>`
          }
        </div>

        <div class="form-field">
          <label for="reqMsgInput">Lời nhắn gửi ${esc(assignment.member_name)} (tùy chọn)</label>
          <input class="apple-input" id="reqMsgInput" placeholder="Ví dụ: Để mình làm thay hôm nay cho nhé..." maxlength="180" />
        </div>

        <button class="primary-btn" id="sendChangeReqBtn" style="width:100%;">Gửi đề nghị chờ ${esc(assignment.member_name)} đồng ý</button>
      `);

      els.sheetPanel.querySelectorAll("[data-req-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          reqMode = btn.dataset.reqMode;
          els.sheetPanel.querySelectorAll("[data-req-mode]").forEach((b) => {
            b.classList.toggle("active", b === btn);
          });
          document.getElementById("swapSelectBox").style.display =
            reqMode === "swap" ? "block" : "none";
        });
      });

      document.getElementById("sendChangeReqBtn")?.addEventListener("click", async () => {
        if (reqMode === "swap") {
          chosenSwapId = Number.parseInt(
            document.getElementById("swapAssignmentSelect")?.value || "0",
            10
          );
          if (!chosenSwapId) {
            showToast("Bạn cần có ít nhất 1 việc để đổi ngang.");
            return;
          }
        }
        const message = document.getElementById("reqMsgInput")?.value || "";
        try {
          state.data = await api("/api/schedule-requests", {
            method: "POST",
            body: JSON.stringify({
              request_type: reqMode,
              assignment_id: assignment.id,
              target_assignment_id: reqMode === "swap" ? chosenSwapId : null,
              message,
            }),
          });
          closeSheet();
          renderAll();
          showToast(`Đã gửi đề nghị tới ${assignment.member_name}!`);
        } catch (err) {
          showToast(err.message);
        }
      });
      return;
    }

    // Owner wants to ask another member to take over or swap
    let reqMode = "reassign";
    let chosenTargetMemberId = otherMembers[0]?.id || null;

    openSheet(`
      <div class="sheet-header">
        <div>
          <h2 class="sheet-title">${isCooking ? "Nhờ nấu ăn hộ / Đổi ca" : "Chuyển / Đổi lịch cho người khác"}</h2>
          <div style="font-size:13px;color:var(--text-secondary);">${esc(chore.title)} • ${esc(dayObj.label)} (${formatDateShort(dayObj.date)})</div>
        </div>
        <button class="pill-action" data-close-sheet>Đóng</button>
      </div>

      <p style="font-size:13px;color:var(--text-secondary);margin-top:0;">
        Lịch chỉ được chuyển sau khi người thay lịch bấm <b>Đồng ý</b>.
        ${isCooking ? "<br/>Khi họ đồng ý nấu hộ, bạn sẽ được ghi nhận <b>nợ 1 lượt nấu ăn</b> với người đó." : ""}
      </p>

      <div class="segmented" style="display:grid;grid-template-columns:1fr 1fr;margin-bottom:14px;">
        <button type="button" class="seg-btn active" data-owner-req-mode="reassign">${isCooking ? "Nhờ nấu hộ" : "Nhờ làm thay"}</button>
        <button type="button" class="seg-btn" data-owner-req-mode="swap">Đổi chéo lịch</button>
      </div>

      <div id="reassignBox">
        <div class="form-field">
          <label>${isCooking ? "Chọn người bạn muốn nhờ nấu hộ:" : "Chọn thành viên bạn muốn nhờ thay lịch:"}</label>
          ${
            otherMembers.length
              ? `<div class="member-chips">
                  ${otherMembers
                    .map(
                      (m) => `
                    <button type="button" class="member-chip ${m.id === chosenTargetMemberId ? "selected" : ""}" data-pick-replace="${m.id}">
                      ${renderAvatarHtml(m.name, m.avatar_color, "sm")}
                      <span>${esc(m.name)}</span>
                    </button>`
                    )
                    .join("")}
                 </div>`
              : `<div style="font-size:13px;color:var(--orange);">Chưa có thành viên khác trong nhà để nhờ thay lịch.</div>`
          }
        </div>
      </div>

      <div id="ownerSwapBox" style="display:none;margin-bottom:14px;">
        <label style="font-size:13px;font-weight:600;color:var(--text-secondary);display:block;margin-bottom:6px;">Chọn việc của người khác để đề nghị đổi:</label>
        ${
          othersOpenAssignments.length
            ? `<select class="apple-input" id="ownerSwapSelect">
                ${othersOpenAssignments
                  .map((a) => {
                    const c = choreById.get(a.chore_id);
                    const d = dayByIdx.get(a.day_of_week);
                    return `<option value="${a.id}">${esc(a.member_name)}: ${esc(c?.title || "")} — ${esc(d?.label || "")} (${formatDateShort(d?.date || "")})</option>`;
                  })
                  .join("")}
              </select>`
            : `<div style="font-size:13px;color:var(--orange);">Chưa có việc nào của người khác để đổi.</div>`
        }
      </div>

      <div class="form-field">
        <label for="ownerReqMsgInput">Lời nhắn (tùy chọn)</label>
        <input class="apple-input" id="ownerReqMsgInput" placeholder="Ví dụ: Hôm nay mình về trễ, nấu hộ mình nhé..." maxlength="180" />
      </div>

      <button class="primary-btn" id="sendOwnerReqBtn" style="width:100%;">Gửi yêu cầu chờ đồng ý</button>
    `);

    els.sheetPanel.querySelectorAll("[data-owner-req-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        reqMode = btn.dataset.ownerReqMode;
        els.sheetPanel.querySelectorAll("[data-owner-req-mode]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        document.getElementById("reassignBox").style.display =
          reqMode === "reassign" ? "block" : "none";
        document.getElementById("ownerSwapBox").style.display =
          reqMode === "swap" ? "block" : "none";
      });
    });

    els.sheetPanel.querySelectorAll("[data-pick-replace]").forEach((btn) => {
      btn.addEventListener("click", () => {
        chosenTargetMemberId = Number.parseInt(btn.dataset.pickReplace, 10);
        els.sheetPanel.querySelectorAll("[data-pick-replace]").forEach((b) => {
          b.classList.toggle("selected", b === btn);
        });
      });
    });

    document.getElementById("sendOwnerReqBtn")?.addEventListener("click", async () => {
      const message = document.getElementById("ownerReqMsgInput")?.value || "";
      let body = null;
      if (reqMode === "reassign") {
        if (!chosenTargetMemberId) {
          showToast("Chưa có thành viên khác để gửi yêu cầu.");
          return;
        }
        body = {
          request_type: "reassign",
          assignment_id: assignment.id,
          new_member_id: chosenTargetMemberId,
          message,
        };
      } else {
        const targetId = Number.parseInt(
          document.getElementById("ownerSwapSelect")?.value || "0",
          10
        );
        if (!targetId) {
          showToast("Chưa có công việc của người khác để đổi.");
          return;
        }
        body = {
          request_type: "swap",
          assignment_id: assignment.id,
          target_assignment_id: targetId,
          message,
        };
      }
      try {
        state.data = await api("/api/schedule-requests", {
          method: "POST",
          body: JSON.stringify(body),
        });
        closeSheet();
        renderAll();
        showToast("Đã gửi yêu cầu thay lịch chờ người nhận đồng ý!");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openSlotSheet(dayIdx, choreId) {
    const data = state.data;
    if (!data?.authenticated) return;
    const chore = data.chores.find((c) => c.id === choreId);
    const dayObj = data.days.find((d) => d.day_of_week === dayIdx);
    const assignment = data.assignments.find(
      (a) => a.day_of_week === dayIdx && a.chore_id === choreId
    );
    if (!chore || !dayObj) return;
    const me = getCurrentMember();

    if (!assignment) {
      openSheet(`
        <div class="sheet-header">
          <div>
            <h2 class="sheet-title">${esc(chore.title)}</h2>
            <div style="font-size:13px;color:var(--text-secondary);">${esc(dayObj.label)} (${formatDateShort(dayObj.date)}) • Hạn ${esc(chore.default_deadline_time)}</div>
          </div>
          <button class="pill-action" data-close-sheet>Đóng</button>
        </div>
        ${chore.area_details ? `<div class="area-note-box" style="margin-bottom:14px;">${esc(chore.area_details)}</div>` : ""}
        <div class="form-field">
          <label for="slotNoteInput">Ghi chú (không bắt buộc)</label>
          <input class="apple-input" id="slotNoteInput" placeholder="Ví dụ: Nấu mì quảng, hết túi rác..." maxlength="140" />
        </div>
        <button class="primary-btn" id="confirmRegisterBtn" style="width:100%;">Đăng ký cho tôi (${esc(me.name)})</button>
      `);

      document.getElementById("confirmRegisterBtn")?.addEventListener("click", async () => {
        const note = document.getElementById("slotNoteInput")?.value || "";
        try {
          state.data = await api("/api/assignments/register", {
            method: "POST",
            body: JSON.stringify({
              week_start_date: state.weekStart,
              day_of_week: dayIdx,
              chore_id: choreId,
              note,
            }),
          });
          closeSheet();
          renderAll();
          showToast("Đã đăng ký lịch thành công!");
        } catch (err) {
          showToast(err.message);
          await loadBootstrap();
        }
      });
      return;
    }

    const isMine = assignment.member_id === state.currentMemberId;
    const isCompleted = assignment.status === "completed";
    let statusSummary = `Chưa check-in • Hạn trước ${chore.default_deadline_time} (${formatDateShort(dayObj.date)})`;
    if (isCompleted) {
      statusSummary =
        assignment.timeliness === "on_time"
          ? `Đã check-in trước hạn lúc ${formatDateTimeShort(assignment.checked_in_at)} (+${assignment.points_awarded || 20}đ)`
          : `Đã check-in trễ hạn lúc ${formatDateTimeShort(assignment.checked_in_at)} (+${assignment.points_awarded || 8}đ)`;
    } else if (assignment.is_overdue) {
      statusSummary = `Đang quá hạn (hạn ${chore.default_deadline_time} ngày ${formatDateShort(dayObj.date)})`;
    }

    openSheet(`
      <div class="sheet-header">
        <div>
          <h2 class="sheet-title">${esc(chore.title)}</h2>
          <div style="font-size:13px;color:var(--text-secondary);">${esc(dayObj.label)} (${formatDateShort(dayObj.date)})</div>
        </div>
        <button class="pill-action" data-close-sheet>Đóng</button>
      </div>

      ${chore.area_details ? `<div class="area-note-box" style="margin-bottom:12px;">${esc(chore.area_details)}</div>` : ""}

      <div class="apple-card" style="background:var(--bg-secondary);margin-bottom:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div style="display:flex;align-items:center;gap:10px;">
            ${renderAvatarHtml(assignment.member_name, assignment.member_color, "lg")}
            <div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-weight:700;font-size:16px;">${esc(assignment.member_name)}${isMine ? " (Bạn)" : ""}</span>
                ${assignment.covering_for_name ? `<span class="covering-badge">Nấu hộ ${esc(assignment.covering_for_name)}</span>` : ""}
              </div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">${esc(statusSummary)}</div>
            </div>
          </div>
          ${renderCheckinRing(assignment, isMine, true)}
        </div>
      </div>

      ${
        isMine
          ? `
          <div class="form-field">
            <label for="editNoteInput">Ghi chú công việc</label>
            <input class="apple-input" id="editNoteInput" value="${esc(assignment.note)}" placeholder="Thêm ghi chú..." maxlength="140" />
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="primary-btn" id="saveNoteBtn" style="flex:1;">Lưu ghi chú</button>
            <button class="secondary-btn" id="sheetCheckinBtn" style="flex:1;">
              ${isCompleted ? "Bỏ check-in" : "Check-in xong"}
            </button>
          </div>
          ${
            !isCompleted
              ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
                  <button class="secondary-btn" id="requestChangeBtn" style="flex:1;">${chore.group_name === "Nấu ăn" ? "Nhờ nấu hộ / Đổi" : "Nhờ thay / Đổi lịch"}</button>
                  <button class="danger-btn" id="unregisterBtn" style="flex:1;">Hủy đăng ký</button>
                 </div>`
              : ""
          }
          `
          : `
          ${assignment.note ? `<p style="font-size:13px;color:var(--text-secondary);">Ghi chú: <b>${esc(assignment.note)}</b></p>` : ""}
          ${
            !isCompleted
              ? `<button class="primary-btn" id="requestChangeBtn" style="width:100%;">Đề nghị thay / đổi lịch với ${esc(assignment.member_name)}</button>
                 <p style="font-size:12px;color:var(--text-tertiary);margin:8px 0 0;text-align:center;">Bạn không thể tự ý hủy lịch của người khác; mọi thay đổi cần ${esc(assignment.member_name)} đồng ý.</p>`
              : `<p style="font-size:13px;color:var(--green);text-align:center;">Công việc này đã được ${esc(assignment.member_name)} check-in hoàn thành.</p>`
          }
          `
      }
    `);

    document.getElementById("saveNoteBtn")?.addEventListener("click", async () => {
      const note = document.getElementById("editNoteInput")?.value || "";
      try {
        state.data = await api(`/api/assignments/${assignment.id}/note`, {
          method: "PATCH",
          body: JSON.stringify({ note }),
        });
        closeSheet();
        renderAll();
        showToast("Đã lưu ghi chú.");
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("sheetCheckinBtn")?.addEventListener("click", async () => {
      await handleCheckin(assignment.id);
      closeSheet();
    });

    document.getElementById("requestChangeBtn")?.addEventListener("click", () => {
      openRequestChangeSheet(assignment, chore, dayObj);
    });

    document.getElementById("unregisterBtn")?.addEventListener("click", async () => {
      try {
        state.data = await api("/api/assignments/unregister", {
          method: "POST",
          body: JSON.stringify({ assignment_id: assignment.id }),
        });
        closeSheet();
        renderAll();
        showToast("Đã hủy đăng ký lịch của bạn.");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openEditChoreSheet(chore = null) {
    const isNew = !chore;
    openSheet(`
      <div class="sheet-header">
        <h2 class="sheet-title">${isNew ? "Thêm đầu việc mới" : "Chỉnh sửa công việc"}</h2>
        <button class="pill-action" data-close-sheet>Đóng</button>
      </div>
      <form id="choreForm">
        <div class="form-field">
          <label for="choreTitleInput">Tên công việc</label>
          <input class="apple-input" id="choreTitleInput" value="${esc(chore?.title || "")}" placeholder="Ví dụ: Dọn nhà vệ sinh tầng 2" maxlength="60" required />
        </div>
        <div class="form-field">
          <label for="choreGroupInput">Nhóm khu vực</label>
          <input class="apple-input" id="choreGroupInput" value="${esc(chore?.group_name || "Tầng 1")}" placeholder="Ví dụ: Nấu ăn, Tầng 1, Nhà vệ sinh tầng 1..." maxlength="40" required />
        </div>
        <div class="form-field">
          <label for="choreDetailsInput">Ghi chú phạm vi khu vực (mở ra xem dưới phân công)</label>
          <input class="apple-input" id="choreDetailsInput" value="${esc(chore?.area_details || "")}" placeholder="Ví dụ: Bao gồm: ban công, sàn, cầu thang" maxlength="160" />
        </div>
        <div class="form-field">
          <label for="choreDeadlineInput">Giờ hạn chót mỗi ngày (HH:MM)</label>
          <input class="apple-input" id="choreDeadlineInput" type="time" value="${esc(chore?.default_deadline_time || "21:30")}" required />
        </div>
        ${
          !isNew
            ? `<div class="switch-row">
                <span style="font-weight:600;font-size:14px;">Hiển thị trên lịch tuần</span>
                <button type="button" class="ios-switch ${chore.is_active ? "on" : ""}" id="choreActiveSwitch"></button>
               </div>`
            : ""
        }
        <button class="primary-btn" type="submit" style="width:100%;margin-top:8px;">
          ${isNew ? "Thêm công việc" : "Lưu thay đổi"}
        </button>
      </form>
    `);

    let isActive = chore ? Boolean(chore.is_active) : true;
    const activeSw = document.getElementById("choreActiveSwitch");
    activeSw?.addEventListener("click", () => {
      isActive = !isActive;
      activeSw.classList.toggle("on", isActive);
    });

    document.getElementById("choreForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = document.getElementById("choreTitleInput").value.trim();
      const group_name = document.getElementById("choreGroupInput").value.trim();
      const area_details = document.getElementById("choreDetailsInput").value.trim();
      const default_deadline_time = document.getElementById("choreDeadlineInput").value;
      try {
        if (isNew) {
          await api("/api/chores", {
            method: "POST",
            body: JSON.stringify({ title, group_name, area_details, default_deadline_time }),
          });
        } else {
          await api(`/api/chores/${chore.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              title,
              group_name,
              area_details,
              default_deadline_time,
              is_active: isActive,
            }),
          });
        }
        await loadBootstrap();
        closeSheet();
        showToast(isNew ? "Đã thêm đầu việc mới." : "Đã cập nhật đầu việc.");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openShareSheet() {
    const url = window.location.href;
    openSheet(`
      <div class="sheet-header">
        <h2 class="sheet-title">Mời mọi người vào đăng ký</h2>
        <button class="pill-action" data-close-sheet>Đóng</button>
      </div>
      <p style="font-size:14px;color:var(--text-secondary);margin-top:0;">
        Gửi đường dẫn này để mọi người tự đăng ký tài khoản riêng và đăng ký lịch chung:
      </p>
      <div class="form-field">
        <input class="apple-input" id="shareUrlInput" value="${esc(url)}" readonly />
      </div>
      <button class="primary-btn" id="copyShareUrlBtn" style="width:100%;">Sao chép đường dẫn</button>
    `);

    document.getElementById("copyShareUrlBtn")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(url);
        showToast("Đã sao chép đường dẫn!");
      } catch {
        const inp = document.getElementById("shareUrlInput");
        inp?.select();
        document.execCommand("copy");
        showToast("Đã sao chép đường dẫn!");
      }
    });
  }

  // ---------- Actions ----------

  async function registerNow(dayIdx, choreId) {
    try {
      state.data = await api("/api/assignments/register", {
        method: "POST",
        body: JSON.stringify({
          week_start_date: state.weekStart,
          day_of_week: dayIdx,
          chore_id: choreId,
          note: "",
        }),
      });
      renderAll();
      showToast("Đã đăng ký nhận việc!");
    } catch (err) {
      showToast(err.message);
      await loadBootstrap();
    }
  }

  async function handleCheckin(assignmentId) {
    try {
      const updated = await api("/api/assignments/checkin", {
        method: "POST",
        body: JSON.stringify({ assignment_id: assignmentId }),
      });
      state.data = updated;
      renderAll();
      const item = updated.assignments.find((a) => a.id === assignmentId);
      const rk = updated.rank_event;
      if (item?.status === "completed") {
        if (rk?.promoted) {
          showToast(
            `Thăng hạng ${rk.new_rank.full_name}! (+${rk.points_delta}đ • Chuỗi ${rk.streak}🔥)`,
            3800
          );
        } else if (item.timeliness === "on_time") {
          showToast(
            `Check-in trước hạn! +${rk?.points_delta || 20}đ • ${rk?.new_rank?.full_name || ""}`
          );
        } else {
          showToast(
            `Check-in trễ hạn (+${rk?.points_delta || 8}đ • ${rk?.new_rank?.full_name || ""})`
          );
        }
      } else {
        showToast("Đã bỏ đánh dấu check-in.");
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  // ---------- Event Delegation ----------

  document.addEventListener("submit", async (e) => {
    if (e.target.id === "authGateRegisterForm") {
      e.preventDefault();
      const name = document.getElementById("regDisplayName").value.trim();
      const username = document.getElementById("regUsername").value.trim();
      const password = document.getElementById("regPassword").value;
      const confirm = document.getElementById("regPasswordConfirm").value;
      if (password !== confirm) {
        showToast("Mật khẩu nhập lại chưa khớp.");
        return;
      }
      try {
        const res = await api("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({ name, username, password }),
        });
        await loadBootstrap(null, true);
        showToast(`Đăng ký thành công! Chào ${res.member.name}`);
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    if (e.target.id === "authGateLoginForm") {
      e.preventDefault();
      const username = document.getElementById("loginUsername").value.trim();
      const password = document.getElementById("loginPassword").value;
      try {
        const res = await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        });
        await loadBootstrap(null, true);
        showToast(`Chào mừng ${res.member.name} trở lại!`);
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    if (e.target.id === "personalSettingsForm") {
      e.preventDefault();
      const name = document.getElementById("myDisplayNameInput").value.trim();
      const newPwd = document.getElementById("myNewPasswordInput").value;
      const body = { name, theme_preference: state.theme };
      if (newPwd) body.new_password = newPwd;
      try {
        await api("/api/me/preferences", {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        await loadBootstrap();
        showToast("Đã lưu cài đặt riêng của bạn!");
      } catch (err) {
        showToast(err.message);
      }
    }
  });

  document.addEventListener("click", async (e) => {
    const authModeBtn = e.target.closest("[data-auth-mode]");
    if (authModeBtn) {
      state.authMode = authModeBtn.dataset.authMode;
      renderAll();
      return;
    }

    const tabBtn = e.target.closest("[data-tab]");
    if (tabBtn) {
      state.tab = tabBtn.dataset.tab;
      renderAll();
      return;
    }

    if (e.target.closest("[data-close-sheet]") || e.target === els.sheetBackdrop) {
      closeSheet();
      return;
    }

    const themeBtn = e.target.closest("[data-set-theme]");
    if (themeBtn) {
      applyTheme(themeBtn.dataset.setTheme, true, true);
      return;
    }

    const areaToggle = e.target.closest("[data-toggle-area]");
    if (areaToggle) {
      e.stopPropagation();
      const cid = Number.parseInt(areaToggle.dataset.toggleArea, 10);
      if (state.expandedAreas.has(cid)) state.expandedAreas.delete(cid);
      else state.expandedAreas.add(cid);
      renderAll();
      return;
    }

    const debtToggle = e.target.closest("[data-toggle-debt]");
    if (debtToggle) {
      e.stopPropagation();
      const debtId = Number.parseInt(debtToggle.dataset.toggleDebt, 10);
      try {
        state.data = await api(
          `/api/cooking-debts/${debtId}/toggle?week=${encodeURIComponent(state.weekStart)}`,
          { method: "POST" }
        );
        renderAll();
        const updatedDebt = state.data.cooking_debts.find((d) => d.id === debtId);
        showToast(
          updatedDebt?.status === "settled"
            ? "Đã đánh dấu trả nợ lượt nấu ăn!"
            : "Đã bỏ đánh dấu trả nợ."
        );
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const respondBtn = e.target.closest("[data-respond-req]");
    if (respondBtn) {
      const [reqIdStr, decision] = respondBtn.dataset.respondReq.split(":");
      try {
        state.data = await api(`/api/schedule-requests/${reqIdStr}/respond`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        renderAll();
        if (decision === "approve") showToast("Đã đồng ý thay đổi lịch!");
        else if (decision === "reject") showToast("Đã từ chối yêu cầu đổi lịch.");
        else showToast("Đã thu hồi yêu cầu.");
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const checkinBtn = e.target.closest("[data-checkin]");
    if (checkinBtn) {
      e.stopPropagation();
      const assignmentId = Number.parseInt(checkinBtn.dataset.checkin, 10);
      await handleCheckin(assignmentId);
      return;
    }

    const quickRegBtn = e.target.closest("[data-quick-register]");
    if (quickRegBtn) {
      e.stopPropagation();
      const [d, c] = quickRegBtn.dataset.quickRegister.split(":").map(Number);
      await registerNow(d, c);
      return;
    }

    const openSlotBtn = e.target.closest("[data-open-slot]");
    if (openSlotBtn) {
      const [d, c] = openSlotBtn.dataset.openSlot.split(":").map(Number);
      openSlotSheet(d, c);
      return;
    }

    const dayPill = e.target.closest("[data-select-day]");
    if (dayPill) {
      state.selectedDay = Number.parseInt(dayPill.dataset.selectDay, 10);
      renderAll();
      return;
    }

    const filterBtn = e.target.closest("[data-filter]");
    if (filterBtn) {
      state.filter = filterBtn.dataset.filter;
      renderAll();
      return;
    }

    const editChoreBtn = e.target.closest("[data-edit-chore]");
    if (editChoreBtn) {
      const cid = Number.parseInt(editChoreBtn.dataset.editChore, 10);
      const chore = state.data?.chores.find((c) => c.id === cid);
      if (chore) openEditChoreSheet(chore);
      return;
    }

    if (e.target.closest("#prevWeekBtn")) {
      await loadBootstrap(addDaysIso(state.weekStart, -7));
      return;
    }
    if (e.target.closest("#nextWeekBtn")) {
      await loadBootstrap(addDaysIso(state.weekStart, 7));
      return;
    }
    if (e.target.closest("#todayWeekBtn")) {
      await loadBootstrap(null, true);
      return;
    }
    if (e.target.closest("#logoutBtn")) {
      await performLogout();
      return;
    }

    if (e.target.closest("#copyPrevWeekBtn")) {
      try {
        state.data = await api("/api/weeks/copy-previous", {
          method: "POST",
          body: JSON.stringify({ week_start_date: state.weekStart }),
        });
        renderAll();
        showToast("Đã sao chép lịch từ tuần trước vào các ô trống!");
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    if (e.target.closest("#autoBalanceBtn")) {
      try {
        state.data = await api("/api/weeks/auto-balance", {
          method: "POST",
          body: JSON.stringify({ week_start_date: state.weekStart }),
        });
        renderAll();
        showToast("Đã chia đều các công việc còn trống!");
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    if (e.target.closest("#addChoreBtn")) {
      openEditChoreSheet(null);
      return;
    }
  });

  els.currentMemberBtn.addEventListener("click", () => openAccountSheet());
  els.shareBtn.addEventListener("click", () => openShareSheet());
  els.themeToggleBtn.addEventListener("click", () => {
    const order = ["auto", "light", "dark"];
    const next = order[(order.indexOf(state.theme) + 1) % order.length];
    applyTheme(next, true, true);
  });

  // ---------- Realtime SSE ----------

  function connectSSE() {
    const es = new EventSource("/api/events");
    es.addEventListener("connected", () => {
      state.sseConnected = true;
      els.liveDot.classList.remove("offline");
      els.liveText.textContent = "Đang đồng bộ";
    });
    es.addEventListener("sync", () => {
      if (state.data?.authenticated) {
        loadBootstrap(state.weekStart).catch(() => {});
      }
    });
    es.onerror = () => {
      state.sseConnected = false;
      els.liveDot.classList.add("offline");
      els.liveText.textContent = "Đang kết nối lại...";
    };
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      loadBootstrap(state.weekStart).catch(() => {});
    }
  });

  // ---------- Boot ----------
  applyTheme(state.theme, false, false);
  loadBootstrap(null, true)
    .then(() => {
      connectSSE();
    })
    .catch((err) => {
      els.appRoot.innerHTML = `<div class="apple-card empty-state">Không thể kết nối máy chủ: ${esc(err.message)}</div>`;
    });
})();
