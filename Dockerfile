FROM node:22-alpine
WORKDIR /app
COPY . .
# Données des comptes : dossier monté en volume (docker run -v mybudget-data:/data)
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
ENV HOST=0.0.0.0 PORT=3005 DATA_DIR=/data
USER node
EXPOSE 3005
CMD ["node", "server.js"]
