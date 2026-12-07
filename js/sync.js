/* =========================================================
 * 雲端同步：學生用學校 Google 帳號登入後，網站紀錄（任務打勾、公告已讀、集章、角色）
 * 會存到課外組的「學生紀錄」試算表（Apps Script），換手機、換電腦也能接著用。
 *
 * - 登入用 Google 官方的「使用 Google 帳戶登入」（Google Identity Services），網站拿到的是
 *   Google 簽發的身分證明（ID token），不會經手密碼。
 * - Apps Script 收到資料時，會向 Google 確認身分證明是真的、是學校帳號，才寫入或讀出那位學生自己的紀錄。
 * - 設定在 data.js 的 sync：clientId（Google Cloud 的 OAuth 用戶端 ID）、scriptUrl（Apps Script 部署網址）。
 *   兩個都填好才會出現登入按鈕；沒填時網站和以前一樣，紀錄只存在瀏覽器。
 * - Apps Script 程式碼在 scripts/apps-script/sync.gs。
 * ========================================================= */
(function (D) {
  "use strict";
  var CFG = (D && D.sync) || {};
  var ok = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(CFG.clientId || "") && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(CFG.scriptUrl || "");
  var LSK = "thuarch:sync:";
  var ls = {
    get: function (k) { try { return localStorage.getItem(LSK + k); } catch (e) { return null; } },
    set: function (k, v) { try { v == null ? localStorage.removeItem(LSK + k) : localStorage.setItem(LSK + k, v); } catch (e) {} },
  };
  var S = {
    enabled: ok,
    user: null,          // { email, name, picture }
    token: null,         // Google ID token（約 1 小時有效）
    lastSync: +ls.get("at") || 0,
    status: "",          // 顯示在角色面板上的同步狀態
    onLogin: null,       // (cloudData, cloudUpdated) => void，由 game.js 設定
    collect: null,       // () => data，由 game.js 設定
    onChange: null,      // () => void，狀態改變時重畫面板
  };
  var gsiReady = null, saveTimer = null, pending = false, waiters = [];

  function decode(t) { // 只用來顯示名字與信箱；真正的驗證在 Apps Script
    try { var p = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); return JSON.parse(decodeURIComponent(escape(atob(p + "===".slice((p.length + 3) % 4))))); } catch (e) { return {}; }
  }
  function setStatus(s) { S.status = s; if (S.onChange) S.onChange(); }
  function call(action, extra) {
    var body = Object.assign({ action: action, token: S.token }, extra || {});
    // text/plain 避免瀏覽器先送預檢請求（Apps Script 不支援），回應會轉址到 googleusercontent.com 並允許跨站讀取
    return fetch(CFG.scriptUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }
  function loadGsi() {
    if (gsiReady) return gsiReady;
    gsiReady = new Promise(function (res, rej) {
      var s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client"; s.async = true;
      s.onload = function () {
        google.accounts.id.initialize({ client_id: CFG.clientId, callback: onCredential, auto_select: true, cancel_on_tap_outside: true, use_fedcm_for_prompt: true });
        res();
      };
      s.onerror = function () { gsiReady = null; rej(new Error("無法載入 Google 登入")); };
      document.head.appendChild(s);
    });
    return gsiReady;
  }
  // Google 登入成功（按鈕或自動登入）時會呼叫這裡
  function onCredential(resp) {
    var p = decode(resp.credential), first = !S.user;
    S.token = resp.credential;
    S.user = { email: p.email || "", name: p.name || "", picture: p.picture || "" };
    ls.set("email", S.user.email);
    waiters.splice(0).forEach(function (f) { f(true); });
    if (first) pull(); else if (pending) push();
  }
  function pull() {
    setStatus("同步中…");
    call("load").then(function (r) {
      if (!r.ok) return fail(r);
      if (S.onLogin) S.onLogin(r.data || null, r.updated || 0, S.lastSync);
      push(true);
    }).catch(function () { setStatus("暫時連不上，紀錄先存在這台裝置"); });
  }
  function push(now) {
    if (!S.user) return;
    pending = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      if (!S.token) return refresh();
      call("save", { data: S.collect ? S.collect() : {} }).then(function (r) {
        if (!r.ok) return fail(r);
        pending = false; S.lastSync = r.updated || Date.now(); ls.set("at", String(S.lastSync));
        var d = new Date(S.lastSync);
        setStatus("已同步 " + ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2));
      }).catch(function () { setStatus("暫時連不上，紀錄先存在這台裝置，下次會再同步"); });
    }, now ? 0 : 1500);
  }
  function fail(r) {
    if (r.error === "auth") { S.token = null; return refresh(); } // 身分證明過期：請 Google 換一張新的
    if (r.error === "domain") { logout(true); setStatus("請改用東海大學的 Google 帳號登入"); return; }
    setStatus("同步失敗（" + (r.error || "未知原因") + "），紀錄先存在這台裝置");
  }
  function refresh() { // 身分證明過期時，靜靜地向 Google 重新取得；拿不到就請學生再按一次登入
    loadGsi().then(function () {
      google.accounts.id.prompt(function (n) {
        if (n.isNotDisplayed && n.isNotDisplayed() || n.isSkippedMoment && n.isSkippedMoment()) { if (!S.token) { setStatus("登入已過期，請再按一次登入"); S.user = null; if (S.onChange) S.onChange(); } }
      });
    });
  }
  function logout(silent) {
    S.user = null; S.token = null; ls.set("email", null);
    try { google.accounts.id.disableAutoSelect(); } catch (e) {}
    if (!silent) setStatus("已登出，紀錄仍保留在這台裝置");
    else if (S.onChange) S.onChange();
  }

  S.renderButton = function (el) {
    if (!ok || !el) return;
    loadGsi().then(function () {
      el.innerHTML = "";
      google.accounts.id.renderButton(el, { type: "standard", theme: "outline", size: "large", text: "signin_with", shape: "pill", locale: "zh-TW", width: 240 });
    }).catch(function (e) { el.textContent = e.message; });
  };
  S.changed = function () { if (S.user) push(); };
  S.logout = function () { logout(false); };
  S.remove = function () { // 刪除雲端紀錄（這台裝置的紀錄保留）
    if (!S.user) return Promise.resolve();
    return call("delete").then(function (r) { if (!r.ok) return fail(r); logout(true); ls.set("at", null); S.lastSync = 0; setStatus("雲端紀錄已刪除，這台裝置的紀錄仍保留"); });
  };
  S.start = function () { // 曾經登入過的裝置，開啟網站時自動登入
    if (ok && ls.get("email")) loadGsi().then(function () { google.accounts.id.prompt(); }).catch(function () {});
  };
  window.CloudSync = S;
})(typeof SITE_DATA !== "undefined" ? SITE_DATA : null);
