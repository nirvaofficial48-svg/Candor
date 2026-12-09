"""Fetch public datasets at a pinned revision into a local cache, verified by SHA-256.

Upstream data is never committed to this repository ("link and fetch, do not redistribute").
Cache: $CANDOR_BENCH_CACHE, default ~/.cache/candor-bench.
"""

from __future__ import annotations

import hashlib
import os
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Source:
    name: str
    url: str
    revision: str
    sha256: str
    license: str
    citation: str


def cache_dir() -> Path:
    return Path(os.environ.get("CANDOR_BENCH_CACHE", Path.home() / ".cache" / "candor-bench"))


def cache_path(src: Source) -> Path:
    return cache_dir() / f"{src.name}-{src.sha256[:16]}"


def _download(url: str) -> bytes:
    if not url.startswith("https://"):
        raise ValueError(f"refusing non-https download: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "candor-bench"})
    with urllib.request.urlopen(req, timeout=60) as resp:  # noqa: S310 - https enforced above
        data: bytes = resp.read()
    return data


def _check(src: Source, data: bytes) -> None:
    digest = hashlib.sha256(data).hexdigest()
    if digest != src.sha256:
        raise ValueError(f"{src.name}: sha256 mismatch (expected {src.sha256}, got {digest}); upstream file changed")


def fetch_text(src: Source) -> str:
    """Return the dataset file's text, downloading it once. Raises ValueError on a checksum mismatch."""
    path = cache_path(src)
    if path.exists():
        data = path.read_bytes()
        try:
            _check(src, data)
            return data.decode("utf-8")
        except ValueError:
            path.unlink()  # corrupt or stale cache: re-download below
    data = _download(src.url)
    _check(src, data)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)
    return data.decode("utf-8")
