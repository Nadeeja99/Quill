"""Client for the LanguageTool HTTP server."""

import httpx


class LanguageToolClient:
    def __init__(self, base_url: str, http: httpx.AsyncClient) -> None:
        self._base_url = base_url.rstrip("/")
        self._http = http

    async def ping(self) -> bool:
        """True when the server answers. It needs up to a minute after container start."""
        try:
            response = await self._http.get(f"{self._base_url}/v2/languages", timeout=3.0)
        except httpx.HTTPError:
            return False
        return response.status_code == httpx.codes.OK
