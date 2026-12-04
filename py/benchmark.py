"""Quick correctness and throughput benchmark for TripSphere pricing and ranking."""
from __future__ import annotations

import json
import time
from pathlib import Path

from app.pricing import PricingRequest, calculate_stay_price
from app.search import SearchRankRequest, rank_properties


def main() -> None:
    sample = json.loads((Path(__file__).parent / "sample_io.json").read_text(encoding="utf-8"))
    pricing_req = PricingRequest(**sample["sample_pricing_request"])
    rank_req = SearchRankRequest(**sample["sample_search_rank_request"])

    t0 = time.perf_counter()
    for _ in range(1000):
        res = calculate_stay_price(pricing_req)
    pricing_ms = (time.perf_counter() - t0) * 1000

    t1 = time.perf_counter()
    for _ in range(1000):
        ranked = rank_properties(rank_req)
    rank_ms = (time.perf_counter() - t1) * 1000

    print(f"1000x pricing quotes: {pricing_ms:.2f}ms (sample total={res.total_cents} {res.currency})")
    print(f"1000x search ranks:   {rank_ms:.2f}ms (top={ranked[0].property_id} score={ranked[0].score})")


if __name__ == "__main__":
    main()
