# TripSphere — Travel Search, Hotel Inventory & Reservation Platform

TripSphere is a full-stack hotel search, inventory locking, and reservation platform built with **Next.js 15**, **Node.js/Express**, **Python/FastAPI**, and **PostgreSQL** (Supabase in production, zero-config PGlite locally).

## Distinct Role Workspaces
All demo logins use password `DemoPass123!`:

| Role | Email | Workspace | Scope |
| --- | --- | --- | --- |
| **Traveler** | `traveler@tripsphere.local` | `/`, `/properties/[id]`, `/trips` | Search stays, lock 15-min holds, pay in sandbox, view vouchers, cancel own bookings |
| **Property Manager** | `manager@tripsphere.local` | `/host` | Manage assigned properties (Kyoto & Lisbon), 14-day allotments, rate plans, check-ins, PMS sync |
| **Support Agent** | `support@tripsphere.local` | `/support` | Lookup bookings (audit-logged), release stuck holds, issue refunds, assist cancellations |
| **Platform Admin** | `admin@tripsphere.local` | `/admin` | Destination analytics (FastAPI), property staff assignments, user roles, audit logs |

## Prerequisites
- Node.js 22+
- Python 3.12+ (for FastAPI service & `pytest`)
- Optional: Docker Desktop + PostgreSQL 16 / Redis 7

## Quick Local Setup & Run
```bash
cp .env.example .env

# 1. Python FastAPI Pricing & Search Service
cd py
pip install -r requirements.txt
python -m pytest -v
python benchmark.py
uvicorn app.main:app --port 8000

# 2. Express Core API (builds & runs migrations + seed automatically)
cd ../backend
npm install
npm run build
npm run migrate
npm run seed
npm test

# 3. Next.js Frontend + Serverless API Bridge
cd ../web
npm install
npm run typecheck
npm test
npm run build
npm run start
```

## Capstone & Incident Verification
```bash
cd backend
node dist/scripts/capstone.js
node dist/scripts/incident-sim.js
```

## Documentation
- OpenAPI 3.0 Spec: [docs/openapi.yaml](docs/openapi.yaml) (Interactive UI at `/api/v1/docs`)
- Postman Collection: [docs/postman_collection.json](docs/postman_collection.json)
- Architecture, ER & Data-Flow Diagrams: [docs/diagrams.md](docs/diagrams.md)
- Assessments A01–A15 Matrix: [docs/A01-A15.md](docs/A01-A15.md)
- Incident RCA: [docs/INCIDENT-001.md](docs/INCIDENT-001.md)
- Vercel & Production Deployment Guide: [docs/DEPLOY.md](docs/DEPLOY.md)
- Trade-offs & Known Limitations: [docs/TRADEOFFS.md](docs/TRADEOFFS.md), [docs/LIMITATIONS.md](docs/LIMITATIONS.md)
