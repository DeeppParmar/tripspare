-- Enable Row Level Security on all public tables so Supabase PostgREST Data API
-- cannot leak records to anon/authenticated clients directly; Express API enforces server-side RBAC.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE property_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation_guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    DROP POLICY IF EXISTS properties_public_read ON properties;
    CREATE POLICY properties_public_read ON properties FOR SELECT TO anon, authenticated USING (is_active = TRUE);

    DROP POLICY IF EXISTS room_types_public_read ON room_types;
    CREATE POLICY room_types_public_read ON room_types FOR SELECT TO anon, authenticated USING (is_active = TRUE);

    DROP POLICY IF EXISTS rate_plans_public_read ON rate_plans;
    CREATE POLICY rate_plans_public_read ON rate_plans FOR SELECT TO anon, authenticated USING (is_active = TRUE);
  END IF;
END $$;
