FROM node:22-alpine

WORKDIR /app
COPY package*.json ./
COPY backend/package*.json ./backend/
COPY web/package*.json ./web/
RUN npm install --no-audit --no-fund && npm --prefix backend install --no-audit --no-fund && npm --prefix web install --no-audit --no-fund

COPY db ./db
COPY docs/openapi.yaml ./docs/openapi.yaml
COPY backend ./backend
COPY web ./web

RUN npm --prefix backend run build && npm --prefix web run build

WORKDIR /app/web
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "start"]
