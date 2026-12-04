-- Covering indexes on foreign key columns for optimal delete/join performance
CREATE INDEX IF NOT EXISTS idx_holds_property ON inventory_holds(property_id);
CREATE INDEX IF NOT EXISTS idx_holds_room_type ON inventory_holds(room_type_id);
CREATE INDEX IF NOT EXISTS idx_holds_rate_plan ON inventory_holds(rate_plan_id);
CREATE INDEX IF NOT EXISTS idx_notifications_reservation ON notifications(reservation_id);
CREATE INDEX IF NOT EXISTS idx_rate_plans_property ON rate_plans(property_id);
CREATE INDEX IF NOT EXISTS idx_refunds_initiated_by ON refunds(initiated_by);
CREATE INDEX IF NOT EXISTS idx_refunds_payment ON refunds(payment_id);
CREATE INDEX IF NOT EXISTS idx_reservations_hold ON reservations(hold_id);
CREATE INDEX IF NOT EXISTS idx_reservations_room_type ON reservations(room_type_id);
CREATE INDEX IF NOT EXISTS idx_reservations_rate_plan ON reservations(rate_plan_id);
