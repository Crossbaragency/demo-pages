const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const auth = require("./auth");
const datastore = require("./datastore");

const PORT = Number(process.env.PORT || 3005);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  // Profil iPhone : Safari propose alors de l'installer (Réglages → Profil téléchargé)
  ".mobileconfig": "application/x-apple-aspen-config",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

async function route(req, res) {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok" }));
  }

  // Connexion : page /login, session, et refus des fichiers privés sans session
  if (await auth.handle(req, res, url)) return;

  // Données du compte connecté (la connexion a déjà été vérifiée juste au-dessus)
  if (url.pathname === "/api/data") return datastore.handle(req, res, auth.sessionUser(req), auth);

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end();
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    // %E0 & co : une URL malformée ne doit pas faire tomber le serveur
    res.writeHead(400);
    return res.end();
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));

  // Empêche de sortir du dossier public (../)
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Introuvable");
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ...SECURITY_HEADERS,
    });
    res.end(req.method === "HEAD" ? undefined : data);
  });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    if (!res.headersSent) res.writeHead(err.status || 500, { Connection: "close" });
    res.end();
    if (!err.status) console.error(err);
  });
});

// Arrêt propre (mise en ligne, redémarrage) : plus de nouvelle requête, on finit les écritures en cours.
// Indispensable sous Docker, où Node ignore sinon le signal d'arrêt et se fait couper au bout de 10 s.
let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} : arrêt propre…`);
  server.close();
  server.closeIdleConnections?.();
  datastore.idle().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(PORT, HOST, () => {
  console.log(`Mybudget sur http://${HOST}:${PORT}`);
  console.log(auth.enabled ? `🔐 Connexion activée (${auth.users.size} compte·s) · données dans ${datastore.DATA_DIR}` : "🔓 Connexion désactivée (AUTH_USERS vide) : données sur l'appareil seulement");
});
