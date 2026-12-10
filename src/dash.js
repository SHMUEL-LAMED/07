// דף הניהול של הקו (/admin): כניסה בסיסמה עם cookie חתום, ו-API ב-JSON לדף עצמו (src/dash.html).
// הסיסמה היא הסוד ADMIN_PASS ב-Cloudflare. בלי הסוד – הדף נעול. RUN_KEY לא מופיע כאן בכלל.
// הפעולות עצמן (מחיקה, העברה, תזמון, השתקה...) עוברות דרך doAdmin ו-applyReview של worker.js,
// כך שההתנהגות זהה לפקודות הקוליות דרך העוזר ובשלוחה 7.
import PAGE from "./dash.html";
import { factory } from "./factory.js";
import { portal } from "./portal.js";

const COOKIE = "adm", TTL_DAYS = 30, MAX_FAILS = 6, FAIL_WINDOW = 15 * 60;
const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha = async s => b64u(await crypto.subtle.digest("SHA-256", enc.encode(s)));
// השוואה בזמן קבוע, כדי שמשך הבדיקה לא ילמד כמה תווים נכונים
function same(a, b) { a = String(a); b = String(b); let r = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return r === 0; }
// חתימת ה-cookie נגזרת מהסיסמה: שינוי הסיסמה מנתק את כל המכשירים
async function sign(env, msg) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("dash|" + env.ADMIN_PASS + "|" + (env.RUN_KEY || "")));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
// אסימון רגיל: exp.sig. אסימון צפייה בלבד (קישור לשיתוף): exp.ro.sig – מותר רק GET
// אסימון בעלים: exp.ow.sig – כניסה בסיסמה או בחשבון הגוגל של בעל הקו. רק הוא פותח את מפעל הקווים
async function newToken(env, ro = false, days = TTL_DAYS, owner = false) { const exp = String(Date.now() + days * 864e5); return ro ? exp + ".ro." + await sign(env, "ro|" + exp) : owner ? exp + ".ow." + await sign(env, "ow|" + exp) : exp + "." + await sign(env, exp); }
async function validToken(env, tok) {
  const parts = String(tok || "").split("."), exp = parts[0], sig = parts[parts.length - 1];
  if (parts.length === 4 && parts[1] === "g" && +exp > Date.now()) {
    const encoded = parts[2];
    if (!same(sig, await sign(env, "g|" + exp + "|" + encoded))) return null;
    let email;
    try { email = new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4)), c => c.charCodeAt(0))).toLowerCase(); }
    catch { return null; }
    if (await env.KV.get("portal_blocked:" + email)) return null;
    const role = await roleOf(env, email);
    if (!role) return null;
    return { ro: role === "viewer", owner: role === "owner", email, exp: +exp };
  }
  const kind = parts.length === 3 ? parts[1] : "";
  if (!exp || !sig || parts.length > 3 || (parts.length === 3 && kind !== "ro" && kind !== "ow") || !(+exp > Date.now())) return null;
  return same(sig, await sign(env, kind ? kind + "|" + exp : exp)) ? { ro: kind === "ro", owner: kind === "ow", exp: +exp } : null;
}
async function googleToken(env, email) {
  const exp = String(Date.now() + TTL_DAYS * 864e5);
  const encoded = b64u(new TextEncoder().encode(String(email).trim().toLowerCase()));
  return exp + ".g." + encoded + "." + await sign(env, "g|" + exp + "|" + encoded);
}
const cookie = (req, name) => { const m = new RegExp("(?:^|;\\s*)" + name + "=([^;]*)").exec(req.headers.get("Cookie") || ""); return m ? m[1] : ""; };
const setCookie = tok => `${COOKIE}=${tok}; Path=/admin; Max-Age=${tok ? TTL_DAYS * 86400 : 0}; HttpOnly; Secure; SameSite=Lax`;
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", ...headers } });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const GH_ORIGIN = "https://shmuel-lamed.github.io";
const corsOrigin = req => req.headers.get("Origin") === GH_ORIGIN ? GH_ORIGIN : "";
function withCors(resp, req) {
  const origin = corsOrigin(req);
  if (!origin) return resp;
  const h = new Headers(resp.headers);
  h.set("Access-Control-Allow-Origin", origin);
  h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  h.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With");
  h.set("Access-Control-Max-Age", "86400");
  h.set("Vary", "Origin");
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, ...headers } });
const esc = t => String(t ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const SMALL_CSS = `:root{color-scheme:light;--bg:#f9f9f7;--card:#fcfcfb;--ink:#0b0b0b;--mut:#52514e;--line:#e1e0d9;--acc:#2a78d6;--bad:#d03b3b}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0d0d0d;--card:#1a1a19;--ink:#fff;--mut:#c3c2b7;--line:#2c2c2a;--acc:#3987e5;--bad:#e66767}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Arial,sans-serif;padding:16px}
.box{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px 24px;width:min(380px,100%);display:grid;gap:12px}h1{margin:0;font-size:20px}p{margin:0;color:var(--mut);font-size:14px}
input{font:inherit;padding:12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:inherit;width:100%}button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:10px;background:var(--acc);color:#fff;cursor:pointer}.err{color:var(--bad);font-size:14px}code{font-size:13px;background:var(--bg);padding:2px 6px;border-radius:6px}`;
const shell = inner => `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>ניהול קו הקבוצה</title><style>${SMALL_CSS}</style></head><body>${inner}</body></html>`;
const loginPage = (err = "", gid = "") => shell(`<form class="box" method="post" action="/admin/login"><h1>ניהול קו הקבוצה</h1><p>073-351-2880</p>${err ? `<div class="err">${esc(err)}</div>` : ""}${gid ? googleBox(gid) : ""}<input type="password" name="p" placeholder="סיסמה" autocomplete="current-password" autofocus required><button>כניסה</button></form>`);
// כפתור "כניסה עם Google" בדף הכניסה של ה-Worker. אחרי אישור גוגל – /admin/glogin קובע cookie ומרענן
const googleBox = gid => `<div id="gbtn" style="min-height:44px;display:grid;justify-items:center"></div><div class="err" id="gerr"></div><p style="text-align:center">או בסיסמה:</p>
<script src="https://accounts.google.com/gsi/client" async onload="google.accounts.id.initialize({client_id:${esc(JSON.stringify(gid))},callback:async r=>{const x=await fetch('/admin/glogin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:r.credential})});const j=await x.json().catch(()=>({}));if(x.ok)location.href='/admin';else document.getElementById('gerr').textContent=j.error||'הכניסה נכשלה'}});google.accounts.id.renderButton(document.getElementById('gbtn'),{theme:'outline',size:'large',text:'signin_with',locale:'he',shape:'pill'})"></script>`;
const setupPage = shell(`<div class="box"><h1>דף הניהול נעול</h1><p>כדי להפעיל אותו צריך להגדיר סיסמה כסוד בשם <code>ADMIN_PASS</code> ב-Cloudflare: Workers &amp; Pages ← yemot-ai ← Settings ← Variables and Secrets (או <code>npx wrangler secret put ADMIN_PASS</code>). אחרי ההגדרה הדף נפתח מיד, בלי פריסה נוספת.</p></div>`);

// הגבלת ניסיונות כניסה לפי כתובת IP (נשמר ב-KV לרבע שעה)
const failKey = ip => "dash_fail:" + ip;
async function fails(env, ip) { try { return (await env.KV.get(failKey(ip), "json")) || { n: 0 }; } catch { return { n: 0 }; } }

// כניסה עם גוגל: הדפדפן מקבל מגוגל אסימון זהות (JWT חתום), והשרת בודק את החתימה מול המפתחות הציבוריים של גוגל,
// שהאסימון נועד לאפליקציה שלנו (GOOGLE_CLIENT_ID), שהמייל מאומת, ושהוא ברשימת המורשים (OWNER_EMAIL או dash_emails ב-KV)
const GOOGLE_ISS = ["accounts.google.com", "https://accounts.google.com"];
let gCerts = { at: 0, keys: [] };
const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const b64uJson = s => JSON.parse(new TextDecoder().decode(b64uBytes(s)));
async function googleCerts(force) {
  if (!force && gCerts.keys.length && Date.now() - gCerts.at < 36e5) return gCerts.keys;
  const r = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!r.ok) throw new Error("לא ניתן לבדוק את החשבון מול גוגל כרגע");
  gCerts = { at: Date.now(), keys: (await r.json()).keys || [] };
  return gCerts.keys;
}
async function googleEmail(env, tok) {
  const [h, p, sig] = String(tok || "").split(".");
  if (!h || !p || !sig) throw new Error("אסימון גוגל לא תקין");
  const head = b64uJson(h), pay = b64uJson(p);
  if (head.alg !== "RS256") throw new Error("אסימון גוגל לא תקין");
  const jwk = (await googleCerts()).find(k => k.kid === head.kid) || (await googleCerts(true)).find(k => k.kid === head.kid);
  if (!jwk) throw new Error("אסימון גוגל לא תקין");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uBytes(sig), enc.encode(h + "." + p))) throw new Error("אסימון גוגל לא תקין");
  if (pay.aud !== env.GOOGLE_CLIENT_ID || !GOOGLE_ISS.includes(pay.iss) || !(pay.exp * 1000 > Date.now())) throw new Error("אסימון גוגל לא תקין או שפג תוקפו");
  if (!(pay.email_verified === true || pay.email_verified === "true") || !pay.email) throw new Error("כתובת המייל בחשבון לא מאומתת");
  return String(pay.email).toLowerCase();
}
// מפתחות API (כמו בקלאודפלר ובימות): נוצרים בלשונית "מערכת", מוצגים פעם אחת, ונשמרת רק טביעת SHA-256 שלהם.
// הרשאות: read – קריאה בכל דף הניהול; write – פעולות ניהול; yemot – גישה ישירה ל-API של ימות (כולל קבצים).
// מפתח לא יכול ליצור מפתחות, לשנות חשבונות מורשים או לייצר קישורי צפייה.
const KEY_PREFIX = "ym07_", KEY_SCOPES = ["read", "write", "yemot"];
const KEY_ONLY_SESSION = ["keys", "emails", "share", "restore_backup", "factory"];
// פעולות ימות שמותרות דרך הנתיב yemot: עיון בקבצים, הורדה, קריאה וכתיבה של קובצי טקסט (הגדרות שלוחה), שיחות ורשימות
const YM_ALLOWED = ["GetIVR2Dir", "DownloadFile", "GetTextFile", "UploadTextFile", "GetIncomingCalls", "TzintukimListManagement"];
const loadKeys = async env => { try { return (await env.KV.get("dash_keys", "json")) || []; } catch { return []; } };
// השימוש האחרון במפתח נשמר במפתח נפרד ב-KV (dash_key_used:<id>), ורק נתיב keys כותב את רשימת המפתחות:
// כתיבה של כל הרשימה מעותק ישן הייתה עלולה להחזיר מפתח שבוטל או למחוק מפתח חדש. בזיכרון – כדי לא לכתוב בכל בקשה
const keyUsed = new Map();
async function keyAuth(env, ctx, tok) {
  const h = await sha(tok), keys = await loadKeys(env), k = keys.find(x => same(x.hash, h));
  if (!k || (k.exp && k.exp < Date.now())) return null;
  const t = Date.now();
  if (t - Math.max(k.used || 0, keyUsed.get(k.id) || 0) > 5 * 60e3) { keyUsed.set(k.id, t); ctx.waitUntil(env.KV.put("dash_key_used:" + k.id, String(t)).catch(() => {})); }
  return { key: true, id: k.id, name: k.name, scopes: k.scopes, ro: !k.scopes.includes("write"), exp: k.exp || 0 };
}
const ownerEmail = env => String(env.OWNER_EMAIL || "").trim().toLowerCase();
// מנהלי הדף: [{e, role}] – role: "admin" (כל הפעולות) או "viewer" (צפייה בלבד). רשומה ישנה (מחרוזת) = מנהל
const ROLES = ["admin", "viewer"];
const managers = async env => { try { return ((await env.KV.get("dash_emails", "json")) || []).map(x => typeof x === "string" ? { e: x, role: "admin" } : x); } catch { return []; } };
const roleOf = async (env, email) => email === ownerEmail(env) ? "owner" : ((await managers(env)).find(m => m.e === email) || {}).role || "";
// ב-KV אין הוספה אטומית, ולכן כל מופע של ה-Worker סופר את הניסיונות גם בזיכרון. הבדיקה והספירה נעשות יחד, בלי await ביניהן,
// כך שבקשות מקבילות שמגיעות לאותו מופע לא עוברות כולן את המגבלה לפני שהמונה ב-KV מתעדכן. מחזיר את מספר הניסיונות שקדמו (או -1 = חסום)
const memFails = new Map();
function failSlot(key, kvN, max = MAX_FAILS) {
  const t = Date.now(), m = memFails.get(key), live = m && t - m.at < FAIL_WINDOW * 1000, n = Math.max(+kvN || 0, live ? m.n : 0);
  if (n >= max) return -1;
  if (memFails.size > 5000) memFails.clear();
  memFails.set(key, { n: n + 1, at: live ? m.at : t });
  return n;
}
const failRelease = key => { const m = memFails.get(key); if (m) m.n = Math.max(0, m.n - 1); };
// דרך הגשר הכתובת של הדפדפן מגיעה מהגשר, ואי אפשר לסמוך עליה לגמרי: מגבלה נוספת לכל הכניסות בסיסמה דרך הגשר יחד
const BRIDGE_ALL = "bridge-all", BRIDGE_MAX = 30;
// בדיקת כניסה עם גוגל, כולל מגבלת ניסיונות. מחזיר {email, role} או זורק שגיאה בעברית
// מונה נפרד מהסיסמה (g:<ip>): כניסה מוצלחת בגוגל לא מאפסת את מונה הסיסמה, וכישלונות סיסמה לא חוסמים את גוגל.
// נספר רק אסימון לא תקין. חשבון גוגל אמיתי בלי הרשאה (למשל בדיקת גישה מהמרכז) לא נספר, ונרשם ביומן פעם בשעה לכל מייל
const gDenyLogged = new Map();
async function googleLogin(env, ip, cred, D) {
  if (!env.GOOGLE_CLIENT_ID) throw new Error("כניסה עם גוגל עוד לא הוגדרה");
  const gip = "g:" + ip, f = await fails(env, gip), slot = failSlot(gip, f.n);
  if (slot < 0) throw new Error("יותר מדי ניסיונות. נסו שוב בעוד רבע שעה");
  let email = "", role = "";
  try {
    email = String(await googleEmail(env, cred)).trim().toLowerCase();
    if (await env.KV.get("portal_blocked:" + email)) throw new Error("הגישה לשירות הושעתה");
    role = await roleOf(env, email);
    if (!role) throw new Error(`החשבון ${email} לא מורשה להיכנס לדף הניהול`);
  } catch (e) {
    let logIt = true;
    if (!email) await env.KV.put(failKey(gip), JSON.stringify({ n: slot + 1 }), { expirationTtl: FAIL_WINDOW }).catch(() => {});
    else {
      failRelease(gip);
      const t = Date.now(); logIt = !(t - (gDenyLogged.get(email) || 0) < 3600e3);
      if (logIt) { if (gDenyLogged.size > 1000) gDenyLogged.clear(); gDenyLogged.set(email, t); }
    }
    if (logIt) await D.log(env, `ניסיון כניסה עם גוגל נדחה${email ? " (" + email + ")" : ""} (${ip})`).catch(() => {});
    throw e;
  }
  memFails.delete(gip);
  if (f.n) await env.KV.delete(failKey(gip)).catch(() => {});
  await D.log(env, `כניסה לדף הניהול עם גוגל: ${email}${role === "viewer" ? " (צפייה בלבד)" : ""}`).catch(() => {});
  return { email, role };
}

export async function adminApp(req, env, ctx, u, parts, D) {
  const sub = parts[0] || "";
  if (!env.ADMIN_PASS) return html(setupPage, 503);
  // דרך הגשר ב-Supabase כל הבקשות מגיעות מאותה כתובת. אם הוגדר הסוד BRIDGE_KEY (גם כאן וגם בגשר),
  // מגבלת ניסיונות הכניסה נספרת לפי הכתובת האמיתית של הדפדפן שהגשר מעביר
  const viaBridge = !!env.BRIDGE_KEY && same(req.headers.get("x-bridge-key") || "", env.BRIDGE_KEY);
  const ip = viaBridge ? "b:" + String(req.headers.get("x-client-ip") || "?").slice(0, 64) : req.headers.get("CF-Connecting-IP") || "?";
  // GitHub Pages frontend: exact-origin CORS + short-lived signed session token.
  if (sub === "api" && req.method === "OPTIONS") {
    if (!corsOrigin(req)) return json({ error: "מקור לא מורשה" }, 403);
    return withCors(new Response(null, { status: 204 }), req);
  }
  if (sub === "api" && parts[1] === "portal") {
    const origin = req.headers.get("Origin") || "";
    if (origin && origin !== GH_ORIGIN && origin !== u.origin) return json({ error: "מקור לא מורשה" }, 403);
    return withCors(await portal(req, env, googleEmail), req);
  }
  // הגדרות ציבוריות לדף הכניסה (מזהה הלקוח של גוגל אינו סוד)
  if (sub === "api" && parts[1] === "config") return withCors(json({ google: env.GOOGLE_CLIENT_ID || "" }), req);
  if (sub === "glogin") {
    if (req.method !== "POST") return redirect("/admin");
    if ((req.headers.get("Origin") || "") !== u.origin) return json({ error: "מקור לא מורשה" }, 403);
    const body = await req.json().catch(() => ({}));
    let g;
    try { g = await googleLogin(env, ip, String(body.credential || ""), D); }
    catch (e) { return json({ error: String(e.message || e) }, 401); }
    return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": setCookie(await googleToken(env, g.email)) } });
  }
  if (sub === "api" && parts[1] === "session") {
    const origin = req.headers.get("Origin") || "";
    if (origin && origin !== GH_ORIGIN) return json({ error: "מקור לא מורשה" }, 403);
    if (req.method !== "POST") return withCors(json({ error: "שיטה לא מורשית" }, 405), req);
    const body = await req.json().catch(() => ({}));
    if (body.google) {
      let g;
      try { g = await googleLogin(env, ip, String(body.google), D); }
      catch (e) { return withCors(json({ error: String(e.message || e) }, /ניסיונות/.test(String(e.message)) ? 429 : 401), req); }
      return withCors(json({ token: await googleToken(env, g.email) }), req);
    }
    const f = await fails(env, ip);
    if (f.n >= MAX_FAILS) return withCors(json({ error: "יותר מדי ניסיונות. נסו שוב בעוד רבע שעה" }, 429), req);
    const pass = String(body.password || "");
    const gf = viaBridge ? await fails(env, BRIDGE_ALL) : null, gslot = gf ? failSlot(BRIDGE_ALL, gf.n, BRIDGE_MAX) : 0;
    const slot = gslot < 0 ? -1 : failSlot(ip, f.n);
    if (slot < 0) { if (gslot >= 0 && gf) failRelease(BRIDGE_ALL); return withCors(json({ error: "יותר מדי ניסיונות. נסו שוב בעוד רבע שעה" }, 429), req); }
    if (!pass || !same(await sha(pass), await sha(env.ADMIN_PASS))) {
      await env.KV.put(failKey(ip), JSON.stringify({ n: slot + 1 }), { expirationTtl: FAIL_WINDOW }).catch(() => {});
      if (gf) await env.KV.put(failKey(BRIDGE_ALL), JSON.stringify({ n: gslot + 1 }), { expirationTtl: FAIL_WINDOW }).catch(() => {});
      await D.log(env, `ניסיון כניסה שגוי לדף הניהול מ-GitHub Pages (${ip})`).catch(() => {});
      return withCors(json({ error: "סיסמה שגויה" }, 401), req);
    }
    memFails.delete(ip); if (gf) failRelease(BRIDGE_ALL);
    if (f.n) await env.KV.delete(failKey(ip)).catch(() => {});
    return withCors(json({ token: await newToken(env, false, TTL_DAYS, true) }), req);
  }
  if (sub === "login") {
    if (req.method !== "POST") return redirect("/admin");
    const f = await fails(env, ip), slot = failSlot(ip, f.n);
    if (slot < 0) return html(loginPage("יותר מדי ניסיונות. נסו שוב בעוד רבע שעה", env.GOOGLE_CLIENT_ID), 429);
    const form = await req.formData().catch(() => null);
    const pass = String((form && form.get("p")) || "");
    if (!pass || !same(await sha(pass), await sha(env.ADMIN_PASS))) {
      await env.KV.put(failKey(ip), JSON.stringify({ n: slot + 1 }), { expirationTtl: FAIL_WINDOW }).catch(() => {});
      await D.log(env, `ניסיון כניסה שגוי לדף הניהול (${ip})`).catch(() => {});
      return html(loginPage("סיסמה שגויה", env.GOOGLE_CLIENT_ID), 401);
    }
    memFails.delete(ip);
    if (f.n) await env.KV.delete(failKey(ip)).catch(() => {});
    return redirect("/admin", { "Set-Cookie": setCookie(await newToken(env, false, TTL_DAYS, true)) });
  }
  if (sub === "logout") return redirect("/admin", { "Set-Cookie": setCookie("") });
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("Authorization") || "");
  const queryToken = sub === "api" && parts[1] === "audio" ? String(u.searchParams.get("token") || "") : "";
  const token = cookie(req, COOKIE) || (m && m[1]) || queryToken;
  const authed = token.startsWith(KEY_PREFIX) ? await keyAuth(env, ctx, token) : await validToken(env, token);
  if (!authed) return sub === "api" ? withCors(json({ error: "לא מחובר" }, 401), req) : html(loginPage("", env.GOOGLE_CLIENT_ID));
  if (sub === "api") {
    // אותו-origin כרגיל, או GitHub Pages המדויק בלבד.
    if (req.method === "POST" && !authed.key && req.headers.get("X-Requested-With") !== "dash") return withCors(json({ error: "בקשה לא תקינה" }, 400), req);
    if (authed.key) { // הרשאות מפתח לפי נתיב וסוג בקשה
      const route = parts[1] || "", sc = authed.scopes;
      const ok = !KEY_ONLY_SESSION.includes(route) && (route === "help" || (route === "yemot" ? sc.includes("yemot") : req.method === "POST" ? sc.includes("write") : sc.includes("read") || sc.includes("write")));
      if (!ok) return withCors(json({ error: `למפתח "${authed.name}" אין הרשאה לנתיב ${route} (${req.method})` }, 403), req);
      if (req.method === "POST") ctx.waitUntil(D.log(env, `מפתח API "${authed.name}": ${route}`).catch(() => {}));
    }
    const origin = req.headers.get("Origin") || "", gh = origin === GH_ORIGIN;
    const site = req.headers.get("Sec-Fetch-Site");
    if (site && site !== "same-origin" && site !== "none" && !gh) return withCors(json({ error: "בקשה לא תקינה" }, 403), req);
    if (authed.ro && !authed.key && req.method === "POST") return withCors(json({ error: "קישור לצפייה בלבד – אי אפשר לבצע פעולות" }, 403), req);
    try { return withCors(await api(req, env, ctx, u, parts[1] || "", D, authed), req); }
    catch (e) { return withCors(json({ error: String(e.message || e) }, 500), req); }
  }
  if (sub) return redirect("/admin");
  return html(PAGE);
}

// יומני הכניסה לשלוחות של ימות (LogFolderEnterExit-YYYY-MM.ymgr): שיחות לפי יום, שעה, חבר ושלוחה
async function callLog(env, D, months = 1, keys = null) {
  const [y, m] = D.nowIL().slice(0, 7).split("-").map(Number);
  if (!keys) { keys = []; for (let i = 0; i < months; i++) keys.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7)); }
  const texts = await Promise.all(keys.map(k => D.ym(env, "GetTextFile", { what: `ivr2:/Log/LogFolderEnterExit-${k}.ymgr` }).then(r => (r && r.contents) || "").catch(() => "")));
  const calls = new Map(), last = {}, imp11 = [], ents = [];
  for (const txt of texts) for (const line of txt.split("\n")) {
    if (!line.includes("#")) continue;
    const d = Object.fromEntries(line.split("%").map(x => x.split("#")));
    if (!d.Phone || !d.EnterDate) continue;
    const [dd, mm, yy] = d.EnterDate.split("/"), day = `${yy}-${mm}-${dd}`, t = `${day} ${d.EnterTime || ""}`;
    if (!last[d.Phone] || last[d.Phone] < t) last[d.Phone] = t;
    if (d.Folder === "1/1") imp11.push({ p: d.Phone, t });
    ents.push({ p: d.Phone, t, f: d.Folder || "", x: d.ExitTime || "", id: d.CallId || t + d.Phone });
    const id = d.CallId || t + d.Phone;
    let c = calls.get(id);
    if (!c) { c = { p: d.Phone, day, h: +(d.EnterTime || "0").slice(0, 2) || 0, folders: new Set() }; calls.set(id, c); }
    if (d.Folder) c.folders.add(d.Folder);
  }
  const per = {}, byDay = {}, byHour = Array(24).fill(0), byFolder = {}, callers = {};
  for (const c of calls.values()) {
    byDay[c.day] = (byDay[c.day] || 0) + 1; byHour[c.h] = (byHour[c.h] || 0) + 1; per[c.p] = (per[c.p] || 0) + 1;
    (callers[c.day] = callers[c.day] || new Set()).add(c.p);
    for (const f of c.folders) byFolder[f] = (byFolder[f] || 0) + 1;
  }
  return { last, per, byDay, byHour, byFolder, imp11, ents, callers: Object.fromEntries(Object.entries(callers).map(([k, s]) => [k, s.size])), total: calls.size, months: keys };
}
// שלוחה 9 בזמן סקר: כשסקר נפתח, ext.ini של שלוחה 9 מוחלף בשלוחת api לנתיב poll (הכתובת נלקחת מ-api_link של שלוחה 8).
// הקובץ המקורי (האירוע) נשמר ב-KV וחוזר כשהסקר נסגר או נמחק. קובץ שלא נקרא לא נכתב
const POLL_EXT = "ivr2:/9/ext.ini";
async function pollExt(env, D, on) {
  if (on) {
    if (await env.KV.get("poll_prev_ini9") !== null) return;
    const cur = await D.ym(env, "GetTextFile", { what: POLL_EXT }), ref = await D.ym(env, "GetTextFile", { what: "ivr2:/8/ext.ini" });
    if (!cur || cur.responseStatus !== "OK" || typeof cur.contents !== "string") throw new Error("לא הצלחתי לקרוא את ההגדרות של שלוחה 9, לכן לא שיניתי אותה");
    const m = /api_link\s*=\s*(https?:\/\/[^\/\s]+)/i.exec((ref && ref.contents) || "");
    if (!m || !env.RUN_KEY) throw new Error("לא נמצאה כתובת השרת בשלוחה 8, לכן שלוחה 9 לא הוחלפה");
    await env.KV.put("poll_prev_ini9", cur.contents);
    const r = await D.ym(env, "UploadTextFile", { what: POLL_EXT, contents: `type=api\napi_link=${m[1]}/poll/x/${env.RUN_KEY}\n` });
    if (!r || r.responseStatus !== "OK") { await env.KV.delete("poll_prev_ini9"); throw new Error("ימות לא אישרו את שינוי שלוחה 9"); }
  } else {
    const prev = await env.KV.get("poll_prev_ini9"); if (prev === null) return;
    const r = await D.ym(env, "UploadTextFile", { what: POLL_EXT, contents: prev });
    if (!r || r.responseStatus !== "OK") throw new Error("ימות לא אישרו את החזרת שלוחה 9 לאירוע. נסו שוב");
    await env.KV.delete("poll_prev_ini9");
  }
}
// אחרי שחזור גיבוי: בונים מחדש את מה שבקו לפי מה ששוחזר (תפריטי רשימת החברים, שלוחה 9 של האירוע ומצב הסקר),
// כדי שהקו וה-KV לא יסתרו. רק מה שבאמת השתנה. מחזיר אזהרות (למשל ימות לא אישרו את שינוי שלוחה 9)
async function restoreBefore(env, D) { return { people: await env.KV.get("people"), event: await env.KV.get("event") }; }
async function restoreAfter(env, D, done, before) {
  const warn = [];
  if (done.includes("people") && (await env.KV.get("people")) !== before.people) {
    const key = p => [p.p, p.n, p.c, p.s || ""].join("|"), was = new Set((JSON.parse(before.people || "[]") || []).map(key)), people = await D.peopleList(env);
    await D.bgAdd(env, D.peopleRegenSteps(people, people.filter(p => !was.has(key(p)))));
  }
  if (done.includes("polls")) { try { await pollExt(env, D, (await D.kvGet(env, "polls", [])).some(p => !p.closed)); } catch (e) { warn.push(String(e.message || e)); } }
  if (done.includes("event") && (await env.KV.get("event")) !== before.event) {
    const ev = await D.curEvent(env);
    await D.bgAdd(env, [{ k: "tts", path: "/9", name: "M1000", text: D.event9Menu(ev) }, ...await D.ini9Steps(env, ev.title)]);
  }
  return warn;
}
async function audit(env, auth, route, body) {
  const by = auth.key ? "מפתח " + auth.name : auth.email || (auth.owner ? "בעלים (סיסמה)" : "סיסמה");
  const what = [body.op, body.type, body.a && body.a.type, body.list].filter(x => typeof x === "string").join(" ").slice(0, 80);
  // כל רשומה במפתח משלה ב-KV (הרשומה עצמה ב-metadata), כדי ששתי פעולות בו-זמנית לא ידרסו זו את זו.
  // המפתח ממוין מהחדש לישן. הרשימה הישנה ("audit") נשארת לקריאה בלבד
  const t = Date.now();
  await env.KV.put("audit:" + String(9e15 - t).padStart(16, "0") + ":" + crypto.randomUUID().slice(0, 6), "1", { metadata: { t, by: by.slice(0, 120), r: String(route).slice(0, 40), w: what }, expirationTtl: 365 * 86400 });
}
async function auditLoad(env, D) {
  const [ls, old] = await Promise.all([env.KV.list({ prefix: "audit:", limit: 1000 }).catch(() => ({ keys: [] })), D.kvGet(env, "audit", [])]);
  return [...(ls.keys || []).map(k => k.metadata).filter(x => x && x.t), ...(Array.isArray(old) ? old : [])].sort((x, y) => y.t - x.t).slice(0, 1000);
}
// n הימים האחרונים לפי התאריך בישראל (מהישן לחדש). צעד לפי לוח השנה ולא 24 שעות, כדי שמעבר שעון לא ידלג על יום או יכפיל אותו
const ilDays = (D, n) => { const [y, m, d] = D.nowIL().slice(0, 10).split("-").map(Number), out = []; for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10)); return out; };
const membersList = (env, D) => D.ym(env, "TzintukimListManagement", { action: "getlistEnteres", TzintukimList: "members" }).then(r => r.enteres || []).catch(() => []);
const isPhone = p => /^0\d{8,9}$/.test(p);

async function api(req, env, ctx, u, name, D, auth = {}) {
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  // nm – החברים בלבד (רשימות וספירות); nmAll – כולל המספרים הנוספים של חברים (זיהוי שם לפי מספר)
  const nmAll = D.names(env), nm = D.memberNames ? D.memberNames(env) : nmAll, who = p => nmAll[p] || p || "לא ידוע";
  const admin = D.OWNER, VIA = "דף הניהול", now = Date.now();
  // יומן פעולות: כל POST נרשם עם מי שביצע אותו (מייל, מפתח API או סיסמה)
  if (req.method === "POST" && name !== "ai") ctx.waitUntil(audit(env, auth, name, body).catch(() => {}));
  switch (name) {
    case "overview": {
      const [online, counts, joins, rsvp, ev, jobs, holy, deferred, undo, watch, allCount, members, admins] = await Promise.all([
        D.onlineNow(env).then(x => x.calls).catch(() => []),
        Promise.all(D.PENDING_ORDER.map(k => D.pendingFiles(env, D.REVIEW[k].folder).then(f => f.length).catch(() => 0))),
        D.pendingFiles(env, D.REVIEW.join.folder).then(f => f.length).catch(() => 0),
        D.rsvpLoad(env).catch(() => ({})), D.curEvent(env), D.kvGet(env, "scheduled", []), D.isHoly(env).catch(() => false),
        D.kvGet(env, "deferred_tz", []), D.kvGet(env, "undo", []), D.kvGet(env, "watch", {}), D.nextFileNum(env, D.ALL).catch(() => 0),
        membersList(env, D), D.listPhones(env, "admins").catch(() => []),
      ]);
      const muted = Object.entries(watch).filter(([, w]) => w && w.hold && (!w.until || w.until > now)).map(([p, w]) => ({ p, n: who(p), until: w.until ? D.ilAt(w.until).slice(0, 16) : "" }));
      return json({
        now: D.nowIL(), names: nmAll, online: online.map(c => ({ ...c, n: nmAll[c.p] || "" })),
        pending: D.PENDING_ORDER.map((k, i) => ({ k, name: D.REVIEW[k].name, n: counts[i] })), joins,
        event: { title: ev.title, desc: ev.desc, count: Object.keys(rsvp).length, total: Object.keys(nm).length },
        jobs: jobs.filter(j => !j.done).sort((a, b) => (a.at < b.at ? -1 : 1)).slice(0, 8).map(j => ({ ...j, who: j.phone ? who(j.phone) : "" })),
        holy, deferred, undo: undo.length ? undo[undo.length - 1] : null, muted,
        members: { active: members.filter(e => e.active).length, total: members.length },
        admins: [...new Set([...admins, D.OWNER])].map(p => ({ p, n: who(p) })), allCount,
      });
    }
    case "online": {
      const { calls } = await D.onlineNow(env);
      return json({ now: D.nowIL(), online: calls.map(c => ({ ...c, n: nmAll[c.p] || "" })) });
    }
    case "hangup": {
      const id = String(body.id || "").trim(); if (!id) return json({ error: "לשיחה הזו אין מזהה, אי אפשר לנתק אותה מכאן" }, 400);
      const r = await D.ym(env, "CallAction", { ids: id, action: "set:GOasap=hangup" });
      await D.log(env, `מנהל ${who(admin)} ניתק מ${VIA} את השיחה של ${who(body.phone)}`);
      return json({ ok: r && r.responseStatus === "OK", r });
    }
    case "tzintuk": {
      const list = ["members", "admins", "general"].includes(body.list) ? body.list : "";
      if (!list) return json({ error: "רשימה לא מוכרת" }, 400);
      const r = await D.tzintuk(env, list);
      await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} צינתוק לרשימת ${list}${r.deferred ? " (נדחה למוצאי שבת/חג)" : ""}`);
      return json({ ok: !!r && r.responseStatus === "OK", deferred: !!r.deferred });
    }
    case "pending": {
      const kinds = [...D.PENDING_ORDER, "join"];
      const [lists, jmap, demap, archive] = await Promise.all([Promise.all(kinds.map(k => D.pendingFiles(env, D.REVIEW[k].folder).catch(() => []))), D.kvGet(env, "joinmap", {}), D.kvGet(env, "demap", {}), D.kvGet(env, "archive", {})]);
      return json({ names: nmAll, lists: kinds.map((k, i) => ({ k, name: D.REVIEW[k].name, folder: D.REVIEW[k].folder, files: lists[i].map(f => {
        const p = f.phone || jmap[f.name] || "", copy = k === "demoted" ? demap[f.name] : "";
        return { name: f.name, p, n: p ? nmAll[p] || "" : "", date: f.date || f.mtime || "", dur: +f.duration || 0, size: +f.size || 0, t: copy && archive[copy] ? archive[copy].t : "" };
      }) })) });
    }
    case "review": {
      const kind = D.REVIEW[body.kind] ? body.kind : "", act = String(body.act || ""), file = String(body.file || "");
      if (!kind || !/^\d+\.wav$/.test(file) || !["1", "2", "3"].includes(act)) return json({ error: "בקשה לא תקינה" }, 400);
      const f = (await D.pendingFiles(env, D.REVIEW[kind].folder)).find(x => x.name === file);
      if (!f) return json({ msg: "ההודעה הזו כבר טופלה", gone: true });
      if (kind === "join" && act === "1" && body.name) { // אישור הצטרפות עם שם שהמנהל הקליד
        const jmap = await D.kvGet(env, "joinmap", {}), p = f.phone || jmap[f.name] || "";
        if (!isPhone(p)) return json({ error: "לא ידוע מאיזה מספר הבקשה" }, 400);
        return json({ msg: await D.doAdmin(env, { type: "approve_join", phone: p, name: String(body.name).trim().slice(0, 40) }, admin, VIA) });
      }
      return json({ msg: await D.applyReview(env, ctx, kind, f, act, admin, " מ" + VIA) });
    }
    case "audio": { // השמעת הקלטה מהקו בדפדפן (רק מתיקיות ההודעות)
      const p = String(u.searchParams.get("p") || "");
      const folders = [...Object.values(D.REVIEW).map(r => r.folder), D.ALL, D.IMPORTANT, "/DeletedByAdmin"];
      const ok = audioPathOk(D, p) && (folders.some(f => p.startsWith(f + "/")) || /^\/personalMessages\/Phone\/\d+(\/Old)?\/\d+\.wav$/.test(p));
      if (!ok) return json({ error: "נתיב לא מורשה" }, 400);
      const bytes = await D.ym(env, "DownloadFile", { path: "ivr2:" + p });
      if (!bytes || bytes.length < 100 || bytes[0] === 0x7b) return json({ error: "הקובץ לא נמצא" }, 404);
      return new Response(bytes, { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=600", "Content-Disposition": `inline; filename="${p.split("/").pop()}"` } });
    }
    case "messages": {
      const n = Math.min(+u.searchParams.get("n") || 200, 3000);
      const [all, imp, archive] = await Promise.all([D.allFiles(env, D.ALL), D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.IMPORTANT }).catch(() => ({})), D.kvGet(env, "archive", {})]);
      const impSizes = new Set((imp.files || []).filter(f => /^\d+\.wav$/.test(f.name)).map(f => f.size));
      const files = (all.files || []).filter(f => /^\d+\.wav$/.test(f.name)).sort((a, b) => parseInt(b.name) - parseInt(a.name));
      return json({ total: files.length, names: nmAll, list: files.slice(0, n).map(f => { const a = archive[f.name] || {}, p = f.phone || a.p || "";
        return { id: f.name.replace(".wav", ""), p, n: nmAll[p] || a.n || "", date: f.date || f.mtime || a.d || "", dur: +f.duration || 0, size: +f.size || 0, t: a.t || "", imp: impSizes.has(f.size) }; }) });
    }
    case "act": { // פעולת ניהול – אותו קוד כמו הפקודות הקוליות דרך העוזר, כולל undo
      const a = body.a || {};
      if (!D.ADMIN_ACTS.has(a.type)) return json({ error: "פעולה לא מוכרת" }, 400);
      if (a.type === "schedule" && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(a.at || "")) return json({ error: "זמן לא תקין" }, 400);
      if (["mute", "unmute", "rename", "approve_join"].includes(a.type) && !isPhone(String(a.phone || ""))) return json({ error: "מספר טלפון לא תקין" }, 400);
      const r = await D.doAdmin(env, a, admin, VIA);
      return json({ r, desc: D.describeAct(a, env) });
    }
    case "members": {
      const [people, mem, general, admins, rsvp, watch, approved, blocked, jmap, joins, calls] = await Promise.all([
        D.peopleList(env), membersList(env, D), D.listPhones(env, "general").catch(() => []), D.listPhones(env, "admins").catch(() => []),
        D.rsvpLoad(env).catch(() => ({})), D.kvGet(env, "watch", {}), D.kvGet(env, "approved", {}), D.kvGet(env, "blocked", []), D.kvGet(env, "joinmap", {}),
        D.pendingFiles(env, D.REVIEW.join.folder).catch(() => []), callLog(env, D, 1).catch(() => ({ last: {}, per: {} })),
      ]);
      const mstat = Object.fromEntries(mem.map(e => [e.phone, e.active])), codes = Object.fromEntries(people.map(p => [p.p, p.c]));
      const phones = [...new Set([...Object.keys(nm), ...mem.map(e => e.phone), ...people.map(p => p.p)])];
      const rows = phones.map(p => { const w = watch[p], mutedOn = w && w.hold && (!w.until || w.until > now);
        return { p, n: nmAll[p] || "", code: codes[p] || "", tz: mstat[p] === true ? "on" : mstat[p] === false ? "off" : "none", general: general.includes(p), admin: admins.includes(p) || p === D.OWNER, rsvp: !!rsvp[p], muted: mutedOn ? (w.until ? D.ilAt(w.until).slice(0, 16) : "ללא הגבלה") : "", last: calls.last[p] || "", calls: calls.per[p] || 0, blocked: blocked.includes(p) }; });
      rows.sort((a, b) => (a.n || "תתת").localeCompare(b.n || "תתת", "he"));
      return json({ names: nmAll, owner: D.OWNER, rows, blocked: blocked.map(p => ({ p, n: nmAll[p] || "" })), approved: Object.entries(approved).map(([p, x]) => ({ p, n: nmAll[p] || "", t: x.t, by: who(x.by) })), joins: joins.map(f => ({ name: f.name, p: f.phone || jmap[f.name] || "", date: f.date || f.mtime || "" })) });
    }
    case "block": {
      const p = String(body.phone || "").replace(/\D/g, ""); if (!isPhone(p)) return json({ error: "מספר לא תקין" }, 400);
      const blocked = await D.kvGet(env, "blocked", []), on = !!body.on, next = on ? [...new Set([...blocked, p])] : blocked.filter(x => x !== p);
      await env.KV.put("blocked", JSON.stringify(next));
      await D.log(env, `מנהל ${who(admin)} ${on ? "חסם מ" + VIA + " את" : "הסיר מ" + VIA + " את החסימה של"} ${who(p)} (${p})`);
      return json({ ok: true, blocked: next });
    }
    case "schedule": {
      const [jobs, ev, rsvp] = await Promise.all([D.kvGet(env, "scheduled", []), D.curEvent(env), D.rsvpLoad(env).catch(() => ({}))]);
      return json({ names: nmAll, now: D.nowIL(), jobs: jobs.slice().sort((a, b) => (a.at < b.at ? 1 : -1)).map((j, i) => ({ ...j, i, who: j.phone ? who(j.phone) : "", byName: j.by ? who(j.by) : "" })), event: ev,
        rsvp: Object.entries(rsvp).map(([p, x]) => ({ p, n: x.n, ts: x.ts })).sort((a, b) => (a.ts < b.ts ? -1 : 1)), notReg: Object.keys(nm).filter(p => !rsvp[p]).map(p => ({ p, n: nmAll[p] })) });
    }
    case "unsched": {
      const jobs = await D.kvGet(env, "scheduled", []);
      const j = jobs.find(x => !x.done && (body.id ? x.id === body.id : x.at === body.at && (x.text || "") === (body.text || "") && x.type === body.type));
      if (!j) return json({ error: "לא נמצאה משימה ממתינה כזו" }, 404);
      await env.KV.put("scheduled", JSON.stringify(jobs.filter(x => x !== j)));
      await D.log(env, `מנהל ${who(admin)} ביטל מ${VIA} משימה מתוזמנת ל-${j.at}: ${j.type === "remind" ? "תזכורת ל" + who(j.phone) : j.text || j.type}`);
      return json({ ok: true });
    }
    case "assistant": {
      const [conv, rules, retort, undo, strict] = await Promise.all([D.kvGet(env, "convlog", []), D.kvGet(env, "rules", []), D.kvGet(env, "retort", []), D.kvGet(env, "undo", []), D.kvGet(env, "strict", [])]);
      return json({ names: nmAll, conv: conv.slice(-400).reverse().map(e => ({ d: e.d, p: e.p, n: who(e.p), q: e.q, a: e.a })), rules, retort: retort.map(p => ({ p, n: who(p) })), strict: strict.map(p => ({ p, n: who(p) })), undo: undo.slice().reverse() });
    }
    case "stats": {
      const [lg, imp, archive, deferred, holy, profiles, conv] = await Promise.all([callLog(env, D, 2), D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.IMPORTANT }).catch(() => ({})), D.kvGet(env, "archive", {}), D.kvGet(env, "deferred_tz", []), D.isHoly(env).catch(() => false), D.kvGet(env, "profiles", {}), D.kvGet(env, "convlog", [])]);
      const days = ilDays(D, 30);
      // מי שמע את ההודעה החשובה האחרונה: מי שנכנס לשלוחה 1/1 אחרי שהיא עלתה
      const lastImp = (imp.files || []).filter(f => /^\d+\.wav$/.test(f.name)).map(f => ({ f: f.name, t: D.sortable(f.mtime || f.date) })).sort((a, b) => (a.t < b.t ? 1 : -1))[0] || null;
      const heard = lastImp ? [...new Set(lg.imp11.filter(e => e.t >= lastImp.t).map(e => e.p))] : [];
      const msgsByDay = {}; for (const a of Object.values(archive)) { const t = D.sortable(a.d); if (t) msgsByDay[t.slice(0, 10)] = (msgsByDay[t.slice(0, 10)] || 0) + 1; }
      const convByDay = {}; for (const e of conv) { const d = String(e.d || "").slice(0, 10); if (d) convByDay[d] = (convByDay[d] || 0) + 1; }
      const weekAgo = D.ilAt(now - 7 * 864e5).slice(0, 16);
      const folderLabel = f => { const p = "/" + f; for (const [pre, label] of D.WHERE) if (p === pre || p.startsWith(pre + "/")) return label; return f ? "שלוחה " + f : "התפריט הראשי"; };
      const byFolder = {}; for (const [f, n] of Object.entries(lg.byFolder)) { const l = folderLabel(f); byFolder[l] = (byFolder[l] || 0) + n; }
      return json({ today: days[29], days, calls: days.map(d => lg.byDay[d] || 0), callers: days.map(d => lg.callers[d] || 0), msgs: days.map(d => msgsByDay[d] || 0), conv: days.map(d => convByDay[d] || 0), byHour: lg.byHour,
        perMember: Object.entries(lg.per).map(([p, n]) => ({ p, n: who(p), calls: n })).sort((a, b) => b.calls - a.calls).slice(0, 20),
        byFolder: Object.entries(byFolder).map(([l, n]) => ({ l, n })).sort((a, b) => b.n - a.n).slice(0, 12),
        lastImp, heard: heard.map(p => ({ p, n: who(p) })), notHeard: lastImp ? Object.keys(nm).filter(p => !heard.includes(p)).map(p => ({ p, n: nmAll[p] })) : [],
        quiet: Object.keys(nm).filter(p => !lg.last[p] || lg.last[p] < weekAgo).map(p => ({ p, n: nmAll[p], last: lg.last[p] || "" })),
        holy, deferred, system: { archive: Object.keys(archive).length, transcribed: Object.values(archive).filter(a => a.t).length, profiles: Object.keys(profiles).length, conv: conv.length, months: lg.months, totalCalls: lg.total } });
    }
    case "log": {
      const r = await D.ym(env, "GetTextFile", { what: "ivr2:/AILog.txt" }).catch(() => ({}));
      const lines = ((r && r.contents) || "").split("\n").filter(Boolean).slice(0, 500).map(l => { const m = /^\[([^\]]+)\]\s*(.*)$/.exec(l); return m ? { t: m[1], m: m[2] } : { t: "", m: l }; });
      return json({ lines });
    }
  }
  return api2(req, env, ctx, u, name, D, auth, body, nm, who, admin, VIA, now, nmAll);
}

// ============================================================================
// ניהול מתקדם (ספטמבר 2026): כרטיס חבר, הודעות אישיות, אצווה, העלאות, סל מחזור, ייצוא,
// תזמון מתקדם, שבת וחג, סיכום שבועי, גיבוי, אירוע, פרסומות, קודים, דוחות, ניטור, שיתוף לצפייה.
// כל פעולה עוברת דרך אותם מנגנונים כמו הפקודות הקוליות (doAdmin / pushUndo / log).
// ============================================================================
const BACKUP_KEYS = ["people", "names_over", "aliases", "rules", "scheduled", "blocked", "watch", "retort", "strict", "ads", "event", "approved", "archive", "facts", "profiles", "dashnotes", "joinmap", "demap"];
const b64dec = s => Uint8Array.from(atob(String(s || "").replace(/^data:[^,]*,/, "")), c => c.charCodeAt(0));
// תא שמתחיל ב-= + - @ היה מתפרש באקסל כנוסחה – מקדימים לו גרש (מספרים וטלפונים נשארים כמו שהם)
const csvCell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().,:-]*$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csvResp = (rows, name) => new Response("﻿" + rows.map(r => r.map(csvCell).join(",")).join("\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "Cache-Control": "no-store" } });
const fileResp = (bytes, name, type = "application/octet-stream") => new Response(bytes, { headers: { "Content-Type": type, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "Cache-Control": "no-store" } });
const MSG_FOLDERS = D => [...Object.values(D.REVIEW).map(r => r.folder), D.ALL, D.IMPORTANT, "/DeletedByAdmin"];
const audioPathOk = (D, p) => /^\/[\w\/-]+\/[\w-]+\.wav$/.test(p) && (MSG_FOLDERS(D).some(f => p.startsWith(f + "/")) || /^\/personalMessages\/Phone\/\d+(\/Old)?\/\d+\.wav$/.test(p));
// ZIP בלי דחיסה (store) – מספיק להקלטות wav, בלי ספריות
let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) { CRC_TABLE = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c; } }
  let c = -1; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0;
}
function makeZip(files) { // files: [{name, bytes}]
  const parts = [], central = []; let off = 0; const le16 = n => [n & 255, (n >> 8) & 255], le32 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.bytes), n = f.bytes.length;
    const head = new Uint8Array([0x50, 0x4b, 3, 4, ...le16(20), ...le16(0x800), ...le16(0), ...le16(0), ...le16(0x21), ...le32(crc), ...le32(n), ...le32(n), ...le16(name.length), ...le16(0)]);
    parts.push(head, name, f.bytes);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...le16(20), ...le16(20), ...le16(0x800), ...le16(0), ...le16(0), ...le16(0x21), ...le32(crc), ...le32(n), ...le32(n), ...le16(name.length), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(off)]), name);
    off += head.length + name.length + n;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...le16(files.length), ...le16(files.length), ...le32(cdSize), ...le32(off), 0, 0]);
  const all = [...parts, ...central, end], out = new Uint8Array(all.reduce((a, b) => a + b.length, 0)); let o = 0;
  for (const b of all) { out.set(b, o); o += b.length; }
  return out;
}
const HE_STOP = new Set("של את על עם זה זו לא כן יש אין מה מי איך למה איפה מתי גם רק אם או כי אבל אז הוא היא הם הן אני אתה את אנחנו אתם לי לך לו לה לנו להם עוד כל כמה איזה ככה פה שם היום מחר אתמול בבקשה תודה שלום הי היי אחי וואלה תכלס יכול יכולה רוצה צריך אפשר תגיד תגידי ואם עוד ואז אולי כבר עכשיו".split(" "));
// צינתוק למספרים נבחרים. ב-TEST_MODE=1 (בדיקות) הצינתוק יוצא רק למנהלים שבין הנבחרים, כמו ברשימות
async function tzPhones(env, D, phones) {
  if (env.TEST_MODE === "1") { const admins = [...(await D.listPhones(env, "admins").catch(() => [])), D.OWNER]; phones = phones.filter(p => admins.includes(p)); if (!phones.length) return { responseStatus: "OK", test: true }; }
  return D.ym(env, "RunTzintuk", { phones: phones.join(":") });
}
const speakerFolder = (D, f) => { const p = "/" + f; for (const [pre, label] of D.WHERE) if (p === pre || p.startsWith(pre + "/")) return label; return f ? "שלוחה " + f : "התפריט הראשי"; };


// ---------- עוזר AI לדף הניהול ----------
// העוזר רק מציע פעולות. כל פעולה מאומתת כאן מול רשימה סגורה, ומתבצעת בדפדפן רק אחרי אישור המנהל,
// דרך אותם נתיבי API (ולכן עם אותו יומן, undo ובדיקות). זו הנחיה נפרדת – לא נוגעת בעוזר הקולי של הקו.
const DASH_AI_SYSTEM = `אתה עוזר הניהול של קו טלפוני (ימות המשיח 073-351-2880) של קבוצת בחורי ישיבה. אתה עונה למנהל הקו בתוך דף הניהול בדפדפן, בעברית, בקצרה ולעניין.
אתה מקבל את מצב הקו העדכני (JSON) ואת בקשת המנהל. אם הוא שואל שאלה – ענה מתוך הנתונים בלבד, ואל תמציא. אם הוא מבקש לבצע משהו – הצע פעולות מתוך הרשימה הסגורה למטה. אתה לא מבצע בעצמך: המנהל יאשר כל פעולה.
זהה חברים לפי שם מתוך members (התאמה חלקית מותרת, למשל שם פרטי). אם יש כמה התאמות או שלא ברור למי הכוונה – אל תציע פעולה, ושאל.
זמנים: בפורמט "YYYY-MM-DD HH:MM" לפי שעון ישראל. "עכשיו" מופיע ב-now. "מחר בשמונה בערב" = התאריך של מחר 20:00.
פעולות מותרות (שדה kind):
- act: פעולת ניהול. שדה a עם type אחד מ: delete {id}, move {id, to:"important"|"regular"}, schedule {at, text, important:boolean}, event {title, desc}, mute {phone, hours}, unmute {phone}, entry {text}, entry_delete {}, approve_join {phone, name}, rule_add {text}, rule_remove {n}, rename {phone, name}, broadcast {text}, undo {}
- tzintuk: {list:"members"|"admins"|"general"} – צינתוק לרשימה
- tz_phones: {phones:[...]} – צינתוק למספרים מסוימים
- pm: {text, phones:[...]} או {text, list:"members"|"admins"} – הודעה אישית קולית לתיבה האישית
- schedule2: {type:"post"|"tz"|"entry"|"pm"|"remind", at, text?, important?, list?, phones?, phone?, every?:"day"|"week", until?}
- block: {phone, on:boolean}
- lists: {list:"retort"|"strict", phone, on:boolean}
- event: {op:"edit", title, details} | {op:"rsvp_add", phone, name} | {op:"rsvp_remove", phone} | {op:"tz_missing"}
- unsched: {id}
- navigate: {tab} – מעבר ללשונית (home, pending, msgs, trash, members, studio, sched, event, bot, reports, stats, live, system, log)
- open_member: {phone} – פתיחת כרטיס חבר
לכל פעולה הוסף desc: משפט קצר בעברית שמתאר בדיוק מה יקרה.
החזר JSON בלבד: {"answer":"תשובה קצרה למנהל","actions":[{"kind":"...", ..., "desc":"..."}]}`;
const TABS_OK = new Set(["home", "pending", "msgs", "trash", "members", "studio", "sched", "event", "bot", "reports", "stats", "live", "system", "log"]);
const ATIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
function aiCheck(x, D, nm) { // מחזיר פעולה נקייה, או null אם היא לא תקינה
  if (!x || typeof x !== "object") return null;
  const ph = v => { const p = String(v || "").replace(/\D/g, ""); return isPhone(p) ? p : ""; }, txt = (v, n = 1500) => String(v || "").trim().slice(0, n);
  const line = (v, n) => txt(String(v || "").replace(/[\r\n]+/g, " "), n); // שם אירוע נכתב לתוך ext.ini – בלי ירידות שורה
  const desc = txt(x.desc, 300), phones = a => [...new Set((Array.isArray(a) ? a : []).map(ph).filter(Boolean))];
  switch (x.kind) {
    case "act": {
      const a = x.a || {}, t = a.type; if (!D.ADMIN_ACTS.has(t)) return null;
      const o = { type: t };
      if (t === "delete" || t === "move") { o.id = String(a.id || "").replace(/\D/g, ""); if (!o.id) return null; if (t === "move") { o.to = a.to === "important" ? "important" : "regular"; } }
      if (t === "schedule") { if (!ATIME.test(a.at || "") || !txt(a.text)) return null; o.at = a.at; o.text = txt(a.text); o.important = !!a.important; }
      if (t === "event") { if (!line(a.title, 80)) return null; o.title = line(a.title, 80); o.desc = txt(a.desc, 200); }
      if (["mute", "unmute", "rename", "approve_join"].includes(t)) { o.phone = ph(a.phone); if (!o.phone) return null; }
      if (t === "mute") o.hours = Math.max(1, Math.min(720, +a.hours || 24));
      if (t === "rename" || t === "approve_join") { o.name = txt(a.name, 40); if (!o.name) return null; }
      if (["entry", "rule_add", "broadcast"].includes(t)) { o.text = txt(a.text, t === "rule_add" ? 300 : 800); if (!o.text) return null; }
      if (t === "rule_remove") { o.n = +a.n; if (!(o.n >= 1)) return null; }
      return { kind: "act", a: o, desc: desc || D.describeAct(o) };
    }
    case "tzintuk": return ["members", "admins", "general"].includes(x.list) ? { kind: "tzintuk", list: x.list, desc } : null;
    case "tz_phones": { const p = phones(x.phones); return p.length ? { kind: "tz_phones", phones: p, desc } : null; }
    case "pm": { const text = txt(x.text, 800); if (!text) return null; if (["members", "admins"].includes(x.list)) return { kind: "pm", text, list: x.list, desc }; const p = phones(x.phones); return p.length ? { kind: "pm", text, phones: p, desc } : null; }
    case "schedule2": {
      if (!ATIME.test(x.at || "") || !["post", "tz", "entry", "pm", "remind"].includes(x.type)) return null;
      const o = { kind: "schedule2", type: x.type, at: x.at, desc };
      if (x.type !== "tz") { o.text = txt(x.text); if (!o.text) return null; }
      if (x.type === "post") o.important = !!x.important;
      if (x.type === "tz") o.list = ["members", "admins", "general"].includes(x.list) ? x.list : "members";
      if (x.type === "pm") { o.phones = phones(x.phones); if (!o.phones.length) return null; }
      if (x.type === "remind") { o.phone = ph(x.phone); if (!o.phone) return null; }
      if (["day", "week"].includes(x.every)) { o.every = x.every; if (ATIME.test(x.until || "")) o.until = x.until; }
      return o;
    }
    case "block": { const p = ph(x.phone); return p ? { kind: "block", phone: p, on: !!x.on, desc } : null; }
    case "lists": { const p = ph(x.phone); return p && ["retort", "strict"].includes(x.list) ? { kind: "lists", list: x.list, phone: p, on: !!x.on, desc } : null; }
    case "event": {
      if (x.op === "edit") return line(x.title, 80) ? { kind: "event", op: "edit", title: line(x.title, 80), details: txt(x.details, 200), desc } : null;
      if (x.op === "rsvp_add" || x.op === "rsvp_remove") { const p = ph(x.phone); return p ? { kind: "event", op: x.op, phone: p, name: txt(x.name || nm[p] || "", 40), desc } : null; }
      if (x.op === "tz_missing") return { kind: "event", op: "tz_missing", desc };
      return null;
    }
    case "unsched": return x.id ? { kind: "unsched", id: String(x.id).slice(0, 40), desc } : null;
    case "navigate": return TABS_OK.has(x.tab) ? { kind: "navigate", tab: x.tab, desc } : null;
    case "open_member": { const p = ph(x.phone); return p ? { kind: "open_member", phone: p, desc } : null; }
  }
  return null;
}
const POST_ONLY = new Set(["share", "transcript", "pm_delete", "tts", "send_pm", "tz_phones", "members_import", "lists", "codes", "aliases", "batch", "upload", "restore", "purge", "zip", "schedule2", "deferred", "event", "restore_backup", "ai"]);
async function api2(req, env, ctx, u, name, D, auth, body, nm, who, admin, VIA, now, nmAll = nm) {
  const q = k => String(u.searchParams.get(k) || "");
  if (POST_ONLY.has(name) && req.method !== "POST") return json({ error: "שיטה לא מורשית" }, 405);
  const ok = (extra = {}) => json({ ok: true, ...extra });
  switch (name) {
    case "ai": {
      const ask = String(body.q || "").trim().slice(0, 1500); if (!ask) return json({ error: "מה לעשות?" }, 400);
      const hist = (Array.isArray(body.history) ? body.history : []).slice(-8).map(h => ({ role: h.role === "model" ? "model" : "user", parts: [{ text: String(h.text || "").slice(0, 1500) }] }));
      // הממתינות, האירוע, המושתקים והתזמונים מגיעים מ-adminText (אותו מידע שהעוזר בקו מקבל, עם מטמון), כדי לא לפנות לימות פעמיים
      const [jobs, rules, online, holy, ar, logR, blocked] = await Promise.all([
        D.kvGet(env, "scheduled", []), D.kvGet(env, "rules", []), D.onlineNow(env).then(x => x.calls).catch(() => []), D.isHoly(env).catch(() => false),
        D.kvGet(env, "archive", {}), D.ym(env, "GetTextFile", { what: "ivr2:/AILog.txt" }).catch(() => ({})), D.kvGet(env, "blocked", [])]);
      const recent = Object.entries(ar).sort((a, b) => parseInt(b[0]) - parseInt(a[0])).slice(0, 25).map(([k, a]) => ({ id: k.replace(".wav", ""), d: a.d, n: a.n || nmAll[a.p] || "", t: String(a.t || "").slice(0, 220) }));
      const ctxData = { now: D.nowIL(), holy, members: Object.entries(nm).map(([p, n]) => ({ n, p })), online: online.map(c => ({ n: nmAll[c.p] || "", p: c.p, w: c.w })),
        scheduled: jobs.filter(j => !j.done).map(j => ({ id: j.id, at: j.at, type: j.type, text: String(j.text || "").slice(0, 120), phone: j.phone || "", every: j.every || "" })),
        rules: rules.map((r, i) => ({ n: i + 1, r })), blocked: blocked.map(p => nmAll[p] || p), recentMessages: recent,
        recentLog: ((logR && logR.contents) || "").split("\n").filter(Boolean).slice(0, 25) };
      // אותו ידע שיש לעוזר בקו: ההודעות והתמלולים הרלוונטיים לשאלה, והמידע שהעוזר מקבל כשמנהל מתקשר
      const line = await D.loadLine(env).catch(() => null);
      const [lineCtx, adminCtx] = line ? [D.retrieveContext(line, ask, nm, 14000), await D.adminText(env, line).catch(() => "")] : ["", ""];
      let r;
      try { r = await D.aiText(env, { system: DASH_AI_SYSTEM + (lineCtx ? "\n\nההודעות בקו (אותו ידע שיש לעוזר הקולי):\n" + lineCtx : "") + (adminCtx ? "\n\nמידע לניהול:\n" + adminCtx : ""), contents: [...hist, { role: "user", parts: [{ text: "מצב הקו:\n" + JSON.stringify(ctxData).slice(0, 20000) + "\n\nבקשת המנהל: " + ask }] }], deadline: 26000, timeout: 20000 }); }
      catch (e) { return json({ error: "העוזר לא זמין כרגע: " + String(e.message || e).slice(0, 200) }, 503); }
      const raw = Array.isArray(r && r.actions) ? r.actions : [], actions = raw.map(x => aiCheck(x, D, nmAll)).filter(Boolean).slice(0, 12);
      const answer = String((r && (r.answer || r.text)) || "").trim().slice(0, 3000) || (actions.length ? "הנה מה שאני מציע לבצע:" : "לא הבנתי, אפשר לנסח אחרת?");
      const hlog = await D.kvGet(env, "dashai", []); hlog.push({ d: D.nowIL(), q: ask.slice(0, 300), a: answer.slice(0, 300), n: actions.length }); await env.KV.put("dashai", JSON.stringify(hlog.slice(-100)));
      return json({ answer, actions, dropped: raw.length - actions.length });
    }
    case "keys": { // ניהול מפתחות – רק מכניסה רגילה (סיסמה/גוגל), לא ממפתח
      if (auth.ro && !auth.key) return json({ error: "אין הרשאה" }, 403);
      let keys = await loadKeys(env);
      const usedAt = Object.fromEntries(await Promise.all(keys.map(async k => [k.id, +(await env.KV.get("dash_key_used:" + k.id).catch(() => null)) || 0])));
      const view = k => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, created: k.created, used: Math.max(k.used || 0, usedAt[k.id] || 0), exp: k.exp || 0 });
      if (req.method === "POST" && body.op === "create") {
        const scopes = [...new Set((body.scopes || []).filter(x => KEY_SCOPES.includes(x)))];
        const name = String(body.name || "").trim().slice(0, 40);
        if (!name || !scopes.length) return json({ error: "צריך שם ולפחות הרשאה אחת" }, 400);
        if (keys.length >= 25) return json({ error: "אפשר עד 25 מפתחות. בטלו מפתח ישן" }, 400);
        const raw = KEY_PREFIX + b64u(crypto.getRandomValues(new Uint8Array(32))), days = Math.max(0, Math.min(3650, +body.days || 0));
        const k = { id: b64u(crypto.getRandomValues(new Uint8Array(6))), name, scopes, hash: await sha(raw), prefix: raw.slice(0, 11), created: now, exp: days ? now + days * 864e5 : 0 };
        keys = [...keys, k]; await env.KV.put("dash_keys", JSON.stringify(keys));
        await D.log(env, `נוצר מפתח API "${name}" (${scopes.join(", ")})`).catch(() => {});
        return json({ key: raw, keys: keys.map(view) });
      }
      if (req.method === "POST" && body.op === "revoke") {
        const k = keys.find(x => x.id === body.id); keys = keys.filter(x => x.id !== body.id);
        await env.KV.put("dash_keys", JSON.stringify(keys));
        await env.KV.delete("dash_key_used:" + String(body.id || "")).catch(() => {});
        if (k) await D.log(env, `בוטל מפתח API "${k.name}"`).catch(() => {});
      }
      return json({ keys: keys.map(view) });
    }
    case "yemot": { // קבצים ונתונים בימות המשיח – רק רשימה סגורה של פעולות (YM_ALLOWED)
      if (auth.ro && !auth.key) return json({ error: "אין הרשאה" }, 403);
      const method = String(body.method || "");
      if (!YM_ALLOWED.includes(method)) return json({ error: "פעולה לא ברשימה המותרת", allowed: YM_ALLOWED }, 403);
      const params = {};
      for (const k of ["path", "what", "contents", "filesFrom", "filesLimit", "action", "TzintukimList", "date"]) if (body.params && body.params[k] != null) params[k] = String(body.params[k]);
      for (const k of ["path", "what"]) if (params[k] != null && (!/^ivr2:[\w\/.\-א-ת ]*$/.test(params[k]) || params[k].includes(".."))) return json({ error: "נתיב לא תקין (חייב להתחיל ב-ivr2:)" }, 400);
      if (method === "TzintukimListManagement" && params.action !== "getlistEnteres") return json({ error: "רק קריאת רשימות" }, 403);
      const r = await D.ym(env, method, params);
      if (r instanceof Uint8Array) { let bin = ""; for (let i = 0; i < r.length; i += 0x8000) bin += String.fromCharCode.apply(null, r.subarray(i, i + 0x8000)); return json({ size: r.length, base64: btoa(bin) }); }
      return json(r);
    }
    case "help": { // קו מהמפעל (yemot-line-<שם>) מקבל את הכתובות שלו, ולא של קו המקור
      const fl = /^yemot-line-([a-z0-9-]+)\./.exec(u.hostname);
      return json({
      about: (fl ? "API של דף הניהול של קו " + (env.LINE_NAME || fl[1]) + " (" + D.LINE_PHONE + ")" : "API של דף הניהול של קו 073-351-2880") + ". אימות: Authorization: Bearer <מפתח>, או ?token=<מפתח> דרך הגשר של נטפרי.",
      you: auth.key ? { key: auth.name, scopes: auth.scopes, expires: auth.exp ? new Date(auth.exp).toISOString() : "never" } : { session: true },
      bases: { worker: u.origin + "/admin/api/", netfree_bridge: fl ? "https://ydcfafijktzasrkkxyux.supabase.co/functions/v1/admin-netfree-lines/" + fl[1] + "/" : "https://ydcfafijktzasrkkxyux.supabase.co/functions/v1/admin-netfree/" },
      scopes: { read: "GET לכל נתיבי הקריאה", write: "POST לכל פעולות הניהול של הדף", yemot: "POST yemot – קבצים ונתונים בימות (רשימה סגורה)" },
      read: ["overview", "online", "pending", "messages?n=200", "members", "member?p=<טלפון>", "schedule", "assistant", "stats", "log", "trash", "weekly", "holy", "pulse", "calls?day=YYYY-MM-DD", "report?m=YYYY-MM", "convstats", "heard", "health", "ads", "notes", "whoami", "alerts", "audit?by=<מי>", "autobackups", "polls", "audio?p=<נתיב>", "download?p=<נתיב>"],
      write: ["act {a:{type,...}}", "review", "tzintuk {list}", "tz_phones {phones}", "hangup {id}", "schedule2", "unsched {id}", "block", "lists", "event", "tts {text}", "send_pm", "upload", "batch", "restore", "purge", "ai {q}", "notes", "transcript", "codes", "aliases {phone,extra,on}", "alerts {op:clear}", "autobackups {op:restore,day}", "polls {op:create|close|send|delete}", "ads"],
      yemot: { route: "POST yemot", body: { method: "GetIVR2Dir", params: { path: "ivr2:1" } }, allowed: YM_ALLOWED, note: "DownloadFile מחזיר base64. TzintukimListManagement – קריאה בלבד" },
      safety: "מפתח לא יכול לנהל מפתחות, חשבונות מורשים או קישורי צפייה. כל פעולת POST נרשמת ביומן.",
      });
    }
    case "factory": { // מפעל הקווים – רק לבעל הקו (כניסה בסיסמה או בחשבון הגוגל של OWNER_EMAIL)
      if (!auth.owner || auth.key) return json({ error: "מפעל הקווים פתוח רק לבעל הקו. היכנסו בסיסמה או בחשבון הגוגל של הבעלים" }, 403);
      try { return json(await factory(req, env, body, D, u.origin)); }
      catch (e) { return json({ error: String(e.message || e) }, 400); }
    }
    case "emails": {
      if (auth.ro && !auth.key) return json({ error: "אין הרשאה" }, 403);
      const owner = ownerEmail(env);
      let list = await managers(env);
      if (req.method === "POST") {
        const email = String(body.email || "").trim().toLowerCase(), role = ROLES.includes(body.role) ? body.role : "admin";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "כתובת מייל לא תקינה" }, 400);
        if (email === owner) return json({ error: "בעל הקו תמיד מורשה ולא ניתן לשנות אותו" }, 400);
        if (body.op === "add" || body.op === "role") list = [...list.filter(m => m.e !== email), { e: email, role }];
        else if (body.op === "remove") list = list.filter(m => m.e !== email);
        await env.KV.put("dash_emails", JSON.stringify(list));
        await D.log(env, `${body.op === "remove" ? "הוסר מנהל" : body.op === "role" ? "שונה תפקיד ל" + (role === "viewer" ? "צפייה בלבד" : "מנהל") + " –" : "נוסף מנהל (" + (role === "viewer" ? "צפייה בלבד" : "מנהל") + ")"} בדף הניהול: ${email} (${VIA})`).catch(() => {});
      }
      return json({ owner, managers: list, emails: list.map(m => m.e), enabled: !!env.GOOGLE_CLIENT_ID });
    }
    case "whoami": return json({ ro: !!auth.ro, isOwner: !!auth.owner && !auth.key && !auth.ro, key: !!auth.key, exp: auth.exp || 0, line: D.LINE_PHONE || "", lineName: env.LINE_NAME || "", suspended: env.SUSPENDED === "1", owner: D.OWNER, name: who(D.OWNER), now: D.nowIL() });
    case "share": { // קישור לצפייה בלבד (7 ימים כברירת מחדל): מותר לראות הכול, אסור לבצע שום פעולה
      if (auth.ro || req.method !== "POST") return json({ error: "רק מנהל מחובר יכול ליצור קישור" }, 403);
      const days = Math.max(1, Math.min(90, +body.days || 7)), token = await newToken(env, true, days);
      await D.log(env, `מנהל ${who(admin)} יצר מ${VIA} קישור לצפייה בלבד ל-${days} ימים`);
      return json({ token, days });
    }
    case "notes": {
      if (req.method === "POST") {
        const kind = body.kind === "member" ? "member" : "msg", key = String(body.key || "").replace(/[^\w-]/g, "").slice(0, 40), text = String(body.text || "").trim().slice(0, 1000);
        if (!key) return json({ error: "מפתח לא תקין" }, 400);
        const notes = await D.kvGet(env, "dashnotes", { msg: {}, member: {} }); notes[kind] = notes[kind] || {};
        if (text) notes[kind][key] = { t: text, d: D.nowIL() }; else delete notes[kind][key];
        await env.KV.put("dashnotes", JSON.stringify(notes)); return ok({ notes });
      }
      return json({ notes: await D.kvGet(env, "dashnotes", { msg: {}, member: {} }) });
    }
    case "transcript": { // תיקון תמלול בארכיון (המקור נשמר ב-undo)
      const id = String(body.id || "").replace(/\D/g, ""), text = String(body.text || "").trim().slice(0, 3000); if (!id) return json({ error: "מספר הודעה לא תקין" }, 400);
      const ar = await D.kvGet(env, "archive", {}), key = id + ".wav", prev = ar[key] || null;
      ar[key] = { ...(prev || { p: "", n: "", d: D.nowIL() }), t: text, s: "g" }; await env.KV.put("archive", JSON.stringify(ar));
      await D.pushUndo(env, `תיקון התמלול של הודעה ${id}`, [{ archive: [key, prev || { ...ar[key], t: "", s: "a" }] }]); await D.log(env, `מנהל ${who(admin)} תיקן מ${VIA} את התמלול של הודעה ${id}`);
      return ok();
    }

    // ---------- חברים ----------
    case "member": {
      const p = q("p").replace(/\D/g, ""); if (!isPhone(p)) return json({ error: "מספר לא תקין" }, 400);
      const [archive, conv, profiles, mem, facts, people, watch, blocked, retort, strict, ads, lg, pmDir, pmOld, approved, rsvp, notes, general, admins, members, aliases] = await Promise.all([
        D.kvGet(env, "archive", {}), D.kvGet(env, "convlog", []), D.kvGet(env, "profiles", {}), D.kvGet(env, "mem:" + p, null), D.kvGet(env, "facts", {}), D.peopleList(env),
        D.kvGet(env, "watch", {}), D.kvGet(env, "blocked", []), D.kvGet(env, "retort", []), D.kvGet(env, "strict", []), D.kvGet(env, "ads", {}), callLog(env, D, 2).catch(() => ({ last: {}, per: {}, ents: [] })),
        D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.PM(p) }).catch(() => ({})), D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.PM(p) + "/Old" }).catch(() => ({})),
        D.kvGet(env, "approved", {}), D.rsvpLoad(env).catch(() => ({})), D.kvGet(env, "dashnotes", { msg: {}, member: {} }), D.listPhones(env, "general").catch(() => []), D.listPhones(env, "admins").catch(() => []), membersList(env, D), D.kvGet(env, "aliases", {}),
      ]);
      const person = people.find(x => x.p === p) || null, w = watch[p], mstat = members.find(e => e.phone === p);
      // מספרים מקושרים: בכרטיס של החבר – כל המספרים שלו; בכרטיס של מספר נוסף – הפניה לחבר
      const alt = person ? Object.keys(aliases).filter(k => aliases[k] === p) : [], mainOf = aliases[p] && people.some(y => y.p === aliases[p]) ? aliases[p] : "", mine = new Set([p, ...alt]);
      const msgs = Object.entries(archive).filter(([, a]) => a && mine.has(a.p)).map(([k, a]) => ({ id: k.replace(".wav", ""), d: a.d, t: a.t || "", s: a.s })).sort((a, b) => parseInt(b.id) - parseInt(a.id));
      const pmFiles = d => (d.files || []).filter(f => /^\d+\.(wav|tts)$/.test(f.name)).map(f => ({ name: f.name, date: f.date || f.mtime || "", dur: +f.duration || 0 }));
      const calls = lg.ents.filter(e => mine.has(e.p)).sort((a, b) => (a.t < b.t ? 1 : -1)).slice(0, 60).map(e => ({ t: e.t, x: e.x, f: e.f, l: speakerFolder(D, e.f), p: e.p }));
      return json({
        p, n: nmAll[p] || "", person, alt, mainOf, admin: admins.includes(p) || p === D.OWNER, general: general.includes(p), tz: mstat ? (mstat.active ? "on" : "off") : "none",
        muted: w && w.hold && (!w.until || w.until > now) ? (w.until ? D.ilAt(w.until).slice(0, 16) : "ללא הגבלה") : "", blocked: blocked.includes(p), retort: retort.includes(p), strict: strict.includes(p),
        rsvp: rsvp[p] || null, approved: approved[p] || null, ads: ads[p] || [], note: (notes.member || {})[p] || null,
        msgs: msgs.slice(0, 100), msgTotal: msgs.length, conv: conv.filter(c => mine.has(c.p)).slice(-60).reverse(), profile: profiles[p] || Object.values(profiles).find(x => x && (x.phones || []).includes(p)) || null, memory: mem, talk: ((facts || {}).talk || {})[p] || "",
        calls, callsMonth: new Set(lg.ents.filter(e => mine.has(e.p) && e.t.startsWith(D.nowIL().slice(0, 7))).map(e => e.id)).size, last: [p, ...alt].map(x => lg.last[x] || "").sort().pop() || "", pm: pmFiles(pmDir), pmOld: pmFiles(pmOld).slice(-20), now: D.nowIL(),
      });
    }
    case "pm_delete": { // מחיקת הודעה מהתיבה האישית של חבר
      const p = String(body.phone || "").replace(/\D/g, ""), f = String(body.name || ""); if (!isPhone(p) || !/^\d+\.(wav|tts)$/.test(f)) return json({ error: "בקשה לא תקינה" }, 400);
      const path = D.PM(p) + (body.old ? "/Old" : "") + "/" + f;
      const r = await D.ym(env, "FileAction", { action: "delete", what: "ivr2:" + path });
      await D.log(env, `מנהל ${who(admin)} מחק מ${VIA} הודעה אישית (${f}) מהתיבה של ${who(p)}`);
      return ok({ r });
    }
    case "tts": { // הקול של העוזר לתצוגה מקדימה: נשמר ל-3 ימים ומשמש אחר כך לשליחה בלי ליצור שוב
      const text = String(body.text || "").trim().slice(0, 1500); if (!text) return json({ error: "אין טקסט" }, 400);
      const pcm = await D.ttsLong(env, text); if (!pcm) return json({ error: "הקול של העוזר לא זמין כרגע, נסו שוב בעוד דקה" }, 503);
      const id = "d" + Date.now().toString(36), m8 = D.to8k(D.pcmTrim(pcm));
      await env.KV.put("bc:" + id, m8.buffer, { expirationTtl: 3 * 86400 });
      await env.KV.put("bctext:" + id, text, { expirationTtl: 3 * 86400 });
      return json({ id, seconds: Math.round(m8.length / 8000) });
    }
    case "preview": { // השמעת קול שנוצר ב-tts
      const id = q("id").replace(/[^\w]/g, ""), buf = id ? await env.KV.get("bc:" + id, "arrayBuffer") : null; if (!buf) return json({ error: "הקול הזה כבר לא קיים" }, 404);
      return new Response(D.pcmToWav(new Uint8Array(buf), 8000), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=600" } });
    }
    case "send_pm": { // הודעה אישית (מהקול שנוצר ב-tts) לחברים נבחרים / לכולם / למנהלים
      const id = String(body.id || "").replace(/[^\w]/g, ""); if (!id || !(await env.KV.get("bc:" + id, "arrayBuffer"))) return json({ error: "קודם צריך ליצור את הקול (תצוגה מקדימה)" }, 400);
      const text = (await env.KV.get("bctext:" + id)) || "";
      let phones = [];
      if (body.list === "members") phones = (await D.peopleList(env)).map(x => x.p);
      else if (body.list === "admins") phones = [...new Set([...(await D.listPhones(env, "admins").catch(() => [])), D.OWNER])];
      else phones = (Array.isArray(body.phones) ? body.phones : []).map(x => String(x).replace(/\D/g, "")).filter(isPhone);
      phones = [...new Set(phones)]; if (!phones.length) return json({ error: "לא נבחרו נמענים" }, 400);
      await D.bgAdd(env, [...phones.map(p => ({ k: "bc", id, p })), { k: "log", line: `ההודעה האישית הושארה אצל ${phones.length} חברים (מנהל ${who(admin)} דרך ${VIA}): ${text.slice(0, 200)}` }]);
      await D.pushUndo(env, `הודעה אישית ל-${phones.length} חברים`, [{ bcdel: id }]);
      return ok({ count: phones.length });
    }
    case "tz_phones": { // צינתוק לחברים נבחרים
      const phones = [...new Set((Array.isArray(body.phones) ? body.phones : []).map(x => String(x).replace(/\D/g, "")).filter(isPhone))].slice(0, 200);
      if (!phones.length) return json({ error: "לא נבחרו מספרים" }, 400);
      const r = await tzPhones(env, D, phones);
      await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} צינתוק ל-${phones.length} נבחרים${r && r.deferred ? " (נדחה למוצאי שבת/חג)" : ""}`);
      return ok({ deferred: !!(r && r.deferred), sent: !!r && r.responseStatus === "OK", test: !!(r && r.test), count: phones.length });
    }
    case "members_csv": {
      const [people, mem, admins, rsvp, lg] = await Promise.all([D.peopleList(env), membersList(env, D), D.listPhones(env, "admins").catch(() => []), D.rsvpLoad(env).catch(() => ({})), callLog(env, D, 1).catch(() => ({ last: {}, per: {} }))]);
      const mstat = Object.fromEntries(mem.map(e => [e.phone, e.active])), codes = Object.fromEntries(people.map(p => [p.p, p.c]));
      const phones = [...new Set([...Object.keys(nm), ...mem.map(e => e.phone), ...people.map(p => p.p)])].sort((a, b) => (nmAll[a] || "תתת").localeCompare(nmAll[b] || "תתת", "he"));
      const rows = [["שם", "טלפון", "קוד", "צינתוקים", "מנהל", "נרשם לאירוע", "שיחות החודש", "כניסה אחרונה"]];
      for (const p of phones) rows.push([nmAll[p] || "", p, codes[p] || "", mstat[p] === true ? "פעיל" : mstat[p] === false ? "חסם" : "לא ברשימה", admins.includes(p) || p === D.OWNER ? "כן" : "", rsvp[p] ? "כן" : "", lg.per[p] || 0, lg.last[p] || ""]);
      return csvResp(rows, `members-${D.nowIL().slice(0, 10)}.csv`);
    }
    case "callers": { // מספרים שהתקשרו לקו (יומני ימות של חצי שנה + ההודעות בארכיון) – לייבוא שמות מאנשי קשר
      const [lg, ar] = await Promise.all([callLog(env, D, 6).catch(() => ({ per: {} })), D.kvGet(env, "archive", {})]);
      const set = new Set(Object.keys(lg.per || {}));
      for (const a of Object.values(ar)) if (a && a.p) set.add(a.p);
      return json({ phones: [...set].filter(isPhone) });
    }
    case "members_import": { // שורות {p, n}: חדש – מצטרף (כמו הוספה ידנית), קיים עם שם אחר – שינוי שם
      const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 8).map(r => ({ p: String(r.p || "").replace(/\D/g, ""), n: String(r.n || "").trim().slice(0, 40) })).filter(r => isPhone(r.p) && r.n);
      if (!rows.length) return json({ error: "לא נמצאו שורות תקינות (מספר טלפון ושם)" }, 400);
      const people = await D.peopleList(env), res = { added: [], renamed: [], same: [], errors: [] };
      for (const r of rows) {
        try {
          const ex = people.find(x => x.p === r.p);
          if (!ex) { await D.doAdmin(env, { type: "approve_join", phone: r.p, name: r.n }, admin, VIA); res.added.push(r); }
          else if (ex.n !== r.n && body.rename) { await D.doAdmin(env, { type: "rename", phone: r.p, name: r.n }, admin, VIA); res.renamed.push(r); }
          else res.same.push(r);
        } catch (e) { res.errors.push({ ...r, e: e.message }); }
      }
      await D.log(env, `ייבוא חברים מ${VIA}: ${res.added.length} נוספו, ${res.renamed.length} שונה שמם, ${res.same.length} ללא שינוי (מנהל ${who(admin)})`).catch(() => {});
      return ok(res);
    }
    case "lists": { // רשימות retort / strict (משפיעות על התנהגות העוזר כלפי אותו חבר)
      const list = body.list === "retort" ? "retort" : body.list === "strict" ? "strict" : ""; const p = String(body.phone || "").replace(/\D/g, "");
      if (!list || !isPhone(p)) return json({ error: "בקשה לא תקינה" }, 400);
      const cur = await D.kvGet(env, list, []), next = body.on ? [...new Set([...cur, p])] : cur.filter(x => x !== p);
      await env.KV.put(list, JSON.stringify(next));
      await D.log(env, `מנהל ${who(admin)} ${body.on ? "הוסיף" : "הסיר"} מ${VIA} את ${who(p)} ${body.on ? "ל" : "מ"}רשימת ${list === "retort" ? "התגובה העוקצנית" : "הפיקוח המוגבר"}`);
      return ok({ list: next });
    }
    case "aliases": { // מספר נוסף של חבר: מקבל את השם שלו, והכרטיס מאחד את ההודעות והשיחות של כל המספרים
      const p = String(body.phone || "").replace(/\D/g, ""), x = String(body.extra || "").replace(/\D/g, "");
      if (!isPhone(p) || !isPhone(x) || p === x) return json({ error: "מספר לא תקין" }, 400);
      const people = await D.peopleList(env), me = people.find(y => y.p === p); if (!me) return json({ error: "החבר לא ברשימה" }, 404);
      const al = await D.kvGet(env, "aliases", {});
      if (body.on) {
        if (x === D.LINE_PHONE) return json({ error: "זה המספר של הקו" }, 400);
        if (al[p]) return json({ error: "המספר הזה עצמו מקושר לחבר אחר" }, 409);
        if (people.some(y => y.p === x)) return json({ error: "המספר " + x + " הוא חבר נפרד (" + who(x) + "). צריך להסיר אותו מהקבוצה קודם" }, 409);
        if (al[x] && al[x] !== p) return json({ error: "המספר כבר מקושר ל" + who(al[x]) }, 409);
        if (Object.values(al).includes(x)) return json({ error: "למספר הזה יש מספרים מקושרים משלו" }, 409);
        if (Object.values(al).filter(m => m === p).length >= 5) return json({ error: "אפשר עד 5 מספרים נוספים לחבר" }, 400);
        al[x] = p;
      } else {
        if (al[x] !== p) return json({ error: "המספר לא מקושר לחבר הזה" }, 404);
        delete al[x];
      }
      await env.KV.put("aliases", JSON.stringify(al)); await D.saveNames(env, people);
      await D.log(env, `מנהל ${who(admin)} ${body.on ? "קישר" : "ניתק"} מ${VIA} את המספר ${x} ${body.on ? "ל" : "מ"}${me.n} (${p})`);
      return ok({ extra: Object.keys(al).filter(k => al[k] === p) });
    }
    case "codes": { // קוד זיהוי לתפריט ההודעות האישיות
      const p = String(body.phone || "").replace(/\D/g, ""), code = String(body.code || "").replace(/\D/g, "").padStart(2, "0").slice(-2);
      if (!isPhone(p) || !/^\d{2}$/.test(code)) return json({ error: "קוד צריך להיות שתי ספרות" }, 400);
      const people = await D.peopleList(env), me = people.find(x => x.p === p); if (!me) return json({ error: "החבר לא ברשימה" }, 404);
      if (people.some(x => x.p !== p && x.c === code)) return json({ error: "הקוד הזה כבר תפוס" }, 409);
      const old = me.c; me.c = code; await D.saveNames(env, people); await D.bgAdd(env, D.peopleRegenSteps(people, [me]));
      await D.log(env, `מנהל ${who(admin)} שינה מ${VIA} את הקוד של ${who(p)} מ-${old} ל-${code}`);
      return ok({ code });
    }
    case "ads": {
      if (req.method === "POST") {
        const p = String(body.phone || "").replace(/\D/g, ""); if (!isPhone(p)) return json({ error: "מספר לא תקין" }, 400);
        const list = (Array.isArray(body.list) ? body.list : []).map(t => String(t).trim().slice(0, 300)).filter(Boolean).slice(0, 20);
        const ads = await D.kvGet(env, "ads", {}); if (list.length) ads[p] = list; else delete ads[p]; await env.KV.put("ads", JSON.stringify(ads));
        await D.log(env, `מנהל ${who(admin)} עדכן מ${VIA} את הפרסומות של ${who(p)} (${list.length})`);
        return ok({ ads });
      }
      const ads = await D.kvGet(env, "ads", {});
      return json({ names: nmAll, ads: Object.entries(ads).map(([p, list]) => ({ p, n: who(p), list })), yossi: (await env.KV.get("yossiad")) !== "off" });
    }

    // ---------- הודעות ----------
    case "batch": {
      // כל פעולה עולה כ-8 פניות לימות, ולבקשה אחת מותרות 50 – לכן עד 5 בכל בקשה (הדף שולח במנות)
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(x => String(x).replace(/\D/g, "")).filter(Boolean))], op = String(body.op || "");
      if (!ids.length || !["delete", "important", "regular"].includes(op)) return json({ error: "בקשה לא תקינה" }, 400);
      if (ids.length > 5) return json({ error: "עד 5 הודעות בכל בקשה" }, 400);
      const results = [];
      // לחשובות: הצינתוק לכולם נשלח פעם אחת לכל האצווה (ולא לכל הודעה), ובקשות של אותה אצווה בתוך 3 דקות לא שולחות שוב
      let moved = 0;
      for (const id of ids) { try { const r = await D.doAdmin(env, op === "delete" ? { type: "delete", id } : { type: "move", id, to: op, quiet: op === "important" }, admin, VIA); if (op === "important" && /^ההודעה הועברה/.test(String(r))) moved++; results.push({ id, r }); } catch (e) { results.push({ id, error: e.message }); } }
      let notified = false, tzError = "";
      if (moved && !(await env.KV.get("batch_imp_tz"))) {
        await env.KV.put("batch_imp_tz", "1", { expirationTtl: 180 }).catch(() => {});
        try { await D.importantNotify(env, false); notified = true; await D.log(env, `נשלח צינתוק אחד לכל החברים על ${moved} הודעות שהועברו לחשובות (מנהל ${who(admin)} דרך ${VIA})`).catch(() => {}); }
        catch (e) { await env.KV.delete("batch_imp_tz").catch(() => {}); tzError = "הצינתוק לא נשלח: " + e.message; }
      }
      return ok({ results, notified, tzError });
    }
    case "upload": { // קובץ שמע מהדפדפן (WAV) → הודעה רגילה / חשובה / הודעת כניסה / תיבה אישית
      const kind = String(body.kind || ""), bytes = b64dec(body.data);
      if (bytes.length < 100 || bytes.length > 12e6) return json({ error: "הקובץ ריק או גדול מדי (עד 12MB)" }, 400);
      if (String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF") return json({ error: "הקובץ צריך להיות WAV" }, 400);
      const note = String(body.text || "").trim().slice(0, 3000);
      if (kind === "regular" || kind === "important") {
        const num = String(await D.nextFileNum(env, D.ALL)).padStart(3, "0"); await D.ymUpload(env, `${D.ALL}/${num}.wav`, bytes);
        const ops = [{ mv: [`${D.ALL}/${num}.wav`, `/DeletedByAdmin/up-${num}.wav`] }];
        const from = String(body.phone || "").replace(/\D/g, ""), ar = await D.kvGet(env, "archive", {});
        ar[num + ".wav"] = { p: isPhone(from) ? from : "", n: nmAll[from] || "", d: D.nowIL().replace(/^(\d{4})-(\d{2})-(\d{2}) /, "$3/$2/$1 "), t: note, s: note ? "g" : "a", up: true }; await env.KV.put("archive", JSON.stringify(ar));
        await D.pushUndo(env, `העלאת הודעה ${num} מהדפדפן`, ops);
        // חשובה: אותו מסלול כמו "העברה לחשובות" (העתקה לחשובות, צינתוק לכולם, undo). רגילה: צינתוק לרשימת הרגילות
        let msg = "";
        if (kind === "important") msg = await D.doAdmin(env, { type: "move", id: num, to: "important" }, admin, VIA);
        else ctx.waitUntil(D.notify(env, "regular").then(() => D.processFlags(env)).catch(() => {}));
        await D.log(env, `מנהל ${who(admin)} העלה מ${VIA} הקלטה כהודעה ${kind === "important" ? "חשובה" : "רגילה"} מספר ${num}`);
        return ok({ id: num, msg });
      }
      if (kind === "entry") {
        const bk = `/OldEntry/${Date.now().toString(36)}.wav`;
        const had = await D.ym(env, "FileAction", { action: "copy", what: "ivr2:/M0000-1.wav", target: "ivr2:" + bk }).then(r => r.responseStatus === "OK").catch(() => false);
        await D.ymUpload(env, "/M0000-1.wav", bytes);
        await D.pushUndo(env, "החלפת ההודעה בכניסה (הקלטה)", [had ? { copy: [bk, "/M0000-1.wav"] } : { del: "/M0000-1.wav" }]);
        await D.log(env, `מנהל ${who(admin)} החליף מ${VIA} את ההודעה בכניסה לקו בהקלטה`);
        return ok();
      }
      if (kind === "pm") {
        const p = String(body.phone || "").replace(/\D/g, ""); if (!isPhone(p)) return json({ error: "מספר לא תקין" }, 400);
        await D.ensureDir(env, D.PM(p), false).catch(() => {});
        const fname = await D.nextName(env, D.PM(p), "wav"); await D.ymUpload(env, `${D.PM(p)}/${fname}`, bytes);
        await D.log(env, `מנהל ${who(admin)} השאיר מ${VIA} הקלטה בתיבה האישית של ${who(p)}`);
        return ok({ name: fname });
      }
      return json({ error: "סוג לא מוכר" }, 400);
    }
    case "trash": {
      const d = await D.ym(env, "GetIVR2Dir", { path: "ivr2:/DeletedByAdmin" }).catch(() => ({}));
      const files = (d.files || []).filter(f => /\.wav$/.test(f.name)).map(f => ({ name: f.name, date: f.date || f.mtime || "", dur: +f.duration || 0, size: +f.size || 0, imp: /^imp-|^upi-/.test(f.name) })).sort((a, b) => (D.sortable(a.date) < D.sortable(b.date) ? 1 : -1));
      return json({ files });
    }
    case "restore": {
      const f = String(body.name || ""); if (!/^[\w-]+\.wav$/.test(f)) return json({ error: "שם קובץ לא תקין" }, 400);
      const to = body.to === "important" ? D.IMPORTANT : D.ALL, num = String(await D.nextFileNum(env, to)).padStart(3, "0");
      const r = await D.ym(env, "FileAction", { action: "move", what: "ivr2:/DeletedByAdmin/" + f, target: `ivr2:${to}/${num}.wav` });
      if (!r || r.responseStatus !== "OK") return json({ error: "ימות לא אישרו את השחזור: " + (r && r.message || "") }, 502);
      await D.pushUndo(env, `שחזור ${f} מסל המחזור`, [{ mv: [`${to}/${num}.wav`, "/DeletedByAdmin/" + f] }]);
      await D.log(env, `מנהל ${who(admin)} שחזר מ${VIA} את ${f} מסל המחזור ל${to === D.IMPORTANT ? "חשובות" : "רגילות"} (${num})`);
      return ok({ id: num });
    }
    case "purge": {
      const names = body.all ? ((await D.ym(env, "GetIVR2Dir", { path: "ivr2:/DeletedByAdmin" }).catch(() => ({}))).files || []).map(f => f.name).filter(n => /\.wav$/.test(n)) : [String(body.name || "")].filter(n => /^[\w-]+\.wav$/.test(n));
      let n = 0; for (const f of names.slice(0, 40)) { await D.ym(env, "FileAction", { action: "delete", what: "ivr2:/DeletedByAdmin/" + f }).then(r => { if (r && r.responseStatus === "OK") n++; }).catch(() => {}); }
      await D.log(env, `מנהל ${who(admin)} מחק לצמיתות מ${VIA} ${n} הקלטות מסל המחזור`).catch(() => {});
      return ok({ n, left: Math.max(0, names.length - 40) });
    }
    case "download": {
      const p = q("p"); if (!audioPathOk(D, p)) return json({ error: "נתיב לא מורשה" }, 400);
      const bytes = await D.ym(env, "DownloadFile", { path: "ivr2:" + p }); if (!bytes || bytes.length < 100 || bytes[0] === 0x7b) return json({ error: "הקובץ לא נמצא" }, 404);
      return fileResp(bytes, p.slice(1).replace(/\//g, "_"), "audio/wav");
    }
    case "zip": { // עד 60 הקלטות בקובץ אחד (בלי דחיסה)
      const paths = [...new Set((Array.isArray(body.paths) ? body.paths : []).map(String).filter(p => audioPathOk(D, p)))].slice(0, 40);
      if (!paths.length) return json({ error: "לא נבחרו הקלטות" }, 400);
      const files = [];
      for (const p of paths) { try { const b = await D.ym(env, "DownloadFile", { path: "ivr2:" + p }); if (b && b.length > 100 && b[0] !== 0x7b) files.push({ name: p.slice(1).replace(/\//g, "_"), bytes: b }); } catch {} }
      if (!files.length) return json({ error: "לא נמצאו קבצים" }, 404);
      return fileResp(makeZip(files), `recordings-${D.nowIL().slice(0, 10)}.zip`, "application/zip");
    }
    case "export_transcripts": {
      const ar = await D.kvGet(env, "archive", {}), notes = (await D.kvGet(env, "dashnotes", { msg: {} })).msg || {};
      const rows = [["מספר", "תאריך", "שם", "טלפון", "סוג תמלול", "תמלול", "הערת מנהל"]];
      for (const [k, a] of Object.entries(ar).sort((x, y) => parseInt(y[0]) - parseInt(x[0]))) rows.push([k.replace(".wav", ""), a.d || "", a.n || nmAll[a.p] || "", a.p || "", a.s === "g" ? "מלא" : a.s === "a" ? "אוטומטי" : "", a.t || "", (notes[k.replace(".wav", "")] || {}).t || ""]);
      return csvResp(rows, `transcripts-${D.nowIL().slice(0, 10)}.csv`);
    }

    // ---------- תזמון, שבת וחג, סיכום שבועי ----------
    case "schedule2": {
      const at = String(body.at || ""); if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at) || at <= D.nowIL().slice(0, 16)) return json({ error: "זמן לא תקין או שכבר עבר" }, 400);
      const type = String(body.type || ""), text = String(body.text || "").trim().slice(0, 1500), every = ["day", "week"].includes(body.every) ? body.every : "", until = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(body.until || "") ? body.until : "";
      let j = { id: "j" + Date.now().toString(36), at, by: admin, via: VIA };
      if (type === "post") { if (!text) return json({ error: "אין נוסח" }, 400); j = { ...j, type: "post", text, important: !!body.important }; }
      else if (type === "tz") { const list = ["members", "admins", "general"].includes(body.list) ? body.list : "members"; j = { ...j, type: "tz", list }; }
      else if (type === "entry") { if (!text) return json({ error: "אין נוסח" }, 400); j = { ...j, type: "entry", text }; }
      else if (type === "pm") { const phones = [...new Set((Array.isArray(body.phones) ? body.phones : []).map(x => String(x).replace(/\D/g, "")).filter(isPhone))]; if (!text || !phones.length) return json({ error: "צריך נוסח ונמענים" }, 400); j = { ...j, type: "pm", text, phones }; }
      else if (type === "remind") { const p = String(body.phone || "").replace(/\D/g, ""); if (!text || !isPhone(p)) return json({ error: "צריך נוסח וחבר" }, 400); j = { ...j, type: "remind", text, phone: p }; }
      else return json({ error: "סוג תזמון לא מוכר" }, 400);
      if (every) { j.every = every; if (until) j.until = until; }
      const jobs = await D.kvGet(env, "scheduled", []); jobs.push(j); await env.KV.put("scheduled", JSON.stringify(jobs));
      await D.pushUndo(env, `תזמון ל-${at}${every ? " (חוזר)" : ""}`, [{ unsched: j.id }]);
      await D.log(env, `מנהל ${who(admin)} קבע מ${VIA} תזמון ל-${at}${every ? " חוזר כל " + (every === "day" ? "יום" : "שבוע") : ""}: ${type === "tz" ? "צינתוק ל-" + j.list : type === "pm" ? "הודעה אישית ל-" + j.phones.length + " חברים" : type === "entry" ? "הודעת כניסה" : type === "remind" ? "תזכורת ל" + who(j.phone) : (j.important ? "הודעה חשובה" : "הודעה רגילה")}${text ? ": " + text.slice(0, 120) : ""}`);
      return ok({ id: j.id });
    }
    case "holy": {
      const [periods, holy, deferred] = await Promise.all([D.holyPeriods(env).catch(() => []), D.isHoly(env).catch(() => false), D.kvGet(env, "deferred_tz", [])]);
      return json({ holy, now: D.nowIL(), periods: periods.map(([a, b]) => ({ from: D.ilAt(a), to: D.ilAt(b), active: now >= a && now <= b + 5 * 60e3, past: now > b + 5 * 60e3 })), deferred: deferred.map((phones, i) => ({ i, phones, label: phones.startsWith("tzl:") ? "רשימת " + phones.slice(4) : phones.split(":").length + " מספרים" })) });
    }
    case "deferred": {
      const d = await D.kvGet(env, "deferred_tz", []), i = +body.i;
      if (body.op === "cancel_all") { await env.KV.delete("deferred_tz"); await D.log(env, `מנהל ${who(admin)} ביטל מ${VIA} ${d.length} צינתוקים שחיכו למוצאי שבת/חג`); return ok(); }
      // הצינתוק מזוהה לפי התוכן שלו (phones) כשהוא נשלח, ולא רק לפי המיקום ברשימה – שיכול להשתנות בינתיים
      const want = typeof body.phones === "string" ? body.phones : i >= 0 && i < d.length ? d[i] : null, at = want === null ? -1 : d[i] === want ? i : d.indexOf(want);
      if (at < 0) return json({ error: "לא נמצא (אולי כבר נשלח)" }, 404);
      // אחרי צאת שבת/חג הריצה התקופתית שולחת את כל הרשימה ומוחקת אותה. כתיבה של הרשימה בחזרה הייתה שולחת את הצינתוקים פעמיים
      if (env.SUSPENDED !== "1" && !await D.isHoly(env).catch(() => true)) return json({ error: "השבת/החג כבר יצאו – הצינתוקים שחיכו נשלחים עכשיו אוטומטית" }, 409);
      const phones = d[at]; d.splice(at, 1);
      if (d.length) await env.KV.put("deferred_tz", JSON.stringify(d)); else await env.KV.delete("deferred_tz");
      if (body.op === "send") { const r = await D.ym(env, "RunTzintuk", { phones, force: true }); await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} מיד צינתוק שחיכה (${phones})`); return ok({ r }); }
      await D.log(env, `מנהל ${who(admin)} ביטל מ${VIA} צינתוק שחיכה (${phones})`); return ok();
    }
    case "weekly": {
      if (req.method === "POST") {
        if (body.op === "dry") { const r = await D.weeklySummary(env, true); if (r.summary) await env.KV.put("weekly_draft", JSON.stringify({ summary: r.summary, count: r.count, d: D.nowIL() }), { expirationTtl: 7 * 86400 }); return json(r); }
        if (body.op === "send") {
          const text = String(body.text || "").trim().slice(0, 4000); if (text.length < 40) return json({ error: "הסיכום קצר מדי" }, 400);
          const [num] = await D.postVoice(env, [D.ALL], text); ctx.waitUntil(D.notify(env, "regular").then(() => D.processFlags(env)).catch(() => {}));
          await env.KV.put("weeklyDone", D.nowIL().slice(0, 10)); await env.KV.delete("weekly_draft");
          await D.log(env, `מנהל ${who(admin)} פרסם מ${VIA} את הסיכום השבועי (הודעה ${num})`);
          return ok({ file: num });
        }
        return json({ error: "פעולה לא מוכרת" }, 400);
      }
      return json({ draft: await D.kvGet(env, "weekly_draft", null), done: await env.KV.get("weeklyDone"), now: D.nowIL() });
    }

    // ---------- אירוע (שלוחה 9) ----------
    case "event": {
      const cur = await D.curEvent(env);
      if (body.op === "edit") {
        // השם נכתב לתוך ext.ini – בלי ירידות שורה, כדי שלא יוסיף הגדרות לשלוחה
        const title = String(body.title || "").replace(/[\r\n]+/g, " ").trim().slice(0, 80), desc = String(body.desc || "").trim().slice(0, 200); if (!title) return json({ error: "אין שם לאירוע" }, 400);
        const ev = { ...cur, title, desc }; await env.KV.put("event", JSON.stringify(ev));
        // בזמן סקר שלוחה 9 מפנה לסקר: לא דורסים אותה, אלא מעדכנים את ההגדרות השמורות שיחזרו כשהסקר ייסגר
        const ini = `type=menu\ntitle=${ev.title}\n`, steps = [{ k: "tts", path: "/9", name: "M1000", text: D.event9Menu(ev) }];
        if (await env.KV.get("poll_prev_ini9") !== null) await env.KV.put("poll_prev_ini9", ini); else steps.push({ k: "ini", path: "/9", text: ini });
        await D.bgAdd(env, steps);
        await D.pushUndo(env, `עריכת פרטי האירוע`, [{ event: cur }]); await D.log(env, `מנהל ${who(admin)} ערך מ${VIA} את האירוע: ${title} ${desc}`);
        return ok({ event: ev });
      }
      if (body.op === "rsvp_add" || body.op === "rsvp_remove") {
        const p = String(body.phone || "").replace(/\D/g, ""); if (!isPhone(p)) return json({ error: "מספר לא תקין" }, 400);
        const list = await D.rsvpLoad(env);
        if (body.op === "rsvp_add") list[p] = { n: String(body.name || nmAll[p] || p).trim().slice(0, 40), ts: D.nowIL().slice(0, 16) }; else delete list[p];
        await D.rsvpSave(env, list);
        await D.log(env, `מנהל ${who(admin)} ${body.op === "rsvp_add" ? "רשם" : "הסיר"} מ${VIA} את ${who(p)} ${body.op === "rsvp_add" ? "ל" : "מ"}${cur.title}`);
        return ok({ count: Object.keys(list).length });
      }
      if (body.op === "tz_missing") {
        const list = await D.rsvpLoad(env), phones = Object.keys(nm).filter(p => !list[p]); if (!phones.length) return json({ error: "כולם כבר נרשמו" }, 400);
        const r = await tzPhones(env, D, phones);
        await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} צינתוק ל-${phones.length} שעוד לא נרשמו ל${cur.title}${r && r.deferred ? " (נדחה למוצאי שבת/חג)" : ""}`);
        return ok({ count: phones.length, deferred: !!(r && r.deferred) });
      }
      return json({ error: "פעולה לא מוכרת" }, 400);
    }
    case "rsvp_csv": {
      const [ev, list] = await Promise.all([D.curEvent(env), D.rsvpLoad(env)]);
      const rows = [["שם", "טלפון", "נרשם"], ...Object.entries(list).sort((a, b) => (a[1].ts > b[1].ts ? 1 : -1)).map(([p, x]) => [x.n, p, x.ts]), [], ["לא נרשמו"], ...Object.keys(nm).filter(p => !list[p]).map(p => [nmAll[p], p, ""])];
      return csvResp(rows, `event-rsvp-${D.nowIL().slice(0, 10)}.csv`);
    }

    // ---------- זמן אמת, דוחות, ניתוח, ניטור ----------
    case "pulse": { // דופק קל לפולינג: מי בקו, כמה ממתינות, מספר ההודעה האחרונה
      const [online, counts, joins, last] = await Promise.all([D.onlineNow(env).then(x => x.calls).catch(() => []), Promise.all(D.PENDING_ORDER.map(k => D.pendingFiles(env, D.REVIEW[k].folder).then(f => f.length).catch(() => 0))), D.pendingFiles(env, D.REVIEW.join.folder).then(f => f.length).catch(() => 0), D.nextFileNum(env, D.ALL).catch(() => 0)]);
      return json({ now: D.nowIL(), online: online.map(c => ({ ...c, n: nmAll[c.p] || "" })), pending: counts.reduce((a, b) => a + b, 0), joins, lastMsg: Math.max(0, last - 1) });
    }
    case "calls": { // ציר זמן של שיחות ביום מסוים
      const day = /^\d{4}-\d{2}-\d{2}$/.test(q("day")) ? q("day") : D.nowIL().slice(0, 10);
      const lg = await callLog(env, D, 1, [day.slice(0, 7)]).catch(() => ({ ents: [] }));
      const ents = lg.ents.filter(e => e.t.startsWith(day)).sort((a, b) => (a.t < b.t ? -1 : 1)).map(e => ({ p: e.p, n: nmAll[e.p] || "", t: e.t.slice(11, 16), x: e.x.slice(0, 5), f: e.f, l: speakerFolder(D, e.f) }));
      return json({ day, ents, callers: new Set(ents.map(e => e.p)).size });
    }
    case "report": { // דוח חודשי (עם השוואה לחודש הקודם)
      const m = /^\d{4}-\d{2}$/.test(q("m")) ? q("m") : D.nowIL().slice(0, 7);
      const [y, mm] = m.split("-").map(Number), prevKey = new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7);
      const [cur, prev, archive, conv, imp] = await Promise.all([callLog(env, D, 1, [m]), callLog(env, D, 1, [prevKey]), D.kvGet(env, "archive", {}), D.kvGet(env, "convlog", []), D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.IMPORTANT }).catch(() => ({}))]);
      const inMonth = (d, k) => D.sortable(d).slice(0, 7) === k || String(d || "").slice(0, 7) === k;
      const msgs = Object.values(archive).filter(a => inMonth(a.d, m)).length, msgsPrev = Object.values(archive).filter(a => inMonth(a.d, prevKey)).length;
      const convN = conv.filter(c => String(c.d || "").slice(0, 7) === m).length, convPrev = conv.filter(c => String(c.d || "").slice(0, 7) === prevKey).length;
      const impN = (imp.files || []).filter(f => /^\d+\.wav$/.test(f.name) && inMonth(f.mtime || f.date, m)).length;
      const days = Object.keys(cur.byDay).sort(), byWeekday = Array(7).fill(0); for (const d of days) byWeekday[new Date(d + "T00:00:00Z").getUTCDay()] += cur.byDay[d];
      const callers = new Set(Object.keys(cur.per)).size, callersPrev = new Set(Object.keys(prev.per)).size;
      const active = Object.keys(nm).filter(p => cur.per[p]).length, silent = Object.keys(nm).filter(p => !cur.per[p]).map(p => ({ p, n: nmAll[p] }));
      return json({ month: m, prev: prevKey, calls: cur.total, callsPrev: prev.total, callers, callersPrev, msgs, msgsPrev, imp: impN, conv: convN, convPrev, members: Object.keys(nm).length, active, silent,
        byDay: days.map(d => ({ d, n: cur.byDay[d] })), byHour: cur.byHour, byWeekday, top: Object.entries(cur.per).map(([p, n]) => ({ p, n: who(p), calls: n })).sort((a, b) => b.calls - a.calls).slice(0, 15),
        byFolder: Object.entries(cur.byFolder).reduce((acc, [f, n]) => { const l = speakerFolder(D, f); acc[l] = (acc[l] || 0) + n; return acc; }, {}), now: D.nowIL() });
    }
    case "convstats": {
      const conv = await D.kvGet(env, "convlog", []), per = {}, byHour = Array(24).fill(0), words = {}, byDay = {};
      for (const c of conv) { per[c.p] = (per[c.p] || 0) + 1; const h = +String(c.d || "").slice(11, 13); if (h >= 0 && h < 24) byHour[h]++; const d = String(c.d || "").slice(0, 10); if (d) byDay[d] = (byDay[d] || 0) + 1;
        for (const w of String(c.q || "").replace(/[^֐-׿a-zA-Z0-9 ]/g, " ").split(/\s+/)) { const x = w.trim(); if (x.length >= 3 && !/^\d+$/.test(x) && !HE_STOP.has(x)) words[x] = (words[x] || 0) + 1; } }
      return json({ total: conv.length, per: Object.entries(per).map(([p, n]) => ({ p, n: who(p), c: n })).sort((a, b) => b.c - a.c).slice(0, 20), byHour, words: Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([w, n]) => ({ w, n })),
        byDay: Object.entries(byDay).sort().slice(-30).map(([d, n]) => ({ d, n })), first: conv.length ? conv[0].d : "", conv: conv.slice(-500).reverse().map(e => ({ d: e.d, p: e.p, n: who(e.p), q: e.q, a: e.a })) });
    }
    case "health": {
      if (req.method === "POST") {
        if (await env.KV.get("bglock")) return json({ error: "המשימות רצות ממש עכשיו. נסו שוב בעוד דקה" }, 409);
        if (body.op === "clearbg") { const n = (await D.kvGet(env, "bgjobs", [])).length; await env.KV.put("bgjobs", "[]"); await D.log(env, `מנהל ${who(admin)} ניקה מ${VIA} את תור משימות הרקע (${n})`).catch(() => {}); return ok({ n }); }
        if (body.op === "dropbg") { const qq = await D.kvGet(env, "bgjobs", []), i = qq.findIndex(s => JSON.stringify(s) === String(body.f || "")); if (i < 0) return json({ error: "המשימה כבר לא בתור" }, 404); qq.splice(i, 1); await env.KV.put("bgjobs", JSON.stringify(qq)); return ok({ n: qq.length }); }
        return json({ error: "פעולה לא מוכרת" }, 400);
      }
      const [logR, bg, pc, aai, cron, weekly, deferred, errCount, retortq, holy, sample, jobs] = await Promise.all([D.ym(env, "GetTextFile", { what: "ivr2:/AILog.txt" }).catch(() => ({})), D.kvGet(env, "bgjobs", []), D.kvGet(env, "postcheck", {}), D.kvGet(env, "aai_pending", []),
        env.KV.get("cronlock"), env.KV.get("weeklyDone"), D.kvGet(env, "deferred_tz", []), D.pendingFiles(env, D.REVIEW.error.folder).then(f => f.length).catch(() => 0), D.kvGet(env, "retortq", []), D.isHoly(env).catch(() => null), env.KV.get("incall_sample"), D.kvGet(env, "scheduled", [])]);
      const lines = ((logR && logR.contents) || "").split("\n").filter(l => /שגיאה|error|נכשל|לא הצליח|תקלה/i.test(l)).slice(0, 80).map(l => { const m = /^\[([^\]]+)\]\s*(.*)$/.exec(l); return m ? { t: m[1], m: m[2] } : { t: "", m: l }; });
      const bgs = bg.map((s, i) => ({ i, f: JSON.stringify(s), k: s.k, what: s.k === "tts" ? `${s.path}/${s.name}: ${String(s.text || "").slice(0, 60)}` : s.k === "bc" ? "הודעה אישית ל" + who(s.p) : s.k === "ini" ? "ini " + s.path : s.k === "fa" ? `${s.action} ${s.what}` : s.k === "log" ? String(s.line || "").slice(0, 60) : s.k, tries: s.tries || 0 }));
      const lastJob = jobs.map(j => String(j.done || "")).filter(Boolean).sort().pop() || "";
      // cronlock: "<זמן>" בזמן ריצה, "done:<זמן>" אחרי שהריצה האחרונה הסתיימה
      const cronAt = +String(cron || "").replace(/^done:/, "") || 0;
      return json({ now: D.nowIL(), lastJob, errors: lines, bg: bgs, postcheck: Object.keys(pc).length, aai: Array.isArray(aai) ? aai.length : Object.keys(aai || {}).length, lastCron: cronAt ? D.ilAt(cronAt) : "", cronAgo: cronAt ? Math.round((now - cronAt) / 1000) : null, weeklyDone: weekly || "", deferred: deferred.length, pendingError: errCount, retortq: retortq.length, holy, hasSample: !!sample, testMode: env.TEST_MODE === "1" });
    }
    case "heard": { // מי שמע כל אחת מההודעות החשובות האחרונות (לפי כניסה לשלוחה 1/1 אחרי שההודעה עלתה)
      if (req.method === "POST") {
        const phones = [...new Set((Array.isArray(body.phones) ? body.phones : []).map(x => String(x).replace(/\D/g, "")).filter(isPhone))]; if (!phones.length) return json({ error: "אין למי לשלוח" }, 400);
        const r = await tzPhones(env, D, phones); await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} צינתוק ל-${phones.length} שעוד לא שמעו הודעה חשובה${r && r.deferred ? " (נדחה)" : ""}`);
        return ok({ count: phones.length, deferred: !!(r && r.deferred) });
      }
      const [imp, lg, archive] = await Promise.all([D.ym(env, "GetIVR2Dir", { path: "ivr2:" + D.IMPORTANT }).catch(() => ({})), callLog(env, D, 2).catch(() => ({ imp11: [] })), D.kvGet(env, "archive", {})]);
      const files = (imp.files || []).filter(f => /^\d+\.wav$/.test(f.name)).map(f => ({ f: f.name, t: D.sortable(f.mtime || f.date), size: +f.size || 0 })).sort((a, b) => (a.t < b.t ? 1 : -1)).slice(0, 12);
      const bySize = {}; for (const [k, a] of Object.entries(archive)) if (a && a.t) bySize[k] = a;
      const all = Object.keys(nm);
      return json({ list: files.map(x => { const heard = [...new Set(lg.imp11.filter(e => e.t >= x.t).map(e => e.p))]; return { f: x.f, t: x.t, heard: heard.map(p => ({ p, n: who(p) })), not: all.filter(p => !heard.includes(p)).map(p => ({ p, n: nmAll[p] })) }; }), total: all.length });
    }

    // ---------- התראות תקלה, יומן פעולות, גיבויים אוטומטיים, סקרים ----------
    case "alerts": {
      if (req.method === "POST" && body.op === "clear") { await env.KV.put("alerts", "[]"); return ok(); }
      return json({ alerts: await D.kvGet(env, "alerts", []), retry: await D.kvGet(env, "tz_retry", []) });
    }
    case "audit": {
      const a = await auditLoad(env, D), by = q("by");
      return json({ items: (by ? a.filter(x => x.by === by) : a).slice(0, 1000).map(x => ({ ...x, d: D.ilAt(x.t) })), who: [...new Set(a.map(x => x.by))] });
    }
    case "autobackups": {
      if (req.method === "POST" && body.op === "restore") {
        const day = String(body.day || ""); if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ error: "תאריך לא תקין" }, 400);
        const data = await D.kvGet(env, "autobak:" + day, null); if (!data) return json({ error: "אין גיבוי מהיום הזה" }, 404);
        const keys = (Array.isArray(body.keys) && body.keys.length ? body.keys : D.AUTO_BACKUP_KEYS).filter(k => D.AUTO_BACKUP_KEYS.includes(k));
        const before = await restoreBefore(env, D);
        const done = []; for (const k of keys) { if (data[k] === undefined) continue; if (data[k] === null) await env.KV.delete(k); else await env.KV.put(k, JSON.stringify(data[k])); done.push(k); }
        await env.KV.delete("admintext");
        const warn = await restoreAfter(env, D, done, before);
        await D.log(env, `מנהל ${who(admin)} שחזר מ${VIA} את הגיבוי האוטומטי מ-${day}: ${done.join(", ")}${warn.length ? " (" + warn.join("; ") + ")" : ""}`);
        return ok({ done, warn });
      }
      const days = []; for (const d of ilDays(D, 8).reverse()) if (await env.KV.get("autobak:" + d)) days.push(d);
      return json({ days, keys: D.AUTO_BACKUP_KEYS });
    }
    case "polls": {
      let polls = await D.kvGet(env, "polls", []);
      // השינוי נכתב על עותק טרי, תחת אותה נעילה של ההצבעות (polllock): הצבעות שהגיעו בזמן הפנייה לימות לא נמחקות
      const save = fn => D.withKvLock(env, "polllock", async () => { const cur = await D.kvGet(env, "polls", []); fn(cur); polls = cur.slice(0, 30); await env.KV.put("polls", JSON.stringify(polls)); });
      const view = p => { const counts = p.opts.map(() => 0); for (const v of Object.values(p.votes || {})) if (counts[v.c - 1] != null) counts[v.c - 1]++;
        return { id: p.id, q: p.q, opts: p.opts, counts, total: Object.keys(p.votes || {}).length, voters: Object.entries(p.votes || {}).map(([ph, v]) => ({ p: ph, n: who(ph), c: v.c, t: v.t })), created: p.created, closed: p.closed || "", sent: p.sent || "" }; };
      if (req.method === "POST") {
        if (body.op === "create") {
          const qq = String(body.q || "").trim().slice(0, 200), opts = (Array.isArray(body.opts) ? body.opts : []).map(x => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 9);
          if (!qq || opts.length < 2) return json({ error: "צריך שאלה ולפחות 2 תשובות" }, 400);
          if (polls.some(p => !p.closed)) return json({ error: "יש כבר סקר פתוח. סגרו אותו קודם" }, 409);
          await pollExt(env, D, true);
          await save(cur => cur.unshift({ id: now.toString(36), q: qq, opts, votes: {}, created: D.nowIL() }));
          await D.log(env, `מנהל ${who(admin)} פתח מ${VIA} סקר (שלוחה 9 עברה לסקר): ${qq}`).catch(() => {});
        } else if (body.op === "close") { const p = polls.find(x => x.id === body.id); if (p && !p.closed) { await pollExt(env, D, false); await save(cur => { const x = cur.find(y => y.id === body.id); if (x) x.closed = D.nowIL(); }); await D.log(env, `מנהל ${who(admin)} סגר מ${VIA} את הסקר, ושלוחה 9 חזרה לאירוע`).catch(() => {}); } }
        else if (body.op === "delete") { const i = polls.findIndex(x => x.id === body.id); if (i >= 0) { if (!polls[i].closed) await pollExt(env, D, false); await save(cur => { const j = cur.findIndex(y => y.id === body.id); if (j >= 0) cur.splice(j, 1); }); } }
        else if (body.op === "send") { // צינתוק לחברים (במצב בדיקות – רק למנהלים)
          const p = polls.find(x => x.id === body.id && !x.closed); if (!p) return json({ error: "הסקר לא פתוח" }, 400);
          const r = await D.tzintuk(env, "members"); await save(cur => { const x = cur.find(y => y.id === body.id); if (x) x.sent = D.nowIL(); });
          await D.log(env, `מנהל ${who(admin)} שלח מ${VIA} צינתוק על הסקר${r && r.deferred ? " (נדחה למוצאי שבת/חג)" : ""}`).catch(() => {});
        } else return json({ error: "פעולה לא מוכרת" }, 400);
      }
      return json({ polls: polls.map(view), ext9: (await env.KV.get("poll_prev_ini9")) !== null });
    }

    // ---------- גיבוי ושחזור ----------
    case "backup": {
      const data = {}; for (const k of BACKUP_KEYS) data[k] = await D.kvGet(env, k, null);
      data._meta = { at: D.nowIL(), line: D.LINE_PHONE, keys: BACKUP_KEYS };
      return fileResp(enc.encode(JSON.stringify(data)), `yemot-backup-${D.nowIL().slice(0, 10)}.json`, "application/json");
    }
    case "restore_backup": {
      const data = body.data && typeof body.data === "object" ? body.data : null, keys = (Array.isArray(body.keys) ? body.keys : []).filter(k => BACKUP_KEYS.includes(k));
      if (!data || !keys.length) return json({ error: "אין מה לשחזר" }, 400);
      const done = [], before = await restoreBefore(env, D);
      for (const k of keys) { if (data[k] === undefined) continue; if (data[k] === null) await env.KV.delete(k); else await env.KV.put(k, JSON.stringify(data[k])); done.push(k); }
      await env.KV.delete("admintext");
      const warn = await restoreAfter(env, D, done, before);
      await D.log(env, `מנהל ${who(admin)} שחזר מ${VIA} מגיבוי את: ${done.join(", ")}${warn.length ? " (" + warn.join("; ") + ")" : ""}`);
      return ok({ done, warn });
    }
  }
  return json({ error: "לא נמצא" }, 404);
}
