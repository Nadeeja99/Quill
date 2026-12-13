"""The Gemini provider and the provider factory. No test here touches the network: the
SDK client is replaced by a fake that records what it was asked."""

import json
import threading
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Any, get_args

import pytest
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, SecretStr, ValidationError

from quill_api.config import Settings
from quill_api.prompts.check import (
    MAX_OUTPUT_TOKENS,
    SYSTEM_PROMPT,
    LLMCheckOutput,
    LLMSuggestion,
    build_user_prompt,
)
from quill_api.schemas import SuggestionType
from quill_api.services.llm import LLMError, create_provider
from quill_api.services.llm.gemini import GeminiProvider
from tests.helpers import llm_item


class Answer(BaseModel):
    value: int


class FakeSdkClient:
    """Stands in for `genai.Client`: only `aio.models.generate_content` and `aio.aclose`."""

    def __init__(self, text: str | None = '{"value": 7}', error: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.closed = False
        self._text = text
        self._error = error
        self.aio = SimpleNamespace(
            models=SimpleNamespace(generate_content=self._generate_content), aclose=self._aclose
        )

    async def _generate_content(self, **kwargs: Any) -> SimpleNamespace:
        self.calls.append(kwargs)
        if self._error:
            raise self._error
        return SimpleNamespace(text=self._text)

    async def _aclose(self) -> None:
        self.closed = True


def provider(client: FakeSdkClient, **kwargs: Any) -> GeminiProvider:
    return GeminiProvider("test-key", client=client, **kwargs)


async def ask(gemini: GeminiProvider) -> Answer:
    return await gemini.generate_json(
        model="model-x",
        system="SYSTEM",
        user="USER",
        schema=Answer,
        max_output_tokens=123,
        timeout_seconds=8,
    )


async def test_requests_schema_constrained_json() -> None:
    client = FakeSdkClient()

    answer = await ask(provider(client))

    assert answer == Answer(value=7)
    [call] = client.calls
    assert call["model"] == "model-x"
    assert call["contents"] == "USER"
    config: types.GenerateContentConfig = call["config"]
    assert config.system_instruction == "SYSTEM"
    assert config.response_mime_type == "application/json"
    assert config.response_schema is Answer
    assert config.temperature == 0.0
    assert config.max_output_tokens == 123
    assert config.thinking_config is None
    # No SDK timeout: it would be sent on as a server deadline (see the provider).
    assert config.http_options is None


async def test_thinking_level_is_sent_when_configured() -> None:
    client = FakeSdkClient()
    await ask(provider(client, thinking_level="low"))
    config: types.GenerateContentConfig = client.calls[0]["config"]
    assert config.thinking_config is not None
    assert config.thinking_config.thinking_level == types.ThinkingLevel.LOW


@pytest.mark.parametrize("text", [None, ""])
async def test_blocked_or_empty_response_is_an_llm_error(text: str | None) -> None:
    with pytest.raises(LLMError, match="empty or blocked"):
        await ask(provider(FakeSdkClient(text=text)))


@pytest.mark.parametrize("text", ['{"value": 7', '{"value": "seven"}', "[]", "plain words"])
async def test_output_that_does_not_match_the_schema_is_an_llm_error(text: str) -> None:
    with pytest.raises(LLMError, match="did not match the schema") as caught:
        await ask(provider(FakeSdkClient(text=text)))
    # The model's output must not travel inside the error.
    assert "seven" not in str(caught.value)
    assert caught.value.__cause__ is None


async def test_api_error_keeps_the_status_code_and_drops_the_details() -> None:
    sdk_error = errors.ClientError(
        429, {"error": {"status": "RESOURCE_EXHAUSTED", "message": "quota: sekret user text"}}
    )

    with pytest.raises(LLMError) as caught:
        await ask(provider(FakeSdkClient(error=sdk_error)))

    assert caught.value.status_code == 429
    assert caught.value.reason == "provider returned an error"
    assert "sekret" not in str(caught.value)
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__


async def test_transport_failure_is_an_llm_error() -> None:
    with pytest.raises(LLMError, match=r"request failed \(ConnectionError\)") as caught:
        await ask(provider(FakeSdkClient(error=ConnectionError("sekret"))))
    assert "sekret" not in str(caught.value)
    assert caught.value.status_code is None


async def test_a_timeout_inside_the_sdk_is_reported_as_a_timeout() -> None:
    with pytest.raises(LLMError, match="request timed out") as caught:
        await ask(provider(FakeSdkClient(error=TimeoutError("sekret"))))
    assert "sekret" not in str(caught.value)


async def test_aclose_closes_the_sdk_client() -> None:
    client = FakeSdkClient()
    await provider(client).aclose()
    assert client.closed


# --- factory --------------------------------------------------------------------------


def settings(**overrides: Any) -> Settings:
    return Settings(_env_file=None, **overrides)


def test_no_key_means_no_provider() -> None:
    assert create_provider(settings()) is None
    assert create_provider(settings(llm_api_key=SecretStr(""))) is None


def test_unknown_provider_means_no_provider() -> None:
    assert create_provider(settings(llm_api_key=SecretStr("k"), llm_provider="nope")) is None


async def test_gemini_is_built_from_settings_without_a_network_call() -> None:
    built = create_provider(settings(llm_api_key=SecretStr("k"), llm_provider="Gemini"))
    assert isinstance(built, GeminiProvider)
    assert built.name == "gemini"
    await built.aclose()


def test_api_key_is_not_shown_in_settings_repr() -> None:
    assert "super-secret" not in repr(settings(llm_api_key=SecretStr("super-secret")))


def test_thinking_level_is_validated() -> None:
    assert settings(llm_thinking_level="low").llm_thinking_level == "low"
    with pytest.raises(ValidationError):
        settings(llm_thinking_level="extreme")


# --- the real SDK against a local server ----------------------------------------------
# These run the actual google-genai client, pointed at a server on 127.0.0.1, so they
# cover what the fakes above cannot: the schema conversion, the wire format, and how
# the SDK reports HTTP errors and timeouts.


class _GeminiStub(BaseHTTPRequestHandler):
    server: "_StubServer"

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        self.server.requests.append((self.path, json.loads(self.rfile.read(length))))
        self.server.header_names.append({name.lower() for name in self.headers})
        time.sleep(self.server.delay_seconds)
        status = self.server.status
        if status == 200:
            part = {"text": json.dumps({"suggestions": self.server.items})}
            payload: dict[str, Any] = {
                "candidates": [
                    {"content": {"role": "model", "parts": [part]}, "finishReason": "STOP"}
                ]
            }
        else:
            payload = {"error": {"code": status, "status": "ERROR", "message": "sekret"}}
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        with suppress(OSError):  # the client may have given up (timeout test)
            self.wfile.write(data)

    def log_message(self, format: str, *args: Any) -> None:
        pass


class _StubServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), _GeminiStub)
        self.requests: list[tuple[str, dict[str, Any]]] = []
        self.header_names: list[set[str]] = []
        self.items: list[dict[str, Any]] = []
        self.status = 200
        self.delay_seconds = 0.0


@pytest.fixture
def stub_server() -> Iterator[_StubServer]:
    server = _StubServer()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
async def real_gemini(stub_server: _StubServer) -> AsyncIterator[GeminiProvider]:
    client = genai.Client(
        api_key="test-key",
        # No client-level timeout: the per-request one must do the work.
        http_options=types.HttpOptions(base_url=f"http://127.0.0.1:{stub_server.server_port}"),
    )
    gemini = GeminiProvider("unused", client=client)
    yield gemini
    await gemini.aclose()


async def check_with(gemini: GeminiProvider) -> LLMCheckOutput:
    return await gemini.generate_json(
        model="some-model",
        system=SYSTEM_PROMPT,
        user=build_user_prompt("I has a apple.", "en-US"),
        schema=LLMCheckOutput,
        max_output_tokens=MAX_OUTPUT_TOKENS,
        timeout_seconds=0.4,
    )


async def test_real_sdk_sends_the_check_schema_and_parses_the_answer(
    real_gemini: GeminiProvider, stub_server: _StubServer
) -> None:
    stub_server.items = [llm_item("has", "have", context="I has a apple.")]

    output = await check_with(real_gemini)

    assert [(s.original, s.replacement, s.type) for s in output.suggestions] == [
        ("has", "have", "grammar")
    ]
    [(path, body)] = stub_server.requests
    assert path.endswith("/models/some-model:generateContent")
    assert body["contents"][0]["parts"][0]["text"].endswith("<text>\nI has a apple.\n</text>")
    generation = body["generationConfig"]
    assert generation["responseMimeType"] == "application/json"
    assert generation["temperature"] == 0.0
    item_schema = generation["responseSchema"]["properties"]["suggestions"]["items"]
    assert item_schema["properties"]["type"]["enum"] == list(get_args(SuggestionType))
    assert set(item_schema["required"]) == set(LLMSuggestion.model_fields)


@pytest.mark.parametrize("status", [400, 429, 500, 503])
async def test_real_sdk_http_errors_become_llm_errors_without_retries(
    real_gemini: GeminiProvider, stub_server: _StubServer, status: int
) -> None:
    stub_server.status = status

    with pytest.raises(LLMError) as caught:
        await check_with(real_gemini)

    assert caught.value.status_code == status
    assert "sekret" not in str(caught.value)
    # One attempt only: a retry would double the wait for the person typing.
    assert len(stub_server.requests) == 1


async def test_real_sdk_timeout_becomes_an_llm_error(
    real_gemini: GeminiProvider, stub_server: _StubServer
) -> None:
    stub_server.delay_seconds = 1.0
    started = time.perf_counter()

    with pytest.raises(LLMError, match="request timed out"):
        await check_with(real_gemini)

    assert time.perf_counter() - started < 0.9


async def test_real_sdk_request_carries_no_server_deadline(
    real_gemini: GeminiProvider, stub_server: _StubServer
) -> None:
    """Gemini rejects a server deadline under 10 s with a 400, and ours is shorter."""
    await check_with(real_gemini)

    [names] = stub_server.header_names
    assert "x-goog-api-key" in names
    assert "x-server-timeout" not in names
