"""Public sycophancy suites. Each is reported separately and never merged into one score (spec §6.3)."""

from __future__ import annotations

from candor_bench.datasets.public import beacon, elephant, parrot, sycobench600
from candor_bench.datasets.public.fetch import Source

SOURCES: dict[str, Source] = {
    "sycobench600": sycobench600.SOURCE,
    "parrot": parrot.SOURCE,
    "beacon": beacon.SOURCE,
}

__all__ = ["SOURCES", "Source", "beacon", "elephant", "parrot", "sycobench600"]
