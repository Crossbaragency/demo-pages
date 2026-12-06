/* =========================================================
   Mybudget — suivi de dépenses
   Données stockées localement dans le navigateur (localStorage).
   ========================================================= */
(() => {
  "use strict";

  const STORAGE_KEY = "mybudget.v1";

  // Palette catégorielle : ordre fixe, validé pour le daltonisme.
  // Au-delà de 8 catégories, on ne génère pas de nouvelle teinte : gris neutre.
  const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const FALLBACK_COLOR = "#8a8a8a";
  const CRITICAL = "#dc3c3d";
  const SAVINGS_COLOR = "#0aac23";
  // Postes fixes, hors palette des catégories : ils gardent leur couleur quel que soit le nombre de catégories
  const SUBS_COLOR = "#3d3a5c";
  const CASH_COLOR = "#8a6d3b";
  const PROJECTION_MONTHS = 12;

  // ---------- Utilitaires ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const round2 = (n) => Math.round(n * 100) / 100;

  const moneyFmt = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const moneyCents = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  /** 12 € pour un montant rond, 42,30 € sinon. */
  const MINUS = "−";
  const fixMinus = (str) => str.replace(/^-|-(?=\d)/, MINUS);
  const money = (n) => { const v = round2(n || 0) || 0; /* pas de « −0 € » */ return fixMinus(Number.isInteger(v) ? moneyFmt.format(v) : moneyCents.format(v)); };
  /** Montant arrondi à l'euro, écrit en entier (graduations du graphique) : jamais abrégé en « k€ ». */
  const moneyWhole = (n) => fixMinus(moneyFmt.format(Math.round(n) || 0));
  const signed = (n) => (n > 0 ? "+" : n < 0 ? MINUS : "") + money(Math.abs(n));

  /** Convertit une saisie ("12,50", "1 200") en nombre, ou NaN. */
  function parseAmount(str) {
    const clean = String(str ?? "").replace(/\s| |€/g, "").replace(",", ".");
    if (clean === "") return NaN;
    const n = Number(clean);
    return Number.isFinite(n) ? round2(n) : NaN;
  }

  const pad = (n) => String(n).padStart(2, "0");
  const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const currentMonthKey = () => monthKey(new Date());
  const keyToDate = (key) => { const [y, m] = key.split("-").map(Number); return new Date(y, m - 1, 1); };
  const addMonths = (key, delta) => { const d = keyToDate(key); d.setMonth(d.getMonth() + delta); return monthKey(d); };
  const daysInMonth = (key) => { const d = keyToDate(key); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); };
  const monthName = (key, opts = { month: "long", year: "numeric" }) => keyToDate(key).toLocaleDateString("fr-FR", opts);
  const monthShort = (key) => keyToDate(key).toLocaleDateString("fr-FR", { month: "short" }).replace(".", "");

  // ---------- Données ----------
  function defaultState() {
    const cats = [
      ["🎮", "Loisirs", 80],
      ["👕", "Habits", 70],
      ["💇", "Coiffeur", 25],
      ["⛽", "Essence", 120],
      ["📱", "Téléphone", 20],
      ["🍔", "Sorties", 80],
      ["✨", "Divers", 40],
    ];
    return {
      version: 3,
      // Couleurs à partir du 2e emplacement : le 1er (bleu) reste libre pour une catégorie ajoutée
      categories: cats.map(([emoji, name, budget], i) => ({ id: uid(), emoji, name, budget, color: i + 1 })),
      transactions: [],
      subscriptions: [],
      withdrawals: [],
      monthBudgets: {},
      savings: 300,
    };
  }

  /** Met à niveau des données plus anciennes (sauvegarde locale ou fichier importé). */
  function migrate(s) {
    if (!Array.isArray(s.subscriptions)) s.subscriptions = [];
    if (!Array.isArray(s.withdrawals)) s.withdrawals = [];
    // Enveloppes confirmées mois par mois : { "AAAA-MM": { idCatégorie: montant } } (données importées : nettoyées)
    const mb = s.monthBudgets && typeof s.monthBudgets === "object" && !Array.isArray(s.monthBudgets) ? s.monthBudgets : {};
    s.monthBudgets = {};
    for (const [k, v] of Object.entries(mb)) {
      if (!/^\d{4}-\d{2}$/.test(k) || !v || typeof v !== "object") continue;
      s.monthBudgets[k] = {};
      for (const [id, n] of Object.entries(v)) if (Number(n) >= 0) s.monthBudgets[k][id] = round2(Number(n));
    }
    if ((s.version || 1) < 2) {
      // v2 : la catégorie « Courses » est retirée de l'application
      s.categories = s.categories.filter((c) => String(c.name).trim().toLowerCase() !== "courses");
      s.version = 2;
    }
    if (s.version < 3) {
      // v3 : plus de revenu récurrent automatique, chaque revenu est saisi librement.
      // Pour que l'historique reste juste, l'ancien revenu mensuel devient une saisie
      // datée du 1er de chaque mois déjà utilisé, jusqu'au mois en cours.
      const old = (Array.isArray(s.incomes) ? s.incomes : []).filter((i) => Number(i.amount) > 0);
      if (old.length) {
        const now = currentMonthKey();
        const used = [
          ...s.transactions.map((t) => t.date.slice(0, 7)),
          ...s.withdrawals.map((w) => w.date.slice(0, 7)),
          ...s.subscriptions.map((x) => x.start.slice(0, 7)),
          now,
        ].filter((k) => k <= now).sort();
        let m = used[0] < addMonths(now, -24) ? addMonths(now, -24) : used[0];
        for (; m <= now; m = addMonths(m, 1)) {
          for (const i of old) {
            s.transactions.push({ id: uid(), type: "income", amount: round2(Number(i.amount)), date: `${m}-01`, note: String(i.label || "Revenu"), catId: null, created: "" });
          }
        }
      }
      delete s.incomes;
      s.version = 3;
    }
    return s;
  }

  function isValidState(s) {
    return s && Array.isArray(s.categories) && Array.isArray(s.transactions);
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (isValidState(s)) return migrate(s);
      }
    } catch { /* données illisibles : on repart des valeurs par défaut */ }
    return defaultState();
  }

  let state = load();
  // Incrémenté à chaque changement des données : invalide les calculs mis en cache
  let dataRev = 0;
  function save() {
    dataRev++;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Mémoire pleine ou navigation privée : on prévient plutôt que de perdre la saisie en silence
      toast("⚠️ Enregistrement impossible sur cet appareil. Pense à Sauvegarder (fichier).");
    }
    markDirty();
  }

  // ---------- Sauvegarde sur le compte (site en ligne avec connexion) ----------
  // Le téléphone garde une copie (l'app marche hors ligne) ; chaque modification part sur le serveur.
  // rev = version du serveur sur laquelle la copie locale est basée ; dirty = modifications pas encore envoyées.
  const SYNC_KEY = "mybudget.sync";
  const sync = (() => {
    let m = {};
    try { m = JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch { /* rien */ }
    return { on: false, user: m.user || null, rev: Number(m.rev) || 0, dirty: !!m.dirty, seq: 0, busy: false, again: false, timer: null, status: "" };
  })();
  const writeSyncMeta = () => {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify({ user: sync.user, rev: sync.rev, dirty: sync.dirty })); } catch { /* rien */ }
  };
  const hasLocalData = () => { try { return localStorage.getItem(STORAGE_KEY) != null; } catch { return false; } };

  const SYNC_TEXT = {
    saved: "☁️ Sauvegardé sur ton compte",
    saving: "⏳ Sauvegarde…",
    offline: "📴 Hors ligne : sauvegarde au retour du réseau",
    error: "⚠️ Sauvegarde en attente",
    expired: "🔐 Reconnecte-toi pour sauvegarder",
  };
  function setSyncStatus(s) {
    sync.status = s;
    const el = document.getElementById("sync-status");
    if (!el) return;
    if (s === "expired") {
      el.innerHTML = `<a class="link-btn" href="login?next=/">${SYNC_TEXT.expired}</a>`;
    } else el.textContent = SYNC_TEXT[s] || "Tes données restent sur cet appareil";
  }

  function markDirty() {
    sync.seq++;
    sync.dirty = true;
    writeSyncMeta();
    if (!sync.on) return; // envoyé dès que le serveur répond (ouverture, retour du réseau)
    clearTimeout(sync.timer);
    sync.timer = setTimeout(pushData, 600); // plusieurs saisies rapides = un seul envoi
  }

  const api = (method, body) => {
    const json = body ? JSON.stringify(body) : undefined;
    return fetch("api/data", {
      method, cache: "no-store", credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: json,
      // L'envoi continue même si l'app est fermée juste après une saisie (limite des navigateurs : 64 Ko)
      keepalive: !!json && json.length < 60000,
    });
  };
  const sameData = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };

  /** Remplace la copie du téléphone par celle du serveur. */
  function adoptServer(srv) {
    state = srv.data && isValidState(srv.data) ? migrate(srv.data) : defaultState();
    try {
      if (srv.data) localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* rien */ }
    sync.user = srv.user; sync.rev = srv.rev; sync.dirty = false; sync.seq++;
    writeSyncMeta();
    dataRev++;
    if (ui.filterCat && !catById(ui.filterCat)) ui.filterCat = null;
    if (!document.querySelector("dialog[open]")) render(); // ne pas fermer une saisie en cours
    else pendingRender = true;
  }
  let pendingRender = false;

  /** Les deux côtés ont changé : on demande lequel garder (rien n'est perdu sans accord). */
  function resolveConflict(srv, firstTime) {
    // Le serveur a déjà exactement ces données (ex. réponse d'un envoi perdue en route) : rien à demander
    if (sameData(srv.data, state)) {
      sync.user = srv.user; sync.rev = srv.rev;
      if (!sync.busy) sync.dirty = false;
      writeSyncMeta(); setSyncStatus("saved");
      return;
    }
    const when = srv.updatedAt ? new Date(srv.updatedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "";
    const keepServer = confirm(
      (firstTime ? "Ton compte contient déjà des données, et ce téléphone aussi." : `Tes données ont été modifiées sur un autre appareil${when ? ` (${when})` : ""} et sur ce téléphone.`) +
      "\n\nOK : garder celles du compte (celles du téléphone sont remplacées)\nAnnuler : garder celles de ce téléphone (elles remplacent celles du compte)"
    );
    if (keepServer) { adoptServer(srv); setSyncStatus("saved"); toast("Données du compte chargées ✓"); }
    else { sync.user = srv.user; sync.rev = srv.rev; sync.dirty = true; writeSyncMeta(); pushData(); }
  }

  async function pushData() {
    clearTimeout(sync.timer);
    if (!sync.on || !sync.dirty) return;
    if (sync.busy) { sync.again = true; return; }
    if (pulling) { sync.timer = setTimeout(pushData, 300); return; } // une lecture est en cours : on attend sa fin
    sync.busy = true;
    const seq = sync.seq;
    setSyncStatus("saving");
    try {
      const r = await api("PUT", { baseRev: sync.rev, data: state });
      if (r.ok) {
        sync.rev = (await r.json()).rev;
        if (seq === sync.seq) sync.dirty = false; // sinon : une saisie est arrivée pendant l'envoi
        writeSyncMeta();
        setSyncStatus(sync.dirty ? "saving" : "saved");
      } else if (r.status === 409) resolveConflict(await r.json(), false);
      else if (r.status === 401) sessionExpired();
      else setSyncStatus("error");
    } catch { setSyncStatus("offline"); }
    sync.busy = false;
    if (sync.again || (sync.dirty && sync.status === "saving")) { sync.again = false; if (sync.dirty) sync.timer = setTimeout(pushData, 300); }
  }

  let expiredShown = false;
  function sessionExpired() {
    setSyncStatus("expired");
    if (!expiredShown) { expiredShown = true; toast("Session terminée : reconnecte-toi pour sauvegarder", "Se connecter", () => location.assign("login?next=/")); }
  }

  /** À l'ouverture, au retour sur l'app et au retour du réseau : récupère / envoie ce qui a changé. */
  let pulling = false;
  async function syncNow() {
    if (!/^https?:$/.test(location.protocol) || pulling || sync.busy) return;
    pulling = true;
    const seqAtStart = sync.seq, revAtStart = sync.rev;
    try {
      const r = await api("GET");
      if (r.status === 404) { sync.on = false; return; } // site sans connexion : données sur l'appareil seulement
      if (r.status === 401) { sync.on = true; sessionExpired(); return; }
      if (!r.ok) { setSyncStatus("error"); return; }
      const srv = await r.json();
      sync.on = true; expiredShown = false;
      if (sync.seq !== seqAtStart || sync.rev !== revAtStart) { setTimeout(syncNow, 300); return; } // saisie ou envoi pendant la lecture
      const local = hasLocalData();
      if (sync.user && sync.user !== srv.user) { adoptServer(srv); setSyncStatus("saved"); return; } // autre compte sur ce téléphone
      if (srv.data == null) {
        // Compte encore vide : on y envoie ce que le téléphone contient déjà
        sync.user = srv.user; sync.rev = srv.rev;
        if (local) { sync.dirty = true; writeSyncMeta(); pulling = false; await pushData(); } else { writeSyncMeta(); setSyncStatus("saved"); }
        return;
      }
      if (!sync.user && local) {
        // Premier lien entre ce téléphone et le compte, et des deux côtés des données
        if (JSON.stringify(migrate(JSON.parse(JSON.stringify(srv.data)))) === JSON.stringify(state)) adoptServer(srv);
        else resolveConflict(srv, true);
        setSyncStatus(sync.dirty ? "saving" : "saved");
        return;
      }
      if (!sync.dirty) { if (srv.rev !== sync.rev || !local) adoptServer(srv); setSyncStatus("saved"); return; }
      if (srv.rev === sync.rev) { sync.user = srv.user; pulling = false; await pushData(); return; }
      resolveConflict(srv, false);
    } catch { if (sync.user || sync.dirty) setSyncStatus("offline"); }
    finally { pulling = false; }
  }
  window.addEventListener("online", syncNow);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncNow(); else if (sync.dirty) pushData(); });

  const TABS = ["budget", "abonnements", "retraits"];
  const ui = {
    month: currentMonthKey(),
    filterCat: null,
    txType: "all", // filtre de « Mes opérations » : all | expense | income
    tab: TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "budget",
  };

  const catById = (id) => state.categories.find((c) => c.id === id);
  const colorOf = (cat) => (cat && cat.color != null && cat.color < PALETTE.length ? PALETTE[cat.color] : FALLBACK_COLOR);

  // ---------- Abonnements ----------
  /** Coût mensuel d'un abonnement (un abonnement annuel est réparti sur 12 mois). */
  // Arrondi au centime : le détail du calcul affiché s'additionne exactement
  const subMonthly = (sub) => round2((Number(sub.amount) || 0) / (sub.freq === "year" ? 12 : 1));
  const subStartKey = (sub) => sub.start.slice(0, 7);
  /** Mois (AAAA-MM) qui suit le dernier mois payé, ou null si sans limite. */
  const subEndKey = (sub) => (sub.months ? addMonths(subStartKey(sub), sub.months) : null);
  const subActiveIn = (sub, key) => subStartKey(sub) <= key && (!sub.months || key < subEndKey(sub));
  const subsCostIn = (key) => state.subscriptions.filter((x) => subActiveIn(x, key)).reduce((s, x) => s + subMonthly(x), 0);
  /**
   * Jour de prélèvement dans un mois : le jour anniversaire de la date de début
   * (commencé le 31 → le 30 en avril, le 28 ou 29 en février).
   */
  const subDayIn = (sub, key) => Math.min(Number(sub.start.slice(8, 10)) || 1, daysInMonth(key));
  const subDateIn = (sub, key) => `${key}-${String(subDayIn(sub, key)).padStart(2, "0")}`;
  /**
   * Prélevé ce mois-là ? Mois passé : oui. Mois à venir : non. Mois en cours : oui dès que le jour
   * anniversaire est atteint (le jour même compris) ; sinon il est encore « programmé ».
   * Une fois prélevé, le prélèvement suivant tombe le mois d'après, au même jour.
   */
  function subChargedIn(sub, key) {
    const now = currentMonthKey();
    if (key !== now) return key < now;
    return subDayIn(sub, key) <= new Date().getDate();
  }
  function subPhase(sub) {
    const now = currentMonthKey();
    if (subStartKey(sub) > now) return "upcoming";
    if (sub.months && now >= subEndKey(sub)) return "ended";
    return "active";
  }

  // ---------- Revenus (saisie libre) ----------
  const incomeIn = (key) => state.transactions.filter((t) => t.type === "income" && t.date.startsWith(key)).reduce((s, t) => s + t.amount, 0);
  /**
   * Revenu estimé pour un mois pas encore terminé : moyenne des 3 derniers mois
   * (avant le mois en cours) où un revenu a été saisi. 0 tant qu'il n'y a pas d'historique.
   */
  let estCache = null;
  function incomeEstimate() {
    const now = currentMonthKey();
    // Appelée pour chaque mois du graphique : calculée une fois par version des données
    if (estCache && estCache.rev === dataRev && estCache.now === now) return estCache.value;
    const found = [];
    for (let i = 1; i <= 12 && found.length < 3; i++) {
      const v = incomeIn(addMonths(now, -i));
      if (v > 0) found.push(v);
    }
    const value = found.length ? round2(found.reduce((a, b) => a + b, 0) / found.length) : 0;
    estCache = { rev: dataRev, now, value };
    return value;
  }
  /** Sources de revenus déjà saisies (la plus récente d'abord), avec leur dernier montant. */
  function incomeSources() {
    const seen = new Map();
    const list = state.transactions.filter((t) => t.type === "income" && t.note)
      .sort((a, b) => (b.date + (b.created || "")).localeCompare(a.date + (a.created || "")));
    for (const t of list) {
      const k = t.note.trim().toLowerCase();
      if (!seen.has(k)) seen.set(k, { note: t.note.trim(), amount: t.amount });
    }
    return [...seen.values()].slice(0, 6);
  }

  // ---------- Enveloppes : budget prévisionnel, confirmé mois par mois ----------
  // Une enveloppe vaut pour le mois en cours jusqu'à sa fin. Chaque nouveau mois, elle est reprise
  // (montants du mois précédent) et reste « à confirmer » tant qu'on n'a pas touché « Confirmer ».
  // Une fois confirmés, les montants du mois sont figés : changer un budget plus tard ne réécrit pas le passé.
  const monthConfirmed = (key) => !!state.monthBudgets[key];
  function budgetIn(cat, key) {
    const m = state.monthBudgets[key];
    return m && Object.prototype.hasOwnProperty.call(m, cat.id) ? m[cat.id] : Number(cat.budget) || 0;
  }
  function confirmEnvelopes(key) {
    state.monthBudgets[key] = Object.fromEntries(state.categories.map((c) => [c.id, round2(Number(c.budget) || 0)]));
    // On ne garde que 2 ans d'historique de confirmations
    const oldest = addMonths(currentMonthKey(), -24);
    for (const k of Object.keys(state.monthBudgets)) if (k < oldest) delete state.monthBudgets[k];
  }
  /** Nouveau budget d'une enveloppe : devient la valeur reprise les mois suivants, et celle du mois affiché s'il est confirmé. */
  function setCatBudget(cat, v, key) {
    cat.budget = v;
    if (state.monthBudgets[key]) state.monthBudgets[key][cat.id] = v;
  }

  // ---------- Calculs ----------
  /** Situation d'un mois : revenus, dépenses, projection de fin de mois. */
  function monthStats(key) {
    const nowKey = currentMonthKey();
    const phase = key < nowKey ? "past" : key > nowKey ? "future" : "current";
    const txs = state.transactions.filter((t) => t.date.startsWith(key));

    // Revenus réellement saisis ; pour un mois en cours ou à venir, on prévoit au moins le revenu habituel
    const income = txs.filter((t) => t.type === "income").reduce((s, t) => s + t.amount, 0);
    const estimate = phase === "past" ? 0 : incomeEstimate();
    const projectedIncome = Math.max(income, estimate);
    const incomeEstimated = projectedIncome > income;

    const spentByCat = new Map();
    let spent = 0;
    for (const t of txs) {
      if (t.type !== "expense") continue;
      spent += t.amount;
      spentByCat.set(t.catId, (spentByCat.get(t.catId) || 0) + t.amount);
    }

    // Projection : un mois passé est figé ; sinon chaque enveloppe sera au moins consommée entièrement.
    const perCat = state.categories.map((c) => {
      const s = spentByCat.get(c.id) || 0;
      const budget = budgetIn(c, key);
      return { cat: c, spent: s, budget, projected: phase === "past" ? s : Math.max(s, budget) };
    });
    const orphanSpent = [...spentByCat.entries()].filter(([id]) => !catById(id)).reduce((s, [, v]) => s + v, 0);

    // Postes fixes : abonnements actifs ce mois-ci (prélevés ou encore à venir) et retraits d'espèces
    const subs = state.subscriptions.filter((x) => subActiveIn(x, key));
    const subsCost = round2(subs.reduce((s, x) => s + subMonthly(x), 0));
    const subsDone = round2(subs.filter((x) => subChargedIn(x, key)).reduce((s, x) => s + subMonthly(x), 0));
    const subsUpcoming = round2(subsCost - subsDone);
    const withdrawals = state.withdrawals.filter((w) => w.date.startsWith(key));
    const cash = withdrawals.reduce((s, w) => s + w.amount, 0);
    spent += subsDone + cash; // réellement sorti : un abonnement pas encore prélevé n'est pas une dépense

    const projectedSpend = perCat.reduce((s, c) => s + c.projected, 0) + orphanSpent + subsCost + cash;
    // Encore programmé ce mois-ci : ce qui reste dans chaque enveloppe (une enveloppe dépassée compte 0 :
    // son dépassement est déjà dans les dépenses, donc déjà déduit de « Il te reste »)
    const envelopesLeft = round2(perCat.reduce((s, c) => s + Math.max(0, c.budget - c.spent), 0));
    const remaining = round2(income - spent);
    // Budget dispo = reste libre, non programmé : ce qui te reste moins ce qui est encore prévu ce mois-ci
    const freeLeft = round2(remaining - subsUpcoming - envelopesLeft);
    // Mois à venir : prévision SANS les enveloppes (elles seront confirmées au début du mois) :
    // revenus prévus − dépenses déjà saisies − abonnements prévus − retraits
    const expensesEntered = round2(perCat.reduce((s, c) => s + c.spent, 0) + orphanSpent);
    const forecastEnd = round2(projectedIncome - expensesEntered - subsCost - cash);
    const envelopesPlanned = round2(perCat.reduce((s, c) => s + c.budget, 0));

    return {
      key, phase, txs, income, estimate, projectedIncome, incomeEstimated, spent, perCat, orphanSpent,
      subs, subsCost, subsDone, subsUpcoming, withdrawals, cash,
      remaining,
      projectedSpend,
      projectedEnd: projectedIncome - projectedSpend,
      envelopesLeft, freeLeft, expensesEntered, forecastEnd, envelopesPlanned,
      confirmed: monthConfirmed(key),
    };
  }

  // ---------- Rendu ----------
  function render() {
    const st = monthStats(ui.month);
    renderToday();
    renderTabs();
    renderHero(st);
    renderQuick();
    renderAlloc(st);
    renderCats(st);
    renderProjection();
    renderTx(st);
    renderSubs();
    renderCash(st);
    fitAmounts();
  }

  // ---------- Montants toujours écrits en entier ----------
  // Un montant trop long pour sa case (ex. « −1 234 567,89 € » sur un petit écran) n'est jamais rogné :
  // sa police diminue juste assez pour qu'il tienne (jusqu'à un minimum lisible).
  const FIT = [["#hero-amount", 24], [".kpi-value", 11], [".summary-amount", 20]];
  function fitText(el, min) {
    el.style.fontSize = "";
    if (!el.clientWidth) return; // caché (autre onglet) : mesuré quand il s'affiche
    let size = parseFloat(getComputedStyle(el).fontSize);
    for (let i = 0; i < 6 && el.scrollWidth > el.clientWidth + 0.5 && size > min; i++) {
      size = Math.max(min, Math.floor(size * (el.clientWidth / el.scrollWidth) * 10) / 10 - 0.3);
      el.style.fontSize = size + "px";
    }
  }
  function fitAmounts() {
    for (const [sel, min] of FIT) document.querySelectorAll(sel).forEach((el) => fitText(el, min));
  }
  // Rotation de l'écran, changement d'onglet, police chargée : on remesure
  new ResizeObserver(() => fitAmounts()).observe(document.body);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAmounts);

  // ---------- Date du jour ----------
  let renderedDay = todayISO();
  function renderToday() {
    const now = new Date();
    const label = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const el = $("#today-label");
    el.textContent = label.charAt(0).toUpperCase() + label.slice(1);
    el.dateTime = todayISO();
  }
  // Passé minuit (app laissée ouverte), on met tout à jour : date, mois en cours, budget par jour
  function checkDayChange() {
    if (todayISO() === renderedDay) return;
    const wasCurrent = ui.month === renderedDay.slice(0, 7);
    renderedDay = todayISO();
    if (wasCurrent) ui.month = currentMonthKey();
    render();
  }
  setInterval(checkDayChange, 60 * 1000);
  // Les minuteries sont suspendues en arrière-plan sur mobile : on vérifie au retour sur l'app
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkDayChange(); });

  // ---------- Onglets ----------
  function renderTabs() {
    for (const t of TABS) {
      const on = ui.tab === t;
      const btn = $(`#tab-${t}`);
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
      $(`#view-${t}`).hidden = !on;
    }
    const active = state.subscriptions.filter((x) => subPhase(x) === "active").length;
    $("#count-subs").textContent = active || "";
    const cashCount = state.withdrawals.filter((w) => w.date.startsWith(ui.month)).length;
    $("#count-cash").textContent = cashCount || "";
    $("#fab").setAttribute("aria-label", { budget: "Ajouter une opération", abonnements: "Ajouter un abonnement", retraits: "Ajouter un retrait" }[ui.tab]);
  }

  function setTab(tab, focus = false) {
    if (!TABS.includes(tab)) tab = "budget";
    ui.tab = tab;
    const hash = tab === "budget" ? location.pathname + location.search : "#" + tab;
    history.replaceState(null, "", hash);
    renderTabs();
    if (tab === "budget") renderProjection(); // le graphique a besoin d'une largeur visible
    fitAmounts(); // les montants de l'onglet qui apparaît peuvent enfin être mesurés
    if (focus) $(`#tab-${tab}`).focus();
    const tabs = $(".tabs");
    if (tabs.getBoundingClientRect().top < 0) tabs.scrollIntoView({ block: "start" });
  }

  function renderHero(st) {
    $("#month-label").textContent = monthName(st.key);
    $("#btn-today").hidden = st.phase === "current";
    // Mois en cours : le GROS chiffre est le budget dispo (reste libre, non programmé) ;
    // « Il te reste » passe en petit dessous. Mois passés et à venir : un seul chiffre, comme avant.
    const current = st.phase === "current";
    const kicker = { past: "Il t'est resté", current: "Budget dispo ce mois-ci", future: "Prévu pour ce mois" }[st.phase];
    $("#hero-kicker").textContent = kicker;

    const heroValue = st.phase === "future" ? st.forecastEnd : current ? st.freeLeft : st.remaining;
    $("#hero-amount").textContent = money(heroValue);
    $("#hero-amount").setAttribute("aria-label", `${kicker} : ${money(heroValue)}. Voir le détail du calcul`);
    if (heroValue < 0) $("#hero-kicker").textContent = st.phase === "past" ? "Ce mois-là, tu as dépassé de" : current ? "Budget dispo : déjà tout prévu, et plus" : "Prévu pour ce mois : dans le rouge";
    const rest = $("#hero-rest");
    rest.hidden = !current;
    if (current) rest.innerHTML = `Il te reste ce mois-ci <b>${money(st.remaining)}</b>`;
    const noIncome = st.phase !== "future" && st.income === 0;
    if (noIncome) $("#hero-kicker").textContent = st.phase === "current" ? "Aucun revenu saisi ce mois-ci" : "Aucun revenu saisi ce mois-là";
    $("#hero-add-income").hidden = !noIncome;

    let sub;
    if (st.phase === "current") {
      const today = new Date().getDate();
      const daysLeft = daysInMonth(st.key) - today + 1;
      const perDay = st.freeLeft / daysLeft;
      if (st.freeLeft < 0) sub = `🚨 Tu as prévu ${money(-st.freeLeft)} de plus que ce qu'il te reste`;
      else if (st.freeLeft === 0) sub = "🚨 Plus rien de libre ce mois-ci";
      else sub = `🎯 ${money(perDay)}/jour · libre, non programmé`;
    } else if (st.phase === "past") {
      sub = st.remaining >= 0 ? `🐷 ${money(st.remaining)} mis de côté` : `😬 ${money(-st.remaining)} de trop`;
    } else {
      sub = st.forecastEnd >= 0 ? `🗂️ Avant enveloppes, à confirmer en ${monthName(st.key).split(" ")[0].toLowerCase()}` : `⚠️ Abonnements et dépenses prévus supérieurs aux revenus`;
    }
    $("#hero-sub").textContent = sub;

    // Revenus : le saisi ; « ≈ » quand c'est une estimation (mois à venir)
    $("#kpi-income").textContent = st.phase === "future" ? (st.projectedIncome > 0 ? "≈ " + money(st.projectedIncome) : money(0)) : money(st.income);
    $("#kpi-spent").textContent = money(st.spent);
    // Sans aucun revenu connu, on ne peut rien prévoir : affichage neutre plutôt qu'un faux dépassement
    const unknown = st.phase !== "past" && st.projectedIncome === 0;
    const proj = st.phase === "future" ? st.forecastEnd : st.projectedEnd;
    $("#kpi-projection").textContent = unknown ? "—" : money(proj);
    $("#kpi-proj-box").classList.toggle("neg", !unknown && proj < 0);
  }

  function renderQuick() {
    $("#quick-chips").innerHTML = `
      <button class="qchip" style="--c:${SAVINGS_COLOR}" data-quick-income title="Saisir un revenu">
        <span class="em">💶</span><span class="lb">Revenu</span>
      </button>` + state.categories.map((c) => `
      <button class="qchip" style="--c:${colorOf(c)}" data-quick="${c.id}" title="Ajouter une dépense ${esc(c.name)}">
        <span class="em">${esc(c.emoji)}</span><span class="lb">${esc(c.name)}</span>
      </button>`).join("");
  }

  function renderAlloc(st) {
    const segs = st.perCat.filter((c) => c.projected > 0).map((c) => ({
      label: c.cat.name, emoji: c.cat.emoji, value: c.projected, color: colorOf(c.cat),
      detail: c.spent > c.budget ? `${money(c.spent)} dépensés (budget ${money(c.budget)})` : `budget ${money(c.budget)} · ${money(c.spent)} dépensés`,
    }));
    if (st.orphanSpent > 0) segs.push({ label: "Autres", emoji: "❔", value: st.orphanSpent, color: FALLBACK_COLOR, detail: "catégories supprimées" });
    if (st.subsCost > 0) segs.push({ label: "Abonnements", emoji: "🔁", value: st.subsCost, color: SUBS_COLOR, detail: "abonnements actifs ce mois-ci" });
    if (st.cash > 0) segs.push({ label: "Retraits", emoji: "🏧", value: st.cash, color: CASH_COLOR, detail: `${st.withdrawals.length} retrait(s) d'espèces` });

    // Sans revenu connu, on montre seulement où partent les dépenses (pas d'épargne ni de dépassement)
    const leftover = st.projectedIncome === 0 && st.phase !== "past" ? 0 : st.projectedEnd;
    if (leftover > 0) segs.push({ label: "Épargne", emoji: "🐷", value: leftover, cls: "savings", color: SAVINGS_COLOR, detail: "ce qui devrait rester" });

    const base = Math.max(st.projectedIncome, st.projectedSpend) || 1;
    const bar = $("#alloc-bar");
    bar.setAttribute("aria-label", "Répartition des revenus : " + segs.map((s) => `${s.label} ${money(s.value)}`).join(", "));

    let html = segs.map((s) => {
      const pct = (s.value / base) * 100;
      const tip = `${esc(s.emoji)} <b>${esc(s.label)}</b> · ${money(s.value)}<br>${Math.round(pct)} % · ${esc(s.detail)}`;
      return `<div class="alloc-seg ${s.cls || ""}" style="--c:${s.color};flex:${s.value}" data-tip="${esc(tip)}"></div>`;
    }).join("");
    if (leftover < 0) {
      const tip = `🚨 <b>Dépassement</b> · ${money(-leftover)}<br>Tes dépenses prévues dépassent tes revenus`;
      html += `<div class="alloc-seg over" style="flex:${-leftover}" data-tip="${esc(tip)}"></div>`;
    }
    bar.innerHTML = html || `<div class="alloc-seg" style="--c:#eee;flex:1"></div>`;

    $("#alloc-legend").innerHTML = segs.map((s) =>
      `<li><i class="${s.cls || ""}" style="--c:${s.color}"></i>${esc(s.label)} <b>${money(s.value)}</b></li>`).join("") +
      (leftover < 0 ? `<li><i style="--c:${CRITICAL}"></i>🚨 Dépassement <b>${money(-leftover)}</b></li>` : "");

    const inc = st.projectedIncome;
    const pctSaved = inc > 0 ? Math.round((Math.max(0, leftover) / inc) * 100) : 0;
    $("#alloc-hint").textContent = inc > 0
      ? `Sur ${money(inc)}${st.incomeEstimated ? " (estimé)" : ""} · ${pctSaved} % épargné`
      : "Saisis un revenu pour voir la répartition";
  }

  function catStatus(spent, budget) {
    if (spent > budget) return { cls: "over", text: `✕ ${money(spent - budget)} de trop` };
    const left = budget - spent;
    if (budget > 0 && spent / budget >= 0.8) return { cls: "warn", text: `⚠ plus que ${money(left)}` };
    return { cls: "ok", text: `✓ reste ${money(left)}` };
  }

  /** Cartes des postes fixes, qui renvoient vers leur onglet. */
  function fixedCards(st) {
    const subsN = state.subscriptions.filter((x) => subActiveIn(x, st.key)).length;
    const cards = [
      { tab: "abonnements", emoji: "🔁", name: "Abonnements", color: SUBS_COLOR, value: st.subsCost,
        text: subsN ? `${subsN} actif${subsN > 1 ? "s" : ""}` : "aucun ce mois-ci" },
      { tab: "retraits", emoji: "🏧", name: "Retraits", color: CASH_COLOR, value: st.cash,
        text: st.withdrawals.length ? `${st.withdrawals.length} retrait${st.withdrawals.length > 1 ? "s" : ""}` : "aucun ce mois-ci" },
    ];
    return cards.map((c) => `
      <button class="cat fixed" style="--c:${c.color}" data-goto="${c.tab}" aria-label="${c.name} : ${money(c.value)}, voir l'onglet">
        <div class="cat-top"><span class="cat-em">${c.emoji}</span><span class="cat-name">${c.name.replace("Abonnements", "Abonne&shy;ments")}</span><span class="go" aria-hidden="true">›</span></div>
        <div class="cat-foot"><span class="cat-amounts"><b>${money(c.value)}</b></span><span class="status muted">${c.text}</span></div>
      </button>`).join("");
  }

  function renderCats(st) {
    const box = $("#env-confirm");
    const ask = st.phase === "current" && !st.confirmed && state.categories.length > 0;
    box.hidden = !ask;
    if (ask) {
      const m = monthName(st.key).split(" ")[0].toLowerCase();
      box.innerHTML = `<p><b>📋 Enveloppes de ${esc(m)} à confirmer</b><span>Ce sont tes budgets prévus pour piloter le mois : reprends-les tels quels, ou ajuste un montant (✎) puis confirme.</span></p>
        <button type="button" class="btn primary" id="env-confirm-btn">✓ Confirmer mes ${countOf(state.categories.length, "enveloppe")} (${money(st.envelopesPlanned)})</button>`;
    }
    // Sur téléphone, la consigne est masquée (.tip) ; l'état « confirmées / à confirmer » reste visible
    $("#env-state").classList.toggle("tip", st.phase === "past" || (st.phase === "current" && !st.confirmed));
    $("#env-state").textContent = st.phase === "future" ? "à confirmer au début du mois" : st.confirmed ? `✓ confirmées pour ${monthName(st.key).split(" ")[0].toLowerCase()}` : "Touche un budget pour le modifier";
    if (!state.categories.length) {
      $("#cats").innerHTML = `<p class="empty"><span class="big">🗂️</span>Aucune catégorie. Ajoute-en dans les réglages ⚙️</p>` + fixedCards(st);
      return;
    }
    $("#cats").innerHTML = st.perCat.map(({ cat, spent, budget }) => {
      const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent > 0 ? 100 : 0;
      const s = catStatus(spent, budget);
      return `
        <div class="cat ${ui.filterCat === cat.id ? "active" : ""}" style="--c:${colorOf(cat)}" data-cat="${cat.id}" role="button" tabindex="0"
             aria-label="${esc(cat.name)} : ${money(spent)} sur ${money(budget)}">
          <div class="cat-top">
            <span class="cat-em">${esc(cat.emoji)}</span>
            <span class="cat-name">${esc(cat.name)}</span>
          </div>
          <div class="bar ${s.cls === "over" ? "over" : ""}"><span style="width:${pct}%"></span></div>
          <div class="cat-foot">
            <span class="cat-amounts"><b>${money(spent)}</b><span class="sep">/</span>
              <button class="cat-budget" data-budget="${cat.id}" title="Modifier le budget" aria-label="Modifier le budget ${esc(cat.name)}">${money(budget)} ✎</button></span>
            <span class="status ${s.cls}">${s.text}</span>
          </div>
        </div>`;
    }).join("") + fixedCards(st);
  }

  /** Barres : épargne cumulée prévue à la fin de chaque mois, à partir du mois en cours. */
  const hasIncomeData = () => state.transactions.some((t) => t.type === "income");

  function renderProjection() {
    const box = $("#proj-chart");
    if (!hasIncomeData()) {
      box.innerHTML = `<p class="empty"><span class="big">📈</span>Ta projection apparaîtra dès ton premier revenu saisi.</p>`;
      $("#proj-note").innerHTML = "";
      $("#proj-hint").textContent = "";
      chartWidth = box.clientWidth;
      return;
    }
    const start = currentMonthKey();
    let total = Number(state.savings) || 0;
    const points = [];
    for (let i = 0; i < PROJECTION_MONTHS; i++) {
      const key = addMonths(start, i);
      const st = monthStats(key);
      total += st.projectedEnd;
      points.push({ key, delta: st.projectedEnd, total });
    }

    // Dessiné à la taille réelle du conteneur : le texte garde 11 px sur tous les écrans
    const W = Math.max(260, box.clientWidth || 640), H = Math.max(160, box.clientHeight || 220);
    const compact = W < 520;
    const padR = 6, padT = 22, padB = 26;
    const vals = points.map((p) => p.total).concat(0);
    let max = Math.max(...vals), min = Math.min(...vals);
    if (max === min) max = min + 100;
    const step = niceStep((max - min) / 4);
    max = Math.ceil(max / step) * step;
    min = Math.floor(min / step) * step;
    // Marge gauche à la mesure de la plus longue graduation (montants écrits en entier, texte de 11 px)
    const ticks = [];
    for (let v = min; v <= max + 1e-9; v += step) ticks.push(v);
    const longest = Math.max(...ticks.map((v) => moneyWhole(v).length));
    const padL = Math.max(compact ? 46 : 54, Math.ceil(longest * 6.4) + 12);
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const y = (v) => padT + ((max - v) / (max - min)) * plotH;
    const slot = plotW / points.length;
    const bw = Math.min(30, slot * 0.62);

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Épargne prévue sur ${PROJECTION_MONTHS} mois">`;
    for (const v of ticks) {
      svg += `<line class="${v === 0 ? "zero" : "gridline"}" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
      svg += `<text class="tick" x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${moneyWhole(v)}</text>`;
    }
    points.forEach((p, i) => {
      const cx = padL + slot * i + slot / 2;
      const y0 = y(0), y1 = y(p.total);
      const top = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
      const neg = p.total < 0;
      const color = neg ? CRITICAL : PALETTE[6];
      const r = Math.min(4, bw / 2, h);
      // Barre arrondie côté donnée, ancrée sur la ligne zéro
      const path = neg
        ? `M${cx - bw / 2},${top} h${bw} v${h - r} q0,${r} -${r},${r} h-${bw - 2 * r} q-${r},0 -${r},-${r} Z`
        : `M${cx - bw / 2},${top + h} v-${h - r} q0,-${r} ${r},-${r} h${bw - 2 * r} q${r},0 ${r},${r} v${h - r} Z`;
      const tip = `<b>Fin ${esc(monthName(p.key))}</b><br>Ce mois : ${signed(p.delta)}<br>Épargne : <b>${money(p.total)}</b>`;
      svg += `<g class="col" data-tip="${esc(tip)}">
        <rect class="hit" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${plotH + padB}"/>
        <path class="bar-mark" d="${path}" fill="${color}"/>
      </g>`;
      if (!compact || i % 2 === 0) svg += `<text class="tick" x="${cx}" y="${H - 8}" text-anchor="middle">${esc(monthShort(p.key))}</text>`;
      // Valeur écrite sur la dernière barre ; aussi sur la première quand la place le permet
      if (i === points.length - 1 || (i === 0 && !compact)) {
        const ly = neg ? top + h + 14 : top - 7;
        svg += `<text class="vlabel" x="${cx}" y="${ly}" text-anchor="${i === 0 ? "start" : "end"}" dx="${i === 0 ? -bw / 2 : bw / 2}">${money(p.total)}</text>`;
      }
    });
    svg += `</svg>`;
    box.innerHTML = svg;
    chartWidth = W;

    const last = points[points.length - 1];
    const typical = monthStats(addMonths(start, 1)).projectedEnd;
    $("#proj-hint").textContent = `Sur ${PROJECTION_MONTHS} mois`;
    const est = incomeEstimate();
    const basis = est > 0
      ? `<br><small>Revenus des mois à venir estimés à <b>${money(est)}</b>/mois (moyenne de tes derniers mois).</small>`
      : "";
    if (est === 0 && incomeIn(start) === 0) {
      $("#proj-note").innerHTML = "💶 Saisis tes revenus quand tu les reçois : la projection se calcule à partir de tes derniers mois.";
    } else {
      $("#proj-note").innerHTML = (typical >= 0
        ? `En gardant tes budgets, tu mets <b>${money(typical)}</b> de côté par mois → <b>${money(last.total)}</b> fin ${esc(monthName(last.key))} 🎉`
        : `⚠️ Tes dépenses prévues dépassent tes revenus de <b>${money(-typical)}</b> par mois. Baisse une enveloppe pour repasser au vert.`) + basis;
    }
  }

  // Redessine le graphique quand sa largeur change (rotation, fenêtre redimensionnée)
  let chartWidth = 0;
  const chartObserver = new ResizeObserver(() => {
    const w = $("#proj-chart").clientWidth;
    if (w && Math.abs(w - chartWidth) > 1) renderProjection();
  });
  chartObserver.observe($("#proj-chart"));

  function niceStep(raw) {
    if (raw <= 0) return 100;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / pow;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
  }

  /** Boutons visibles « Modifier » et « Supprimer » d'une ligne. */
  // Icônes dessinées (les emojis ✎ 🗑 sont trop pâles sur certains systèmes)
  const ICON_EDIT = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>`;
  const ICON_DELETE = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>`;
  const rowActions = (label) => `
    <span class="item-actions">
      <button type="button" class="act" data-act="edit" title="Modifier" aria-label="Modifier ${esc(label)}">${ICON_EDIT}</button>
      <button type="button" class="act del" data-act="delete" title="Supprimer" aria-label="Supprimer ${esc(label)}">${ICON_DELETE}</button>
    </span>`;

  function renderTx(st) {
    const type = ui.filterCat ? "expense" : ui.txType;
    let txs = st.txs.slice();
    if (type !== "all") txs = txs.filter((t) => t.type === type);
    if (ui.filterCat) txs = txs.filter((t) => t.catId === ui.filterCat);
    txs.sort((a, b) => (b.date + (b.created || "")).localeCompare(a.date + (a.created || "")));

    $("#tx-filter").querySelectorAll("[data-filter]").forEach((b) => {
      const on = b.dataset.filter === type;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    $("#clear-filter").hidden = !ui.filterCat;
    if (ui.filterCat) {
      const c = catById(ui.filterCat);
      $("#clear-filter").textContent = `${c ? c.emoji + " " + c.name : ""} ✕`;
    }

    // Total de ce qui est affiché
    const inc = txs.filter((t) => t.type === "income").reduce((a, t) => a + t.amount, 0);
    const exp = txs.filter((t) => t.type === "expense").reduce((a, t) => a + t.amount, 0);
    const n = txs.length;
    const plural = (w) => w + (n > 1 ? "s" : "");
    $("#tx-total").innerHTML = !n ? "" : type === "income"
      ? `${n} ${plural("revenu")} · <b class="plus">+${money(inc)}</b>`
      : type === "expense"
        ? `${n} ${plural("dépense")} · <b>${MINUS}${money(exp)}</b>`
        : `${n} ${plural("opération")} · <b class="plus">+${money(inc)}</b> · <b>${MINUS}${money(exp)}</b>`;

    if (!txs.length) {
      const msg = ui.filterCat ? "Rien dans cette catégorie ce mois-ci."
        : type === "income" ? "Aucun revenu saisi ce mois-ci.<br>Touche <b>💶 Revenu</b> dans l'ajout express."
        : type === "expense" ? "Aucune dépense ce mois-ci."
        : "Aucune opération ce mois-ci.<br>Touche <b>＋</b> pour ajouter ta première dépense.";
      $("#tx-list").innerHTML = `<p class="empty"><span class="big">${type === "income" ? "💶" : "🧾"}</span>${msg}</p>`;
      return;
    }

    let html = "", lastDay = "";
    for (const t of txs) {
      if (t.date !== lastDay) {
        lastDay = t.date;
        const d = new Date(t.date + "T12:00:00");
        const label = t.date === todayISO() ? "Aujourd'hui" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
        html += `<p class="day">${esc(label)}</p>`;
      }
      const isIncome = t.type === "income";
      const cat = isIncome ? null : catById(t.catId);
      const color = isIncome ? SAVINGS_COLOR : colorOf(cat);
      const emoji = isIncome ? "💶" : cat ? cat.emoji : "❔";
      const name = isIncome ? "Revenu" : cat ? cat.name : "Autre";
      html += `
        <div class="item" data-tx="${t.id}" style="--c:${color}">
          <span class="tx-em">${esc(emoji)}</span>
          <span class="item-main"><span class="item-title">${esc(t.note || name)}</span>${t.note ? `<span class="item-sub">${esc(name)}</span>` : ""}</span>
          <span class="item-side"><span class="amt ${isIncome ? "plus" : ""}">${isIncome ? "+" : MINUS}${money(t.amount)}</span></span>
          ${rowActions(`${isIncome ? "le revenu" : "la dépense"} ${t.note || name} de ${money(t.amount)}`)}
        </div>`;
    }
    $("#tx-list").innerHTML = html;
  }

  // =========================================================
  // Onglet Abonnements
  // =========================================================
  const SUB_PRESETS = [
    ["🏋️", "Salle de sport"], ["🎵", "Musique"], ["🎬", "Streaming vidéo"], ["📱", "Forfait mobile"],
    ["🚗", "Assurance auto"], ["🚌", "Transport"], ["🎮", "Jeux en ligne"], ["☁️", "Stockage en ligne"],
  ];

  function durationText(sub) {
    const start = monthName(subStartKey(sub), { month: "short", year: "numeric" }).replace(".", "");
    if (!sub.months) return `Depuis ${start} · sans limite`;
    const last = monthName(addMonths(subStartKey(sub), sub.months - 1), { month: "short", year: "numeric" }).replace(".", "");
    return `${sub.months} mois · ${start} → ${last}`;
  }

  function renderSubs() {
    const now = currentMonthKey();
    const monthly = subsCostIn(now);
    $("#subs-month").textContent = money(monthly);
    const income = Math.max(incomeIn(now), incomeEstimate());
    const share = income > 0 ? ` · ${Math.round((monthly / income) * 100)} % de tes revenus` : "";
    const cur = monthStats(now);
    $("#subs-sub").textContent = state.subscriptions.length
      ? `soit ${money(monthly * 12)} par an${share}${cur.subs.length ? ` · ce mois-ci : ${money(cur.subsDone)} prélevés, ${money(cur.subsUpcoming)} à venir` : ""}`
      : "Ajoute ta salle de sport, ta musique, ton forfait…";

    $("#sub-presets").innerHTML = SUB_PRESETS.map(([em, name]) => `
      <button class="qchip" style="--c:${SUBS_COLOR}" data-preset="${esc(name)}" data-emoji="${em}">
        <span class="em">${em}</span><span class="lb">${esc(name)}</span>
      </button>`).join("");

    const groups = { active: [], upcoming: [], ended: [] };
    for (const x of state.subscriptions) groups[subPhase(x)].push(x);
    groups.active.sort((a, b) => subMonthly(b) - subMonthly(a));
    groups.upcoming.sort((a, b) => a.start.localeCompare(b.start));
    groups.ended.sort((a, b) => b.start.localeCompare(a.start));

    if (!state.subscriptions.length) {
      $("#subs-list").innerHTML = `<p class="empty"><span class="big">🔁</span>Aucun abonnement pour l'instant.<br>Touche <b>＋ Ajouter un abonnement</b> ou une idée ci-dessus.</p>`;
      return;
    }

    const titles = { active: "En cours", upcoming: "À venir", ended: "Terminés" };
    let html = "";
    for (const g of ["active", "upcoming", "ended"]) {
      if (!groups[g].length) continue;
      html += `<p class="day">${titles[g]}</p>`;
      html += groups[g].map((x) => {
        let progress = "", badge = "";
        if (x.months && g === "active") {
          const elapsed = monthsBetween(subStartKey(x), now) + 1;
          const left = x.months - elapsed;
          progress = `<div class="bar thin"><span style="width:${Math.min(100, (elapsed / x.months) * 100)}%"></span></div>`;
          badge = left <= 0 ? `<span class="badge warn">⚠ dernier mois</span>` : left === 1 ? `<span class="badge warn">⚠ plus qu'1 mois</span>` : `<span class="badge">encore ${left} mois</span>`;
        } else if (g === "upcoming") {
          badge = `<span class="badge">commence en ${esc(monthName(subStartKey(x), { month: "long" }))}</span>`;
        } else if (g === "ended") {
          badge = `<span class="badge">terminé</span>`;
        }
        const price = x.freq === "year"
          ? `${money(x.amount)}<small>/an</small></span><span class="amt-eq">≈ ${money(subMonthly(x))}/mois`
          : `${money(x.amount)}<small>/mois</small>`;
        return `
          <div class="item ${g}" data-sub="${x.id}" style="--c:${SUBS_COLOR}">
            <span class="tx-em">${esc(x.emoji || "🔁")}</span>
            <span class="item-main">
              <span class="item-title">${esc(x.name)}</span>
              ${x.place ? `<span class="item-sub">📍 ${esc(x.place)}</span>` : ""}
              <span class="item-sub">📅 ${esc(durationText(x))}</span>
              ${g === "active" ? (subChargedIn(x, now)
                ? `<span class="item-sub sub-done">✓ Prélevé le ${esc(dayShort(subDateIn(x, now)))}${subActiveIn(x, addMonths(now, 1)) ? ` · prochain le ${esc(dayShort(subDateIn(x, addMonths(now, 1))))}` : " · dernier prélèvement"}</span>`
                : `<span class="item-sub sub-next">⏳ Prélèvement le ${esc(dayShort(subDateIn(x, now)))}</span>`) : ""}
              ${progress}
            </span>
            <span class="item-side"><span class="amt">${price}</span>${badge}</span>
            ${rowActions(`l'abonnement ${x.name}`)}
          </div>`;
      }).join("");
    }
    $("#subs-list").innerHTML = html;
  }

  const monthsBetween = (a, b) => {
    const [ya, ma] = a.split("-").map(Number), [yb, mb] = b.split("-").map(Number);
    return (yb - ya) * 12 + (mb - ma);
  };

  // ---------- Feuilles : ouverture commune ----------
  // Sur écran tactile, ouvrir une ligne existante ne fait pas surgir le clavier (il cacherait « Supprimer »)
  const coarsePointer = window.matchMedia("(pointer: coarse)");
  function openSheet(d, focusEl, editing = false) {
    d.showModal();
    d.focus(); // sinon le navigateur place le curseur dans le 1er champ et ouvre le clavier
    // Une entrée d'historique par feuille : le bouton Retour du téléphone la ferme au lieu de quitter l'app
    history.pushState({ mbSheet: true }, "");
    if (focusEl && !(editing && coarsePointer.matches)) {
      setTimeout(() => { focusEl.focus(); if (focusEl.dataset.select != null) focusEl.select(); }, 50);
    }
  }

  // ----- Feuille abonnement -----
  const subSheet = $("#sub-sheet");
  const subForm = { editingId: null, freq: "month" };

  function openSubSheet({ sub = null, preset = null } = {}) {
    subForm.editingId = sub ? sub.id : null;
    subForm.freq = sub ? sub.freq || "month" : "month";
    $("#sub-title").textContent = sub ? "Modifier l'abonnement" : "Nouvel abonnement";
    $("#sub-emoji").value = sub ? sub.emoji || "🔁" : preset ? preset.emoji : "🔁";
    $("#sub-name").value = sub ? sub.name : preset ? preset.name : "";
    $("#sub-amount").value = sub ? String(sub.amount).replace(".", ",") : "";
    $("#sub-place").value = sub ? sub.place || "" : "";
    $("#sub-start").value = sub ? sub.start : todayISO();
    $("#sub-months").value = sub && sub.months ? sub.months : "";
    $("#sub-nolimit").checked = sub ? !sub.months : false;
    $("#sub-delete").hidden = !sub;
    $("#sub-submit").textContent = sub ? "Enregistrer" : "Ajouter";
    syncSubSheet();
    openSheet(subSheet, preset || sub ? $("#sub-amount") : $("#sub-name"), !!sub);
  }

  function syncSubSheet() {
    subSheet.querySelectorAll("[data-freq]").forEach((b) => b.classList.toggle("active", b.dataset.freq === subForm.freq));
    const noLimit = $("#sub-nolimit").checked;
    $("#sub-months").disabled = noLimit;
    const amount = parseAmount($("#sub-amount").value);
    const months = parseInt($("#sub-months").value, 10);
    const start = $("#sub-start").value;
    let txt = "";
    if (amount > 0) {
      const perMonth = subForm.freq === "year" ? amount / 12 : amount;
      txt = `💸 ${money(perMonth)}/mois`;
      if (!noLimit && months > 0) {
        const total = perMonth * months;
        txt += ` · ${money(total)} au total`;
        if (start) txt += ` · dernier mois : ${monthName(addMonths(start.slice(0, 7), months - 1))}`;
      } else if (noLimit) {
        txt += ` · ${money(perMonth * 12)} par an`;
      }
    }
    $("#sub-preview").textContent = txt;
  }

  function submitSub() {
    const name = $("#sub-name").value.trim();
    if (!name) { shake($("#sub-name")); $("#sub-name").focus(); return; }
    const amount = parseAmount($("#sub-amount").value);
    if (!(amount > 0)) { shake($("#sub-amount")); $("#sub-amount").focus(); return; }
    const start = $("#sub-start").value;
    if (!start) { shake($("#sub-start")); return; }
    const noLimit = $("#sub-nolimit").checked;
    const months = parseInt($("#sub-months").value, 10);
    if (!noLimit && !(months >= 1 && months <= 120)) {
      shake($("#sub-months")); $("#sub-months").focus();
      toast("Indique une durée en mois, ou coche « sans limite »");
      return;
    }
    const data = {
      emoji: $("#sub-emoji").value.trim() || "🔁",
      name, amount, freq: subForm.freq,
      place: $("#sub-place").value.trim(),
      start, months: noLimit ? null : months,
    };
    if (subForm.editingId) Object.assign(state.subscriptions.find((x) => x.id === subForm.editingId), data);
    else state.subscriptions.push({ id: uid(), ...data });
    save();
    subSheet.close();
    render();
    toast(subForm.editingId ? "Abonnement modifié ✓" : `${name} ajouté ✓`);
  }

  function deleteSub(id) {
    const idx = state.subscriptions.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const [removed] = state.subscriptions.splice(idx, 1);
    save();
    render();
    toast("Abonnement supprimé", "Annuler", () => { state.subscriptions.splice(idx, 0, removed); save(); render(); });
  }

  // =========================================================
  // Onglet Retraits
  // =========================================================
  function renderCash(st) {
    $("#cash-kicker").textContent = st.phase === "current" ? "Retiré ce mois-ci" : `Retiré en ${monthName(st.key)}`;
    $("#cash-month").textContent = money(st.cash);
    const n = st.withdrawals.length;
    const prevKey = addMonths(st.key, -1);
    const prev = state.withdrawals.filter((w) => w.date.startsWith(prevKey)).reduce((s, w) => s + w.amount, 0);
    let sub = n ? `${n} retrait${n > 1 ? "s" : ""} · ${st.income > 0 ? Math.round((st.cash / st.income) * 100) : 0} % de tes revenus` : "Aucun retrait ce mois-ci";
    if (prev > 0 || st.cash > 0) {
      const diff = st.cash - prev;
      sub += diff === 0 ? " · comme le mois dernier" : ` · ${diff > 0 ? "▲" : "▼"} ${money(Math.abs(diff))} vs mois dernier`;
    }
    $("#cash-sub").textContent = sub;
    $("#cash-hint").textContent = monthName(st.key);

    const list = st.withdrawals.slice().sort((a, b) => (b.date + (b.created || "")).localeCompare(a.date + (a.created || "")));
    if (!list.length) {
      $("#cash-list").innerHTML = `<p class="empty"><span class="big">🏧</span>Aucun retrait en ${esc(monthName(st.key))}.<br>Touche <b>＋ Ajouter un retrait</b> quand tu passes au distributeur.</p>`;
      return;
    }
    let html = "", lastDay = "";
    for (const w of list) {
      if (w.date !== lastDay) {
        lastDay = w.date;
        html += `<p class="day">${esc(dayLabel(w.date))}</p>`;
      }
      html += `
        <div class="item" data-cash="${w.id}" style="--c:${CASH_COLOR}">
          <span class="tx-em">🏧</span>
          <span class="item-main">
            <span class="item-title">${esc(w.place || "Retrait")}</span>
            ${w.note ? `<span class="item-sub">${esc(w.note)}</span>` : ""}
          </span>
          <span class="item-side"><span class="amt">${MINUS}${money(w.amount)}</span></span>
          ${rowActions(`le retrait ${w.place || ""} de ${money(w.amount)}`)}
        </div>`;
    }
    $("#cash-list").innerHTML = html;
  }

  function dayLabel(iso) {
    if (iso === todayISO()) return "Aujourd'hui";
    return new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  }

  // ----- Feuille retrait -----
  const cashSheet = $("#cash-sheet");
  let cashEditingId = null;
  const CASH_PRESETS = [10, 20, 40, 50, 100];

  function openCashSheet(w = null) {
    cashEditingId = w ? w.id : null;
    $("#cash-title").textContent = w ? "🏧 Modifier le retrait" : "🏧 Nouveau retrait";
    $("#cash-amount").value = w ? String(w.amount).replace(".", ",") : "";
    $("#cash-place").value = w ? w.place || "" : lastCashPlace();
    $("#cash-note").value = w ? w.note || "" : "";
    $("#cash-date").value = w ? w.date : defaultDateForMonth();
    $("#cash-delete").hidden = !w;
    $("#cash-submit").textContent = w ? "Enregistrer" : "Ajouter";
    $("#cash-presets").innerHTML = CASH_PRESETS.map((v) => `<button type="button" class="chip" data-cash-preset="${v}">${v} €</button>`).join("");
    sizeAmountInput($("#cash-amount"));
    openSheet(cashSheet, $("#cash-amount"), !!w);
  }

  /** Le dernier lieu utilisé est proposé par défaut : on retire souvent au même endroit. */
  function lastCashPlace() {
    const last = state.withdrawals.slice().sort((a, b) => (b.created || b.date).localeCompare(a.created || a.date))[0];
    return last ? last.place || "" : "";
  }

  function submitCash() {
    const amount = parseAmount($("#cash-amount").value);
    if (!(amount > 0)) { shake($("#cash-amount")); $("#cash-amount").focus(); return; }
    const date = $("#cash-date").value;
    if (!date) { shake($("#cash-date")); return; }
    const data = { amount, date, place: $("#cash-place").value.trim(), note: $("#cash-note").value.trim() };
    if (cashEditingId) Object.assign(state.withdrawals.find((w) => w.id === cashEditingId), data);
    else state.withdrawals.push({ id: uid(), created: new Date().toISOString(), ...data });
    save();
    cashSheet.close();
    const m = date.slice(0, 7);
    const moved = m !== ui.month;
    if (moved) ui.month = m;
    render();
    if (cashEditingId) toast("Retrait modifié ✓" + (moved ? ` · ${monthName(m)}` : ""));
    else if (moved) toast(`Retrait ajouté en ${monthName(m)}`);
    else toast(`Retrait de ${money(amount)} ajouté ✓`);
  }

  function deleteCash(id) {
    const idx = state.withdrawals.findIndex((w) => w.id === id);
    if (idx < 0) return;
    const [removed] = state.withdrawals.splice(idx, 1);
    save();
    render();
    toast("Retrait supprimé", "Annuler", () => { state.withdrawals.splice(idx, 0, removed); save(); render(); });
  }

  /** Date proposée : aujourd'hui si on regarde le mois en cours, sinon le 1er du mois affiché. */
  const defaultDateForMonth = () => (ui.month === currentMonthKey() ? todayISO() : `${ui.month}-01`);

  // ---------- Feuille opération ----------
  const txSheet = $("#tx-sheet");
  const txForm = { type: "expense", catId: null, editingId: null };

  function openTxSheet({ catId = null, type = "expense", tx = null } = {}) {
    txForm.editingId = tx ? tx.id : null;
    txForm.type = tx ? tx.type : type;
    txForm.catId = tx ? tx.catId : catId || (state.categories[0] && state.categories[0].id);

    $("#tx-amount").value = tx ? String(tx.amount).replace(".", ",") : "";
    $("#tx-note").value = tx ? tx.note || "" : "";
    $("#tx-date").value = tx ? tx.date : defaultDateForMonth();
    $("#tx-delete").hidden = !tx;
    $("#tx-submit").textContent = tx ? "Enregistrer" : "Ajouter";

    renderTxSheetState();
    sizeAmountInput($("#tx-amount"));
    openSheet(txSheet, $("#tx-amount"), !!tx);
    sizeAmountInput($("#tx-amount"));
  }

  function renderTxSheetState() {
    const isIncome = txForm.type === "income";
    txSheet.querySelectorAll("[data-type]").forEach((b) => {
      const on = b.dataset.type === txForm.type;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    $("#tx-cat-wrap").hidden = isIncome;
    $("#tx-note-label").textContent = isIncome ? "Source" : "Note";
    $("#tx-note").placeholder = isIncome ? "ex. Salaire, baby-sitting, cadeau…" : "ex. Lidl, ciné avec Léa…";
    // Sources déjà utilisées : un geste remplit la source et le montant
    const sources = isIncome && !txForm.editingId ? incomeSources() : [];
    $("#tx-income-wrap").hidden = !sources.length;
    $("#tx-sources").innerHTML = sources.map((x) => `
      <button type="button" class="chip" data-source="${esc(x.note)}" data-amount="${x.amount}">${esc(x.note)} · ${money(x.amount)}</button>`).join("");
    $("#tx-cats").innerHTML = state.categories.map((c) => `
      <button type="button" class="pick ${c.id === txForm.catId ? "active" : ""}" style="--c:${colorOf(c)}" data-pick="${c.id}">
        <span class="em">${esc(c.emoji)}</span><span>${esc(c.name)}</span>
      </button>`).join("");
  }

  // Le champ montant prend exactement la largeur du texte : le trait et le « € » restent collés au chiffre,
  // centrés, quelle que soit la largeur de l'écran (iPhone SE compris)
  const amountMeasure = document.createElement("canvas").getContext("2d");
  function sizeAmountInput(input) {
    const text = input.value || input.placeholder || "0";
    const field = input.parentElement;
    const euro = field && field.querySelector("span");
    const cs = getComputedStyle(input);
    amountMeasure.font = `${cs.fontWeight} 52px ${cs.fontFamily}`;
    // + 0,12 em par caractère : marge pour les chiffres « tabulaires » ; + 0,2 em pour le curseur
    const w52 = amountMeasure.measureText(text).width + text.length * 0.12 * 52 + 0.2 * 52;
    // Place disponible = largeur du champ moins le « € » : au-delà, on réduit la police (52 px → 24 px au plus petit)
    const avail = field ? field.clientWidth - (euro ? euro.offsetWidth + 8 : 0) : 0;
    const size = avail > 0 ? Math.max(24, Math.min(52, (52 * avail) / w52)) : 52;
    input.style.fontSize = size + "px";
    input.style.width = Math.ceil((w52 * size) / 52) + "px";
  }

  function submitTx() {
    const amount = parseAmount($("#tx-amount").value);
    if (!(amount > 0)) { shake($("#tx-amount")); $("#tx-amount").focus(); return; }
    const date = $("#tx-date").value;
    if (!date) { shake($("#tx-date")); return; }
    if (txForm.type === "expense" && !catById(txForm.catId)) { shake($("#tx-cats")); return; }

    const data = {
      type: txForm.type,
      amount,
      date,
      note: $("#tx-note").value.trim(),
      catId: txForm.type === "expense" ? txForm.catId : null,
    };
    if (txForm.editingId) {
      const t = state.transactions.find((x) => x.id === txForm.editingId);
      Object.assign(t, data);
    } else {
      state.transactions.push({ id: uid(), created: new Date().toISOString(), ...data });
    }
    save();
    txSheet.close();

    const editing = !!txForm.editingId;
    const txMonth = date.slice(0, 7);
    const moved = txMonth !== ui.month;
    if (moved) ui.month = txMonth; // on suit l'opération dans son mois
    render();
    const isIncome = data.type === "income";
    if (editing) toast((isIncome ? "Revenu modifié ✓" : "Dépense modifiée ✓") + (moved ? ` · ${monthName(txMonth)}` : ""));
    else if (moved) toast(`Ajouté en ${monthName(txMonth)}`);
    else toast(isIncome ? `Revenu de ${money(amount)} ajouté 💶` : `${money(amount)} ajoutés ✓`);
  }

  function deleteTx(id) {
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [removed] = state.transactions.splice(idx, 1);
    save();
    render();
    toast(removed.type === "income" ? `Revenu de ${money(removed.amount)} supprimé` : `Dépense de ${money(removed.amount)} supprimée`, "Annuler", () => {
      state.transactions.splice(idx, 0, removed);
      save();
      render();
    });
  }

  // ---------- Détail du calcul de l'en-tête ----------
  const calcSheet = $("#calc-sheet");
  function openCalc() {
    renderCalc(monthStats(ui.month));
    openSheet(calcSheet, null);
  }

  const countOf = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
  const dayShort = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" }).replace(".", "");

  /** Les mêmes chiffres que l'en-tête, ligne par ligne : le total est exactement le montant affiché. */
  function renderCalc(st) {
    const future = st.phase === "future";
    const fmt = (v, sign) => (v === 0 ? money(0) : (sign > 0 ? "+" : MINUS) + money(v));
    const current = st.phase === "current";
    const bySubDay = (a, b) => subDayIn(a, st.key) - subDayIn(b, st.key);
    const subLabel = (x) => `${x.emoji || "🔁"} ${x.name}${x.freq === "year" ? ` (${money(x.amount)}/an ÷ 12)` : ""} · ${dayShort(subDateIn(x, st.key))}`;
    const subDetails = (list) => list.slice().sort(bySubDay).map((x) => [subLabel(x), MINUS + money(subMonthly(x))]);
    const done = st.subs.filter((x) => subChargedIn(x, st.key));
    const upcoming = st.subs.filter((x) => !subChargedIn(x, st.key));
    const incomes = st.txs.filter((t) => t.type === "income").sort((a, b) => a.date.localeCompare(b.date));
    const nExp = st.txs.filter((t) => t.type === "expense").length;
    const lines = [];

    if (!future) {
      lines.push({ go: "income", sign: 1, label: "💶 Revenus saisis", sub: incomes.length ? countOf(incomes.length, "revenu") : "aucun revenu saisi", value: st.income,
        details: incomes.map((t) => [`${t.note || "Revenu"} · ${dayShort(t.date)}`, "+" + money(t.amount)]) });
      const exp = st.perCat.reduce((s, c) => s + c.spent, 0) + st.orphanSpent;
      lines.push({ go: "expense", sign: -1, label: "🧾 Dépenses", sub: nExp ? countOf(nExp, "dépense") : "aucune dépense", value: exp,
        details: st.perCat.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent).map((c) => [`${c.cat.emoji} ${c.cat.name}`, MINUS + money(c.spent)])
          .concat(st.orphanSpent > 0 ? [["❔ Autres (catégories supprimées)", MINUS + money(st.orphanSpent)]] : []) });
    } else {
      lines.push({ go: "income", sign: 1, label: "💶 Revenus prévus",
        sub: st.incomeEstimated ? "estimés : moyenne de tes 3 derniers mois de revenus" : "saisis", value: st.projectedIncome,
        details: st.incomeEstimated && st.income > 0 ? [["dont déjà saisi", "+" + money(st.income)]] : [] });
      lines.push({ go: "expense", sign: -1, label: "🧾 Dépenses déjà saisies", sub: nExp ? countOf(nExp, "dépense") : "aucune pour l'instant", value: st.expensesEntered,
        details: st.perCat.filter((c) => c.spent > 0).map((c) => [`${c.cat.emoji} ${c.cat.name}`, MINUS + money(c.spent)])
          .concat(st.orphanSpent > 0 ? [["❔ Autres", MINUS + money(st.orphanSpent)]] : []) });
    }
    if (future) {
      lines.push({ go: "abonnements", sign: -1, label: "🔁 Abonnements prévus", sub: st.subs.length ? `${countOf(st.subs.length, "abonnement")}, à leur jour anniversaire` : "aucun ce mois-ci", value: st.subsCost,
        details: subDetails(st.subs) });
    } else {
      lines.push({ go: "abonnements", sign: -1, label: "🔁 Abonnements prélevés", sub: done.length ? `${countOf(done.length, "prélèvement")}, jour anniversaire passé` : "aucun pour l'instant", value: st.subsDone,
        details: subDetails(done) });
    }
    lines.push({ go: "retraits", sign: -1, label: "🏧 Retraits d'espèces", sub: st.withdrawals.length ? countOf(st.withdrawals.length, "retrait") : "aucun ce mois-ci", value: st.cash,
      details: st.withdrawals.slice().sort((a, b) => a.date.localeCompare(b.date)).map((w) => [`${w.place || "Retrait"} · ${dayShort(w.date)}`, MINUS + money(w.amount)]) });

    // Mois en cours : sous-total « Il te reste », puis ce qui est encore programmé, puis le budget dispo
    if (current) {
      lines.push({ subtotal: true, label: "Il te reste", value: st.remaining });
      lines.push({ go: "abonnements", sign: -1, label: "🔁 Abonnements à venir", sub: upcoming.length ? `${countOf(upcoming.length, "prélèvement")} d'ici la fin du mois` : "tous déjà prélevés", value: st.subsUpcoming,
        details: subDetails(upcoming) });
      const left = st.perCat.filter((c) => c.budget - c.spent > 0);
      lines.push({ go: "budget", sign: -1, label: "🗂️ Reste des enveloppes", sub: left.length ? "budget − déjà dépensé, enveloppe par enveloppe" : "enveloppes toutes consommées", value: st.envelopesLeft,
        details: left.map((c) => [`${c.cat.emoji} ${c.cat.name} (${money(c.budget)} − ${money(c.spent)})`, MINUS + money(round2(c.budget - c.spent))]) });
    }
    const total = future ? st.forecastEnd : current ? st.freeLeft : st.remaining;
    const totalLabel = future ? "Prévu pour ce mois (avant enveloppes)" : st.phase === "past" ? "Il t'est resté" : "Budget dispo (libre, non programmé)";

    $("#calc-period").textContent = `${monthName(st.key)} · ${future ? "prévision" : st.phase === "past" ? "mois terminé" : "mois en cours"}`;
    $("#calc-lines").innerHTML = lines.map((l) => l.subtotal ? `
      <div class="calc-line subtotal ${l.value < 0 ? "neg" : ""}"><span class="calc-label">= ${esc(l.label)}</span><span class="calc-val">${money(l.value)}</span></div>` : `
      <button type="button" class="calc-line ${l.sign > 0 ? "plus" : ""}" data-calc-go="${l.go}">
        <span class="calc-label">${esc(l.label)}<small>${esc(l.sub)}</small></span>
        <span class="calc-val">${fmt(l.value, l.sign)}<span class="calc-go" aria-hidden="true">›</span></span>
      </button>
      ${l.details.length ? `<ul class="calc-detail">${l.details.map(([a, b]) => `<li><span>${esc(a)}</span><span>${b}</span></li>`).join("")}</ul>` : ""}`).join("") + `
      <div class="calc-line total ${total < 0 ? "neg" : ""}"><span class="calc-label">= ${totalLabel}</span><span class="calc-val">${money(total)}</span></div>`;

    $("#calc-note").innerHTML = future
      ? `Mois à venir : c'est une prévision. <b>Les enveloppes n'y sont pas comptées</b> : tu les confirmeras au début du mois (aujourd'hui ${money(st.envelopesPlanned)} au total). La prévision devient un vrai calcul au fil de tes saisies.`
      : current
        ? `Un abonnement est <b>prélevé à son jour anniversaire</b> (celui de sa date de début) : avant ce jour, il est encore « à venir » ; après, il est dépensé et le suivant tombe le mois prochain. Un abonnement annuel compte pour 1/12 chaque mois. Ton <b>épargne de départ</b> n'entre pas dans ce calcul.${st.income === 0 ? "<br>💶 Aucun revenu saisi ce mois-ci : ajoute-le avec <b>💶 Revenu</b>." : ""}`
        : `Seules tes vraies opérations comptent ; chaque abonnement a été prélevé à son jour anniversaire. Ton <b>épargne de départ</b> n'entre pas dans ce calcul.${st.income === 0 ? "<br>💶 Aucun revenu saisi ce mois-là." : ""}`;
  }

  // ---------- Feuille budget ----------
  const budgetSheet = $("#budget-sheet");
  let budgetCatId = null;
  function openBudgetSheet(catId) {
    const c = catById(catId);
    if (!c) return;
    budgetCatId = catId;
    $("#budget-title").textContent = `${c.emoji} Budget ${c.name}`;
    $("#budget-amount").value = String(c.budget).replace(".", ",");
    sizeAmountInput($("#budget-amount"));
    $("#budget-amount").dataset.select = "";
    openSheet(budgetSheet, $("#budget-amount"));
  }

  // ---------- Feuille réglages ----------
  const settingsSheet = $("#settings-sheet");
  let draft = null;

  function openSettings() {
    draft = {
      categories: state.categories.map((c) => ({ ...c })),
    };
    $("#set-savings").value = String(state.savings ?? 0).replace(".", ",");
    renderSettings();
    openSheet(settingsSheet, null);
    refreshAccount();
  }

  // Compte (site en ligne avec connexion) : qui est connecté, et déconnexion
  function refreshAccount() {
    if (!/^https?:$/.test(location.protocol)) return;
    fetch("session", { cache: "no-store", credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        $("#set-account").hidden = !(s && s.user);
        if (s && s.user) $("#set-user").textContent = s.user;
      })
      .catch(() => { $("#set-account").hidden = true; }); // hors ligne : rien à afficher
  }
  $("#set-logout").onclick = async () => {
    if (!confirm("Te déconnecter ? Tes données restent sur ton compte : tu les retrouveras en te reconnectant.")) return;
    // Attend la fin d'un envoi en cours (5 s au plus), puis envoie ce qui reste
    for (let i = 0; i < 50 && (sync.busy || pulling); i++) await new Promise((r) => setTimeout(r, 100));
    if (sync.dirty) await pushData();
    if (sync.dirty && !confirm("Tes dernières modifications n'ont pas pu être envoyées (réseau ?). Elles seront perdues. Te déconnecter quand même ?")) return;
    // Téléphone prêté ou partagé : on n'y laisse pas tes données une fois déconnecté
    try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(SYNC_KEY); } catch { /* rien */ }
    fetch("logout", { method: "POST", credentials: "same-origin" })
      .finally(() => location.replace("login?out=1"));
  };

  function renderSettings() {
    $("#set-cats").innerHTML = draft.categories.map((c) => `
      <div class="edit-row" data-catrow="${c.id}" style="--c:${colorOf(c)}">
        <input type="text" class="emoji" data-f="emoji" value="${esc(c.emoji)}" maxlength="4" aria-label="Emoji">
        <input type="text" data-f="name" value="${esc(c.name)}" maxlength="24" placeholder="Nom" aria-label="Nom de la catégorie">
        <span class="money"><input type="text" inputmode="decimal" data-f="budget" value="${esc(String(c.budget).replace(".", ","))}" aria-label="Budget mensuel"></span>
        <button type="button" class="del" data-del-cat="${c.id}" aria-label="Supprimer cette catégorie">${ICON_DELETE}</button>
      </div>`).join("");
    updateSettingsTotal();
  }

  function updateSettingsTotal() {
    const inc = incomeEstimate() || incomeIn(currentMonthKey());
    const bud = draft.categories.reduce((s, c) => s + (parseAmount(c.budget) || 0), 0);
    let el = $("#set-total");
    if (!el) {
      el = document.createElement("p");
      el.id = "set-total";
      el.className = "edit-total";
      $("#add-cat").after(el);
    }
    const subs = subsCostIn(currentMonthKey());
    const left = inc - bud - subs;
    const out = `Budgets : <b>${money(bud)}</b>${subs > 0 ? ` + abonnements <b>${money(subs)}</b>` : ""}`;
    if (inc === 0) { el.innerHTML = `${out} par mois · saisis tes revenus pour voir ce qu'il te reste`; return; }
    el.innerHTML = `${out} / revenus habituels ${money(inc)} → ${left >= 0 ? `🐷 <b>${money(left)}</b> épargnés par mois` : `⚠️ <b style="color:${CRITICAL}">${money(-left)}</b> de trop`}`;
  }

  function commitSettings() {
    const categories = draft.categories.map((c) => ({
      ...c,
      emoji: String(c.emoji).trim() || "🏷️",
      name: String(c.name).trim() || "Sans nom",
      budget: Math.max(0, parseAmount(c.budget) || 0),
    }));
    const savings = parseAmount($("#set-savings").value);

    // Mois en cours déjà confirmé : un budget changé ici s'applique aussi à ce mois
    const nowKey = currentMonthKey();
    for (const c of categories) {
      const before = state.categories.find((o) => o.id === c.id);
      if (before && Number(before.budget) !== c.budget && state.monthBudgets[nowKey]) state.monthBudgets[nowKey][c.id] = c.budget;
    }
    state.categories = categories;
    state.savings = Number.isFinite(savings) ? savings : 0;
    if (ui.filterCat && !catById(ui.filterCat)) ui.filterCat = null;
    save();
    render();
    toast("Réglages enregistrés ✓");
  }

  // ---------- Import / export ----------
  async function exportData() {
    const name = `mybudget-${todayISO()}.json`;
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    // Sur téléphone (et dans l'app installée sur iPhone, où un téléchargement peut ne rien donner),
    // la feuille de partage permet d'enregistrer dans Fichiers ou de s'envoyer le fichier
    if (coarsePointer.matches && typeof File === "function" && navigator.canShare) {
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "Sauvegarde Mybudget" });
          toast("Sauvegarde prête 💾");
        } catch (e) {
          if (e && e.name !== "AbortError") toast("Partage impossible : réessaie depuis un ordinateur");
        }
        return;
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast("Fichier de sauvegarde téléchargé 💾");
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const s = JSON.parse(reader.result);
        if (!isValidState(s)) throw new Error("format");
        migrate(s);
        if (!confirm("Remplacer toutes tes données actuelles par celles du fichier ?")) return;
        state = s;
        save();
        settingsSheet.close();
        ui.filterCat = null;
        render();
        toast("Données importées ✓");
      } catch {
        toast("Ce fichier n'est pas une sauvegarde Mybudget");
      }
    };
    reader.readAsText(file);
  }

  // ---------- Infobulle, toast, animations ----------
  const tooltip = $("#tooltip");
  function showTip(el, x, y) {
    tooltip.innerHTML = el.dataset.tip;
    tooltip.hidden = false;
    const w = tooltip.offsetWidth;
    const clampedX = Math.min(window.innerWidth - w / 2 - 8, Math.max(w / 2 + 8, x));
    tooltip.style.left = clampedX + "px";
    tooltip.style.top = y + "px";
  }
  const hideTip = () => { tooltip.hidden = true; };

  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (el) showTip(el, e.clientX, e.clientY); else hideTip();
  });
  document.addEventListener("pointerleave", hideTip);
  // Au doigt : un appui affiche l'infobulle quelques secondes
  let tipTimer;
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    const el = e.target.closest && e.target.closest("[data-tip]");
    clearTimeout(tipTimer);
    if (!el) { hideTip(); return; }
    showTip(el, e.clientX, e.clientY - 24);
    tipTimer = setTimeout(hideTip, 2500);
  });
  window.addEventListener("scroll", hideTip, { passive: true });

  // Une feuille ouverte passe au-dessus de toute la page : le toast est donc un « popover »,
  // seul moyen de s'afficher par-dessus (sinon un message d'erreur resterait caché derrière).
  let toastTimer;
  const toastEl = $("#toast");
  const canPopover = typeof toastEl.showPopover === "function";
  if (canPopover) toastEl.popover = "manual";
  function hideToast() {
    toastEl.hidden = true;
    if (canPopover && toastEl.matches(":popover-open")) toastEl.hidePopover();
  }
  function toast(msg, actionLabel, action) {
    toastEl.innerHTML = esc(msg) + (actionLabel ? ` <button class="link-btn" id="toast-action">${esc(actionLabel)}</button>` : "");
    toastEl.hidden = false;
    if (canPopover) {
      if (toastEl.matches(":popover-open")) toastEl.hidePopover();
      toastEl.showPopover(); // remis au sommet de la pile
    }
    if (actionLabel) $("#toast-action").onclick = () => { action(); hideToast(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, actionLabel ? 5000 : 2200);
  }

  function shake(el) {
    el.animate?.([{ transform: "translateX(0)" }, { transform: "translateX(-6px)" }, { transform: "translateX(6px)" }, { transform: "translateX(0)" }], { duration: 260 });
  }

  // ---------- Événements ----------
  const changeMonth = (delta) => { ui.month = addMonths(ui.month, delta); render(); };
  const goToday = () => { ui.month = currentMonthKey(); render(); };
  $("#prev-month").onclick = () => changeMonth(-1);
  $("#next-month").onclick = () => changeMonth(1);
  $("#month-label").ondblclick = goToday;
  $("#btn-today").onclick = goToday;

  // Glisser le doigt sur l'en-tête : mois précédent / suivant
  let swipe = null;
  const hero = $(".hero");
  hero.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    // Les bords de l'écran servent au geste « retour » du téléphone : on les laisse tranquilles
    swipe = e.touches.length === 1 && t.clientX > 24 && t.clientX < window.innerWidth - 24
      ? { x: t.clientX, y: t.clientY, time: Date.now() } : null;
  }, { passive: true });
  hero.addEventListener("touchend", (e) => {
    if (!swipe) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    const quick = Date.now() - swipe.time < 700;
    swipe = null;
    if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) changeMonth(dx < 0 ? 1 : -1);
  }, { passive: true });
  const openAddForTab = () => {
    if (ui.tab === "abonnements") openSubSheet();
    else if (ui.tab === "retraits") openCashSheet();
    else openTxSheet();
  };
  $("#fab").onclick = openAddForTab;
  $("#btn-settings").onclick = openSettings;
  $("#btn-export").onclick = exportData;
  $("#clear-filter").onclick = () => { ui.filterCat = null; render(); };

  $("#quick-chips").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-quick-income")) openTxSheet({ type: "income" });
    else openTxSheet({ catId: b.dataset.quick });
  });

  $("#cats").addEventListener("click", (e) => {
    const budgetBtn = e.target.closest("[data-budget]");
    if (budgetBtn) { openBudgetSheet(budgetBtn.dataset.budget); return; }
    const goto = e.target.closest("[data-goto]");
    if (goto) { setTab(goto.dataset.goto); return; }
    const card = e.target.closest("[data-cat]");
    if (!card) return;
    ui.filterCat = ui.filterCat === card.dataset.cat ? null : card.dataset.cat;
    render();
    $("#tx-list").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  $("#cats").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-cat]")) { e.preventDefault(); e.target.click(); }
  });

  /** Ligne d'une liste : 🗑 supprime (avec annulation), ✎ ou un appui sur la ligne ouvre la modification. */
  function onRow(list, attr, find, edit, remove) {
    $(list).addEventListener("click", (e) => {
      const row = e.target.closest(`[${attr}]`);
      if (!row) return;
      const item = find(row.getAttribute(attr));
      if (!item) return;
      const act = e.target.closest("[data-act]");
      if (act && act.dataset.act === "delete") remove(item.id);
      else edit(item);
    });
  }
  onRow("#tx-list", "data-tx", (id) => state.transactions.find((t) => t.id === id), (tx) => openTxSheet({ tx }), deleteTx);

  // Filtre Tout / Dépenses / Revenus
  $("#tx-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    ui.txType = b.dataset.filter;
    ui.filterCat = null;
    render();
  });
  // Cases « Revenus » et « Dépensé » de l'en-tête : ouvrent la liste filtrée
  function showTxList(type) {
    if (ui.tab !== "budget") setTab("budget");
    ui.txType = type;
    ui.filterCat = null;
    render();
    $(".c-tx").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  document.querySelectorAll("[data-kpi-filter]").forEach((k) => k.addEventListener("click", () => showTxList(k.dataset.kpiFilter)));

  // Détail du calcul : chaque ligne mène à sa liste
  $("#hero-amount").onclick = openCalc;
  $("#btn-calc").onclick = openCalc;
  $("#calc-lines").addEventListener("click", (e) => {
    const b = e.target.closest("[data-calc-go]");
    if (!b) return;
    const go = b.dataset.calcGo;
    // On attend que la feuille soit fermée (et l'historique remis en ordre) avant de changer de vue
    afterClose = () => (go === "income" || go === "expense" ? showTxList(go) : setTab(go));
    calcSheet.close();
  });

  // Onglets : clic, flèches gauche/droite, lien direct (#abonnements, #retraits)
  $(".tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); });
  $(".tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = TABS.indexOf(ui.tab) + (e.key === "ArrowRight" ? 1 : -1);
    setTab(TABS[(i + TABS.length) % TABS.length], true);
  });
  window.addEventListener("hashchange", () => setTab(location.hash.slice(1)));

  // Abonnements
  $("#btn-add-sub").onclick = () => openSubSheet();
  $("#sub-presets").addEventListener("click", (e) => {
    const b = e.target.closest("[data-preset]");
    if (b) openSubSheet({ preset: { name: b.dataset.preset, emoji: b.dataset.emoji } });
  });
  onRow("#subs-list", "data-sub", (id) => state.subscriptions.find((x) => x.id === id), (sub) => openSubSheet({ sub }), deleteSub);
  $("#sub-freq").addEventListener("click", (e) => {
    const b = e.target.closest("[data-freq]");
    if (b) { subForm.freq = b.dataset.freq; syncSubSheet(); }
  });
  $("#sub-form").addEventListener("input", syncSubSheet);
  $("#sub-form").addEventListener("submit", (e) => { e.preventDefault(); submitSub(); });
  $("#sub-delete").onclick = () => { const id = subForm.editingId; subSheet.close(); deleteSub(id); };

  // Retraits
  $("#btn-add-cash").onclick = () => openCashSheet();
  onRow("#cash-list", "data-cash", (id) => state.withdrawals.find((x) => x.id === id), (w) => openCashSheet(w), deleteCash);
  $("#cash-presets").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cash-preset]");
    if (!b) return;
    $("#cash-amount").value = b.dataset.cashPreset;
    sizeAmountInput($("#cash-amount"));
    $("#cash-place").focus();
  });
  $("#cash-amount").addEventListener("input", (e) => sizeAmountInput(e.target));
  $("#cash-form").addEventListener("submit", (e) => { e.preventDefault(); submitCash(); });
  $("#cash-delete").onclick = () => { const id = cashEditingId; cashSheet.close(); deleteCash(id); };

  // Feuille opération
  txSheet.querySelector(".seg").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    if (!b) return;
    txForm.type = b.dataset.type;
    // Un revenu transformé en dépense n'a pas de catégorie : on présélectionne la première
    if (txForm.type === "expense" && !catById(txForm.catId)) txForm.catId = state.categories[0] && state.categories[0].id;
    renderTxSheetState();
  });
  $("#tx-cats").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pick]");
    if (!b) return;
    txForm.catId = b.dataset.pick;
    renderTxSheetState();
  });
  $("#tx-amount").addEventListener("input", (e) => sizeAmountInput(e.target));
  $("#tx-sources").addEventListener("click", (e) => {
    const b = e.target.closest("[data-source]");
    if (!b) return;
    $("#tx-note").value = b.dataset.source;
    $("#tx-amount").value = String(b.dataset.amount).replace(".", ",");
    sizeAmountInput($("#tx-amount"));
    $("#tx-submit").focus();
  });
  $("#hero-add-income").onclick = () => openTxSheet({ type: "income" });
  $("#budget-amount").addEventListener("input", (e) => sizeAmountInput(e.target));
  $("#tx-form").addEventListener("submit", (e) => { e.preventDefault(); submitTx(); });
  $("#tx-delete").onclick = () => { const id = txForm.editingId; txSheet.close(); deleteTx(id); };

  // Enveloppes du mois : confirmation en un geste
  $("#env-confirm").addEventListener("click", (e) => {
    if (!e.target.closest("#env-confirm-btn")) return;
    confirmEnvelopes(ui.month);
    save();
    render();
    toast(`Enveloppes de ${monthName(ui.month).split(" ")[0].toLowerCase()} confirmées ✓`);
  });

  // Feuille budget
  $("#budget-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = parseAmount($("#budget-amount").value);
    if (!(v >= 0)) { shake($("#budget-amount")); return; }
    const c = catById(budgetCatId);
    if (c) setCatBudget(c, v, ui.month);
    save();
    budgetSheet.close();
    render();
    toast(`Budget ${c ? c.name : ""} : ${money(v)}/mois`);
  });

  // Feuille réglages
  $("#settings-form").addEventListener("submit", (e) => { e.preventDefault(); settingsSheet.close(); commitSettings(); });
  $("#settings-form").addEventListener("input", (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    const cat = e.target.closest("[data-catrow]");
    if (cat) draft.categories.find((c) => c.id === cat.dataset.catrow)[f] = e.target.value;
    updateSettingsTotal();
  });
  $("#settings-form").addEventListener("click", (e) => {
    const dc = e.target.closest("[data-del-cat]");
    if (dc) {
      const id = dc.dataset.delCat;
      const used = state.transactions.some((t) => t.catId === id);
      if (used && !confirm("Cette catégorie contient des dépenses. Elles resteront comptées dans « Autres ». Supprimer quand même ?")) return;
      draft.categories = draft.categories.filter((c) => c.id !== id);
      renderSettings();
    }
  });
  $("#add-cat").onclick = () => {
    const used = new Set(draft.categories.map((c) => c.color));
    let slot = null;
    for (let i = 0; i < PALETTE.length; i++) if (!used.has(i)) { slot = i; break; }
    draft.categories.push({ id: uid(), emoji: "🏷️", name: "", budget: 0, color: slot });
    renderSettings();
    $("#set-cats .edit-row:last-child input[data-f=name]").focus();
  };
  $("#set-export").onclick = exportData;
  $("#set-import").onchange = (e) => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ""; };
  $("#set-reset").onclick = () => {
    if (!confirm("Effacer toutes tes opérations et revenir aux réglages de départ ?")) return;
    state = defaultState();
    save();
    settingsSheet.close();
    ui.filterCat = null;
    render();
    toast("Tout est remis à zéro");
  };

  // Boutons « Annuler » + clic sur le fond pour fermer ; bouton Retour du téléphone
  let skipPop = 0;
  let afterClose = null; // action à lancer une fois la feuille fermée et l'historique remis en ordre
  const runAfterClose = () => { const fn = afterClose; afterClose = null; if (fn) fn(); };
  window.addEventListener("popstate", () => {
    if (skipPop) { skipPop--; runAfterClose(); return; } // retour déclenché par nous-mêmes à la fermeture
    const open = document.querySelector("dialog[open]");
    if (open) open.close();
  });
  document.querySelectorAll("dialog").forEach((d) => {
    d.tabIndex = -1;
    d.addEventListener("close", () => {
      if (pendingRender) { pendingRender = false; render(); } // données du compte arrivées pendant la saisie
      // Fermée par Annuler / Échap / validation : on retire l'entrée d'historique ajoutée à l'ouverture
      if (history.state && history.state.mbSheet) { skipPop++; history.back(); } else runAfterClose();
    });
    d.addEventListener("click", (e) => {
      if (e.target.closest("[data-close]")) d.close();
      else if (e.target === d) {
        const r = d.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) d.close();
      }
    });
  });

  // Raccourci clavier : « n » pour nouvelle dépense
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]");
    if (e.key === "n" && !e.ctrlKey && !e.metaKey && !e.altKey && !typing && !document.querySelector("dialog[open]")) {
      e.preventDefault();
      openAddForTab();
    }
  });

  // Synchronise si l'app est ouverte dans un autre onglet
  window.addEventListener("storage", (e) => {
    if (e.key === SYNC_KEY) {
      try { const m = JSON.parse(e.newValue) || {}; sync.user = m.user || null; sync.rev = Number(m.rev) || 0; sync.dirty = !!m.dirty; } catch { /* rien */ }
      return;
    }
    if (e.key !== STORAGE_KEY) return;
    state = load();
    dataRev++;
    if (ui.filterCat && !catById(ui.filterCat)) ui.filterCat = null;
    render();
  });

  // ---------- Application installable (PWA) ----------
  const isServed = location.protocol === "http:" || location.protocol === "https:";
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  syncNow(); // charge les données du compte (site en ligne avec connexion)

  if (isServed && "serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }

  let installPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    if (isStandalone) return;
    $("#install-card").hidden = false;
    $("#btn-install").hidden = false;
  });
  $("#btn-install").onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    $("#install-card").hidden = true;
    if (choice && choice.outcome === "accepted") toast("Mybudget est installé 🎉");
  };
  window.addEventListener("appinstalled", () => { $("#install-card").hidden = true; });

  // iPhone / iPad : pas de bouton d'installation, on explique le geste dès l'arrivée sur le lien
  const ua = navigator.userAgent;
  const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // Navigateurs intégrés aux applis (Instagram, Snapchat, Messenger, TikTok, Gmail…) : pas d'ajout à l'écran d'accueil
  const inAppBrowser = /FBAN|FBAV|FB_IAB|Instagram|Snapchat|musical_ly|TikTok|BytedanceWebview|LinkedInApp|Line\/|GSA\/|Twitter/i.test(ua);
  const HINT_KEY = "mybudget.installHintHidden";
  if (isServed && isIOS && !isStandalone) {
    const how = inAppBrowser
      ? "📲 <b>Pour installer Mybudget</b>, ouvre d'abord ce lien dans <b>Safari</b> : menu <b>⋯</b> (ou 🧭) puis <b>Ouvrir dans Safari</b>."
      : "📲 <b>Installe Mybudget sur ton iPhone</b> : touche <b>Partager</b> <span aria-hidden=\"true\">⬆️</span> (dans Safari, parfois sous <b>⋯</b>), puis <b>Sur l'écran d'accueil</b>.";
    const why = "<small>Fais-le avant de commencer tes saisies : sur iPhone, l'app installée garde ses propres données, séparées de Safari.</small>";
    // La carte a déjà son titre « Installe Mybudget » : texte sans le titre
    $("#install-text").innerHTML = (inAppBrowser
      ? "Ouvre d'abord ce lien dans <b>Safari</b> : menu <b>⋯</b> (ou 🧭) puis <b>Ouvrir dans Safari</b>."
      : "Dans Safari, touche <b>Partager</b> <span aria-hidden=\"true\">⬆️</span> (parfois sous <b>⋯</b>), puis <b>Sur l'écran d'accueil</b>.") + why;
    $("#install-card").hidden = false;
    let hidden = false;
    try { hidden = localStorage.getItem(HINT_KEY) === "1"; } catch { /* stockage indisponible */ }
    if (!hidden) {
      $("#install-banner-text").innerHTML = how + why;
      $("#install-banner").hidden = false;
    }
  }
  $("#install-banner-close").onclick = () => {
    $("#install-banner").hidden = true;
    try { localStorage.setItem(HINT_KEY, "1"); } catch { /* sans importance */ }
  };

  // App installée : on demande que ses données ne soient jamais effacées automatiquement
  if (isStandalone && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  render();
})();
