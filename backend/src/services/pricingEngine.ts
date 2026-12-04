import { env } from '../config/env.js';
import { appMetrics } from '../utils/metrics.js';
import { addUtcDays, formatIsoDate, parseIsoDate } from '../utils/dates.js';

export interface SeasonalRule {
  label: string;
  start_date: string;
  end_date: string;
  multiplier_bps: number;
}

export interface StayPricingInput {
  checkIn: string;
  checkOut: string;
  units: number;
  guestsCount: number;
  baseRateCents: number;
  includedGuests: number;
  extraGuestFeeCents: number;
  weekendMultiplierBps: number;
  planDiscountBps: number;
  taxBps: number;
  promoCode?: string | null;
  seasonalRules: SeasonalRule[];
  currency?: string;
}

export interface NightlyBreakdown {
  stay_date: string;
  is_weekend: boolean;
  season_label: string | null;
  multiplier_bps: number;
  room_rate_cents: number;
  occupancy_fee_cents: number;
  night_total_cents: number;
}

export interface StayPricingResult {
  currency: string;
  nights: number;
  units: number;
  subtotal_cents: number;
  plan_discount_cents: number;
  length_of_stay_discount_cents: number;
  promo_discount_cents: number;
  total_discount_cents: number;
  taxable_amount_cents: number;
  tax_cents: number;
  total_cents: number;
  effective_nightly_cents: number;
  nightly_breakdown: NightlyBreakdown[];
  engine: 'fastapi' | 'ts_fallback';
}

export interface CancellationQuoteInput {
  policy: 'FLEXIBLE_24H' | 'MODERATE_72H' | 'STRICT_NON_REFUNDABLE';
  checkIn: string;
  checkInTime: string;
  propertyTimezone: string;
  cancelledAtIso: string;
  totalPaidCents: number;
  firstNightGrossCents: number;
  refundableRatePlan: boolean;
  supportOverrideFullRefund?: boolean;
}

export interface CancellationQuoteResult {
  policy: string;
  hours_before_checkin: number;
  cancellation_fee_cents: number;
  refund_amount_cents: number;
  tier_applied: string;
  engine: 'fastapi' | 'ts_fallback';
}

const PROMO_BPS: Record<string, number> = {
  TRIP10: 1000,
  WEEKEND5: 500,
};

function applyBps(amountCents: number, bps: number): number {
  return Math.round((amountCents * bps) / 10000);
}

async function callPythonService<T>(path: string, body: unknown, requestId?: string): Promise<T | null> {
  if (!env.pyServiceUrl) return null;
  const url = `${env.pyServiceUrl.replace(/\/$/, '')}${path}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(requestId ? { 'x-request-id': requestId } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (resp.ok) {
        return (await resp.json()) as T;
      }
      if (resp.status < 500) return null;
    } catch {
      // retry once on transient failure
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export function calculateStayPriceLocal(input: StayPricingInput): StayPricingResult {
  const start = parseIsoDate(input.checkIn, 'checkIn');
  const end = parseIsoDate(input.checkOut, 'checkOut');
  const nights = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  const extraGuests = Math.max(0, input.guestsCount - input.includedGuests);

  const nightly: NightlyBreakdown[] = [];
  let subtotal = 0;

  for (let i = 0; i < nights; i++) {
    const dt = addUtcDays(start, i);
    const stayDate = formatIsoDate(dt);
    const dow = dt.getUTCDay(); // 5 = Fri, 6 = Sat
    const isWeekend = dow === 5 || dow === 6;
    let multiplierBps = isWeekend ? input.weekendMultiplierBps : 10000;
    let seasonLabel: string | null = null;

    for (const rule of input.seasonalRules) {
      if (stayDate >= rule.start_date && stayDate <= rule.end_date && rule.multiplier_bps !== 10000) {
        multiplierBps = Math.round((multiplierBps * rule.multiplier_bps) / 10000);
        seasonLabel = rule.label;
        break;
      }
    }

    const roomRate = applyBps(input.baseRateCents, multiplierBps) * input.units;
    const occFee = extraGuests * input.extraGuestFeeCents * input.units;
    const nightTotal = roomRate + occFee;
    subtotal += nightTotal;

    nightly.push({
      stay_date: stayDate,
      is_weekend: isWeekend,
      season_label: seasonLabel,
      multiplier_bps: multiplierBps,
      room_rate_cents: roomRate,
      occupancy_fee_cents: occFee,
      night_total_cents: nightTotal,
    });
  }

  const planDiscount = applyBps(subtotal, input.planDiscountBps);
  const afterPlan = subtotal - planDiscount;
  const losBps = nights >= 7 ? 1000 : nights >= 4 ? 500 : 0;
  const losDiscount = applyBps(afterPlan, losBps);
  const afterLos = afterPlan - losDiscount;
  const promoKey = input.promoCode?.trim().toUpperCase() || '';
  const promoDiscount = applyBps(afterLos, PROMO_BPS[promoKey] ?? 0);

  const totalDiscount = planDiscount + losDiscount + promoDiscount;
  const taxable = Math.max(0, subtotal - totalDiscount);
  const tax = applyBps(taxable, input.taxBps);
  const total = taxable + tax;

  return {
    currency: (input.currency ?? 'USD').toUpperCase(),
    nights,
    units: input.units,
    subtotal_cents: subtotal,
    plan_discount_cents: planDiscount,
    length_of_stay_discount_cents: losDiscount,
    promo_discount_cents: promoDiscount,
    total_discount_cents: totalDiscount,
    taxable_amount_cents: taxable,
    tax_cents: tax,
    total_cents: total,
    effective_nightly_cents: Math.round(total / nights),
    nightly_breakdown: nightly,
    engine: 'ts_fallback',
  };
}

export async function quoteStayPrice(
  input: StayPricingInput,
  requestId?: string
): Promise<StayPricingResult> {
  const remote = await callPythonService<Omit<StayPricingResult, 'engine'>>(
    '/pricing/quote',
    {
      check_in: input.checkIn,
      check_out: input.checkOut,
      units: input.units,
      guests_count: input.guestsCount,
      base_rate_cents: input.baseRateCents,
      included_guests: input.includedGuests,
      extra_guest_fee_cents: input.extraGuestFeeCents,
      weekend_multiplier_bps: input.weekendMultiplierBps,
      plan_discount_bps: input.planDiscountBps,
      tax_bps: input.taxBps,
      promo_code: input.promoCode || null,
      seasonal_rules: input.seasonalRules,
      currency: input.currency ?? 'USD',
    },
    requestId
  );

  if (remote) {
    return { ...remote, engine: 'fastapi' };
  }
  return calculateStayPriceLocal(input);
}

function getTimezoneOffsetMs(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(date);
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const asUtc = Date.UTC(map.year, map.month - 1, map.day, map.hour === 24 ? 0 : map.hour, map.minute, map.second);
    return asUtc - date.getTime();
  } catch {
    return 0;
  }
}

export function calculateCancellationLocal(input: CancellationQuoteInput): CancellationQuoteResult {
  const [y, m, d] = input.checkIn.split('-').map(Number);
  const [hh, mm] = input.checkInTime.split(':').map(Number);
  const naiveUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  const offset = getTimezoneOffsetMs(naiveUtc, input.propertyTimezone);
  const checkinUtcMs = naiveUtc.getTime() - offset;
  const cancelledMs = new Date(input.cancelledAtIso).getTime();
  const hoursBefore = Number(((checkinUtcMs - cancelledMs) / 3_600_000).toFixed(2));

  if (input.supportOverrideFullRefund) {
    return {
      policy: input.policy,
      hours_before_checkin: hoursBefore,
      cancellation_fee_cents: 0,
      refund_amount_cents: input.totalPaidCents,
      tier_applied: 'SUPPORT_OVERRIDE_FULL_REFUND',
      engine: 'ts_fallback',
    };
  }

  if (!input.refundableRatePlan || input.policy === 'STRICT_NON_REFUNDABLE') {
    return {
      policy: input.policy,
      hours_before_checkin: hoursBefore,
      cancellation_fee_cents: input.totalPaidCents,
      refund_amount_cents: 0,
      tier_applied: 'NON_REFUNDABLE',
      engine: 'ts_fallback',
    };
  }

  let fee = 0;
  let tier = 'FREE_CANCELLATION';
  if (input.policy === 'FLEXIBLE_24H') {
    if (hoursBefore >= 24) {
      fee = 0;
      tier = 'FREE_CANCELLATION_24H';
    } else {
      fee = Math.min(input.totalPaidCents, input.firstNightGrossCents);
      tier = 'LATE_CANCEL_FIRST_NIGHT';
    }
  } else {
    if (hoursBefore >= 72) {
      fee = 0;
      tier = 'FREE_CANCELLATION_72H';
    } else if (hoursBefore >= 24) {
      fee = applyBps(input.totalPaidCents, 5000);
      tier = 'MODERATE_50_PERCENT_FEE';
    } else {
      fee = input.totalPaidCents;
      tier = 'LATE_CANCEL_FULL_CHARGE';
    }
  }

  return {
    policy: input.policy,
    hours_before_checkin: hoursBefore,
    cancellation_fee_cents: fee,
    refund_amount_cents: Math.max(0, input.totalPaidCents - fee),
    tier_applied: tier,
    engine: 'ts_fallback',
  };
}

export async function quoteCancellation(
  input: CancellationQuoteInput,
  requestId?: string
): Promise<CancellationQuoteResult> {
  const remote = await callPythonService<Omit<CancellationQuoteResult, 'engine'>>(
    '/pricing/cancellation',
    {
      policy: input.policy,
      check_in: input.checkIn,
      check_in_time: input.checkInTime,
      property_timezone: input.propertyTimezone,
      cancelled_at: input.cancelledAtIso,
      total_paid_cents: input.totalPaidCents,
      first_night_gross_cents: input.firstNightGrossCents,
      refundable_rate_plan: input.refundableRatePlan,
      support_override_full_refund: Boolean(input.supportOverrideFullRefund),
    },
    requestId
  );
  if (remote) return { ...remote, engine: 'fastapi' };
  return calculateCancellationLocal(input);
}

export interface SearchRankCandidate {
  property_id: string;
  name: string;
  destination: string;
  latitude: number;
  longitude: number;
  star_rating: number;
  review_score: number;
  review_count: number;
  min_nightly_cents: number;
  available_units: number;
  total_units: number;
  amenities: string[];
}

export interface RankedCandidateResult {
  property_id: string;
  score: number;
  distance_km: number | null;
}

export async function rankSearchCandidates(
  candidates: SearchRankCandidate[],
  opts: { destinationLat?: number; destinationLng?: number; desiredAmenities?: string[]; sortBy?: string },
  requestId?: string
): Promise<{ engine: 'fastapi' | 'ts_fallback'; ranked: RankedCandidateResult[] }> {
  const remote = await callPythonService<{ ranked: RankedCandidateResult[] }>(
    '/search/rank',
    {
      destination_lat: opts.destinationLat ?? null,
      destination_lng: opts.destinationLng ?? null,
      desired_amenities: opts.desiredAmenities ?? [],
      sort_by: opts.sortBy ?? 'recommended',
      candidates,
    },
    requestId
  );
  if (remote?.ranked) {
    return { engine: 'fastapi', ranked: remote.ranked };
  }

  // Deterministic TypeScript fallback matching Python weights
  if (candidates.length === 0) return { engine: 'ts_fallback', ranked: [] };
  const rates = [...candidates].map((c) => c.min_nightly_cents).sort((a, b) => a - b);
  const median = rates[Math.floor(rates.length / 2)] || 20000;
  const desired = new Set((opts.desiredAmenities ?? []).map((a) => a.toLowerCase()));

  const scored = candidates.map((c) => {
    const priceScore = Math.min(1, Math.max(0.1, median / Math.max(1, c.min_nightly_cents) / 1.5));
    const conf = Math.min(1, Math.log1p(c.review_count) / Math.log1p(200));
    const qualityScore = (c.review_score / 5) * (0.65 + 0.35 * conf);
    const availScore = c.available_units === 0 ? 0 : Math.min(1, 0.3 + 0.7 * (c.available_units / c.total_units));
    const propAm = new Set(c.amenities.map((a) => a.toLowerCase()));
    const amScore = desired.size === 0 ? 1 : [...desired].filter((a) => propAm.has(a)).length / desired.size;
    let distKm: number | null = null;
    let proxScore = 0.8;
    if (opts.destinationLat !== undefined && opts.destinationLng !== undefined) {
      const r = 6371;
      const dLat = ((c.latitude - opts.destinationLat) * Math.PI) / 180;
      const dLon = ((c.longitude - opts.destinationLng) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((opts.destinationLat * Math.PI) / 180) *
          Math.cos((c.latitude * Math.PI) / 180) *
          Math.sin(dLon / 2) ** 2;
      distKm = Number((2 * r * Math.asin(Math.sqrt(Math.min(1, a)))).toFixed(2));
      proxScore = Math.max(0.05, 1 / (1 + distKm / 6));
    }
    let score = 0.3 * priceScore + 0.3 * qualityScore + 0.2 * availScore + 0.1 * amScore + 0.1 * proxScore;
    if (c.available_units === 0) score *= 0.25;
    return { property_id: c.property_id, score: Number(score.toFixed(4)), distance_km: distKm };
  });

  const byId = new Map(candidates.map((c) => [c.property_id, c]));
  if (opts.sortBy === 'price_asc') {
    scored.sort(
      (a, b) =>
        Number(byId.get(a.property_id)!.available_units === 0) -
          Number(byId.get(b.property_id)!.available_units === 0) ||
        byId.get(a.property_id)!.min_nightly_cents - byId.get(b.property_id)!.min_nightly_cents
    );
  } else if (opts.sortBy === 'price_desc') {
    scored.sort(
      (a, b) =>
        Number(byId.get(a.property_id)!.available_units === 0) -
          Number(byId.get(b.property_id)!.available_units === 0) ||
        byId.get(b.property_id)!.min_nightly_cents - byId.get(a.property_id)!.min_nightly_cents
    );
  } else if (opts.sortBy === 'rating') {
    scored.sort((a, b) => byId.get(b.property_id)!.review_score - byId.get(a.property_id)!.review_score);
  } else {
    scored.sort((a, b) => b.score - a.score);
  }

  return { engine: 'ts_fallback', ranked: scored };
}

export interface DestinationAnalyticsRow {
  destination: string;
  country: string;
  property_count: number;
  total_room_nights: number;
  available_room_nights: number;
  occupancy_pct: number;
  adr_cents: number;
  confirmed_revenue_cents: number;
  demand_index: number;
}

export async function computeDestinationAnalytics(
  records: Array<{
    destination: string;
    country: string;
    property_id: string;
    total_room_nights: number;
    reserved_room_nights: number;
    held_room_nights: number;
    avg_nightly_cents: number;
    confirmed_revenue_cents: number;
  }>,
  requestId?: string
): Promise<{ engine: 'fastapi' | 'ts_fallback'; destinations: DestinationAnalyticsRow[] }> {
  const remote = await callPythonService<DestinationAnalyticsRow[]>(
    '/analytics/destinations',
    { records },
    requestId
  );
  if (Array.isArray(remote)) {
    return { engine: 'fastapi', destinations: remote };
  }

  appMetrics.requestsTotal += 0;
  const grouped = new Map<string, typeof records>();
  for (const r of records) {
    const key = `${r.destination}::${r.country}`;
    const arr = grouped.get(key) ?? [];
    arr.push(r);
    grouped.set(key, arr);
  }

  const out: DestinationAnalyticsRow[] = [];
  for (const [, rows] of grouped) {
    const totalRn = rows.reduce((s, r) => s + r.total_room_nights, 0);
    const reservedRn = rows.reduce((s, r) => s + r.reserved_room_nights, 0);
    const heldRn = rows.reduce((s, r) => s + r.held_room_nights, 0);
    const availRn = Math.max(0, totalRn - reservedRn - heldRn);
    const occPct = totalRn > 0 ? Number(((reservedRn / totalRn) * 100).toFixed(1)) : 0;
    const adr = rows.length > 0 ? Math.round(rows.reduce((s, r) => s + r.avg_nightly_cents, 0) / rows.length) : 0;
    const rev = rows.reduce((s, r) => s + r.confirmed_revenue_cents, 0);
    const demand = Number(
      Math.min(100, ((reservedRn + heldRn * 0.5) / Math.max(1, totalRn)) * 100 + rows.length * 4).toFixed(1)
    );
    out.push({
      destination: rows[0].destination,
      country: rows[0].country,
      property_count: rows.length,
      total_room_nights: totalRn,
      available_room_nights: availRn,
      occupancy_pct: occPct,
      adr_cents: adr,
      confirmed_revenue_cents: rev,
      demand_index: demand,
    });
  }
  out.sort((a, b) => b.demand_index - a.demand_index);
  return { engine: 'ts_fallback', destinations: out };
}
