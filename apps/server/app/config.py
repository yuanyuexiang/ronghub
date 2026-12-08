from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_LOGIN_THROTTLE_SECONDS = 900


class ChargingIntegration(BaseModel):
    """One explicitly assigned operator for the customer-data pilot."""

    model_config = ConfigDict(hide_input_in_errors=True)
    channel: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,29}$")
    base_url: str
    client_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    upstream_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    local_operator_id: int = Field(gt=0)
    area_codes: dict[str, str] = Field(min_length=1)
    operator_secret: SecretStr = Field(min_length=1)
    sig_secret: SecretStr = Field(min_length=1)
    data_secret: SecretStr
    data_iv: SecretStr
    page_size: int = Field(default=10, ge=1, le=100)
    max_pages: int = Field(default=500, ge=1, le=1000)

    @model_validator(mode="after")
    def validate_connection(self):
        url = urlsplit(self.base_url)
        port = url.port
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or (port is not None and port == 0)
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in self.base_url)
            or "?" in self.base_url
            or "#" in self.base_url
        ):
            raise ValueError("Charging integration requires an HTTPS base URL")
        if any(
            not code.isascii()
            or not code.isdecimal()
            or not 6 <= len(code) <= 20
            or not district.strip()
            or district.strip() != district
            or len(district) > 50
            or any(ord(char) < 32 or ord(char) == 127 for char in district)
            for code, district in self.area_codes.items()
        ):
            raise ValueError("Charging integration requires approved area-code mappings")
        if any(
            len(secret.get_secret_value().encode()) != 16
            for secret in (self.data_secret, self.data_iv)
        ):
            raise ValueError("Charging integration requires a 16-byte AES key and IV")
        return self

    @property
    def source(self) -> str:
        return f"customer-{self.channel}-{self.upstream_operator_id}"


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
    charging_integration: ChargingIntegration | None = None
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
