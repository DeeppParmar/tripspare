# Incident Report INCIDENT-001 — Concurrency, Hold Expiry & Payment Failure Isolation

## Incident Summary
During pre-release load and failure-injection testing (`backend/src/scripts/incident-sim.ts`), five production-style failure modes were reproduced and verified against the reservation consistency engine:
1. **Concurrent Double Booking**: 5 simultaneous hold requests targeting a 3-unit room category on overlapping dates.
2. **Stale Inventory from Expired Holds**: An unbooked hold past `expires_at` blocking available rooms when no cron worker ran.
3. **Payment Amount Mismatch & Declined Card**: Tampered webhook total (`100` vs expected reservation total) and sandbox card `•••• 0002` decline.
4. **Cancellation Atomicity & Duplicate Cancel**: Rapid double cancellation on a confirmed reservation.
5. **External PMS Channel Manager Outage**: Simulated `503` timeout from hotel PMS during allotment sync.

## Root Causes & Implemented Fixes
- **Ordered Row Locking**: All date-range inventory mutations acquire `SELECT ... FROM room_inventory ... ORDER BY stay_date ASC FOR UPDATE` inside a single SQL transaction, preventing deadlocks and guaranteeing `reserved_units + held_units <= total_units`.
- **Transactional Inline Expiry Sweep**: `sweepExpiredHoldsInTx` executes before capacity checks and commits expired-hold release even if a late booking attempt fails with `409 HOLD_EXPIRED`.
- **HMAC & Amount Verification + Rollback**: Webhooks require valid `x-tripsphere-signature` HMAC-SHA256, match `payments.amount_cents`, deduplicate via `webhook_events(provider, event_id)`, and atomically decrement `reserved_units` when payment fails.
- **Explicit State Machine**: Cancellations lock the reservation row (`FOR UPDATE`), reject non-cancellable states (`409 ALREADY_CANCELLED`), release inventory, and record refunds atomically.
- **PMS Outage Isolation**: PMS timeouts fail fast (`503 PMS_PROVIDER_UNAVAILABLE`), log to `audit_logs`, and leave local `room_inventory` untouched until recovery sync runs.

## Regression Verification
Run `node backend/dist/scripts/incident-sim.js` and `node backend/dist/scripts/capstone.js` after any inventory or payment code change.
