from __future__ import annotations

import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.pricing import (
    CancellationRequest,
    CancellationResponse,
    PricingRequest,
    PricingResponse,
    calculate_cancellation,
    calculate_stay_price,
)
from app.search import (
    RANKING_ASSUMPTIONS,
    DestinationInventoryRecord,
    DestinationSummary,
    SearchRankRequest,
    aggregate_destination_analytics,
    rank_properties,
)

logger = logging.getLogger("tripsphere.py")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

app = FastAPI(
    title="TripSphere Pricing & Recommendation Service",
    version="1.0.0",
    description="Bounded FastAPI service for deterministic hotel pricing, cancellation fees, search ranking, and destination analytics.",
)

METRICS = {"requests_total": 0, "pricing_calls": 0, "search_calls": 0, "analytics_calls": 0}


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    req_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    started = time.perf_counter()
    METRICS["requests_total"] += 1
    response = await call_next(request)
    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
    response.headers["x-request-id"] = req_id
    logger.info("path=%s status=%s duration_ms=%s request_id=%s", request.url.path, response.status_code, elapsed_ms, req_id)
    return response


@app.exception_handler(ValueError)
async def handle_value_error(request: Request, exc: ValueError):
    return JSONResponse(status_code=400, content={"error": {"code": "VALIDATION_ERROR", "message": str(exc)}})


@app.get("/health")
def health():
    return {"status": "ok", "service": "tripsphere-py"}


@app.get("/ready")
def ready():
    return {"status": "ready", "service": "tripsphere-py", "metrics": METRICS}


@app.post("/pricing/quote", response_model=PricingResponse)
def quote_pricing(payload: PricingRequest):
    METRICS["pricing_calls"] += 1
    return calculate_stay_price(payload)


@app.post("/pricing/cancellation", response_model=CancellationResponse)
def quote_cancellation(payload: CancellationRequest):
    METRICS["pricing_calls"] += 1
    return calculate_cancellation(payload)


@app.post("/search/rank")
def search_rank(payload: SearchRankRequest):
    METRICS["search_calls"] += 1
    ranked = rank_properties(payload)
    return {"assumptions": RANKING_ASSUMPTIONS, "ranked": [r.model_dump() for r in ranked]}


class AnalyticsRequest(BaseModel):
    records: list[DestinationInventoryRecord]


@app.post("/analytics/destinations", response_model=list[DestinationSummary])
def destination_analytics(payload: AnalyticsRequest):
    METRICS["analytics_calls"] += 1
    return aggregate_destination_analytics(payload.records)
