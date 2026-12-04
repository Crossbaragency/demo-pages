# Mybudget

Projet créé par l'assistant de Launch-app (Site web Node.js).

## En local
- Lancer : `node server.js`, puis ouvrir http://127.0.0.1:3005
- Santé : http://127.0.0.1:3005/health
- Dans VS Code : F5 lance le projet en mode débogage.

## En ligne
Sur le serveur : `DOMAIN=mon-domaine.fr docker compose -f deploy/docker-compose.yml up -d --build`.
Caddy obtient automatiquement le certificat HTTPS pour le domaine.
