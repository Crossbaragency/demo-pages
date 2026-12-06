/**
 * Fabrique dist/mybudget.html : l'application entière dans UN seul fichier,
 * à envoyer par mail ou messagerie. Il s'ouvre dans n'importe quel navigateur, sans serveur.
 * Usage : npm run build
 */
const fs = require("node:fs");
const path = require("node:path");

const PUB = path.join(__dirname, "..", "public");
const OUT_DIR = path.join(__dirname, "..", "dist");
const read = (f) => fs.readFileSync(path.join(PUB, f), "utf8");
const dataUri = (f, mime) => `data:${mime};base64,${fs.readFileSync(path.join(PUB, f)).toString("base64")}`;

let html = read("index.html");

function replaceOnce(search, replacement) {
  if (!html.includes(search)) throw new Error(`Introuvable dans index.html : ${search}`);
  html = html.replace(search, () => replacement);
}

// Le fichier seul ne peut pas être une PWA : on retire le manifeste
replaceOnce('<link rel="manifest" href="manifest.webmanifest" crossorigin="use-credentials">', "");
replaceOnce('href="icons/apple-touch-icon.png"', `href="${dataUri("icons/apple-touch-icon.png", "image/png")}"`);
replaceOnce('href="favicon.svg"', `href="${dataUri("favicon.svg", "image/svg+xml")}"`);
replaceOnce('<link rel="stylesheet" href="styles.css">', `<style>\n${read("styles.css")}\n</style>`);
// "</script" dans le code casserait la balise : on l'échappe par sécurité
replaceOnce('<script src="app.js"></script>', `<script>\n${read("app.js").replace(/<\/script/gi, "<\/script")}\n</script>`);

fs.mkdirSync(OUT_DIR, { recursive: true });
const out = path.join(OUT_DIR, "mybudget.html");
fs.writeFileSync(out, html);
console.log(`✓ ${path.relative(process.cwd(), out)} (${Math.round(fs.statSync(out).size / 1024)} Ko)`);
