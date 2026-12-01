from functools import lru_cache
from pathlib import Path
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    mediflow_env: str = "development"
    mediflow_api_prefix: str = "/api/v1"
    mediflow_cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    allowed_origins: str = ""
    port: int = 8000

    # Supabase Server Credentials (never exposed to browser)
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    supabase_jwt_secret: str = ""

    # Local SQLite fallback when SUPABASE_URL is unset
    local_db_path: str = str(BACKEND_DIR / "mediflow_local.db")

    # Google Gemini Live API (Server-side only)
    gemini_api_key: str = ""
    gemini_live_model: str = "gemini-2.5-flash-native-audio-preview-12-2025"

    @property
    def cors_origins_list(self) -> List[str]:
        combined = ",".join(part for part in (self.allowed_origins, self.mediflow_cors_origins) if part)
        origins: List[str] = []
        for raw in combined.split(","):
            cleaned = raw.strip().rstrip("/")
            if not cleaned:
                continue
            if self.mediflow_env == "production" and ("localhost" in cleaned or "127.0.0.1" in cleaned):
                continue
            if cleaned not in origins:
                origins.append(cleaned)
        return origins

    @property
    def is_supabase_configured(self) -> bool:
        return bool(self.supabase_url.strip() and self.supabase_service_role_key.strip())

    @property
    def is_gemini_configured(self) -> bool:
        return bool(self.gemini_api_key.strip())


@lru_cache
def get_settings() -> Settings:
    return Settings()
