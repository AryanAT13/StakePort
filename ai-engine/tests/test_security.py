import asyncio
import socket
import threading
import time
from io import BytesIO

import httpx
import pytest
from PIL import Image

import llm
import oracle
import security
from security import ImageRejected, RateLimiter

OK_URL = "https://gateway.pinata.cloud/ipfs/Qm123"
RISK = {"name": "x", "valuation": 1000}


def png(size=(8, 8)):
    out = BytesIO()
    Image.new("RGB", size, "red").save(out, "PNG")
    return out.getvalue()


def fetch(handler, url=OK_URL):
    return asyncio.run(security.fetch_image(url, httpx.MockTransport(handler)))


def respond(body=b"", status=200, **headers):
    headers = {k.replace("_", "-"): v for k, v in headers.items()}
    return lambda request: httpx.Response(status, content=body, headers=headers)


@pytest.fixture
def dns(monkeypatch):
    """Control what hostnames resolve to. No test touches the network."""
    def resolve_to(ip):
        async def fake(self, host, port, **_):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]
        monkeypatch.setattr(asyncio.BaseEventLoop, "getaddrinfo", fake)
    resolve_to("104.18.0.1")
    return resolve_to


# --- internal API key -------------------------------------------------------

PATHS = ["/api/generate-desc", "/api/fair-value", "/api/risk-score", "/api/risk-alignment"]


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize("key", [None, "", "wrong", "test-internal-ke", "test-internal-key2", "clé"])
def test_missing_or_wrong_key_is_rejected(anon, path, key):
    headers = {} if key is None else {"X-Internal-API-Key": key.encode()}
    assert anon.post(path, json=RISK, headers=headers).status_code == 401


def test_correct_key_is_accepted(client):
    assert client.post("/api/risk-score", json=RISK).status_code == 200


def test_health_is_public_and_docs_are_not(anon, client):
    assert anon.get("/health").status_code == 200
    assert anon.get("/openapi.json").status_code == 401
    assert client.get("/openapi.json").status_code == 404


@pytest.mark.parametrize("value", [None, "", "   "])
def test_unset_server_key_fails_closed(anon, monkeypatch, value):
    if value is None:
        monkeypatch.delenv("INTERNAL_API_KEY")
    else:
        monkeypatch.setenv("INTERNAL_API_KEY", value)
    for headers in ({}, {"X-Internal-API-Key": ""}, {"X-Internal-API-Key": "x"}):
        assert anon.post("/api/risk-score", json=RISK, headers=headers).status_code == 503


# --- rate limiting ----------------------------------------------------------

def test_per_client_limit_does_not_affect_others(client):
    limit = security.LIMITS["/api/risk-score"][0]
    a, b = {"X-Client-Id": "a"}, {"X-Client-Id": "b"}
    codes = [client.post("/api/risk-score", json=RISK, headers=a).status_code for _ in range(limit + 1)]
    assert codes == [200] * limit + [429]
    assert client.post("/api/risk-score", json=RISK, headers=b).status_code == 200


def test_global_limit_applies_across_clients(client, monkeypatch):
    monkeypatch.setitem(security.LIMITS, "/api/risk-score", (5, 7))
    codes = [client.post("/api/risk-score", json=RISK, headers={"X-Client-Id": str(i)}).status_code
             for i in range(8)]
    assert codes == [200] * 7 + [429]


def test_rejected_keys_do_not_use_up_the_limit(anon, client, monkeypatch):
    monkeypatch.setitem(security.LIMITS, "/api/risk-score", (1, 1))
    for _ in range(5):
        anon.post("/api/risk-score", json=RISK)
    assert client.post("/api/risk-score", json=RISK).status_code == 200


def test_window_slides_and_memory_is_bounded():
    now = [0.0]
    limiter = RateLimiter(clock=lambda: now[0])
    assert limiter.allow({"k": 1}) and not limiter.allow({"k": 1})
    now[0] = 61
    assert limiter.allow({"k": 1})
    for i in range(6000):
        limiter.allow({f"c{i}": 1})
    now[0] = 200
    limiter.allow({"k": 1})
    assert len(limiter._hits) < 10


# --- SSRF -------------------------------------------------------------------

@pytest.mark.parametrize("url", [
    "http://gateway.pinata.cloud/ipfs/x",           # not HTTPS
    "https://127.0.0.1/x", "https://localhost/x", "https://[::1]/x",
    "https://169.254.169.254/latest/meta-data/",    # cloud metadata
    "https://10.0.0.5/x", "https://192.168.1.1/x", "https://2130706433/x",
    "https://evil.com/x.png",
    "https://gateway.pinata.cloud.evil.com/x",      # look-alike suffix
    "https://evilpinata.cloud/x",
    "https://gateway.pinata.cloud@evil.com/x",      # userinfo trick
    "https://user:pw@gateway.pinata.cloud/x",
    "https://gateway.pinata.cloud:8443/x", "https://gateway.pinata.cloud:bad/x",
    "file:///etc/passwd", "gopher://ipfs.io/x", "//ipfs.io/x", "https://", "not a url",
])
def test_unsafe_urls_never_reach_the_network(client, monkeypatch, url):
    def explode(*_, **__):
        raise AssertionError("made a network call")
    monkeypatch.setattr(asyncio.BaseEventLoop, "getaddrinfo", explode)
    r = client.post("/api/generate-desc", json={"name": "x", "image_url": url})
    assert r.status_code == 422


@pytest.mark.parametrize("ip", [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.1", "169.254.169.254", "100.64.0.1",
    "0.0.0.0", "224.0.0.1", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
])
def test_allowed_host_resolving_to_private_ip_is_blocked(dns, ip):
    assert not security.is_public_ip(ip)
    dns(ip)
    with pytest.raises(ImageRejected, match="private"):
        fetch(respond(png(), content_type="image/png"))


@pytest.mark.parametrize("target", [
    "http://169.254.169.254/latest/meta-data/", "https://evil.com/x", "https://127.0.0.1/", "",
])
def test_redirects_are_rechecked(dns, target):
    seen = []

    def handler(request):
        seen.append(request.url.host)
        return httpx.Response(302, headers={"location": target})

    with pytest.raises(ImageRejected):
        fetch(handler)
    assert set(seen) == {"gateway.pinata.cloud"}


def test_redirect_between_allowed_gateways_works(dns):
    def handler(request):
        if request.url.host == "ipfs.io":
            return httpx.Response(301, headers={"location": "https://abc.ipfs.dweb.link/"})
        return httpx.Response(200, content=png(), headers={"content-type": "image/png"})
    assert fetch(handler, "https://ipfs.io/ipfs/abc") == png()


@pytest.mark.parametrize("ctype", ["text/html", "application/json", "", "application/octet-stream"])
def test_non_image_mime_is_rejected(dns, ctype):
    with pytest.raises(ImageRejected, match="did not return an image"):
        fetch(respond(png(), content_type=ctype))


def test_oversized_body_is_cut_off_mid_stream(dns):
    sent = []

    async def huge():
        for _ in range(30):
            sent.append(1)
            yield b"x" * 1_000_000

    with pytest.raises(ImageRejected, match="10 MB"):
        fetch(lambda r: httpx.Response(200, content=huge(), headers={"content-type": "image/png"}))
    assert len(sent) <= 12


def test_slow_drip_hits_the_total_timeout(dns, monkeypatch):
    monkeypatch.setattr(security, "FETCH_TIMEOUT_SECONDS", 0.2)

    async def drip():
        while True:
            await asyncio.sleep(0.05)
            yield b"x"

    with pytest.raises(ImageRejected):
        fetch(lambda r: httpx.Response(200, content=drip(), headers={"content-type": "image/png"}))


def test_to_jpeg_rejects_fakes_and_shrinks_real_images(monkeypatch):
    for fake in (b"<html>", b"", b"<svg xmlns='http://www.w3.org/2000/svg'/>", png()[:40]):
        with pytest.raises(ImageRejected):
            security.to_jpeg(fake)
    assert max(Image.open(BytesIO(security.to_jpeg(png((3000, 2000))))).size) == 1536
    monkeypatch.setattr(security, "MAX_IMAGE_PIXELS", 100)
    with pytest.raises(ImageRejected, match="dimensions"):
        security.to_jpeg(png((11, 10)))


def test_valid_image_reaches_gemini_as_jpeg(client, monkeypatch):
    got = {}

    async def fake_fetch(url):
        return png()

    async def fake_text(prompt, jpeg=None):
        got.update(prompt=prompt, jpeg=jpeg)
        return "A fine watch.", "gemini-3.5-flash-lite"

    monkeypatch.setattr(security, "fetch_image", fake_fetch)
    monkeypatch.setattr(llm, "generate_text", fake_text)
    r = client.post("/api/generate-desc", json={"name": "x", "short_desc": "y", "image_url": OK_URL})
    assert r.json() == {"description": "A fine watch.", "model": "gemini-3.5-flash-lite"}
    assert got["jpeg"].startswith(b"\xff\xd8")


# --- event loop -------------------------------------------------------------

def test_health_answers_while_sklearn_is_busy(monkeypatch):
    """Runs a real server loop: a blocked loop would delay /health too."""
    import main

    started = threading.Event()

    def slow_summarise(*_):
        started.set()
        time.sleep(1.0)
        return {}

    async def fake_json(prompt, schema):
        return oracle.Route(category="GENERAL")

    async def fake_search(*_):
        return []

    monkeypatch.setattr(oracle, "summarise", slow_summarise)
    monkeypatch.setattr(oracle, "search_listings", fake_search)
    monkeypatch.setattr(llm, "generate_json", fake_json)

    async def scenario():
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            slow = asyncio.create_task(c.post(
                "/api/fair-value", json={"name": "x"}, headers={"X-Internal-API-Key": "test-internal-key"}))
            while not started.is_set():
                await asyncio.sleep(0.01)
            t = time.perf_counter()
            assert (await c.get("/health")).status_code == 200
            elapsed = time.perf_counter() - t
            assert not slow.done()
            assert (await slow).status_code == 200
            return elapsed

    assert asyncio.run(scenario()) < 0.3
