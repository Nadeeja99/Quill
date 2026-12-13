import httpx
import respx

from tests.conftest import LT_URL


@respx.mock
async def test_health_ok_when_dependencies_answer(client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=[])

    response = await client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["languagetool"] is True
    assert body["redis"] is True
    assert body["llm_configured"] is False


@respx.mock
async def test_health_degraded_when_languagetool_is_down(client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").mock(side_effect=httpx.ConnectError("refused"))

    response = await client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "degraded"
    assert body["languagetool"] is False
    assert body["redis"] is True


@respx.mock
async def test_cors_allows_extension_origin(client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=[])
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

    response = await client.get("/health", headers={"Origin": origin})

    assert response.headers["access-control-allow-origin"] == origin


@respx.mock
async def test_cors_rejects_web_origin(client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=[])

    response = await client.get("/health", headers={"Origin": "https://evil.example"})

    assert "access-control-allow-origin" not in response.headers
