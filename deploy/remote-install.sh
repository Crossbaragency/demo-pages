#!/usr/bin/env bash
# Lancé sur le serveur par « npm run deploy » : installe la version envoyée, vérifie, revient en arrière si besoin.
set -euo pipefail
PORT="${1:-3105}"
HERE="$(cd "$(dirname "$0")" && pwd)"   # dossier temporaire privé, effacé après l'installation
UPLOAD="$HERE/app.tgz"
ENV_UPLOAD="$HERE/mybudget.env"
APP=/opt/mybudget NEW=/opt/mybudget.new PREV=/opt/mybudget.prev
ENV_FILE=/etc/mybudget.env
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
say()  { printf '▶ %s\n' "$*"; }
fail() { printf '\n⛔ %s\n' "$*" >&2; rm -f "$UPLOAD" "$ENV_UPLOAD"; exit 1; }

# 1. Réglages secrets (compte, clé de session) : lisibles par root seulement
if [ -f "$ENV_UPLOAD" ]; then
  $SUDO install -m 600 -o root -g root "$ENV_UPLOAD" "$ENV_FILE"
  shred -u "$ENV_UPLOAD" 2>/dev/null || rm -f "$ENV_UPLOAD"
  say "Comptes mis à jour ($ENV_FILE)"
fi
$SUDO test -f "$ENV_FILE" || fail "$ENV_FILE absent : sur le PC, lance d'abord « npm run hash-password -- <identifiant> --generate --save »."
$SUDO grep -q '^AUTH_USERS=.' "$ENV_FILE" || fail "Aucun compte dans $ENV_FILE."
$SUDO grep -Eq '^AUTH_SECRET=.{32,}' "$ENV_FILE" || fail "AUTH_SECRET absent ou trop court dans $ENV_FILE."
command -v curl >/dev/null || fail "curl manquant : sudo apt-get install -y curl"

# 2. Node demandé (npm run deploy -- --install-node) : installé ou mis à jour avant tout
if [ "${2:-}" = install-node ]; then
  bash "$HERE/install-node.sh" || fail "Installation de Node impossible : rien d'autre n'a été changé."
fi

# Docker ou Node ? (on garde ce qui est déjà en place)
if $SUDO docker inspect mybudget-auth >/dev/null 2>&1; then MODE=docker
elif [ -f /etc/systemd/system/mybudget.service ]; then MODE=systemd
elif command -v docker >/dev/null 2>&1; then MODE=docker
elif command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; then MODE=systemd
else fail "Ni Docker ni Node 18+ sur le serveur. Lance : npm run deploy -- --install-node (tâche VS Code « installer Node + mettre en ligne »)."
fi
say "Lancement par $MODE, port local $PORT"

start() {
  if [ "$MODE" = docker ]; then
    # Image construite AVANT d'arrêter l'ancienne : si la construction échoue, l'ancienne continue de tourner
    $SUDO docker build -q -t mybudget:auth "$APP" >/dev/null || return 1
    $SUDO docker rm -f mybudget-auth >/dev/null 2>&1 || true
    $SUDO docker run -d --name mybudget-auth --restart unless-stopped --stop-timeout 15 \
      -p "127.0.0.1:$PORT:3005" -v mybudget-data:/data --env-file "$ENV_FILE" mybudget:auth >/dev/null || return 1
  else
    $SUDO tee /etc/systemd/system/mybudget.service >/dev/null <<UNIT
[Unit]
Description=Mybudget
After=network.target

[Service]
WorkingDirectory=$APP
ExecStart=/usr/bin/env node $APP/server.js
Environment=HOST=127.0.0.1 PORT=$PORT NODE_ENV=production DATA_DIR=/var/lib/mybudget
EnvironmentFile=$ENV_FILE
DynamicUser=yes
StateDirectory=mybudget
StateDirectoryMode=0700
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
NoNewPrivileges=yes
Restart=on-failure
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
UNIT
    $SUDO systemctl daemon-reload || return 1
    $SUDO systemctl enable mybudget >/dev/null 2>&1 || return 1
    $SUDO systemctl restart mybudget || return 1
  fi
}

healthy() {
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
      # La connexion doit être active : un fichier privé sans session doit être refusé
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/app.js")" = 401 ] && return 0
      echo "   ⚠️ le serveur répond mais la connexion n'est pas active"; return 1
    fi
    sleep 1
  done
  return 1
}

# 3. Nouvelle version à la place de l'ancienne (gardée à côté pour le retour en arrière)
$SUDO rm -rf "$NEW" && $SUDO mkdir -p "$NEW"
# Fichiers venus de Windows : propriétaire root, lecture pour tous (le service tourne sans droits)
$SUDO tar --no-same-owner --no-same-permissions -xzf "$UPLOAD" -C "$NEW"
$SUDO chown -R root:root "$NEW" && $SUDO chmod -R u=rwX,go=rX "$NEW"
[ -f "$NEW/server.js" ] && [ -f "$NEW/public/index.html" ] || fail "Archive incomplète : rien n'a été changé."
$SUDO rm -rf "$PREV"
[ -d "$APP" ] && $SUDO mv "$APP" "$PREV"
$SUDO mv "$NEW" "$APP"
say "Démarrage…"

# set -e ne s'applique pas dans une condition : un échec de démarrage mène bien au retour en arrière
if start && healthy; then
  say "✅ Nouvelle version en marche"
  $SUDO rm -rf "$APP.failed"
else
  echo "❌ La nouvelle version ne démarre pas correctement."
  if [ "$MODE" = docker ]; then $SUDO docker logs --tail 20 mybudget-auth 2>&1 || true; else $SUDO journalctl -u mybudget -n 20 --no-pager || true; fi
  if [ -d "$PREV" ]; then
    say "Retour à la version précédente…"
    $SUDO rm -rf "$APP.failed"; $SUDO mv "$APP" "$APP.failed"; $SUDO mv "$PREV" "$APP"
    if start && healthy; then say "Version précédente rétablie : le site fonctionne comme avant."
    else echo "⛔ La version précédente ne répond pas non plus : envoie ce message à ton développeur."; fi
  fi
  exit 1
fi

# 4. nginx pointe-t-il vers Mybudget ? (réglage fait une seule fois, à la main : étape A4 du guide)
if $SUDO grep -rqsE "proxy_pass +http://(127\.0\.0\.1|localhost):$PORT" /etc/nginx/; then
  say "nginx envoie bien le site vers Mybudget"
else
  printf '\n⚠️  nginx ne pointe pas encore vers le port %s : fais une fois l\x27étape A4 de deploy/PAS-A-PAS.md\n' "$PORT"
fi
