from datetime import date, datetime, timezone
from fastapi.testclient import TestClient

from app.main import app
from app.pricing import CancellationRequest, PricingRequest, calculate_cancellation, calculate_stay_price

client = TestClient(app)


def test_health_and_ready():
    r1 = client.get("/health")
    assert r1.status_code == 200
    assert r1.json()["status"] == "ok"
    r2 = client.get("/ready")
    assert r2.status_code == 200
    assert r2.json()["status"] == "ready"


def test_pricing_seasonal_weekend_occupancy_discounts_tax():
    # Fri Dec 18 + Sat Dec 19 (weekend 1.15x * peak 1.2x = 1.38x) + Sun Dec 20 + Mon Dec 21 (peak 1.2x)
    req = PricingRequest(
        check_in=date(2026, 12, 18),
        check_out=date(2026, 12, 22),
        units=1,
        guests_count=3,
        base_rate_cents=20000,
        included_guests=2,
        extra_guest_fee_cents=3000,
        weekend_multiplier_bps=11500,
        plan_discount_bps=500,
        tax_bps=1200,
        promo_code="TRIP10",
        seasonal_rules=[
            {
                "label": "Peak",
                "start_date": date(2026, 12, 15),
                "end_date": date(2026, 12, 31),
                "multiplier_bps": 12000,
            }
        ],
    )
    res = calculate_stay_price(req)
    assert res.nights == 4
    assert res.nightly_breakdown[0].is_weekend is True
    assert res.nightly_breakdown[0].occupancy_fee_cents == 3000
    assert res.length_of_stay_discount_cents > 0
    assert res.promo_discount_cents > 0
    assert res.total_cents == res.taxable_amount_cents + res.tax_cents


def test_pricing_invalid_dates_rejected():
    resp = client.post(
        "/pricing/quote",
        json={
            "check_in": "2026-12-20",
            "check_out": "2026-12-20",
            "base_rate_cents": 15000,
        },
    )
    assert resp.status_code == 422


def test_cancellation_timezone_boundary():
    # Property in Tokyo (UTC+9), check-in 2026-12-20 15:00 JST = 06:00 UTC.
    # Cancel at 2026-12-19 05:30 UTC => 24.5h before check-in => free under FLEXIBLE_24H.
    free_res = calculate_cancellation(
        CancellationRequest(
            policy="FLEXIBLE_24H",
            check_in=date(2026, 12, 20),
            check_in_time="15:00",
            property_timezone="Asia/Tokyo",
            cancelled_at=datetime(2026, 12, 19, 5, 30, tzinfo=timezone.utc),
            total_paid_cents=40000,
            first_night_gross_cents=15000,
        )
    )
    assert free_res.cancellation_fee_cents == 0
    assert free_res.refund_amount_cents == 40000

    # 2 hours later => 22.5h before check-in => first night penalty
    late_res = calculate_cancellation(
        CancellationRequest(
            policy="FLEXIBLE_24H",
            check_in=date(2026, 12, 20),
            check_in_time="15:00",
            property_timezone="Asia/Tokyo",
            cancelled_at=datetime(2026, 12, 19, 7, 30, tzinfo=timezone.utc),
            total_paid_cents=40000,
            first_night_gross_cents=15000,
        )
    )
    assert late_res.cancellation_fee_cents == 15000
    assert late_res.refund_amount_cents == 25000


def test_search_rank_and_analytics_endpoints():
    rank_resp = client.post(
        "/search/rank",
        json={
            "destination_lat": 35.0116,
            "destination_lng": 135.7681,
            "desired_amenities": ["wifi", "onsen"],
            "candidates": [
                {
                    "property_id": "p_soldout",
                    "name": "Sold Out Hotel",
                    "destination": "Kyoto",
                    "latitude": 35.01,
                    "longitude": 135.76,
                    "star_rating": 5,
                    "review_score": 4.9,
                    "review_count": 300,
                    "min_nightly_cents": 15000,
                    "available_units": 0,
                    "total_units": 5,
                    "amenities": ["wifi", "onsen"],
                },
                {
                    "property_id": "p_open",
                    "name": "Open Ryokan",
                    "destination": "Kyoto",
                    "latitude": 35.012,
                    "longitude": 135.769,
                    "star_rating": 4,
                    "review_score": 4.7,
                    "review_count": 120,
                    "min_nightly_cents": 19000,
                    "available_units": 3,
                    "total_units": 6,
                    "amenities": ["wifi", "onsen"],
                },
            ],
        },
    )
    assert rank_resp.status_code == 200
    ranked = rank_resp.json()["ranked"]
    assert ranked[0]["property_id"] == "p_open"

    analytics_resp = client.post(
        "/analytics/destinations",
        json={
            "records": [
                {
                    "destination": "Kyoto",
                    "country": "Japan",
                    "property_id": "p1",
                    "total_room_nights": 100,
                    "reserved_room_nights": 65,
                    "held_room_nights": 5,
                    "avg_nightly_cents": 22000,
                    "confirmed_revenue_cents": 1430000,
                }
            ]
        },
    )
    assert analytics_resp.status_code == 200
    data = analytics_resp.json()
    assert data[0]["occupancy_pct"] == 65.0
    assert data[0]["available_room_nights"] == 30
