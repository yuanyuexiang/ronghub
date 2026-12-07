from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_LOGIN_THROTTLE_SECONDS = 900


class Settings(BaseSettings):
    database_url: str
    demo_mode: bool = False
    secure_cookies: bool = False
    storage_path: str = ".storage"
    sms_mode: Literal["disabled", "demo"] = "disabled"
    login_throttle_window_seconds: int = Field(
        default=DEFAULT_LOGIN_THROTTLE_SECONDS, ge=15, le=DEFAULT_LOGIN_THROTTLE_SECONDS
    )
    allowed_origins: list[str] = ["http://127.0.0.1:3000", "http://localhost:3000"]
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    @model_validator(mode="after")
    def enforce_sms_boundary(self):
        if self.sms_mode == "demo" and not self.demo_mode:
            raise ValueError("Demo SMS must never be enabled outside DEMO_MODE")
        return self

    @model_validator(mode="after")
    def enforce_login_throttle_boundary(self):
        if self.login_throttle_window_seconds < DEFAULT_LOGIN_THROTTLE_SECONDS and (
            not self.demo_mode
            or not self.allowed_origins
            or any(
                urlsplit(origin).hostname not in {"127.0.0.1", "localhost", "::1"}
                for origin in self.allowed_origins
            )
        ):
            raise ValueError("A shorter login throttle window requires a loopback-only demo")
        return self


settings = Settings()
