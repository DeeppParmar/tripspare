import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { sweepAllExpiredHolds } from '../../services/consistencyEngine.js';
import { geocodeDestination } from '../../services/integrations.js';
import { quoteStayPrice, rankSearchCandidates, type SeasonalRule } from '../../services/pricingEngine.js';
import { addUtcDays, enumerateStayNights, formatIsoDate } from '../../utils/dates.js';
import { AppError, asyncHandler, sendOk } from '../../utils/errors.js';

export const catalogRouter = Router();

function defaultDates() {
  const now = new Date();
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return {
    checkIn: formatIsoDate(addUtcDays(base, 7)),
    checkOut: formatIsoDate(addUtcDays(base, 10)),
  };
}

catalogRouter.get(
  '/destinations',
  asyncHandler(async (req, res) => {
    const rows = await query<{
      destination: string;
      country: string;
      property_count: string;
      avg_lat: number;
      avg_lng: number;
      min_rate_cents: number;
    }>(
      `SELECT p.destination, p.country,
              COUNT(DISTINCT p.id)::text AS property_count,
              AVG(p.latitude) AS avg_lat,
              AVG(p.longitude) AS avg_lng,
              MIN(rt.base_rate_cents) AS min_rate_cents
       FROM properties p
       JOIN room_types rt ON rt.property_id = p.id AND rt.is_active = TRUE
       WHERE p.is_active = TRUE
       GROUP BY p.destination, p.country
       ORDER BY p.destination ASC`
    );
    sendOk(req, res, { destinations: rows.rows });
  })
);

catalogRouter.get(
  '/properties',
  asyncHandler(async (req, res) => {
    await sweepAllExpiredHolds();

    const defaults = defaultDates();
    const destination = String(req.query.destination ?? '').trim();
    const checkIn = String(req.query.checkIn ?? defaults.checkIn).trim();
    const checkOut = String(req.query.checkOut ?? defaults.checkOut).trim();
    const guests = Math.max(1, Math.min(12, Number(req.query.guests ?? 2) || 2));
    const maxPriceCents = req.query.maxPriceCents ? Number(req.query.maxPriceCents) : undefined;
    const minStars = req.query.minStars ? Number(req.query.minStars) : undefined;
    const policy = req.query.policy ? String(req.query.policy) : undefined;
    const amenitiesRaw = String(req.query.amenities ?? '').trim();
    const desiredAmenities = amenitiesRaw ? amenitiesRaw.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean) : [];
    const sortBy = String(req.query.sortBy ?? 'recommended');
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));

    const nights = enumerateStayNights(checkIn, checkOut);

    const propsRes = await query<{
      id: string;
      slug: string;
      name: string;
      destination: string;
      country: string;
      address: string;
      latitude: number;
      longitude: number;
      star_rating: number;
      review_score: string;
      review_count: number;
      description: string;
      amenities: string[];
      check_in_time: string;
      check_out_time: string;
      cancellation_policy: string;
      timezone: string;
    }>(
      `SELECT * FROM properties
       WHERE is_active = TRUE
         AND ($1 = '' OR LOWER(destination) LIKE '%' || LOWER($1) || '%' OR LOWER(name) LIKE '%' || LOWER($1) || '%' OR LOWER(country) LIKE '%' || LOWER($1) || '%')
         AND ($2::int IS NULL OR star_rating >= $2)
         AND ($3::text IS NULL OR cancellation_policy = $3)`,
      [destination, minStars ?? null, policy ?? null]
    );

    const roomsRes = await query<{
      id: string;
      property_id: string;
      name: string;
      max_guests: number;
      base_rate_cents: number;
      total_units: number;
    }>('SELECT id, property_id, name, max_guests, base_rate_cents, total_units FROM room_types WHERE is_active = TRUE');

    const invRes = await query<{
      room_type_id: string;
      min_avail: string;
      days_open: string;
    }>(
      `SELECT room_type_id,
              MIN(GREATEST(0, total_units - reserved_units - held_units))::text AS min_avail,
              COUNT(*)::text AS days_open
       FROM room_inventory
       WHERE stay_date >= $1::date AND stay_date < $2::date
       GROUP BY room_type_id`,
      [checkIn, checkOut]
    );

    const availMap = new Map<string, number>();
    for (const row of invRes.rows) {
      const openDays = Number(row.days_open);
      availMap.set(row.room_type_id, openDays >= nights.length ? Number(row.min_avail) : 0);
    }

    const enriched = propsRes.rows
      .map((p) => {
        const propRooms = roomsRes.rows.filter((r) => r.property_id === p.id && r.max_guests >= guests);
        const allRooms = roomsRes.rows.filter((r) => r.property_id === p.id);
        const candidateRooms = propRooms.length > 0 ? propRooms : allRooms;
        const minRate = candidateRooms.reduce((m, r) => Math.min(m, r.base_rate_cents), Infinity);
        const totalUnits = candidateRooms.reduce((s, r) => s + r.total_units, 0);
        const availUnits = candidateRooms.reduce((s, r) => s + (availMap.get(r.id) ?? 0), 0);
        const amenitiesArr = Array.isArray(p.amenities) ? p.amenities : [];

        return {
          ...p,
          reviewScore: Number(p.review_score),
          amenities: amenitiesArr,
          minNightlyCents: Number.isFinite(minRate) ? minRate : 0,
          availableUnits: propRooms.length > 0 ? availUnits : 0,
          totalUnits: Math.max(1, totalUnits),
        };
      })
      .filter((p) => {
        if (maxPriceCents && p.minNightlyCents > maxPriceCents) return false;
        if (desiredAmenities.length > 0) {
          const set = new Set(p.amenities.map((a) => a.toLowerCase()));
          if (!desiredAmenities.every((a) => set.has(a))) return false;
        }
        return true;
      });

    const center = destination ? await geocodeDestination(destination) : null;
    const { engine, ranked } = await rankSearchCandidates(
      enriched.map((p) => ({
        property_id: p.id,
        name: p.name,
        destination: p.destination,
        latitude: p.latitude,
        longitude: p.longitude,
        star_rating: p.star_rating,
        review_score: p.reviewScore,
        review_count: p.review_count,
        min_nightly_cents: Math.max(1, p.minNightlyCents),
        available_units: p.availableUnits,
        total_units: p.totalUnits,
        amenities: p.amenities,
      })),
      {
        destinationLat: center?.lat,
        destinationLng: center?.lng,
        desiredAmenities,
        sortBy,
      },
      req.requestId
    );

    const byId = new Map(enriched.map((p) => [p.id, p]));
    const ordered = ranked.map((r) => {
      const p = byId.get(r.property_id)!;
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        destination: p.destination,
        country: p.country,
        address: p.address,
        latitude: p.latitude,
        longitude: p.longitude,
        starRating: p.star_rating,
        reviewScore: p.reviewScore,
        reviewCount: p.review_count,
        description: p.description,
        amenities: p.amenities,
        cancellationPolicy: p.cancellation_policy,
        minNightlyCents: p.minNightlyCents,
        availableUnits: p.availableUnits,
        totalUnits: p.totalUnits,
        rankScore: r.score,
        distanceKm: r.distance_km,
      };
    });

    const total = ordered.length;
    const offset = (page - 1) * limit;
    const items = ordered.slice(offset, offset + limit);

    sendOk(req, res, {
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      filters: { destination, checkIn, checkOut, nights: nights.length, guests, sortBy },
      rankingEngine: engine,
    });
  })
);

catalogRouter.get(
  '/properties/:id',
  asyncHandler(async (req, res) => {
    await sweepAllExpiredHolds();

    const defaults = defaultDates();
    const checkIn = String(req.query.checkIn ?? defaults.checkIn).trim();
    const checkOut = String(req.query.checkOut ?? defaults.checkOut).trim();
    const guests = Math.max(1, Math.min(12, Number(req.query.guests ?? 2) || 2));
    const units = Math.max(1, Math.min(5, Number(req.query.units ?? 1) || 1));
    const promoCode = req.query.promoCode ? String(req.query.promoCode) : undefined;
    const nights = enumerateStayNights(checkIn, checkOut);

    const propRes = await query<Record<string, unknown>>(
      'SELECT * FROM properties WHERE (id = $1 OR slug = $1) AND is_active = TRUE',
      [req.params.id]
    );
    if (propRes.rowCount === 0) throw new AppError(404, 'PROPERTY_NOT_FOUND', 'Property not found');
    const prop = propRes.rows[0];

    const roomsRes = await query<{
      id: string;
      name: string;
      bed_config: string;
      max_guests: number;
      base_rate_cents: number;
      total_units: number;
      area_sqm: number;
      amenities: string[];
    }>('SELECT * FROM room_types WHERE property_id = $1 AND is_active = TRUE ORDER BY base_rate_cents ASC', [prop.id]);

    const plansRes = await query<{
      id: string;
      room_type_id: string;
      name: string;
      meal_plan: string;
      refundable: boolean;
      discount_bps: number;
      tax_bps: number;
      weekend_multiplier_bps: number;
      seasonal_rules: SeasonalRule[];
      extra_guest_fee_cents: number;
      included_guests: number;
    }>('SELECT * FROM rate_plans WHERE property_id = $1 AND is_active = TRUE', [prop.id]);

    const invRes = await query<{ room_type_id: string; min_avail: string; days_open: string }>(
      `SELECT room_type_id,
              MIN(GREATEST(0, total_units - reserved_units - held_units))::text AS min_avail,
              COUNT(*)::text AS days_open
       FROM room_inventory
       WHERE room_type_id = ANY($1::text[]) AND stay_date >= $2::date AND stay_date < $3::date
       GROUP BY room_type_id`,
      [roomsRes.rows.map((r) => r.id), checkIn, checkOut]
    );
    const availMap = new Map<string, number>();
    for (const r of invRes.rows) {
      availMap.set(r.room_type_id, Number(r.days_open) >= nights.length ? Number(r.min_avail) : 0);
    }

    const roomsWithQuotes = await Promise.all(
      roomsRes.rows.map(async (room) => {
        const roomPlans = plansRes.rows.filter((pl) => pl.room_type_id === room.id);
        const ratePlansWithQuote = await Promise.all(
          roomPlans.map(async (pl) => {
            const quote = await quoteStayPrice(
              {
                checkIn,
                checkOut,
                units,
                guestsCount: Math.min(guests, room.max_guests * units),
                baseRateCents: room.base_rate_cents,
                includedGuests: pl.included_guests,
                extraGuestFeeCents: pl.extra_guest_fee_cents,
                weekendMultiplierBps: pl.weekend_multiplier_bps,
                planDiscountBps: pl.discount_bps,
                taxBps: pl.tax_bps,
                promoCode,
                seasonalRules: Array.isArray(pl.seasonal_rules) ? pl.seasonal_rules : [],
              },
              req.requestId
            );
            return {
              id: pl.id,
              name: pl.name,
              mealPlan: pl.meal_plan,
              refundable: pl.refundable,
              discountBps: pl.discount_bps,
              taxBps: pl.tax_bps,
              quote,
            };
          })
        );

        return {
          id: room.id,
          name: room.name,
          bedConfig: room.bed_config,
          maxGuests: room.max_guests,
          baseRateCents: room.base_rate_cents,
          totalUnits: room.total_units,
          availableUnits: availMap.get(room.id) ?? 0,
          areaSqm: room.area_sqm,
          amenities: room.amenities,
          ratePlans: ratePlansWithQuote,
        };
      })
    );

    sendOk(req, res, {
      property: {
        id: prop.id,
        slug: prop.slug,
        name: prop.name,
        destination: prop.destination,
        country: prop.country,
        address: prop.address,
        latitude: prop.latitude,
        longitude: prop.longitude,
        starRating: prop.star_rating,
        reviewScore: Number(prop.review_score),
        reviewCount: prop.review_count,
        description: prop.description,
        amenities: prop.amenities,
        checkInTime: prop.check_in_time,
        checkOutTime: prop.check_out_time,
        cancellationPolicy: prop.cancellation_policy,
        timezone: prop.timezone,
      },
      stay: { checkIn, checkOut, nights: nights.length, guests, units },
      rooms: roomsWithQuotes,
    });
  })
);

const quoteSchema = z.object({
  roomTypeId: z.string().min(1),
  ratePlanId: z.string().min(1),
  checkIn: z.string(),
  checkOut: z.string(),
  units: z.number().int().min(1).max(5).default(1),
  guestsCount: z.number().int().min(1).max(12).default(2),
  promoCode: z.string().max(24).optional(),
});

catalogRouter.post(
  '/pricing/quote',
  asyncHandler(async (req, res) => {
    const parsed = quoteSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pricing quote payload', parsed.error.flatten());
    }
    enumerateStayNights(parsed.data.checkIn, parsed.data.checkOut);

    const roomRes = await query<{ base_rate_cents: number; max_guests: number }>(
      'SELECT base_rate_cents, max_guests FROM room_types WHERE id = $1',
      [parsed.data.roomTypeId]
    );
    const planRes = await query<{
      room_type_id: string;
      discount_bps: number;
      tax_bps: number;
      weekend_multiplier_bps: number;
      seasonal_rules: SeasonalRule[];
      extra_guest_fee_cents: number;
      included_guests: number;
    }>('SELECT * FROM rate_plans WHERE id = $1', [parsed.data.ratePlanId]);

    if (roomRes.rowCount === 0 || planRes.rowCount === 0 || planRes.rows[0].room_type_id !== parsed.data.roomTypeId) {
      throw new AppError(404, 'RATE_PLAN_NOT_FOUND', 'Room type or rate plan not found');
    }

    const room = roomRes.rows[0];
    if (parsed.data.guestsCount > room.max_guests * parsed.data.units) {
      throw new AppError(400, 'MAX_OCCUPANCY_EXCEEDED', 'Guests exceed room capacity');
    }

    const plan = planRes.rows[0];
    const quote = await quoteStayPrice(
      {
        checkIn: parsed.data.checkIn,
        checkOut: parsed.data.checkOut,
        units: parsed.data.units,
        guestsCount: parsed.data.guestsCount,
        baseRateCents: room.base_rate_cents,
        includedGuests: plan.included_guests,
        extraGuestFeeCents: plan.extra_guest_fee_cents,
        weekendMultiplierBps: plan.weekend_multiplier_bps,
        planDiscountBps: plan.discount_bps,
        taxBps: plan.tax_bps,
        promoCode: parsed.data.promoCode,
        seasonalRules: Array.isArray(plan.seasonal_rules) ? plan.seasonal_rules : [],
      },
      req.requestId
    );
    sendOk(req, res, quote);
  })
);
