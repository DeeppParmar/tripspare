FROM node:22-alpine

WORKDIR /app
COPY backend/package*.json ./backend/
RUN npm --prefix backend ci --no-audit --no-fund
COPY db ./db
COPY docs/openapi.yaml ./docs/openapi.yaml
COPY backend ./backend
RUN npm --prefix backend run build

WORKDIR /app/backend
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
