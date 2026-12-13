"""Runtime configuration, read from environment variables and an optional .env file."""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # `.env` next to the working directory wins; `../../.env` is the repo root when the
    # API is started from apps/api. Missing files are skipped. Empty values (`KEY=`)
    # fall back to the defaults below.
    model_config = SettingsConfigDict(
        env_file=("../../.env", ".env"),
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    log_level: str = "INFO"

    languagetool_url: str = "http://localhost:8010"
    redis_url: str = "redis://localhost:6380/0"
    # Comma-separated LanguageTool rule ids to switch off. The defaults are cosmetic
    # rules (curly quotes, dash style) that are noise in everyday writing.
    languagetool_disabled_rules: str = "EN_QUOTES,DASH_RULE"

    cors_allow_origins: str = ""
    cors_allow_origin_regex: str | None = r"^(chrome-extension|moz-extension)://.*$"

    llm_provider: str = "gemini"
    llm_api_key: SecretStr | None = None
    llm_model_fast: str | None = None
    llm_model_rewrite: str | None = None

    cache_enabled: bool = True
    cache_ttl_seconds: int = 86_400
    rate_limit_per_minute: int = 60
    max_text_chars: int = 20_000

    @property
    def cors_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_allow_origins.split(",") if origin.strip()]

    @property
    def llm_configured(self) -> bool:
        return self.llm_api_key is not None and bool(self.llm_api_key.get_secret_value())


@lru_cache
def get_settings() -> Settings:
    return Settings()
