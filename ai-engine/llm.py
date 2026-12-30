"""Thin async wrapper around Gemini."""

import asyncio
import logging
import os
import time
from functools import lru_cache
from typing import TypeVar

from google import genai
from google.genai import errors, types
from pydantic import BaseModel

log = logging.getLogger("stakeport.llm")

GEMINI_MODEL = "gemini-3.8-flash"
# Used only while the primary is overloaded or over quota (free-tier keys get a
# small daily cap per model). New models regularly answer "503 high demand", or
# accept the request and hang. A Lite model on purpose: the
# other full-size Flash models were congested at the same time, Lite was not, and
# on real listings it filtered almost identically (median within 0.3%).
FALLBACK_MODEL = "gemini-3.5-flash-lite"
# The web app gives up after 100s, and a fair value needs two calls plus a search.
PRIMARY_TIMEOUT = 15
FALLBACK_TIMEOUT = 30
# After the primary fails, skip it for this long instead of waiting on it again.
COOLDOWN_SECONDS = 60

T = TypeVar("T", bound=BaseModel)


@lru_cache
def _client() -> genai.Client:
    # Created on first use so the module imports (and tests run) without a key.
    # One attempt per model: the SDK's own retries would use up the whole timeout.
    return genai.Client(
        api_key=os.environ["GEMINI_API_KEY"],
        http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1)),
    )


def describe_error(e: Exception) -> str:
    """Safe to log: type and HTTP status, never the message (it can echo input).
    A 402 from Gemini means the account is out of prepaid credits."""
    code = getattr(e, "code", None)
    return f"{type(e).__name__} {code}" if code else str(e) if type(e) is RuntimeError else type(e).__name__


async def _call(model: str, timeout: float, contents, config) -> str:
    async with asyncio.timeout(timeout):
        result = await _client().aio.models.generate_content(
            model=model, contents=contents, config=config
        )
    if not result.text:
        raise RuntimeError("Gemini returned no text (blocked or empty response)")
    return result.text.strip()


_primary_down_until = 0.0


def _is_overload(e: Exception) -> bool:
    """Worth trying another model. A bad key, bad request or empty balance is not."""
    return isinstance(e, (TimeoutError, errors.ServerError)) or getattr(e, "code", None) == 429


async def _generate(contents, config: types.GenerateContentConfig | None) -> tuple[str, str]:
    """(text, model that wrote it)."""
    global _primary_down_until
    if time.monotonic() >= _primary_down_until:
        try:
            return await _call(GEMINI_MODEL, PRIMARY_TIMEOUT, contents, config), GEMINI_MODEL
        except Exception as e:
            if not _is_overload(e):
                raise
            _primary_down_until = time.monotonic() + COOLDOWN_SECONDS
            log.warning("%s unavailable (%s), using %s", GEMINI_MODEL, describe_error(e), FALLBACK_MODEL)
    return await _call(FALLBACK_MODEL, FALLBACK_TIMEOUT, contents, config), FALLBACK_MODEL


async def generate_text(prompt: str, jpeg: bytes | None = None) -> tuple[str, str]:
    """(text, model that wrote it)."""
    contents: list = [prompt]
    if jpeg:
        contents.append(types.Part.from_bytes(data=jpeg, mime_type="image/jpeg"))
    return await _generate(contents, None)


async def generate_json(prompt: str, schema: type[T]) -> T:
    """Structured output: Gemini is constrained to `schema`, then we validate it."""
    text, _ = await _generate(
        prompt,
        types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=schema,
            temperature=0,
            thinking_config=types.ThinkingConfig(thinking_level="low"),
        ),
    )
    return schema.model_validate_json(text)
