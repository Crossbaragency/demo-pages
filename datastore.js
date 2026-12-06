/**
 * Mybudget — données de chaque compte, enregistrées sur le serveur.
 *
 *   GET /api/data            → { user, rev, updatedAt, data }   (data = null si rien d'enregistré)
 *   PUT /api/data {baseRev, data}
 *        → 200 { rev, updatedAt }  si baseRev est la dernière version
 *        → 409 { user, rev, updatedAt, data }  si un autre appareil a enregistré entre-temps
 *
 * - Un fichier JSON par compte dans DATA_DIR (nom = empreinte de l'identifiant), droits 600.
 * - Écriture atomique (fichier temporaire puis renommage) : jamais de fichier à moitié écrit.
 * - La version précédente est gardée à côté (.prev.json) : un retour en arrière reste possible.
 * - Les écritures d'un même compte passent l'une après l'autre.
 * - Actif seulement quand la connexion est activée (sinon 404 : l'app reste sur le téléphone).
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const MAX_BYTES = 1024 * 1024; // ~10 ans d'opérations

const fileFor = (user) => path.join(DATA_DIR, crypto.createHash("sha256").update(user).digest("hex").slice(0, 32));
const isValid = (d) => d && typeof d === "object" && !Array.isArray(d) && Array.isArray(d.categories) && Array.isArray(d.transactions);

const parse = (text) => {
  const doc = JSON.parse(text);
  return { rev: Number(doc.rev) || 0, updatedAt: doc.updatedAt || null, data: doc.data ?? null };
};

async function read(user) {
  const file = fileFor(user);
  let text;
  try { text = await fs.readFile(file + ".json", "utf8"); } catch (e) {
    if (e.code === "ENOENT") return { rev: 0, updatedAt: null, data: null };
    throw e;
  }
  try { return parse(text); } catch {
    // Fichier abîmé (disque, intervention manuelle…) : on repart de la version précédente plutôt que de bloquer le compte
    console.error(`⚠️  Données illisibles pour un compte (${path.basename(file)}.json) : reprise de la version précédente.`);
    await fs.copyFile(file + ".json", `${file}.broken-${Date.now()}.json`).catch(() => {});
    try { return parse(await fs.readFile(file + ".prev.json", "utf8")); } catch { return { rev: 0, updatedAt: null, data: null }; }
  }
}

const queues = new Map(); // compte → dernière écriture en cours
function serialized(user, task) {
  const run = (queues.get(user) || Promise.resolve()).then(task, task);
  const tail = run.catch(() => {});
  queues.set(user, tail);
  tail.then(() => { if (queues.get(user) === tail) queues.delete(user); });
  return run;
}

/** Se résout quand toutes les écritures en cours sont terminées (arrêt propre du serveur). */
const idle = () => Promise.allSettled([...queues.values()]);

function write(user, baseRev, data) {
  return serialized(user, async () => {
    const current = await read(user);
    if (current.rev !== baseRev) return { conflict: true, current };
    const doc = { rev: current.rev + 1, updatedAt: new Date().toISOString(), data };
    const file = fileFor(user);
    await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    if (current.rev > 0) await fs.copyFile(file + ".json", file + ".prev.json").catch(() => {});
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      // Écrit, force sur le disque (coupure de courant), puis remplace d'un coup : jamais de fichier à moitié écrit
      const fh = await fs.open(tmp, "w", 0o600);
      try { await fh.writeFile(JSON.stringify(doc)); await fh.sync(); } finally { await fh.close(); }
      await fs.rename(tmp, file + ".json");
    } catch (e) {
      await fs.unlink(tmp).catch(() => {});
      throw e; // disque plein… → 500 : le téléphone garde la saisie et réessaiera
    }
    return { conflict: false, rev: doc.rev, updatedAt: doc.updatedAt };
  });
}

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};

/** /api/data pour le compte connecté (user = null : stockage serveur désactivé). */
async function handle(req, res, user, { readBody, sameOrigin }) {
  if (!user) return json(res, 404, { error: "stockage serveur désactivé" });

  if (req.method === "GET") return json(res, 200, { user, ...(await read(user)) });

  if (req.method === "PUT") {
    // JSON obligatoire + même site : un autre site ne peut pas écrire à ta place
    if (!sameOrigin(req) || !/^application\/json\b/i.test(req.headers["content-type"] || "")) return json(res, 403, { error: "refusé" });
    let body;
    try { body = JSON.parse(await readBody(req, MAX_BYTES)); } catch (e) {
      if (e.status) throw e;
      return json(res, 400, { error: "JSON invalide" });
    }
    if (!body || !Number.isInteger(body.baseRev) || body.baseRev < 0 || !isValid(body.data)) return json(res, 400, { error: "données invalides" });
    const r = await write(user, body.baseRev, body.data);
    if (r.conflict) return json(res, 409, { user, ...r.current });
    return json(res, 200, { rev: r.rev, updatedAt: r.updatedAt });
  }

  res.writeHead(405, { Allow: "GET, PUT" });
  res.end();
}

module.exports = { handle, DATA_DIR, idle };
