import os

# Set before main.py loads: load_dotenv() never overrides existing variables, so
# the suite cannot use real keys from a developer's .env.
os.environ["GEMINI_API_KEY"] = "test"
os.environ["SERPAPI_KEY"] = "test"
os.environ["INTERNAL_API_KEY"] = "test-internal-key"

import pytest
from fastapi.testclient import TestClient

import llm
import main
import security


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    """Fresh rate limiter, and any un-mocked Gemini call fails instead of going out."""
    monkeypatch.setattr(security, "limiter", security.RateLimiter())

    async def blocked(*_):
        raise RuntimeError("tests must not call Gemini")

    monkeypatch.setattr(llm, "_generate", blocked)


@pytest.fixture
def anon():
    return TestClient(main.app)


@pytest.fixture
def client():
    return TestClient(main.app, headers={"X-Internal-API-Key": "test-internal-key"})
