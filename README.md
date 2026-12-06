# Mybudget

Projet créé par l'assistant de Launch-app (Site web Node.js).

## En local
- Lancer : `node server.js`, puis ouvrir http://127.0.0.1:3005
- Santé : http://127.0.0.1:3005/health
- Dans VS Code : F5 lance le projet en mode débogage.

## En ligne
**demo.crossbar.fr** : `npm run deploy`, ou dans VS Code la tâche « Mybudget : mettre en ligne ». Elle vérifie le code, l'envoie, l'installe et revient à l'ancienne version en cas d'échec. Première fois : suivre `deploy/PAS-A-PAS.md`.

Autre serveur avec Caddy : `DOMAIN=mon-domaine.fr docker compose -f deploy/docker-compose.yml up -d --build`.
Caddy obtient automatiquement le certificat HTTPS pour le domaine.

## Connexion (site en ligne)
Parcours sur iPhone : on reçoit un lien → on installe l'icône → l'icône ouvre la page de connexion → l'iPhone enregistre le mot de passe → ensuite l'app s'ouvre directement.

1. **Créer un compte** (le mot de passe n'est jamais stocké en clair) : `npm run hash-password -- alice --generate --save` l'écrit dans `deploy/mybudget.env` (secret, exclu de Git), que `npm run deploy` installe sur le serveur. Sans `--save`, les lignes à recopier sont affichées :
   ```
   AUTH_USERS=alice:scrypt.16384.…        # plusieurs comptes : alice:…,bob:…
   AUTH_SECRET=…                          # 32 caractères minimum
   ```
   Sans `AUTH_USERS`, la connexion est désactivée (pratique en local).
2. **Session** : cookie signé, `HttpOnly`, `Secure`, valable 180 jours (`AUTH_SESSION_DAYS`) et prolongé à chaque utilisation. Avec un usage régulier, on ne se reconnecte jamais. Si « Rester connecté » est décoché, la session ne dure que jusqu'à la fermeture de l'app.
3. **Mot de passe retenu** : la page de connexion est un vrai formulaire (`autocomplete="username"` / `current-password`). L'iPhone propose donc de l'enregistrer dans le trousseau, puis le remplit avec Face ID.
4. **Sécurité** : 5 essais par identifiant et 8 par adresse IP toutes les 15 minutes. Les formulaires venant d'un autre site sont refusés et les redirections ne sortent pas du site. Changer le mot de passe d'un compte ferme ses sessions ; changer `AUTH_SECRET` ferme toutes les sessions.
5. **Restent accessibles sans connexion** : l'icône, le profil `mybudget.mobileconfig`, le manifeste et le service worker (nécessaires à l'installation). Tout le reste demande une session.
6. **Déconnexion** : ⚙️ Réglages → Mon compte → Se déconnecter. Les données restent sur l'appareil.
7. **Derrière nginx** (au lieu de Caddy) : retirer `auth_basic` (sinon deux identifications à la suite) et transmettre l'origine :
   ```nginx
   location / {
     proxy_pass http://127.0.0.1:3005;
     proxy_set_header Host $host;
     proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
     proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```
   Puis lancer Node avec `TRUST_PROXY=1` (déjà fait dans `deploy/docker-compose.yml`).
8. **Données sur le compte** : à la connexion, l'app charge les données du compte. Chaque saisie est envoyée automatiquement (`GET/PUT /api/data`, un fichier par compte dans `DATA_DIR`, version précédente gardée en `.prev.json`). Le bas de l'écran indique « ☁️ Sauvegardé sur ton compte ».
   - **Hors ligne**, l'app s'ouvre depuis la copie du téléphone ; les saisies partent au retour du réseau.
   - Si les données ont été modifiées sur deux appareils, l'app demande laquelle garder.
   - À la déconnexion, la copie quitte le téléphone.
   - Sans connexion activée (en local), tout reste sur l'appareil, comme avant.

## L'application
Suivi de budget mensuel pour un jeune qui touche un salaire.
- **En-tête, mois en cours** : en gros, le **Budget dispo**, ce qui reste **libre, non programmé** : « Il te reste » − abonnements encore à venir ce mois-ci − ce qui reste dans chaque enveloppe. Une enveloppe dépassée compte 0, car son dépassement est déjà dans les dépenses. Dessous, en petit : **Il te reste ce mois-ci** = revenus saisis − dépenses − abonnements déjà prélevés − retraits. La ligne 🎯 divise le budget dispo par les jours restants, aujourd'hui compris. S'il devient négatif : « 🚨 Tu as prévu … de plus que ce qu'il te reste ».
  **🧮 Voir le calcul** (ou un appui sur le montant) détaille l'addition, avec le sous-total « = Il te reste » puis le total « = Budget dispo ».
- **Abonnements, jour anniversaire** : un abonnement est prélevé chaque mois au jour de sa date de début. Ce jour-là est ramené au dernier jour pour les mois plus courts. Avant ce jour, il est « à venir » ; après, il est dépensé et le suivant tombe le mois prochain. Un abonnement annuel compte pour 1/12 chaque mois, à ce même jour.
- **Enveloppes, confirmées mois par mois** : les enveloppes sont le budget prévisionnel qui pilote le mois en cours, jusqu'à sa fin. À chaque nouveau mois, elles sont reprises du mois précédent et un bandeau « Enveloppes de … à confirmer » propose **✓ Confirmer** en un geste. Une fois confirmés, les montants du mois sont figés : changer un budget plus tard vaut pour le mois affiché et les suivants, sans réécrire les mois passés (`monthBudgets` dans les données).
- **Mois à venir** : prévision **sans les enveloppes**, qui seront confirmées au début du mois : revenus prévus − dépenses déjà saisies − abonnements − retraits. Le graphique « Projection de mon épargne » les compte toujours, pour rester prudent.
- **Ajout express** : on touche une catégorie, on tape le montant, puis Entrée. Le bouton ＋ ou la touche `n` font la même chose.
- **Enveloppes** : un budget par catégorie (loisirs, habits, coiffeur, essence…). On touche le montant pour le modifier, et la carte pour filtrer les opérations.
- **Projection** : l'épargne cumulée prévue sur 12 mois.
- **Onglet Abonnements** : nom, montant (par mois ou par an), durée en mois ou sans limite, date de début et lieu. Les abonnements actifs sont déduits de chaque mois et de la projection.
- **Onglet Retraits** : retraits d'espèces (montant, date, lieu, note). Ils comptent comme des dépenses du mois.
- **Date du jour** affichée dans l'en-tête. Liens directs vers un onglet : `#abonnements`, `#retraits`.
- **Revenus en saisie libre** : aucun revenu automatique. Chaque revenu est saisi quand il arrive (montant, source libre, date) via **💶 Revenu** de l'ajout express ou le bouton de l'en-tête. Les sources déjà utilisées sont proposées (« Salaire · 1 100 € »).
  Pour le mois en cours et les mois à venir, la projection utilise la moyenne des 3 derniers mois de revenus (affichée comme estimation).
- **Modifier / supprimer** : chaque ligne (dépense, revenu, abonnement, retrait) a ses boutons ✎ Modifier et 🗑 Supprimer. Une suppression s'annule pendant 5 s. « Mes opérations » se filtre en Tout / Dépenses / Revenus, avec le total. Les cases Revenus et Dépensé de l'en-tête ouvrent la liste filtrée.
- **Réglages ⚙️** : catégories (emoji, nom, budget), épargne de départ, export/import JSON.

Les données sont enregistrées dans le navigateur (`localStorage`). Sur le site en ligne avec connexion, elles sont aussi sauvegardées sur le compte (voir « Connexion »). Fichiers : `public/index.html`, `public/styles.css`, `public/app.js`.

## Responsive
- **Téléphone** (moins de 600 px) : une seule colonne, enveloppes sur deux colonnes, fenêtres qui montent du bas de l'écran, marges qui tiennent compte de l'encoche.
- **Petit téléphone** (moins de 380 px) et **paysage** : affichage plus compact.
- **Ordinateur** (1024 px et plus) : deux colonnes. À gauche, ajout et enveloppes ; à droite, répartition et projection, qui restent visibles au défilement.

## Sur téléphone
- **Changer de mois** : glisser le doigt sur l'en-tête (ou flèches ‹ ›). Le lien « ↩ Revenir à ce mois-ci » apparaît quand on regarde un autre mois.
- **Bouton Retour** du téléphone : il ferme la fenêtre de saisie ouverte au lieu de quitter l'app.
- Ouvrir une ligne pour la modifier ne fait pas surgir le clavier (les boutons restent visibles) ; le fond ne défile pas sous une fenêtre ouverte.
- Les messages (erreur, « Annuler ») s'affichent par-dessus les fenêtres de saisie.
- **Hors ligne / réseau faible** : si le réseau ne répond pas en 3 s, l'app s'ouvre depuis sa copie locale. Après une mise en ligne, changer `VERSION` dans `public/sw.js`.

## Envoyer l'app à quelqu'un
1. **Lien vers le site (recommandé)** : mettre en ligne en HTTPS (voir « En ligne »), puis envoyer l'adresse. Sur le téléphone, « Installer l'app » (Android) ou Partager → « Sur l'écran d'accueil » (iPhone) l'ajoute comme une vraie app, qui marche hors ligne.
   À chaque mise en ligne, changer `VERSION` dans `public/sw.js` pour que les téléphones récupèrent la nouvelle version.

### Installation sur iPhone par un lien
- **Le lien doit être en HTTPS** sur un vrai nom de domaine : le déploiement `deploy/` (Caddy) s'en charge. Une adresse locale (`127.0.0.1`), une IP ou le fichier unique ne peuvent pas s'installer.
- **Safari obligatoire pour l'ajout** (ou Chrome / Edge iOS 16.4+ via leur menu Partager). Un lien ouvert dans Instagram, Snapchat, Messenger, TikTok ou Gmail s'ouvre dans leur navigateur intégré, sans « Sur l'écran d'accueil » : l'app le détecte et demande d'**ouvrir le lien dans Safari**.
- Dès l'ouverture sur iPhone, un bandeau en haut explique le geste : **Partager ⬆️ → Sur l'écran d'accueil**. On peut le fermer, l'explication reste dans la carte « Installe Mybudget ».
- **Données** : sur iPhone, l'app installée a son propre stockage, séparé de Safari. Il faut donc installer l'app **avant** de commencer les saisies. Pour transférer des données déjà saisies : ⚙️ → Exporter (feuille de partage → Enregistrer dans Fichiers), puis dans l'app installée ⚙️ → Importer.
- Icône d'écran d'accueil dédiée : `public/icons/apple-touch-icon.png` (180 × 180, opaque).
- Message à envoyer, par exemple : « Ouvre ce lien dans Safari, puis Partager ⬆️ → Sur l'écran d'accueil : https://mon-domaine.fr »
- **Raccourci téléchargeable** (profil « Web Clip ») : `npm run webclip -- https://mon-domaine.fr/` crée `public/mybudget.mobileconfig` (lien `https://mon-domaine.fr/mybudget.mobileconfig`) et `dist/mybudget.mobileconfig` (à envoyer par mail ou AirDrop). Sur l'iPhone : ouvrir le lien **dans Safari** → Autoriser → Réglages → « Profil téléchargé » → Installer. L'icône Mybudget apparaît sur l'écran d'accueil et ouvre le site en plein écran. L'icône ouvre la page de connexion si on n'est pas connecté (voir « Connexion »). Le profil n'est pas signé : iOS affiche « Non vérifié », c'est normal. Après un changement d'icône ou d'adresse, relancer la commande.
2. **Fichier unique** : `npm run build` crée `dist/mybudget.html` (environ 150 Ko, tout compris), à envoyer par mail ou messagerie. Il s'ouvre dans n'importe quel navigateur, sans serveur. Les données restent dans le navigateur qui l'a ouvert.
