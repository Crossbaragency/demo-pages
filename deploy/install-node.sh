#!/usr/bin/env bash
# Installe (ou met à jour) Node.js 22 LTS depuis nodejs.org, empreinte SHA-256 vérifiée.
# Lancé sur le serveur par « npm run deploy -- --install-node ». Sans dépôt tiers ni script venu d'Internet.
# Node va dans /opt/node, avec un lien /usr/local/bin/node. Pour mettre Node à jour : relancer la même commande.
set -euo pipefail
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
BASE="https://nodejs.org/dist/latest-v22.x"
say()  { printf '▶ %s\n' "$*"; }
fail() { printf '\n⛔ %s\n' "$*" >&2; exit 1; }

. /etc/os-release 2>/dev/null && say "Serveur : ${PRETTY_NAME:-inconnu}, $(uname -m)"
case "$(uname -m)" in
  x86_64)  ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) fail "Architecture $(uname -m) non prévue." ;;
esac
command -v curl >/dev/null || fail "curl manquant : sudo apt-get install -y curl"
command -v xz >/dev/null || { say "Installation de xz-utils (décompression)"; $SUDO apt-get install -y -qq xz-utils >/dev/null; }
[ "$(df -Pm /opt | awk 'NR==2{print $4}')" -gt 300 ] || fail "Moins de 300 Mo libres sur le disque."

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
curl -fsSL --proto '=https' --tlsv1.2 -o SHASUMS256.txt "$BASE/SHASUMS256.txt" || fail "nodejs.org injoignable."
FILE=$(grep -oE "node-v22\.[0-9]+\.[0-9]+-linux-$ARCH\.tar\.xz" SHASUMS256.txt | head -1)
[ -n "$FILE" ] || fail "Version de Node introuvable sur nodejs.org."
VERSION=${FILE#node-}; VERSION=${VERSION%%-linux*}

if command -v node >/dev/null && [ "$(node --version)" = "$VERSION" ]; then
  say "Node $VERSION est déjà installé et à jour."
  exit 0
fi

say "Téléchargement de Node $VERSION"
curl -fsSL --proto '=https' --tlsv1.2 -o "$FILE" "$BASE/$FILE" || fail "Téléchargement impossible."
grep " $FILE\$" SHASUMS256.txt | sha256sum -c --status - || fail "Empreinte incorrecte : fichier abîmé ou modifié, rien n'a été installé."
say "Empreinte vérifiée ✓"

# Remplacement d'un bloc : l'ancienne version reste en place tant que la nouvelle n'est pas prête
$SUDO rm -rf /opt/node.new && $SUDO mkdir -p /opt/node.new
$SUDO tar -xJf "$FILE" -C /opt/node.new --strip-components=1 --no-same-owner
$SUDO chown -R root:root /opt/node.new
/opt/node.new/bin/node -e "process.exit(0)" || fail "Le Node téléchargé ne démarre pas sur ce serveur."
$SUDO rm -rf /opt/node.old
[ -d /opt/node ] && $SUDO mv /opt/node /opt/node.old
$SUDO mv /opt/node.new /opt/node
$SUDO ln -sf /opt/node/bin/node /usr/local/bin/node
$SUDO rm -rf /opt/node.old

# Les services Mybudget déjà lancés utilisent la nouvelle version au prochain redémarrage
if systemctl is-active --quiet mybudget 2>/dev/null; then $SUDO systemctl restart mybudget && say "Mybudget redémarré avec la nouvelle version"; fi
say "✅ Node $(node --version) installé (/opt/node)"
