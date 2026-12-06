/**
 * Met en ligne la version de VS Code sur le serveur (deploy/deploy.config.json).
 *
 *   npm run deploy            vérifie, envoie, installe, contrôle (retour automatique à l'ancienne version si échec)
 *   npm run deploy -- --dry           prépare seulement l'archive et montre ce qui partirait
 *   npm run deploy -- --install-node  installe ou met à jour Node 22 sur le serveur, puis met en ligne
 *
 * Aussi dans VS Code : Terminal → Exécuter la tâche… → « Mybudget : mettre en ligne ».
 * La phrase secrète de la clé SSH est demandée dans le terminal (2 fois), sauf si la clé est chargée dans ssh-agent.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "deploy", "deploy.config.json"), "utf8"));
const key = cfg.key.replace(/^~(?=[\\/])/, os.homedir());
const target = `${cfg.user}@${cfg.host}`;
const DRY = process.argv.includes("--dry");
const INSTALL_NODE = process.argv.includes("--install-node"); // installe / met à jour Node 22 sur le serveur avant l'app
const ENV_LOCAL = path.join(ROOT, "deploy", "mybudget.env");

// Ce qui part sur le serveur : le code de l'app, jamais .git, dist, data, ni les secrets
const FILES = ["server.js", "auth.js", "datastore.js", "package.json", "Dockerfile", ".dockerignore", "public", "scripts"];

// tar de Windows (bsdtar) de préférence : celui de Git Bash prend « C: » pour un serveur distant
const WIN_TAR = path.join(process.env.SystemRoot || "C:\Windows", "System32", "tar.exe");
const TAR = process.platform === "win32" && fs.existsSync(WIN_TAR) ? WIN_TAR : "tar";
/** tar lancé depuis le dossier temporaire, avec des noms relatifs (aucun « C: » dans les arguments). */
const tar = (args) => run(TAR, args, { cwd: os.tmpdir() });

const step = (msg) => console.log(`\n▶ ${msg}`);
const stop = (msg) => { console.error(`\n⛔ ${msg}`); process.exit(1); };
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) stop(`${cmd} introuvable (${r.error.code}). Sous Windows : Paramètres → Applications → Fonctionnalités facultatives → Client OpenSSH.`);
  return r.status;
}

// 1. Contrôles avant envoi
step("Vérification du code");
for (const f of ["server.js", "auth.js", "datastore.js", "public/app.js", "public/sw.js"]) {
  if (spawnSync(process.execPath, ["--check", path.join(ROOT, f)], { stdio: "inherit" }).status !== 0) stop(`Erreur de syntaxe dans ${f} : rien n'a été envoyé.`);
}
if (!fs.existsSync(key)) stop(`Clé SSH introuvable : ${key} (voir deploy/deploy.config.json).`);
if (fs.existsSync(ENV_LOCAL)) {
  const env = fs.readFileSync(ENV_LOCAL, "utf8");
  if (!/^AUTH_USERS=.+/m.test(env) || !/^AUTH_SECRET=.{32,}/m.test(env)) stop("deploy/mybudget.env incomplet : relance « npm run hash-password -- <identifiant> --generate --save ».");
}

// 2. Archive, avec un numéro de version neuf pour que les téléphones récupèrent la mise à jour
step("Préparation de l'archive");
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "mybudget-deploy-"));
for (const f of FILES) fs.cpSync(path.join(ROOT, f), path.join(stage, f), { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const swPath = path.join(stage, "public", "sw.js");
const sw = fs.readFileSync(swPath, "utf8");
if (!/const VERSION = "[^"]+";/.test(sw)) stop("VERSION introuvable dans public/sw.js.");
fs.writeFileSync(swPath, sw.replace(/const VERSION = "[^"]+";/, `const VERSION = "mybudget-${stamp}";`));
const archive = path.join(stage, "..", `mybudget-upload-${stamp}.tgz`);
if (tar(["-czf", path.basename(archive), "-C", path.basename(stage), "."]) !== 0) stop("Impossible de créer l'archive.");
fs.rmSync(stage, { recursive: true, force: true });
console.log(`  ${path.basename(archive)} (${Math.round(fs.statSync(archive).size / 1024)} Ko) · version mybudget-${stamp}`);
console.log(`  Comptes : ${fs.existsSync(ENV_LOCAL) ? "deploy/mybudget.env sera installé sur le serveur" : "ceux déjà présents sur le serveur (/etc/mybudget.env)"}`);

if (DRY) {
  tar(["-tzf", path.basename(archive)]);
  console.log(`\n(--dry) Rien n'a été envoyé. Archive : ${archive}`);
  process.exit(0);
}

// 3. Un seul paquet (app + script d'installation + comptes) : une connexion pour l'envoi, une pour l'installation
step(`Envoi vers ${cfg.host}`);
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "mybudget-bundle-"));
fs.renameSync(archive, path.join(bundleDir, "app.tgz"));
fs.copyFileSync(path.join(ROOT, "deploy", "remote-install.sh"), path.join(bundleDir, "install.sh"));
fs.copyFileSync(path.join(ROOT, "deploy", "install-node.sh"), path.join(bundleDir, "install-node.sh"));
if (fs.existsSync(ENV_LOCAL)) fs.copyFileSync(ENV_LOCAL, path.join(bundleDir, "mybudget.env"));
const bundle = path.join(os.tmpdir(), `mybudget-${stamp}.tar`);
const packed = tar(["-cf", path.basename(bundle), "-C", path.basename(bundleDir), "."]);
fs.rmSync(bundleDir, { recursive: true, force: true }); // efface la copie locale des secrets
if (packed !== 0) stop("Impossible de créer le paquet.");
const ssh = ["-i", key, "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=15"];
const sent = run("scp", [...ssh, bundle, `${target}:mybudget-bundle.tar`]);
fs.rmSync(bundle, { force: true });
if (sent !== 0) stop("Envoi impossible : rien n'a changé sur le serveur.");

// 4. Installation, dans un dossier privé (700) effacé à la fin ; retour automatique à l'ancienne version si échec
step("Installation sur le serveur");
const remote = [
  'umask 077; t=$(mktemp -d)',
  'tar -xf ~/mybudget-bundle.tar -C "$t"; rm -f ~/mybudget-bundle.tar',
  `bash "$t/install.sh" ${Number(cfg.port)}${INSTALL_NODE ? " install-node" : ""}; s=$?`,
  'rm -rf "$t"; exit $s',
].join("; ");
if (run("ssh", [...ssh, "-t", target, remote]) !== 0) stop("L'installation a échoué (détails ci-dessus).");

// 5. Contrôle depuis Internet
step(`Contrôle de https://${cfg.domain}/`);
(async () => {
  try {
    const health = await fetch(`https://${cfg.domain}/health`, { redirect: "manual" });
    const page = await fetch(`https://${cfg.domain}/`, { redirect: "manual", headers: { Accept: "text/html" } });
    const clip = await fetch(`https://${cfg.domain}/mybudget.mobileconfig`, { method: "HEAD" });
    if (health.status === 401 || /Basic/i.test(page.headers.get("www-authenticate") || "")) {
      console.log("  ⚠️ Le site demande encore l'ancienne identification nginx : fais une fois l'étape A4 de deploy/PAS-A-PAS.md.");
    } else if (health.ok && page.status === 303 && clip.ok) {
      console.log(`  ✅ En ligne : https://${cfg.domain}/  (connexion ✓, profil iPhone ✓)`);
      console.log(`  Lien iPhone : https://${cfg.domain}/mybudget.mobileconfig`);
    } else {
      console.log(`  ⚠️ Réponses inattendues : /health ${health.status}, / ${page.status}, profil ${clip.status}`);
    }
  } catch (e) {
    console.log(`  ⚠️ Site injoignable depuis ce PC : ${e.cause?.code || e.message}`);
  }
})();
