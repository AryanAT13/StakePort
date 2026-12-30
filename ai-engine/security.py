"""
Edge protection for the AI engine: caller auth, rate limits and safe image fetch.
"""

from __future__ import annotations

import asyncio
import hmac
import ipaddress
import os
import socket
import time
from collections import defaultdict, deque
from io import BytesIO
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse
from PIL import Image

# --- internal auth ----------------------------------------------------------

API_KEY_HEADER = "X-Internal-API-Key"
CLIENT_ID_HEADER = "X-Client-Id"


def _key_matches(supplied: str, expected: str) -> bool:
    return hmac.compare_digest(supplied.encode(), expected.encode())


# --- rate limiting ----------------------------------------------------------

class RateLimiter:
    """Sliding one-minute window, held in memory.

    In memory is enough because Render runs exactly one worker. With more workers
    or instances each would count separately, and this would need Redis.
    """

    WINDOW = 60.0

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, limits: dict[str, int]) -> bool:
        """`limits` maps key -> max hits. All must have room, or none is charged."""
        now = self._clock()
        if len(self._hits) > 5_000:
            self._hits = defaultdict(
                deque, {k: q for k, q in self._hits.items() if q and q[-1] > now - self.WINDOW}
            )
        for key, limit in limits.items():
            hits = self._hits[key]
            while hits and hits[0] <= now - self.WINDOW:
                hits.popleft()
            if len(hits) >= limit:
                return False
        for key in limits:
            self._hits[key].append(now)
        return True


# path -> (per client per minute, everyone per minute)
LIMITS = {
    "/api/generate-desc": (6, 30),
    "/api/fair-value": (6, 20),       # each call spends a SerpAPI search
    "/api/risk-alignment": (20, 60),
    "/api/risk-score": (60, 300),     # no external calls
}

limiter = RateLimiter()


async def guard(request: Request, call_next):
    """Runs before the body is read, so rejected calls cost almost nothing."""
    path = request.url.path
    if path == "/health":
        return await call_next(request)

    expected = os.getenv("INTERNAL_API_KEY", "").strip()
    if not expected:
        # Fail closed: a forgotten env var must not leave the service open.
        return JSONResponse({"detail": "INTERNAL_API_KEY is not configured."}, 503)
    if not _key_matches(request.headers.get(API_KEY_HEADER, ""), expected):
        return JSONResponse({"detail": "Unauthorized."}, 401)

    if path in LIMITS:
        # Every request arrives from Vercel, so the IP is useless here. Next.js
        # sends an opaque per-visitor id, trusted because the key was valid.
        per_client, everyone = LIMITS[path]
        client = request.headers.get(CLIENT_ID_HEADER, "unknown")[:64]
        if not limiter.allow({f"{path}|{client}": per_client, path: everyone}):
            return JSONResponse(
                {"detail": "Too many requests. Try again in a minute."},
                429,
                headers={"Retry-After": "60"},
            )
    return await call_next(request)


# --- safe image fetch -------------------------------------------------------

ALLOWED_IMAGE_HOSTS = ("pinata.cloud", "mypinata.cloud", "ipfs.io", "dweb.link")
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_PIXELS = 50_000_000  # stops small files that unpack to gigabytes
MAX_REDIRECTS = 3
FETCH_TIMEOUT_SECONDS = 20


class ImageRejected(ValueError):
    """The image URL or its content broke a safety rule."""


def check_url(url: str) -> str:
    """Return the hostname if `url` is HTTPS on an allowed IPFS gateway."""
    try:
        parts = urlsplit(url)
        host, port = (parts.hostname or "").lower(), parts.port
    except ValueError:
        raise ImageRejected("Malformed image URL.")
    if parts.scheme != "https" or port not in (None, 443) or parts.username or parts.password:
        raise ImageRejected("Image URL must be plain HTTPS.")
    if not any(host == h or host.endswith("." + h) for h in ALLOWED_IMAGE_HOSTS):
        raise ImageRejected("Image host is not allowed.")
    return host


def is_public_ip(raw: str) -> bool:
    ip = ipaddress.ip_address(raw)
    return ip.is_global and not ip.is_multicast


async def _check_dns(host: str) -> None:
    """Second layer behind the allowlist: refuse hosts resolving to private space."""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        raise ImageRejected("Image host could not be resolved.")
    if not infos or not all(is_public_ip(info[4][0]) for info in infos):
        raise ImageRejected("Image host resolves to a private address.")


async def fetch_image(url: str, transport: httpx.AsyncBaseTransport | None = None) -> bytes:
    """Download an image. Every redirect hop is re-checked."""
    try:
        async with (
            asyncio.timeout(FETCH_TIMEOUT_SECONDS),  # total, so a slow drip can't hold us
            httpx.AsyncClient(timeout=10, trust_env=False, transport=transport) as client,
        ):
            for _ in range(MAX_REDIRECTS + 1):
                await _check_dns(check_url(url))
                async with client.stream("GET", url) as response:
                    if response.is_redirect:
                        url = urljoin(url, response.headers.get("location", ""))
                        continue
                    if response.status_code != 200:
                        raise ImageRejected("Image could not be downloaded.")
                    if not response.headers.get("content-type", "").lower().startswith("image/"):
                        raise ImageRejected("URL did not return an image.")
                    # Count decoded bytes: Content-Length can lie or be missing.
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body += chunk
                        if len(body) > MAX_IMAGE_BYTES:
                            raise ImageRejected("Image is larger than 10 MB.")
                    return bytes(body)
            raise ImageRejected("Too many redirects.")
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError):
        raise ImageRejected("Image could not be downloaded.")


def to_jpeg(raw: bytes) -> bytes:
    """Prove the bytes are a real image, then shrink it for Gemini. CPU-bound."""
    try:
        with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP", "GIF", "AVIF")) as img:
            # Size comes from the header, before any pixels are decoded.
            if img.width * img.height > MAX_IMAGE_PIXELS:
                raise ImageRejected("Image dimensions are too large.")
            img.draft("RGB", (1536, 1536))  # lets JPEGs decode at reduced size
            img.thumbnail((1536, 1536))
            out = BytesIO()
            img.convert("RGB").save(out, "JPEG", quality=88)
            return out.getvalue()
    except ImageRejected:
        raise
    except Exception:
        raise ImageRejected("File is not a readable image.")
