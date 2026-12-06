# Mybudget sur demo.crossbar.fr : pas à pas

**Le résultat**
- Une modification faite dans VS Code part en ligne avec **une seule commande**.
- Sur l'iPhone, l'icône Mybudget ouvre l'app ; le mot de passe est retenu et la session dure 180 jours.
- Les données sont **chargées depuis le compte** et **sauvegardées automatiquement** à chaque saisie. On les retrouve sur tous ses appareils, et l'app marche aussi hors ligne.

**Comment lire ce guide**
- 🖥️ : sur **ton PC**, dans le terminal de VS Code (menu Terminal → Nouveau terminal).
- 🌐 : **sur le serveur**, après `ssh ubuntu@200.234.75.5`.
- ⛔ : **STOP**. Ne continue pas, envoie-moi ce que tu vois.

Remplace `alice` par l'identifiant voulu.

---

# A. Une seule fois (environ 30 minutes)

## A1. Créer le compte (2 min)

🖥️ Dans VS Code : **Terminal → Exécuter la tâche… → « Mybudget : ajouter / changer un compte »**, puis tape l'identifiant.
Ou dans le terminal :
```powershell
npm run hash-password -- alice --generate --save
```
- **Le mot de passe s'affiche une seule fois** : enregistre-le tout de suite dans ton gestionnaire de mots de passe.
- Le compte est écrit dans `deploy/mybudget.env`. Ce fichier est secret :
  - il est exclu de Git ;
  - la mise en ligne l'envoie au serveur ;
  - ne le partage pas.

## A2. Vérifier l'accès au serveur (2 min)

Ouvre `deploy/deploy.config.json` et vérifie `"user"`. C'est le compte du serveur, en général `ubuntu`.

🖥️ Test de connexion. Ta phrase secrète de la clé est demandée :
```powershell
ssh -i $HOME\.ssh\infomaniak-vps ubuntu@200.234.75.5 "echo connexion-ok; sudo -n true && echo sudo-ok"
```
- ✅ `connexion-ok` et `sudo-ok`.
- `Permission denied (publickey)` : ce n'est pas le bon compte. Essaie `root`, puis corrige `deploy.config.json`.
- Pas de `sudo-ok` : la mise en ligne demandera aussi le mot de passe du compte du serveur. Ça marche quand même.
- ⛔ `REMOTE HOST IDENTIFICATION HAS CHANGED` : ne force rien, ça peut être une attaque.

## A3. Première mise en ligne (5 min)

🖥️ **Terminal → Exécuter la tâche… → « Mybudget : mettre en ligne (demo.crossbar.fr) »**, ou :
```powershell
npm run deploy
```
La phrase secrète est demandée **2 fois** : une pour l'envoi, une pour l'installation.

> **Ni Docker ni Node sur le serveur ?** (message « Ni Docker ni Node 18+ »). Utilise une fois la tâche **« Mybudget : installer / mettre à jour Node sur le serveur, puis mettre en ligne »** (ou `npm run deploy -- --install-node`).
> - Elle installe Node 22 LTS depuis nodejs.org, en vérifiant son empreinte, puis met en ligne.
> - Relance-la de temps en temps (tous les 2 à 3 mois) : c'est ce qui installe les mises à jour de sécurité de Node.

La commande :
1. vérifie le code ;
2. envoie l'app et le compte ;
3. installe l'app sur le serveur (Docker s'il est présent, sinon Node) ;
4. vérifie qu'elle démarre avec la connexion active. **Sinon, elle remet automatiquement l'ancienne version.**

✅ À la fin : `Nouvelle version en marche`, puis :

> ⚠️ nginx ne pointe pas encore vers le port 3105 : fais une fois l'étape 5…

C'est normal : l'app tourne, mais le site public n'a pas encore changé. C'est l'étape A4.

- ⛔ Si tu vois `❌` ou `⛔`.

## A4. Brancher le site sur la nouvelle version (10 min, une seule fois), dans CloudPanel

Le serveur est géré par **CloudPanel** : la configuration du site se modifie **dans son interface**. Un fichier modifié à la main serait écrasé par CloudPanel plus tard. CloudPanel vérifie la configuration avant de l'appliquer.

- Configuration cible : `deploy/nginx/cloudpanel-vhost-MYBUDGET.txt`.
- Configuration d'origine, pour revenir en arrière : `deploy/nginx/cloudpanel-vhost-ORIGINAL.txt`.

1. Ouvre CloudPanel → **Sites** → **demo.crossbar.fr** → onglet **Vhost**.
2. Sélectionne tout le texte (`Ctrl+A`), puis remplace-le par **tout** le contenu de `deploy/nginx/cloudpanel-vhost-MYBUDGET.txt`. Clique sur **Save**.
   - Si CloudPanel affiche une erreur, rien n'a été appliqué : le site reste comme avant. ⛔
3. Si l'onglet **Security** du site a une **Basic Auth** activée, désactive-la. Retourne ensuite dans **Vhost** et vérifie qu'aucune ligne `auth_basic` n'est revenue.
4. Vérifie depuis le PC :
   ```powershell
   "/ -> " + (curl.exe -s -o NUL -w "%{http_code}" -H "Accept: text/html" https://demo.crossbar.fr/); foreach ($u in "/health","/app.js","/mybudget.mobileconfig") { "$u -> " + (curl.exe -s -o NUL -w "%{http_code}" "https://demo.crossbar.fr$u") }
   ```
   ✅ Attendu : `/health -> 200`, `/ -> 303`, `/app.js -> 401`, `/mybudget.mobileconfig -> 200`.

**Retour en arrière**, à tout moment : dans **Vhost**, remets le contenu de `deploy/nginx/cloudpanel-vhost-ORIGINAL.txt`, puis clique sur **Save**.

## A5. Ancienne version

L'ancienne version était de simples fichiers dans `/home/crossbar-demo/htdocs/demo.crossbar.fr/mybudget/mybudget/public` : **il n'y a rien à arrêter**. Le dossier peut rester en place ; il sert encore au renouvellement du certificat HTTPS (`.well-known`).

## A6. Sur l'iPhone (5 min)

1. Dans **Safari**, ouvre `https://demo.crossbar.fr/mybudget.mobileconfig` → **Autoriser**.
2. **Réglages → Profil téléchargé → Installer**. « Non vérifié » est normal.
3. Touche l'icône **Mybudget** → identifiant + mot de passe → **Se connecter** → **Enregistrer le mot de passe**.
4. Ferme l'app et rouvre-la : tu arrives directement dans ton budget. En bas de l'écran : **☁️ Sauvegardé sur ton compte**.

**Données**
- Si l'app installée contenait déjà des données et que le compte est vide, elles sont envoyées sur le compte à la première connexion.
- Si le compte contient déjà des données et le téléphone aussi, l'app demande lesquelles garder.
- Sur un 2ᵉ appareil, la même connexion charge les mêmes données.

**Pour un autre iPhone** : envoie le lien `https://demo.crossbar.fr/mybudget.mobileconfig` (« à ouvrir dans Safari »), avec son propre compte, créé à l'étape A1.

## A7. Sauvegardes des données (5 min, recommandé)

Les données de chaque compte sont maintenant **sur le serveur** :
- avec Docker : dans le volume `mybudget-data` ;
- avec Node : dans `/var/lib/mybudget`.

Pour chaque compte, la version précédente est gardée à côté (`.prev.json`).

1. **Active les sauvegardes du VPS** dans le Manager Infomaniak. C'est le plus simple et le plus sûr.
2. Ou une copie quotidienne sur le serveur :
   🌐
   ```bash
   sudo mkdir -p /root/mybudget-sauvegardes
   echo '30 3 * * * root d=$( [ -d /var/lib/docker/volumes/mybudget-data/_data ] && echo /var/lib/docker/volumes/mybudget-data/_data || echo /var/lib/private/mybudget ); tar -czf /root/mybudget-sauvegardes/$(date +\%F).tgz -C "$d" . && find /root/mybudget-sauvegardes -mtime +30 -delete' | sudo tee /etc/cron.d/mybudget-sauvegarde
   ```
   Une archive par nuit, gardée 30 jours. Elle est sur le **même** serveur : ça protège d'une erreur, pas d'une panne du serveur.

## A8. Facultatif : bloquer les attaques sur la connexion (5 min)

🌐
```bash
sudo apt-get install -y fail2ban
sudo tee /etc/fail2ban/filter.d/mybudget-login.conf >/dev/null <<'EOF'
[Definition]
failregex = ^<HOST> \S+ \S+ \[[^\]]+\] "POST /login HTTP/[0-9.]+" (401|429)
EOF
sudo tee /etc/fail2ban/jail.d/mybudget-login.conf >/dev/null <<'EOF'
[mybudget-login]
enabled  = true
port     = http,https
filter   = mybudget-login
logpath  = /home/crossbar-demo/logs/nginx/access.log
maxretry = 10
findtime = 15m
bantime  = 1h
EOF
sudo systemctl restart fail2ban && sudo fail2ban-client status mybudget-login
```
Le journal du site est celui indiqué dans le Vhost (`access_log`).

---

# B. Ensuite, à chaque modification

🖥️ Dans VS Code : **Terminal → Exécuter la tâche… → « Mybudget : mettre en ligne (demo.crossbar.fr) »**. C'est tout.

- Les données des comptes ne sont pas touchées.
- Un nouveau numéro de version est appliqué automatiquement : les iPhones prennent la mise à jour à la prochaine ouverture de l'app.
- Si la nouvelle version ne démarre pas, l'ancienne est remise automatiquement.
- Pour tester sans rien envoyer : `npm run deploy -- --dry`.

**Moins de phrase secrète à taper** (facultatif) : charge la clé une fois par session de travail.
```powershell
# PowerShell administrateur, une seule fois :
Set-Service ssh-agent -StartupType Manual
# Puis, avant de mettre en ligne :
Start-Service ssh-agent; ssh-add $HOME\.ssh\infomaniak-vps
# Après, pour retirer la clé de la mémoire de Windows :
ssh-add -D
```
L'agent Windows garde la clé **même après un redémarrage**, jusqu'au `ssh-add -D`.

| Besoin | Quoi faire |
|---|---|
| Ajouter une personne | Tâche « ajouter / changer un compte », puis « mettre en ligne » |
| Changer un mot de passe | Même chose avec son identifiant. Ses sessions sont fermées. |
| Déconnecter tout le monde (téléphone perdu…) | Supprimer la ligne `AUTH_SECRET=` de `deploy/mybudget.env`, relancer la tâche « compte » (un nouveau secret est créé), puis « mettre en ligne » |
| Retirer l'icône d'un iPhone | Réglages → Général → VPN et gestion de l'appareil → Mybudget → Supprimer |
| Se déconnecter sur un téléphone | ⚙️ Réglages → Mon compte → Se déconnecter. Les données quittent le téléphone et restent sur le compte. |
