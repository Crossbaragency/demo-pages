/**
 * Crée ou remplace un compte (le mot de passe n'est jamais stocké en clair).
 *   npm run hash-password -- alice                     tu tapes le mot de passe
 *   npm run hash-password -- alice --generate          mot de passe solide de 20 caractères, affiché une seule fois
 *   … --save                                           enregistre dans deploy/mybudget.env (envoyé au serveur par « npm run deploy »)
 * Sans --save : affiche les lignes AUTH_USERS / AUTH_SECRET à recopier soi-même.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { hashPassword } = require("../auth");

const ENV_FILE = path.join(__dirname, "..", "deploy", "mybudget.env");
const user = (process.argv[2] || "").trim();
if (!user || user.startsWith("-") || /[:,\s]/.test(user)) {
  console.error("Usage : npm run hash-password -- <identifiant> [--generate] [--save]   (sans espace, « : » ni « , »)");
  process.exit(1);
}
const generated = process.argv.includes("--generate");
const saveIt = process.argv.includes("--save");

// Sans caractères ambigus (0/O, 1/l/I) : facile à recopier une fois, ensuite c'est le trousseau qui le garde
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const generate = (n = 20) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
const newSecret = () => crypto.randomBytes(32).toString("base64url");

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    if (process.stdin.isTTY) rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(question); };
    else process.stdout.write(question);
    rl.question(question, (a) => { rl.close(); if (process.stdin.isTTY) process.stdout.write("\n"); resolve(a); });
  });
}

/** Lit deploy/mybudget.env en { clé: valeur }, en gardant l'ordre. */
function readEnv() {
  const env = {};
  try {
    for (const line of fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
  } catch { /* pas encore de fichier */ }
  return env;
}

(async () => {
  const pw = generated ? generate() : await ask("Mot de passe : ");
  if (pw.length < 10) { console.error("10 caractères minimum."); process.exit(1); }
  if (!generated && process.stdin.isTTY && (await ask("Encore une fois : ")) !== pw) { console.error("Les deux saisies diffèrent."); process.exit(1); }
  const entry = `${user}:${await hashPassword(pw)}`;

  if (generated) {
    console.log(`\nMot de passe de ${user} : ${pw}`);
    console.log("→ Note-le maintenant (gestionnaire de mots de passe) : il ne sera plus jamais affiché.");
  }

  if (!saveIt) {
    console.log(`\nAUTH_USERS=${entry}`);
    console.log(`AUTH_SECRET=${newSecret()}   (une seule fois, commune à tous les comptes)`);
    return;
  }

  const env = readEnv();
  const others = (env.AUTH_USERS || "").split(",").filter((e) => e && e.slice(0, e.indexOf(":")).toLowerCase() !== user.toLowerCase());
  const replaced = others.length < (env.AUTH_USERS || "").split(",").filter(Boolean).length;
  env.AUTH_USERS = [...others, entry].join(",");
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) env.AUTH_SECRET = newSecret();
  env.TRUST_PROXY = "1";
  env.AUTH_SESSION_DAYS = env.AUTH_SESSION_DAYS || "180";
  const body = "# Mybudget — comptes et secret de session. NE PAS PARTAGER, NE PAS COMMITER.\n# Envoyé au serveur (/etc/mybudget.env) par « npm run deploy ».\n" +
    Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  fs.writeFileSync(ENV_FILE, body, { mode: 0o600 });
  console.log(`\n✓ Compte « ${user} » ${replaced ? "mis à jour" : "ajouté"} dans deploy/mybudget.env (${env.AUTH_USERS.split(",").length} compte·s).`);
  console.log("  Prochaine étape : npm run deploy");
})();
