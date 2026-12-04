from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, model_validator


def _round_cents(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _bps_apply(amount_cents: int, bps: int) -> int:
    return _round_cents((Decimal(amount_cents) * Decimal(bps)) / Decimal(10000))


class SeasonalRule(BaseModel):
    label: str = Field(min_length=1, max_length=64)
    start_date: date
    end_date: date
    multiplier_bps: int = Field(ge=5000, le=30000)

    @model_validator(mode="after")
    def validate_dates(self) -> "SeasonalRule":
        if self.end_date < self.start_date:
            raise ValueError("seasonal rule end_date must be >= start_date")
        return self


class PricingRequest(BaseModel):
    check_in: date
    check_out: date
    units: int = Field(default=1, ge=1, le=5)
    guests_count: int = Field(default=2, ge=1, le=12)
    base_rate_cents: int = Field(gt=0)
    included_guests: int = Field(default=2, ge=1, le=12)
    extra_guest_fee_cents: int = Field(default=0, ge=0)
    weekend_multiplier_bps: int = Field(default=11500, ge=5000, le=30000)
    plan_discount_bps: int = Field(default=0, ge=0, le=5000)
    tax_bps: int = Field(default=1200, ge=0, le=3000)
    promo_code: str | None = Field(default=None, max_length=24)
    seasonal_rules: list[SeasonalRule] = Field(default_factory=list)
    currency: str = Field(default="USD", min_length=3, max_length=3)

    @model_validator(mode="after")
    def validate_stay(self) -> "PricingRequest":
        if self.check_out <= self.check_in:
            raise ValueError("check_out must be strictly after check_in")
        if (self.check_out - self.check_in).days > 60:
            raise ValueError("maximum stay length is 60 nights")
        return self


class NightlyBreakdown(BaseModel):
    stay_date: date
    is_weekend: bool
    season_label: str | None
    multiplier_bps: int
    room_rate_cents: int
    occupancy_fee_cents: int
    night_total_cents: int


class PricingResponse(BaseModel):
    currency: str
    nights: int
    units: int
    subtotal_cents: int
    plan_discount_cents: int
    length_of_stay_discount_cents: int
    promo_discount_cents: int
    total_discount_cents: int
    taxable_amount_cents: int
    tax_cents: int
    total_cents: int
    effective_nightly_cents: int
    nightly_breakdown: list[NightlyBreakdown]


PROMO_BPS = {
    "TRIP10": 1000,
    "WEEKEND5": 500,
}


def calculate_stay_price(req: PricingRequest) -> PricingResponse:
    """Deterministic integer-cent stay pricing with seasonal, weekend, occupancy, discounts, and taxes."""
    nights = (req.check_out - req.check_in).days
    extra_guests = max(0, req.guests_count - req.included_guests)
    nightly_rows: list[NightlyBreakdown] = []
    subtotal_cents = 0

    for offset in range(nights):
        stay_day = req.check_in + timedelta(days=offset)
        is_weekend = stay_day.weekday() in (4, 5)
        multiplier_bps = req.weekend_multiplier_bps if is_weekend else 10000
        season_label: str | None = None

        for rule in req.seasonal_rules:
            if rule.start_date <= stay_day <= rule.end_date:
                # Apply the stronger seasonal multiplier if multiple overlap
                if rule.multiplier_bps != 10000:
                    multiplier_bps = _round_cents(
                        (Decimal(multiplier_bps) * Decimal(rule.multiplier_bps)) / Decimal(10000)
                    )
                    season_label = rule.label
                    break

        unit_room_cents = _bps_apply(req.base_rate_cents, multiplier_bps)
        room_rate_cents = unit_room_cents * req.units
        occupancy_fee_cents = extra_guests * req.extra_guest_fee_cents * req.units
        night_total_cents = room_rate_cents + occupancy_fee_cents
        subtotal_cents += night_total_cents

        nightly_rows.append(
            NightlyBreakdown(
                stay_date=stay_day,
                is_weekend=is_weekend,
                season_label=season_label,
                multiplier_bps=multiplier_bps,
                room_rate_cents=room_rate_cents,
                occupancy_fee_cents=occupancy_fee_cents,
                night_total_cents=night_total_cents,
            )
        )

    plan_discount_cents = _bps_apply(subtotal_cents, req.plan_discount_bps)
    after_plan = subtotal_cents - plan_discount_cents

    los_bps = 1000 if nights >= 7 else (500 if nights >= 4 else 0)
    length_of_stay_discount_cents = _bps_apply(after_plan, los_bps)
    after_los = after_plan - length_of_stay_discount_cents

    promo_key = req.promo_code.strip().upper() if req.promo_code else ""
    promo_bps = PROMO_BPS.get(promo_key, 0)
    promo_discount_cents = _bps_apply(after_los, promo_bps)

    total_discount_cents = plan_discount_cents + length_of_stay_discount_cents + promo_discount_cents
    taxable_amount_cents = max(0, subtotal_cents - total_discount_cents)
    tax_cents = _bps_apply(taxable_amount_cents, req.tax_bps)
    total_cents = taxable_amount_cents + tax_cents
    effective_nightly_cents = _round_cents(Decimal(total_cents) / Decimal(nights))

    return PricingResponse(
        currency=req.currency.upper(),
        nights=nights,
        units=req.units,
        subtotal_cents=subtotal_cents,
        plan_discount_cents=plan_discount_cents,
        length_of_stay_discount_cents=length_of_stay_discount_cents,
        promo_discount_cents=promo_discount_cents,
        total_discount_cents=total_discount_cents,
        taxable_amount_cents=taxable_amount_cents,
        tax_cents=tax_cents,
        total_cents=total_cents,
        effective_nightly_cents=effective_nightly_cents,
        nightly_breakdown=nightly_rows,
    )


class CancellationRequest(BaseModel):
    policy: Literal["FLEXIBLE_24H", "MODERATE_72H", "STRICT_NON_REFUNDABLE"]
    check_in: date
    check_in_time: str = Field(default="15:00", pattern=r"^\d{2}:\d{2}$")
    property_timezone: str = Field(default="UTC")
    cancelled_at: datetime
    total_paid_cents: int = Field(ge=0)
    first_night_gross_cents: int = Field(ge=0)
    refundable_rate_plan: bool = True
    support_override_full_refund: bool = False


class CancellationResponse(BaseModel):
    policy: str
    hours_before_checkin: float
    cancellation_fee_cents: int
    refund_amount_cents: int
    tier_applied: str


def calculate_cancellation(req: CancellationRequest) -> CancellationResponse:
    """Computes cancellation fee and refund amount respecting property timezone and check-in cutoff."""
    try:
        tz = ZoneInfo(req.property_timezone)
    except Exception:
        tz = timezone.utc

    hh, mm = [int(x) for x in req.check_in_time.split(":")]
    checkin_local = datetime(req.check_in.year, req.check_in.month, req.check_in.day, hh, mm, tzinfo=tz)
    cancelled_utc = (
        req.cancelled_at.replace(tzinfo=timezone.utc)
        if req.cancelled_at.tzinfo is None
        else req.cancelled_at.astimezone(timezone.utc)
    )
    hours_before = (checkin_local.astimezone(timezone.utc) - cancelled_utc).total_seconds() / 3600.0

    if req.support_override_full_refund:
        return CancellationResponse(
            policy=req.policy,
            hours_before_checkin=round(hours_before, 2),
            cancellation_fee_cents=0,
            refund_amount_cents=req.total_paid_cents,
            tier_applied="SUPPORT_OVERRIDE_FULL_REFUND",
        )

    if not req.refundable_rate_plan or req.policy == "STRICT_NON_REFUNDABLE":
        return CancellationResponse(
            policy=req.policy,
            hours_before_checkin=round(hours_before, 2),
            cancellation_fee_cents=req.total_paid_cents,
            refund_amount_cents=0,
            tier_applied="NON_REFUNDABLE",
        )

    if req.policy == "FLEXIBLE_24H":
        if hours_before >= 24.0:
            fee = 0
            tier = "FREE_CANCELLATION_24H"
        else:
            fee = min(req.total_paid_cents, req.first_night_gross_cents)
            tier = "LATE_CANCEL_FIRST_NIGHT"
    else:  # MODERATE_72H
        if hours_before >= 72.0:
            fee = 0
            tier = "FREE_CANCELLATION_72H"
        elif hours_before >= 24.0:
            fee = _bps_apply(req.total_paid_cents, 5000)
            tier = "MODERATE_50_PERCENT_FEE"
        else:
            fee = req.total_paid_cents
            tier = "LATE_CANCEL_FULL_CHARGE"

    refund = max(0, req.total_paid_cents - fee)
    return CancellationResponse(
        policy=req.policy,
        hours_before_checkin=round(hours_before, 2),
        cancellation_fee_cents=fee,
        refund_amount_cents=refund,
        tier_applied=tier,
    )
