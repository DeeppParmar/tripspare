import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../utils/crypto.js';
import { addUtcDays, formatIsoDate } from '../utils/dates.js';
import { logger } from '../utils/logger.js';
import { rawQuery } from './pool.js';
import { runMigrations } from './migrate.js';

export async function seedIfEmpty(): Promise<void> {
  const existing = await rawQuery<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
  if (Number(existing.rows[0]?.count ?? '0') > 0) return;

  const passwordHash = hashPassword('DemoPass123!');

  const users = [
    ['usr_traveler_1', 'traveler@tripsphere.local', 'Maya Lin', 'traveler', '+1-415-555-0141'],
    ['usr_traveler_2', 'traveler2@tripsphere.local', 'Liam OConnor', 'traveler', '+1-415-555-0192'],
    ['usr_manager_1', 'manager@tripsphere.local', 'Kenji Sato', 'property_manager', '+81-75-555-0118'],
    ['usr_manager_2', 'manager2@tripsphere.local', 'Elena Rossi', 'property_manager', '+39-089-555-0174'],
    ['usr_support_1', 'support@tripsphere.local', 'Priya Nair', 'support_agent', '+1-212-555-0166'],
    ['usr_admin_1', 'admin@tripsphere.local', 'Daniel Vance', 'platform_admin', '+1-212-555-0101'],
  ];

  for (const [id, email, fullName, role, phone] of users) {
    await rawQuery(
      `INSERT INTO users (id, email, password_hash, full_name, role, phone)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [id, email, passwordHash, fullName, role, phone]
    );
  }

  const properties = [
    {
      id: 'prop_kyoto_kamo',
      slug: 'kamo-river-ryokan',
      name: 'Kamo River Ryokan',
      destination: 'Kyoto',
      country: 'Japan',
      address: '214 Kiyamachi-dori, Nakagyo Ward, Kyoto',
      lat: 35.0085,
      lng: 135.7712,
      stars: 5,
      score: 4.88,
      reviews: 194,
      desc: 'Cedar-framed riverside inn steps from Pontocho Alley with private hinoki soaking tubs and morning kaiseki.',
      amenities: ['wifi', 'onsen', 'breakfast', 'garden', 'concierge'],
      checkIn: '15:00',
      checkOut: '11:00',
      policy: 'FLEXIBLE_24H',
      tz: 'Asia/Tokyo',
      pms: 'PMS-KYO-101',
    },
    {
      id: 'prop_kyoto_higashiyama',
      slug: 'higashiyama-courtyard',
      name: 'Higashiyama Courtyard',
      destination: 'Kyoto',
      country: 'Japan',
      address: '88 Yasaka Kamimachi, Higashiyama Ward, Kyoto',
      lat: 34.9971,
      lng: 135.7809,
      stars: 4,
      score: 4.64,
      reviews: 112,
      desc: 'Quiet stone-garden townhouse near Kiyomizu-dera offering sunlit tatami suites and tea lounge access.',
      amenities: ['wifi', 'breakfast', 'garden', 'workspace'],
      checkIn: '15:00',
      checkOut: '11:00',
      policy: 'MODERATE_72H',
      tz: 'Asia/Tokyo',
      pms: 'PMS-KYO-204',
    },
    {
      id: 'prop_lisbon_chiado',
      slug: 'casa-chiado-terrace',
      name: 'Casa Chiado Terrace',
      destination: 'Lisbon',
      country: 'Portugal',
      address: 'Rua Garrett 74, Chiado, Lisbon',
      lat: 38.7107,
      lng: -9.1426,
      stars: 4,
      score: 4.76,
      reviews: 158,
      desc: 'Restored 19th-century limestone townhouse overlooking the Tagus River with rooftop espresso bar.',
      amenities: ['wifi', 'breakfast', 'terrace', 'airport_shuttle', 'workspace'],
      checkIn: '15:00',
      checkOut: '12:00',
      policy: 'FLEXIBLE_24H',
      tz: 'Europe/Lisbon',
      pms: 'PMS-LIS-301',
    },
    {
      id: 'prop_amalfi_ravello',
      slug: 'villa-limonaia-ravello',
      name: 'Villa Limonaia Ravello',
      destination: 'Amalfi Coast',
      country: 'Italy',
      address: 'Via San Giovanni del Toro 19, Ravello',
      lat: 40.6489,
      lng: 14.6128,
      stars: 5,
      score: 4.91,
      reviews: 142,
      desc: 'Cliffside lemon-grove boutique hotel with saltwater infinity terrace and private coastal transfers.',
      amenities: ['wifi', 'pool', 'breakfast', 'terrace', 'spa', 'airport_shuttle'],
      checkIn: '14:00',
      checkOut: '11:00',
      policy: 'MODERATE_72H',
      tz: 'Europe/Rome',
      pms: 'PMS-AML-402',
    },
    {
      id: 'prop_reykjavik_harbor',
      slug: 'nordur-harbor-house',
      name: 'Nordur Harbor House',
      destination: 'Reykjavik',
      country: 'Iceland',
      address: 'Geirsgata 11, Old Harbour, Reykjavik',
      lat: 64.1504,
      lng: -21.9426,
      stars: 4,
      score: 4.72,
      reviews: 96,
      desc: 'Nordic timber waterfront hotel with geothermal plunge pools, aurora wake-up alerts, and bakery.',
      amenities: ['wifi', 'spa', 'breakfast', 'parking', 'workspace'],
      checkIn: '15:00',
      checkOut: '11:00',
      policy: 'STRICT_NON_REFUNDABLE',
      tz: 'Atlantic/Reykjavik',
      pms: 'PMS-REK-501',
    },
  ];

  for (const p of properties) {
    await rawQuery(
      `INSERT INTO properties (
        id, slug, name, destination, country, address, latitude, longitude,
        star_rating, review_score, review_count, description, amenities,
        check_in_time, check_out_time, cancellation_policy, timezone, pms_external_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18)
      ON CONFLICT DO NOTHING`,
      [
        p.id, p.slug, p.name, p.destination, p.country, p.address, p.lat, p.lng,
        p.stars, p.score, p.reviews, p.desc, JSON.stringify(p.amenities),
        p.checkIn, p.checkOut, p.policy, p.tz, p.pms,
      ]
    );
  }

  // Scope Property Managers to specific properties
  const staffAssignments = [
    ['prop_kyoto_kamo', 'usr_manager_1', 'owner'],
    ['prop_kyoto_higashiyama', 'usr_manager_1', 'manager'],
    ['prop_lisbon_chiado', 'usr_manager_1', 'manager'],
    ['prop_amalfi_ravello', 'usr_manager_2', 'owner'],
    ['prop_reykjavik_harbor', 'usr_manager_2', 'manager'],
  ];
  for (const [propId, userId, staffRole] of staffAssignments) {
    await rawQuery(
      `INSERT INTO property_staff (property_id, user_id, staff_role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [propId, userId, staffRole]
    );
  }

  const rooms = [
    ['rm_kamo_hinoki', 'prop_kyoto_kamo', 'Hinoki River Suite', '1 King Tatami Bed', 3, 28500, 4, 42, ['hinoki_tub', 'river_view', 'tea_bar']],
    ['rm_kamo_garden', 'prop_kyoto_kamo', 'Cedar Garden Room', '2 Twin Futons', 2, 21000, 6, 30, ['garden_view', 'rain_shower']],
    ['rm_higa_tatami', 'prop_kyoto_higashiyama', 'Pagoda View Studio', '1 Queen Bed', 2, 17500, 6, 28, ['city_view', 'desk']],
    ['rm_higa_family', 'prop_kyoto_higashiyama', 'Courtyard Family Suite', '1 King + 2 Twins', 4, 24500, 3, 48, ['courtyard', 'soaking_tub']],
    ['rm_lisbon_tagus', 'prop_lisbon_chiado', 'Tagus Balcony Room', '1 Queen Bed', 2, 18500, 5, 29, ['balcony', 'espresso_machine']],
    ['rm_lisbon_loft', 'prop_lisbon_chiado', 'Chiado Duplex Loft', '1 King + Sofa Bed', 4, 26000, 3, 46, ['rooftop_access', 'kitchenette']],
    ['rm_amalfi_sea', 'prop_amalfi_ravello', 'Tyrrhenian Sea Terrace', '1 King Bed', 2, 34000, 4, 38, ['sea_view', 'private_terrace']],
    ['rm_amalfi_grove', 'prop_amalfi_ravello', 'Lemon Grove Junior Suite', '1 King + Daybed', 3, 29000, 4, 40, ['garden_terrace', 'marble_bath']],
    ['rm_rek_harbor', 'prop_reykjavik_harbor', 'Harbor Timber Room', '1 Queen Bed', 2, 19500, 6, 26, ['harbor_view', 'heated_floor']],
    ['rm_rek_aurora', 'prop_reykjavik_harbor', 'Aurora Glass Loft', '1 King Bed', 3, 27500, 3, 44, ['skylight', 'private_sauna']],
  ];

  for (const [id, propId, name, bed, maxGuests, baseRate, totalUnits, areaSqm, amenities] of rooms) {
    await rawQuery(
      `INSERT INTO room_types (id, property_id, name, bed_config, max_guests, base_rate_cents, total_units, area_sqm, amenities)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT DO NOTHING`,
      [id, propId, name, bed, maxGuests, baseRate, totalUnits, areaSqm, JSON.stringify(amenities)]
    );

    const seasonalRules = JSON.stringify([
      { label: 'Winter Holiday Peak', start_date: '2026-12-15', end_date: '2027-01-10', multiplier_bps: 12000 },
      { label: 'Spring Blossom Season', start_date: '2027-03-20', end_date: '2027-04-20', multiplier_bps: 11800 },
    ]);

    await rawQuery(
      `INSERT INTO rate_plans (
        id, property_id, room_type_id, name, meal_plan, refundable, discount_bps,
        tax_bps, weekend_multiplier_bps, seasonal_rules, extra_guest_fee_cents, included_guests
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) ON CONFLICT DO NOTHING`,
      [`rp_${id}_flex`, propId, id, 'Flexible Breakfast Rate', 'BREAKFAST_INCLUDED', true, 0, 1200, 11500, seasonalRules, 3500, 2]
    );
    await rawQuery(
      `INSERT INTO rate_plans (
        id, property_id, room_type_id, name, meal_plan, refundable, discount_bps,
        tax_bps, weekend_multiplier_bps, seasonal_rules, extra_guest_fee_cents, included_guests
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) ON CONFLICT DO NOTHING`,
      [`rp_${id}_saver`, propId, id, 'Advance Saver (Non-Refundable)', 'ROOM_ONLY', false, 1000, 1200, 11200, seasonalRules, 3000, 2]
    );
  }

  // Generate 120 days of room_inventory starting yesterday (for boundary coverage)
  const today = new Date();
  const baseUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const dateValues: string[] = [];
  for (let offset = -1; offset < 120; offset++) {
    dateValues.push(formatIsoDate(addUtcDays(baseUtc, offset)));
  }

  for (const room of rooms) {
    const roomId = room[0] as string;
    const totalUnits = room[6] as number;
    for (const d of dateValues) {
      await rawQuery(
        `INSERT INTO room_inventory (room_type_id, stay_date, total_units, reserved_units, held_units, pms_allotment)
         VALUES ($1, $2::date, $3, 0, 0, $3) ON CONFLICT DO NOTHING`,
        [roomId, d, totalUnits]
      );
    }
  }

  // Sample realistic reservations (using future offsets +10..+13 and +20..+22)
  const d10 = formatIsoDate(addUtcDays(baseUtc, 10));
  const d13 = formatIsoDate(addUtcDays(baseUtc, 13));
  const d11 = formatIsoDate(addUtcDays(baseUtc, 11));
  const d12 = formatIsoDate(addUtcDays(baseUtc, 12));

  await rawQuery(
    `INSERT INTO reservations (
      id, confirmation_code, traveler_id, property_id, room_type_id, rate_plan_id,
      check_in, check_out, nights, units, guests_count, subtotal_cents, discount_cents,
      tax_cents, total_cents, currency, pricing_breakdown, cancellation_policy, status, special_requests
    ) VALUES (
      'res_seed_confirmed', 'TRP-KY0842', 'usr_traveler_1', 'prop_kyoto_kamo', 'rm_kamo_hinoki', 'rp_rm_kamo_hinoki_flex',
      $1::date, $2::date, 3, 1, 2, 85500, 0, 10260, 95760, 'USD',
      '{"source":"seed","nights":3}'::jsonb, 'FLEXIBLE_24H', 'CONFIRMED', 'High floor river view if available'
    ) ON CONFLICT DO NOTHING`,
    [d10, d13]
  );

  for (const stayDate of [d10, d11, d12]) {
    await rawQuery(
      `UPDATE room_inventory SET reserved_units = reserved_units + 1 WHERE room_type_id = 'rm_kamo_hinoki' AND stay_date = $1::date`,
      [stayDate]
    );
  }

  await rawQuery(
    `INSERT INTO reservation_guests (id, reservation_id, full_name, email, phone, is_primary)
     VALUES ('gst_seed_1', 'res_seed_confirmed', 'Maya Lin', 'traveler@tripsphere.local', '+1-415-555-0141', TRUE)
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO payments (id, reservation_id, provider, provider_intent_id, amount_cents, currency, status, card_last4, paid_at)
     VALUES ('pay_seed_1', 'res_seed_confirmed', 'tripsphere_sandbox', 'pi_seed_ky0842', 95760, 'USD', 'SUCCEEDED', '4242', NOW())
     ON CONFLICT DO NOTHING`
  );

  // Sample cancelled + refunded reservation for Support Desk / Traveler history
  const d20 = formatIsoDate(addUtcDays(baseUtc, 20));
  const d22 = formatIsoDate(addUtcDays(baseUtc, 22));
  await rawQuery(
    `INSERT INTO reservations (
      id, confirmation_code, traveler_id, property_id, room_type_id, rate_plan_id,
      check_in, check_out, nights, units, guests_count, subtotal_cents, discount_cents,
      tax_cents, total_cents, currency, pricing_breakdown, cancellation_policy, status,
      cancelled_at, cancellation_reason, cancellation_fee_cents
    ) VALUES (
      'res_seed_cancelled', 'TRP-LS4190', 'usr_traveler_1', 'prop_lisbon_chiado', 'rm_lisbon_tagus', 'rp_rm_lisbon_tagus_flex',
      $1::date, $2::date, 2, 1, 2, 37000, 0, 4440, 41440, 'USD',
      '{"source":"seed","nights":2}'::jsonb, 'FLEXIBLE_24H', 'CANCELLED',
      NOW() - INTERVAL '1 day', 'Flight rescheduled by traveler', 0
    ) ON CONFLICT DO NOTHING`,
    [d20, d22]
  );

  await rawQuery(
    `INSERT INTO reservation_guests (id, reservation_id, full_name, email, phone, is_primary)
     VALUES ('gst_seed_2', 'res_seed_cancelled', 'Maya Lin', 'traveler@tripsphere.local', '+1-415-555-0141', TRUE)
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO payments (id, reservation_id, provider, provider_intent_id, amount_cents, currency, status, card_last4, paid_at)
     VALUES ('pay_seed_2', 'res_seed_cancelled', 'tripsphere_sandbox', 'pi_seed_ls4190', 41440, 'USD', 'SUCCEEDED', '4242', NOW() - INTERVAL '2 days')
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO refunds (id, reservation_id, payment_id, amount_cents, currency, reason, status, initiated_by, provider_refund_id, completed_at)
     VALUES ('ref_seed_2', 'res_seed_cancelled', 'pay_seed_2', 41440, 'USD', 'Free cancellation within 24h window', 'SUCCEEDED', 'usr_traveler_1', 're_seed_ls4190', NOW() - INTERVAL '1 day')
     ON CONFLICT DO NOTHING`
  );

  // Sample pending payment reservation for Support Agent queue
  const d25 = formatIsoDate(addUtcDays(baseUtc, 25));
  const d27 = formatIsoDate(addUtcDays(baseUtc, 27));
  await rawQuery(
    `INSERT INTO reservations (
      id, confirmation_code, traveler_id, property_id, room_type_id, rate_plan_id,
      check_in, check_out, nights, units, guests_count, subtotal_cents, discount_cents,
      tax_cents, total_cents, currency, pricing_breakdown, cancellation_policy, status
    ) VALUES (
      'res_seed_pending', 'TRP-AM7721', 'usr_traveler_2', 'prop_amalfi_ravello', 'rm_amalfi_sea', 'rp_rm_amalfi_sea_flex',
      $1::date, $2::date, 2, 1, 2, 68000, 0, 8160, 76160, 'USD',
      '{"source":"seed","nights":2}'::jsonb, 'MODERATE_72H', 'PAYMENT_FAILED'
    ) ON CONFLICT DO NOTHING`,
    [d25, d27]
  );

  await rawQuery(
    `INSERT INTO reservation_guests (id, reservation_id, full_name, email, phone, is_primary)
     VALUES ('gst_seed_3', 'res_seed_pending', 'Liam OConnor', 'traveler2@tripsphere.local', '+1-415-555-0192', TRUE)
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO payments (id, reservation_id, provider, provider_intent_id, amount_cents, currency, status, card_last4, failure_reason)
     VALUES ('pay_seed_3', 'res_seed_pending', 'tripsphere_sandbox', 'pi_seed_am7721', 76160, 'USD', 'FAILED', '0002', 'Card declined by issuer (sandbox)')
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO notifications (id, user_id, reservation_id, channel, event_type, title, message, delivery_status)
     VALUES
      ('ntf_seed_1', 'usr_traveler_1', 'res_seed_confirmed', 'EMAIL', 'BOOKING_CONFIRMED', 'Booking confirmed: TRP-KY0842', 'Your stay at Kamo River Ryokan is confirmed.', 'SENT'),
      ('ntf_seed_2', 'usr_traveler_1', 'res_seed_cancelled', 'EMAIL', 'REFUND_SUCCEEDED', 'Refund issued: TRP-LS4190', 'Full refund of $414.40 processed for Casa Chiado Terrace.', 'SENT'),
      ('ntf_seed_3', 'usr_traveler_2', 'res_seed_pending', 'EMAIL', 'PAYMENT_FAILED', 'Payment declined: TRP-AM7721', 'Your card ending in 0002 was declined. Inventory was not locked.', 'SENT')
     ON CONFLICT DO NOTHING`
  );

  await rawQuery(
    `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, request_id, metadata)
     VALUES ('aud_seed_1', 'usr_admin_1', 'platform_admin', 'SYSTEM_SEED', 'platform', 'tripsphere', 'seed-init', '{"properties":5,"rooms":10}'::jsonb)
     ON CONFLICT DO NOTHING`
  );

  logger.info('Seeded TripSphere demo data');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => seedIfEmpty())
    .then(() => {
      logger.info('Seed finished');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err }, 'Seed failed');
      process.exit(1);
    });
}
