/**
 * CLUB ON. 體能行政群島：學生紀錄雲端同步（Google Apps Script）
 *
 * 用法：在「CLUB ON. 學生紀錄」試算表 → 擴充功能 → Apps Script，把這整段貼上，
 *       改好下面的 CLIENT_ID，按「部署 → 新增部署作業 → 網頁應用程式」：
 *         執行身分：我　／　誰可以存取：所有人
 *       把部署網址（…/exec）填進網站 js/data.js 的 sync.scriptUrl。
 *
 * 安全：每次讀寫前都向 Google 確認學生送來的身分證明（ID token）：
 *   - 是發給本網站的（aud ＝ CLIENT_ID）、還沒過期、信箱已驗證
 *   - 是學校帳號（hd 在 ALLOWED_DOMAINS 裡）
 * 通過才讀寫「那位學生自己」的那一列，學生看不到彼此的紀錄。
 * 這份試算表存有學生帳號，請勿「發布到網路」或公開分享。
 */
const CLIENT_ID = "請貼上 Google Cloud 的 OAuth 用戶端 ID（….apps.googleusercontent.com）";
const ALLOWED_DOMAINS = ["go.thu.edu.tw", "thu.edu.tw"]; // 只接受這些學校網域的帳號
const SHEET_NAME = "紀錄";
const KEYS = ["read", "stamps", "tasks", "todo", "me"]; // 網站會同步的紀錄種類
const MAX_LEN = 45000; // 一格最多約 5 萬字，留一點空間

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || "{}");
    const user = verify_(req.token);
    if (!user) return out_({ ok: false, error: "auth" });
    if (user === "domain") return out_({ ok: false, error: "domain" });
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sh = sheet_(), id = "g:" + user.sub, row = findRow_(sh, id); // 加上 g: 避免試算表把長數字變成科學記號
      if (req.action === "load") {
        if (!row) return out_({ ok: true, data: null, updated: 0 });
        const v = sh.getRange(row, 1, 1, 5).getValues()[0];
        return out_({ ok: true, data: JSON.parse(v[4] || "{}"), updated: new Date(v[3]).getTime() || 0 });
      }
      if (req.action === "save") {
        const data = {};
        KEYS.forEach((k) => { if (req.data && req.data[k] !== undefined) data[k] = req.data[k]; });
        const json = JSON.stringify(data);
        if (json.length > MAX_LEN) return out_({ ok: false, error: "too_large" });
        const now = new Date(), values = [[id, user.email, user.name, now, json]];
        if (row) sh.getRange(row, 1, 1, 5).setValues(values); else sh.appendRow(values[0]);
        return out_({ ok: true, updated: now.getTime() });
      }
      if (req.action === "delete") {
        if (row) sh.deleteRow(row);
        return out_({ ok: true });
      }
      return out_({ ok: false, error: "bad_action" });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return out_({ ok: false, error: "server" });
  }
}

// 讓老師用瀏覽器打開部署網址時，看得到服務有在運作
function doGet() {
  return out_({ ok: true, service: "CLUB ON. 學生紀錄同步", users: Math.max(0, sheet_().getLastRow() - 1) });
}

function verify_(token) {
  if (!token || typeof token !== "string") return null;
  const r = UrlFetchApp.fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) return null;
  const p = JSON.parse(r.getContentText());
  if (p.aud !== CLIENT_ID) return null;
  if (!(p.iss === "accounts.google.com" || p.iss === "https://accounts.google.com")) return null;
  if (String(p.email_verified) !== "true") return null;
  if (Number(p.exp) * 1000 < Date.now()) return null;
  if (ALLOWED_DOMAINS.indexOf(p.hd) < 0) return "domain";
  return { sub: p.sub, email: p.email, name: p.name || "" };
}

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(["帳號 ID", "Email", "姓名", "更新時間", "紀錄（JSON）"]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function findRow_(sh, sub) {
  const f = sh.getRange("A:A").createTextFinder(sub).matchEntireCell(true).findNext();
  return f ? f.getRow() : 0;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
