# Known Limitations & Sandbox Boundaries

1. **Sandbox Payments Only**: `tripsphere_sandbox` simulates card capture (`4242...` succeeds, `...0002` fails) and HMAC-signed webhooks. No real payment network or PCI cardholder data is processed.
2. **Email Outbox**: Notification emails are persisted in `notifications` (`channel = 'EMAIL'`) and viewable in the Support Desk outbox rather than transmitted through an external SMTP relay.
3. **Hotel PMS Channel Manager Mock**: `/api/v1/host/properties/:id/pms-reconcile` simulates external PMS allotment sync and outage conditions against local property room totals.
4. **Interactive Destination Map**: `PropertyMap.tsx` renders an offline-resilient coordinate projection map using property `latitude`/`longitude` values and optional Nominatim geocoding for unknown cities.
5. **Ephemeral PGlite Without `DATABASE_URL`**: When deployed to Vercel without `DATABASE_URL`, PGlite stores data in `/tmp` which resets across serverless cold starts; connect Supabase Postgres (`DATABASE_URL`) for durable production persistence.
