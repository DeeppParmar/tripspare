from __future__ import annotations

import math
from pydantic import BaseModel, Field


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance between two coordinates in kilometers."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(min(1.0, a))), 2)


class PropertyCandidate(BaseModel):
    property_id: str
    name: str
    destination: str
    latitude: float
    longitude: float
    star_rating: int = Field(ge=1, le=5)
    review_score: float = Field(ge=0.0, le=5.0)
    review_count: int = Field(ge=0)
    min_nightly_cents: int = Field(gt=0)
    available_units: int = Field(ge=0)
    total_units: int = Field(ge=1)
    amenities: list[str] = Field(default_factory=list)


class SearchRankRequest(BaseModel):
    destination_lat: float | None = None
    destination_lng: float | None = None
    desired_amenities: list[str] = Field(default_factory=list)
    max_nightly_cents: int | None = Field(default=None, gt=0)
    sort_by: str = Field(default="recommended")
    candidates: list[PropertyCandidate] = Field(default_factory=list)


class RankedProperty(BaseModel):
    property_id: str
    score: float
    distance_km: float | None
    price_score: float
    quality_score: float
    availability_score: float
    amenity_score: float
    proximity_score: float


RANKING_ASSUMPTIONS = {
    "weights": {
        "price_competitiveness": 0.30,
        "quality_and_reviews": 0.30,
        "availability_depth": 0.20,
        "amenity_match": 0.10,
        "proximity_to_center": 0.10,
    },
    "notes": [
        "Sold-out properties (available_units == 0) are ranked below available properties.",
        "Review score confidence scales smoothly with log1p(review_count) up to 200 reviews.",
        "Price competitiveness compares each property min_nightly_cents against candidate median.",
    ],
}


def rank_properties(req: SearchRankRequest) -> list[RankedProperty]:
    if not req.candidates:
        return []

    rates = sorted(c.min_nightly_cents for c in req.candidates)
    median_rate = rates[len(rates) // 2]
    desired = {a.strip().lower() for a in req.desired_amenities if a.strip()}
    results: list[RankedProperty] = []

    for c in req.candidates:
        # Price score: cheaper than median gets closer to 1.0, more expensive decays cleanly
        ratio = median_rate / max(1, c.min_nightly_cents)
        price_score = min(1.0, max(0.1, ratio / 1.5))

        # Quality score: review_score normalized + confidence factor
        confidence = min(1.0, math.log1p(c.review_count) / math.log1p(200))
        quality_score = (c.review_score / 5.0) * (0.65 + 0.35 * confidence)

        # Availability depth: 0 if sold out, else ratio of available/total with floor
        avail_score = 0.0 if c.available_units == 0 else min(1.0, 0.3 + 0.7 * (c.available_units / c.total_units))

        # Amenity match
        prop_amenities = {a.strip().lower() for a in c.amenities}
        amenity_score = 1.0 if not desired else len(desired & prop_amenities) / len(desired)

        # Proximity score
        dist_km: float | None = None
        if req.destination_lat is not None and req.destination_lng is not None:
            dist_km = haversine_km(req.destination_lat, req.destination_lng, c.latitude, c.longitude)
            proximity_score = max(0.05, 1.0 / (1.0 + dist_km / 6.0))
        else:
            proximity_score = 0.8

        composite = (
            0.30 * price_score
            + 0.30 * quality_score
            + 0.20 * avail_score
            + 0.10 * amenity_score
            + 0.10 * proximity_score
        )
        if c.available_units == 0:
            composite *= 0.25

        results.append(
            RankedProperty(
                property_id=c.property_id,
                score=round(composite, 4),
                distance_km=dist_km,
                price_score=round(price_score, 3),
                quality_score=round(quality_score, 3),
                availability_score=round(avail_score, 3),
                amenity_score=round(amenity_score, 3),
                proximity_score=round(proximity_score, 3),
            )
        )

    if req.sort_by == "price_asc":
        by_id = {c.property_id: c for c in req.candidates}
        results.sort(key=lambda r: (by_id[r.property_id].available_units == 0, by_id[r.property_id].min_nightly_cents))
    elif req.sort_by == "price_desc":
        by_id = {c.property_id: c for c in req.candidates}
        results.sort(key=lambda r: (by_id[r.property_id].available_units == 0, -by_id[r.property_id].min_nightly_cents))
    elif req.sort_by == "rating":
        by_id = {c.property_id: c for c in req.candidates}
        results.sort(key=lambda r: (-by_id[r.property_id].review_score, -r.score))
    else:
        results.sort(key=lambda r: -r.score)

    return results


class DestinationInventoryRecord(BaseModel):
    destination: str
    country: str
    property_id: str
    total_room_nights: int = Field(ge=0)
    reserved_room_nights: int = Field(ge=0)
    held_room_nights: int = Field(ge=0)
    avg_nightly_cents: int = Field(ge=0)
    confirmed_revenue_cents: int = Field(ge=0)


class DestinationSummary(BaseModel):
    destination: str
    country: str
    property_count: int
    total_room_nights: int
    available_room_nights: int
    occupancy_pct: float
    adr_cents: int
    confirmed_revenue_cents: int
    demand_index: float


def aggregate_destination_analytics(records: list[DestinationInventoryRecord]) -> list[DestinationSummary]:
    grouped: dict[tuple[str, str], list[DestinationInventoryRecord]] = {}
    for rec in records:
        grouped.setdefault((rec.destination, rec.country), []).append(rec)

    summaries: list[DestinationSummary] = []
    for (dest, country), rows in grouped.items():
        total_rn = sum(r.total_room_nights for r in rows)
        reserved_rn = sum(r.reserved_room_nights for r in rows)
        held_rn = sum(r.held_room_nights for r in rows)
        available_rn = max(0, total_rn - reserved_rn - held_rn)
        occupancy_pct = round((reserved_rn / total_rn) * 100, 1) if total_rn > 0 else 0.0
        adr_cents = round(sum(r.avg_nightly_cents for r in rows) / len(rows)) if rows else 0
        rev_cents = sum(r.confirmed_revenue_cents for r in rows)
        demand_index = round(min(100.0, ((reserved_rn + held_rn * 0.5) / max(1, total_rn)) * 100.0 + len(rows) * 4.0), 1)
        summaries.append(
            DestinationSummary(
                destination=dest,
                country=country,
                property_count=len(rows),
                total_room_nights=total_rn,
                available_room_nights=available_rn,
                occupancy_pct=occupancy_pct,
                adr_cents=adr_cents,
                confirmed_revenue_cents=rev_cents,
                demand_index=demand_index,
            )
        )

    summaries.sort(key=lambda s: -s.demand_index)
    return summaries
