# TripSphere Deployment Guide (Vercel Serverless + Supabase Postgres + Docker Prod)

## 1. Vercel Serverless Deployment (Recommended)
1. Push this repository (`tripsphere/`) to GitHub (`https://github.com/DeeppParmar/tripspare`).
2. In **Vercel Dashboard** → **Add New Project** → Import `DeeppParmar/tripspare`.
3. Keep **Root Directory** at `./` (`vercel.json` is already configured at the repo root with `outputDirectory: "web/.next"`).
4. Add **Environment Variables** in Vercel Project Settings (Production & Preview):
   - `DATABASE_URL`: Your Supabase Transaction Pooler URL (`postgresql://postgres.<project-ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`)
   - `JWT_ACCESS_SECRET`: 64-char random secret
   - `JWT_REFRESH_SECRET`: 64-char random secret
   - `PAYMENT_WEBHOOK_SECRET`: 32+ char random HMAC secret
   - `CRON_SECRET`: Random bearer secret for `/api/v1/internal/jobs/sweep-holds`
   - `INVENTORY_HOLD_TTL_MIN`: `15`
5. Deploy. Vercel builds:
   - `web/` as the Next.js 15 App Router frontend
   - `web/src/app/api/[[...route]]/route.ts` as the Node.js Express Serverless API
   - `api/py/index.py` as the Python 3.13 FastAPI Serverless function (`/api/py/*`)

## 2. Supabase Postgres Setup
1. Ensure you have an active Supabase project (free tier allows 2 active projects).
2. Apply migrations in order via Supabase SQL Editor or `psql`:
   - `db/migrations/001_schema.sql`
   - `db/migrations/002_rls_security.sql`
3. Run `DATABASE_URL=<supabase-url> npm --prefix backend run seed` once (or let cold start auto-migrate & seed on first request).

## 3. Docker Production Stack (VPS / Cloud VM)
```bash
cp .env.prod.example .env.prod
# Fill in strong secrets in .env.prod
docker compose -f docker-compose.prod.yml up -d --build
```
Caddy terminates HTTPS automatically for `$DOMAIN_NAME`, while `postgres`, `redis`, `api`, `worker`, and `py-service` remain on `private_net` with no public database ports exposed.

## 4. Backup & Restore
```bash
./scripts/backup.sh backups/tripsphere_$(date +%F).sql
./scripts/restore.sh backups/tripsphere_2026-12-04.sql
```
