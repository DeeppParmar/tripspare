# TripSphere Architecture, ER & Data-Flow Diagrams

## 1. System Architecture
```mermaid
flowchart LR
  User["Traveler / Host / Support / Admin Browser"] --> Next["Next.js 15 App Router"]
  Next --> ExpressBridge["Serverless Express API (/api/v1/*)"]
  Next --> PyBridge["Serverless FastAPI Service (/api/py/*)"]
  ExpressBridge --> PyBridge
  ExpressBridge --> Postgres["PostgreSQL 16 / Supabase (or local PGlite)"]
  ExpressBridge --> Redis["Optional Redis Cache (Docker)"]
  Worker["Hold Expiry Worker / Cron"] --> Postgres
```

## 2. Database Entity-Relationship Diagram
```mermaid
erDiagram
  USERS ||--o{ REFRESH_TOKENS : owns
  USERS ||--o{ PROPERTY_STAFF : assigned
  PROPERTIES ||--o{ PROPERTY_STAFF : staffed_by
  PROPERTIES ||--o{ ROOM_TYPES : offers
  ROOM_TYPES ||--o{ RATE_PLANS : priced_by
  ROOM_TYPES ||--o{ ROOM_INVENTORY : tracks_dates
  ROOM_TYPES ||--o{ INVENTORY_HOLDS : locks
  INVENTORY_HOLDS ||--o| RESERVATIONS : converts_to
  USERS ||--o{ RESERVATIONS : books
  RESERVATIONS ||--o{ RESERVATION_GUESTS : lists
  RESERVATIONS ||--o{ PAYMENTS : paid_via
  PAYMENTS ||--o{ REFUNDS : refunded_by
  RESERVATIONS ||--o{ NOTIFICATIONS : triggers
```

## 3. Booking, Hold Lock & Payment Failure Isolation Flow
```mermaid
sequenceDiagram
  participant T as Traveler UI
  participant API as Express API
  participant PY as FastAPI Pricing
  participant DB as PostgreSQL

  T->>API: POST /api/v1/holds (dates, room, plan)
  API->>DB: BEGIN + SELECT room_inventory ORDER BY stay_date FOR UPDATE
  API->>DB: Sweep expired ACTIVE holds & release held_units
  API->>PY: POST /pricing/quote
  PY-->>API: Itemized total_cents & nightly breakdown
  API->>DB: Increment held_units + INSERT inventory_holds (TTL 15m) + COMMIT
  API-->>T: 201 Hold Created (expiresAt)

  T->>API: POST /api/v1/reservations (holdId, guest)
  API->>DB: Verify hold ACTIVE & not expired; move held_units -> reserved_units
  API-->>T: 201 PENDING_PAYMENT + Payment Intent

  T->>API: POST /api/v1/reservations/:id/pay
  alt Card Declined (0002)
    API->>DB: Mark payment FAILED, reservation PAYMENT_FAILED, decrement reserved_units
    API-->>T: 200 PAYMENT_FAILED (rooms released)
  else Card Approved
    API->>DB: Verify amount & HMAC, mark payment SUCCEEDED, reservation CONFIRMED
    API-->>T: 200 CONFIRMED + Itinerary Voucher
  end
```
