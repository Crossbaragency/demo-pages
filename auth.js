/**
 * Mybudget — connexion par identifiant / mot de passe, sans dépendance.
 *
 * Activée dès que AUTH_USERS est défini (sinon le site reste ouvert, pratique en local) :
 *   AUTH_USERS     "alice:scrypt.16384.<sel>.<empreinte>,bob:…"  (npm run hash-password -- alice)
 *   AUTH_SECRET    clé de signature des sessions (≥ 32 caractères). La changer déconnecte tout le monde.
 *   AUTH_SESSION_DAYS  durée de la session « Rester connecté » (180 par défaut, prolongée à chaque usage)
 *   TRUST_PROXY=1  derrière Caddy / nginx : lit X-Forwarded-For et X-Forwarded-Proto
 *   AUTH_COOKIE_SECURE=0  seulement pour tester en HTTP sur le réseau local
 *
 * Choix :
 * - Vraie page de connexion (pas la fenêtre « Basic » du navigateur) : l'iPhone propose
 *   d'enregistrer le mot de passe dans le trousseau et le remplit ensuite avec Face ID.
 * - Session dans un cookie signé (HMAC), HttpOnly, SameSite=Lax, longue durée glissante :
 *   on ne retape rien tant qu'on se sert de l'app. Aucun stockage côté serveur.
 * - Changer le mot de passe d'un compte invalide ses sessions (l'empreinte entre dans la signature).
 * - Essais limités par adresse IP et par identifiant ; comparaisons en temps constant.
 */
const crypto = require("node:crypto");

const COOKIE = "mb_session";
const DAY = 86400;
const SESSION_DAYS = Math.max(1, Number(process.env.AUTH_SESSION_DAYS) || 180);
const SHORT_SESSION = 12 * 3600; // « Rester connecté » décoché
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 32;

// Fichiers nécessaires AVANT connexion : icône d'écran d'accueil, profil iPhone, manifeste, worker
const PUBLIC = new Set(["/health", "/manifest.webmanifest", "/favicon.svg", "/sw.js", "/mybudget.mobileconfig"]);
const isPublic = (p) => PUBLIC.has(p) || p.startsWith("/icons/");

/* ---------- Mots de passe ---------- */
const b64 = (buf) => Buffer.from(buf).toString("base64url");
// Au plus 4 calculs à la fois (16 Mo et ~50 ms chacun) : une rafale de connexions ne sature pas le serveur
const MAX_SCRYPT = 4;
let running = 0;
const waiting = [];
async function scrypt(pw, salt, N) {
  if (running >= MAX_SCRYPT) await new Promise((r) => waiting.push(r));
  running++;
  try {
    return await new Promise((ok, ko) => crypto.scrypt(pw, salt, KEYLEN, { ...SCRYPT, N }, (e, k) => (e ? ko(e) : ok(k))));
  } finally {
    running--;
    const next = waiting.shift();
    if (next) next();
  }
}

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt.${SCRYPT.N}.${b64(salt)}.${b64(await scrypt(pw, salt, SCRYPT.N))}`;
}

async function verifyPassword(pw, stored) {
  const [kind, n, salt, hash] = String(stored).split(".");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await scrypt(pw, Buffer.from(salt, "base64url"), Number(n) || SCRYPT.N);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/* ---------- Comptes ---------- */
const users = new Map();
for (const entry of (process.env.AUTH_USERS || "").split(",")) {
  const i = entry.indexOf(":");
  if (i > 0) users.set(entry.slice(0, i).trim(), entry.slice(i + 1).trim());
}
// Identifiant sans distinction majuscules/minuscules (le clavier de l'iPhone n'en met pas toujours) :
// « philippe » retrouve le compte « Philippe ». Le nom d'origine reste celui de la session et des données.
const byLower = new Map([...users.keys()].map((u) => [u.toLowerCase(), u]));
const findUser = (name) => byLower.get(String(name).trim().toLowerCase()) || null;
const enabled = users.size > 0;
// Pour un identifiant inconnu, on calcule quand même un scrypt : même durée de réponse
const DECOY = "scrypt.16384.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

let secret = process.env.AUTH_SECRET || "";
if (enabled && secret.length < 32) {
  if (secret) console.warn("⚠️  AUTH_SECRET trop court (32 caractères minimum) : clé aléatoire utilisée.");
  else console.warn("⚠️  AUTH_SECRET absent : clé aléatoire, les sessions seront perdues au redémarrage.");
  secret = crypto.randomBytes(32).toString("hex");
}

/* ---------- Sessions ---------- */
const sign = (payload, user) =>
  crypto.createHmac("sha256", secret).update(`${payload}|${(users.get(user) || "").slice(-16)}`).digest("base64url");

function makeToken(user, maxAge) {
  const payload = `${b64(user)}.${Math.floor(Date.now() / 1000) + maxAge}.${maxAge}`;
  return `${payload}.${sign(payload, user)}`;
}

/** { user, exp, maxAge } si le cookie est valide, sinon null. */
function readSession(req) {
  const m = /(?:^|;\s*)mb_session=([^;]+)/.exec(req.headers.cookie || "");
  if (!m) return null;
  const parts = m[1].split(".");
  if (parts.length !== 4) return null;
  const [u, exp, maxAge, sig] = parts;
  let user;
  try { user = Buffer.from(u, "base64url").toString("utf8"); } catch { return null; }
  if (!users.has(user)) return null;
  const want = Buffer.from(sign(`${u}.${exp}.${maxAge}`, user));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  if (Number(exp) * 1000 <= Date.now()) return null;
  return { user, exp: Number(exp), maxAge: Number(maxAge) };
}

const hostOf = (req) => String((TRUST_PROXY && req.headers["x-forwarded-host"]) || req.headers.host || "").split(",")[0].trim();
const isLocalHost = (req) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(hostOf(req));
const secureCookie = (req) => process.env.AUTH_COOKIE_SECURE !== "0" && !isLocalHost(req);

function cookie(req, value, maxAge, persistent = true) {
  return [
    `${COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax",
    persistent ? `Max-Age=${maxAge}` : null,
    secureCookie(req) ? "Secure" : null,
  ].filter(Boolean).join("; ");
}

/* ---------- Limitation des essais ---------- */
const WINDOW = 15 * 60 * 1000;
const LIMITS = { ip: 8, user: 5 };
const fails = new Map(); // "ip:1.2.3.4" / "user:alice" → { n, since }

const clientIp = (req) => {
  const fwd = TRUST_PROXY && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim();
  return fwd || req.socket.remoteAddress || "?";
};
function blockedFor(keys) {
  const now = Date.now();
  let wait = 0;
  for (const [key, max] of keys) {
    const f = fails.get(key);
    if (f && now - f.since > WINDOW) fails.delete(key);
    else if (f && f.n >= max) wait = Math.max(wait, f.since + WINDOW - now);
  }
  return wait;
}
function recordFail(keys) {
  const now = Date.now();
  if (fails.size > 10000) for (const [k, f] of fails) if (now - f.since > WINDOW) fails.delete(k);
  for (const [key] of keys) {
    const f = fails.get(key);
    if (f && now - f.since <= WINDOW) f.n++;
    else fails.set(key, { n: 1, since: now });
  }
}

/* ---------- Page de connexion ---------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Seulement un chemin du site (« /… », pas « //autre-site ») : pas de redirection ouverte. */
const safeNext = (n) => (typeof n === "string" && /^\/(?![/\\])/.test(n) && !/[\r\n]/.test(n) ? n : "/");

function loginPage({ next = "/", user = "", message = "", kind = "error" }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#5b3df5">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Mybudget">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<title>Connexion · Mybudget</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#191919;
  background:linear-gradient(140deg,#5b3df5,#8f4fe8);min-height:100vh;min-height:100dvh;display:grid;place-items:center;
  padding:calc(24px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))}
main{width:100%;max-width:380px;background:#fff;border-radius:22px;padding:28px 22px 24px;box-shadow:0 20px 50px rgba(30,10,90,.3)}
.logo{display:block;width:64px;height:64px;border-radius:16px;margin:0 auto 12px}
h1{font-size:24px;text-align:center;margin:0 0 4px}
.sub{text-align:center;color:#666;margin:0 0 20px;font-size:14px}
label{display:block;font-size:13px;font-weight:600;color:#444;margin:14px 0 6px}
.pw{position:relative}
input[type=text],input[type=password]{width:100%;font-size:16px;padding:13px 14px;border:1.5px solid #e6e3ef;border-radius:12px;background:#f6f4fb;color:#191919;-webkit-appearance:none;appearance:none}
.pw input{padding-right:64px}
input:focus{outline:none;border-color:#5b3df5;background:#fff;box-shadow:0 0 0 3px rgba(91,61,245,.18)}
.show{position:absolute;right:4px;top:50%;transform:translateY(-50%);min-width:44px;min-height:44px;border:0;background:none;color:#5b3df5;font-family:inherit;font-weight:600;font-size:13px;cursor:pointer;touch-action:manipulation}
.keep{display:flex;align-items:center;gap:10px;margin:16px 0 4px;font-weight:500;font-size:15px;color:#191919;min-height:44px}
.keep input{width:22px;height:22px;accent-color:#5b3df5;margin:0}
button[type=submit]{width:100%;margin-top:14px;min-height:50px;border:0;border-radius:12px;background:linear-gradient(140deg,#5b3df5,#8f4fe8);color:#fff;font-family:inherit;font-weight:700;font-size:17px;cursor:pointer;touch-action:manipulation}
button[type=submit]:disabled{opacity:.7}
.msg{border-radius:12px;padding:10px 12px;font-size:14px;margin:0 0 6px}
.msg.error{background:#fdecec;color:#a32020}
.msg.info{background:#eaf7ec;color:#006c10}
.tip{font-size:13px;color:#666;text-align:center;margin:16px 0 0;line-height:1.5}
</style>
</head>
<body>
<main>
  <img class="logo" src="/icons/apple-touch-icon.png" alt="">
  <h1>Mybudget</h1>
  <p class="sub">Connecte-toi pour ouvrir ton budget</p>
  ${message ? `<p class="msg ${kind}" role="alert">${esc(message)}</p>` : ""}
  <form method="post" action="/login" id="f">
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="u">Identifiant</label>
    <input type="text" id="u" name="username" value="${esc(user)}" required maxlength="64"
      autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"${user ? "" : " autofocus"}>
    <label for="p">Mot de passe</label>
    <div class="pw">
      <input type="password" id="p" name="password" required maxlength="256" autocomplete="current-password" enterkeyhint="go"${user ? " autofocus" : ""}>
      <button type="button" class="show" id="show" aria-controls="p" aria-pressed="false">Voir</button>
    </div>
    <label class="keep"><input type="checkbox" name="remember" value="1" checked> Rester connecté sur cet appareil</label>
    <button type="submit" id="go">Se connecter</button>
  </form>
  <p class="tip">🔑 Quand l'iPhone propose d'<b>enregistrer le mot de passe</b>, accepte : la prochaine fois, Face ID le remplit.</p>
</main>
<script nonce="${nonce}">
  var p = document.getElementById("p"), s = document.getElementById("show");
  s.onclick = function () { var v = p.type === "password"; p.type = v ? "text" : "password"; s.textContent = v ? "Masquer" : "Voir"; s.setAttribute("aria-pressed", v); };
  document.getElementById("f").onsubmit = function () { p.type = "password"; var b = document.getElementById("go"); b.disabled = true; b.textContent = "Connexion…"; };
</script>
</body>
</html>`;
  return { html, nonce };
}

function sendLogin(res, status, opts, extra = {}) {
  const { html, nonce } = loginPage(opts);
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    ...extra,
  });
  res.end(html);
}

const redirect = (res, to, extra = {}) => {
  res.writeHead(303, { Location: to, "Cache-Control": "no-store", ...extra });
  res.end();
};

function readBody(req, limit = 4096) {
  return new Promise((ok, ko) => {
    let size = 0; const chunks = [];
    const onData = (c) => {
      size += c.length;
      if (size <= limit) return chunks.push(c);
      req.off("data", onData); // trop gros : on ignore le reste, la réponse 413 ferme la connexion
      ko(Object.assign(new Error("trop gros"), { status: 413 }));
    };
    req.on("data", onData);
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", ko);
  });
}

/** Un formulaire posté depuis un autre site est refusé (en plus de SameSite=Lax). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin === "null") return !origin;
  try { return new URL(origin).host === hostOf(req); } catch { return false; }
}

const minutes = (ms) => Math.max(1, Math.ceil(ms / 60000));

/**
 * À appeler avant de servir un fichier. Renvoie true si la réponse est déjà partie
 * (page de connexion, redirection, refus), false si on peut servir le fichier.
 */
async function handle(req, res, url) {
  if (!enabled) return false;
  const path = url.pathname;
  const session = readSession(req);

  if (path === "/login") {
    const next = safeNext(url.searchParams.get("next"));
    if (req.method === "GET" || req.method === "HEAD") {
      if (session) return redirect(res, next), true;
      const out = url.searchParams.has("out");
      sendLogin(res, 200, { next, message: out ? "Tu es déconnecté." : "", kind: "info" });
      return true;
    }
    if (req.method !== "POST") return res.writeHead(405, { Allow: "GET, POST" }), res.end(), true;
    if (!sameOrigin(req)) return res.writeHead(403), res.end(), true;

    const form = new URLSearchParams(await readBody(req));
    const typed = (form.get("username") || "").trim().slice(0, 64);
    const account = findUser(typed); // nom exact du compte, ou null
    const pw = (form.get("password") || "").slice(0, 256);
    const to = safeNext(form.get("next"));
    const keys = [[`ip:${clientIp(req)}`, LIMITS.ip], [`user:${typed.toLowerCase()}`, LIMITS.user]];

    const wait = blockedFor(keys);
    if (wait) {
      sendLogin(res, 429, { next: to, user: typed, message: `Trop d'essais. Réessaie dans ${minutes(wait)} min.` }, { "Retry-After": String(Math.ceil(wait / 1000)) });
      return true;
    }
    const ok = await verifyPassword(pw, (account && users.get(account)) || DECOY) && !!account;
    if (!ok) {
      recordFail(keys);
      const left = blockedFor(keys);
      sendLogin(res, 401, { next: to, user: typed, message: left ? `Trop d'essais. Réessaie dans ${minutes(left)} min.` : "Identifiant ou mot de passe incorrect." });
      return true;
    }
    for (const [key] of keys) fails.delete(key);
    const remember = form.get("remember") === "1";
    const maxAge = remember ? SESSION_DAYS * DAY : SHORT_SESSION;
    redirect(res, to, { "Set-Cookie": cookie(req, makeToken(account, maxAge), maxAge, remember) });
    return true;
  }

  if (path === "/logout") {
    if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }), res.end(), true;
    if (!sameOrigin(req)) return res.writeHead(403), res.end(), true;
    redirect(res, "/login?out=1", { "Set-Cookie": cookie(req, "", 0) });
    return true;
  }

  if (path === "/session") {
    res.writeHead(session ? 200 : 401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(session ? { user: session.user, auth: true } : { auth: true }));
    return true;
  }

  if (isPublic(path)) return false;

  if (session) {
    // Session glissante : passé la moitié de sa durée, on la renouvelle (on ne se reconnecte jamais en usage régulier)
    const persistent = session.maxAge > SHORT_SESSION;
    if (persistent && session.exp - Date.now() / 1000 < session.maxAge / 2) {
      res.setHeader("Set-Cookie", cookie(req, makeToken(session.user, session.maxAge), session.maxAge));
    }
    return false;
  }

  // Non connecté : une page → écran de connexion ; un fichier (js, css…) → 401, jamais la page de connexion à sa place
  const navigation = req.headers["sec-fetch-mode"] === "navigate" || /text\/html/.test(req.headers.accept || "");
  if (navigation && (req.method === "GET" || req.method === "HEAD")) {
    redirect(res, `/login${path === "/" ? "" : `?next=${encodeURIComponent(path + url.search)}`}`);
  } else {
    res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("Connexion requise");
  }
  return true;
}

/** Identifiant du compte connecté, ou null. */
const sessionUser = (req) => (enabled ? readSession(req)?.user ?? null : null);

module.exports = { enabled, handle, hashPassword, verifyPassword, users, sessionUser, readBody, sameOrigin };
