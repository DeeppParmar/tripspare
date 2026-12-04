-- TripSphere Core Schema (PostgreSQL 16+ / Supabase / PGlite compatible)
-- All monetary columns are integer minor units (cents). Dates are ISO DATE (YYYY-MM-DD).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('traveler', 'property_manager', 'support_agent', 'platform_admin')),
  phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS properties (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  destination TEXT NOT NULL,
  country TEXT NOT NULL,
  address TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  star_rating INTEGER NOT NULL CHECK (star_rating BETWEEN 1 AND 5),
  review_score NUMERIC(3, 2) NOT NULL DEFAULT 4.50 CHECK (review_score >= 0 AND review_score <= 5),
  review_count INTEGER NOT NULL DEFAULT 0 CHECK (review_count >= 0),
  description TEXT NOT NULL,
  amenities JSONB NOT NULL DEFAULT '[]'::jsonb,
  check_in_time TEXT NOT NULL DEFAULT '15:00',
  check_out_time TEXT NOT NULL DEFAULT '11:00',
  cancellation_policy TEXT NOT NULL CHECK (cancellation_policy IN ('FLEXIBLE_24H', 'MODERATE_72H', 'STRICT_NON_REFUNDABLE')),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  pms_external_id TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_properties_destination ON properties(destination);
CREATE INDEX IF NOT EXISTS idx_properties_active ON properties(is_active);

CREATE TABLE IF NOT EXISTS property_staff (
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_role TEXT NOT NULL DEFAULT 'manager' CHECK (staff_role IN ('owner', 'manager')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (property_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_property_staff_user ON property_staff(user_id);

CREATE TABLE IF NOT EXISTS room_types (
  id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bed_config TEXT NOT NULL,
  max_guests INTEGER NOT NULL CHECK (max_guests BETWEEN 1 AND 12),
  base_rate_cents INTEGER NOT NULL CHECK (base_rate_cents > 0),
  total_units INTEGER NOT NULL CHECK (total_units >= 1),
  area_sqm INTEGER NOT NULL DEFAULT 28 CHECK (area_sqm > 0),
  amenities JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_room_types_property ON room_types(property_id);

CREATE TABLE IF NOT EXISTS rate_plans (
  id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_type_id TEXT NOT NULL REFERENCES room_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  meal_plan TEXT NOT NULL DEFAULT 'ROOM_ONLY' CHECK (meal_plan IN ('ROOM_ONLY', 'BREAKFAST_INCLUDED', 'HALF_BOARD')),
  refundable BOOLEAN NOT NULL DEFAULT TRUE,
  discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 5000),
  tax_bps INTEGER NOT NULL DEFAULT 1200 CHECK (tax_bps BETWEEN 0 AND 3000),
  weekend_multiplier_bps INTEGER NOT NULL DEFAULT 11500 CHECK (weekend_multiplier_bps BETWEEN 5000 AND 30000),
  seasonal_rules JSONB NOT NULL DEFAULT '[]'::jsonb,
  extra_guest_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (extra_guest_fee_cents >= 0),
  included_guests INTEGER NOT NULL DEFAULT 2 CHECK (included_guests >= 1),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_plans_room ON rate_plans(room_type_id);

CREATE TABLE IF NOT EXISTS room_inventory (
  room_type_id TEXT NOT NULL REFERENCES room_types(id) ON DELETE CASCADE,
  stay_date DATE NOT NULL,
  total_units INTEGER NOT NULL CHECK (total_units >= 0),
  reserved_units INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
  held_units INTEGER NOT NULL DEFAULT 0 CHECK (held_units >= 0),
  pms_allotment INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (room_type_id, stay_date),
  CONSTRAINT chk_inventory_capacity CHECK (reserved_units + held_units <= total_units)
);

CREATE INDEX IF NOT EXISTS idx_room_inventory_date ON room_inventory(stay_date);

CREATE TABLE IF NOT EXISTS inventory_holds (
  id TEXT PRIMARY KEY,
  hold_token TEXT NOT NULL UNIQUE,
  traveler_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room_type_id TEXT NOT NULL REFERENCES room_types(id) ON DELETE CASCADE,
  rate_plan_id TEXT NOT NULL REFERENCES rate_plans(id) ON DELETE CASCADE,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  units INTEGER NOT NULL DEFAULT 1 CHECK (units BETWEEN 1 AND 5),
  guests_count INTEGER NOT NULL CHECK (guests_count BETWEEN 1 AND 12),
  quoted_total_cents INTEGER NOT NULL CHECK (quoted_total_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  pricing_snapshot JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'EXPIRED', 'RELEASED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_hold_dates CHECK (check_out > check_in)
);

CREATE INDEX IF NOT EXISTS idx_holds_traveler ON inventory_holds(traveler_id);
CREATE INDEX IF NOT EXISTS idx_holds_active_expires ON inventory_holds(expires_at) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  confirmation_code TEXT NOT NULL UNIQUE,
  hold_id TEXT REFERENCES inventory_holds(id) ON DELETE SET NULL,
  traveler_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  room_type_id TEXT NOT NULL REFERENCES room_types(id) ON DELETE RESTRICT,
  rate_plan_id TEXT NOT NULL REFERENCES rate_plans(id) ON DELETE RESTRICT,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  nights INTEGER NOT NULL CHECK (nights >= 1),
  units INTEGER NOT NULL DEFAULT 1 CHECK (units BETWEEN 1 AND 5),
  guests_count INTEGER NOT NULL CHECK (guests_count BETWEEN 1 AND 12),
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  pricing_breakdown JSONB NOT NULL,
  cancellation_policy TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'PAYMENT_FAILED')),
  special_requests TEXT,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  cancellation_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (cancellation_fee_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_res_dates CHECK (check_out > check_in)
);

CREATE INDEX IF NOT EXISTS idx_reservations_traveler ON reservations(traveler_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_property ON reservations(property_id, check_in);
CREATE INDEX IF NOT EXISTS idx_reservations_status ON reservations(status);

CREATE TABLE IF NOT EXISTS reservation_guests (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_reservation_guests_res ON reservation_guests(reservation_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'tripsphere_sandbox',
  provider_intent_id TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL CHECK (status IN ('REQUIRES_PAYMENT', 'PROCESSING', 'SUCCEEDED', 'FAILED')),
  card_last4 TEXT,
  failure_reason TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_reservation ON payments(reservation_id);

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  initiated_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_refund_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_refunds_reservation ON refunds(reservation_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('IN_APP', 'EMAIL')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'SENT' CHECK (delivery_status IN ('QUEUED', 'SENT', 'FAILED')),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_id)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (key, user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  request_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
