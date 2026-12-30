"""Model fallback: a busy primary must not take the feature down."""

import asyncio

import pytest
from google.genai import errors

import llm

real_generate = llm._generate  # conftest replaces it for every test


def server_error(code):
    cls = errors.ServerError if code >= 500 else errors.ClientError
    return cls(code, {"error": {"message": "x", "status": "x"}})


@pytest.fixture
def calls(monkeypatch):
    """Models called, in order. Set calls.primary to an error to break the primary."""

    class Calls(list):
        primary = None

    calls = Calls()

    async def fake_call(model, timeout, contents, config):
        calls.append(model)
        if model == llm.GEMINI_MODEL and calls.primary:
            raise calls.primary
        return "ok"

    monkeypatch.setattr(llm, "_call", fake_call)
    monkeypatch.setattr(llm, "_primary_down_until", 0.0)
    return calls


def generate():
    return asyncio.run(real_generate("hi", None))


def test_primary_is_used_when_healthy(calls):
    assert generate() == ("ok", llm.GEMINI_MODEL)
    assert calls == [llm.GEMINI_MODEL]


@pytest.mark.parametrize("error", [server_error(503), server_error(429), TimeoutError()])
def test_overload_falls_back_then_skips_the_primary(calls, error):
    calls.primary = error
    assert generate() == ("ok", llm.FALLBACK_MODEL)
    assert generate() == ("ok", llm.FALLBACK_MODEL)
    assert calls == [llm.GEMINI_MODEL, llm.FALLBACK_MODEL, llm.FALLBACK_MODEL]


def test_primary_is_retried_after_the_cooldown(calls, monkeypatch):
    calls.primary = server_error(503)
    generate()
    calls.primary = None
    monkeypatch.setattr(llm, "_primary_down_until", 0.0)
    assert generate() == ("ok", llm.GEMINI_MODEL)


@pytest.mark.parametrize("code", [400, 402, 403])
def test_account_and_request_errors_do_not_fall_back(calls, code):
    calls.primary = server_error(code)
    with pytest.raises(errors.APIError):
        generate()
    assert calls == [llm.GEMINI_MODEL]
