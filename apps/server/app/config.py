from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictBool, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_LOGIN_THROTTLE_SECONDS = 900


ChargingChannel = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{0,29}$")]


class ChargingEndpoint(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)
    base_url: str
    area_codes: dict[str, str] = Field(min_length=1)
    # Only the private endpoint list can authorize HTTP for a reviewed connection.
    allow_http: StrictBool = False

    @model_validator(mode="after")
    def validate_areas(self):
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
        return self


class ChargingIntegration(ChargingEndpoint):
    """A connection resolved for one approved operator or the local pilot."""

    channel: ChargingChannel
    client_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    upstream_operator_id: str = Field(pattern=r"^[A-Z0-9]{9}$")
    local_operator_id: int = Field(gt=0)
    operator_secret: SecretStr = Field(min_length=1)
    sig_secret: SecretStr = Field(min_length=1)
    data_secret: SecretStr
    data_iv: SecretStr
    page_size: int = Field(default=10, ge=1, le=100)
    max_pages: int = Field(default=500, ge=1, le=1000)
    allow_http_for_local_demo: bool = False

    @model_validator(mode="after")
    def validate_connection(self):
        url = urlsplit(self.base_url)
        port = url.port
        allowed_scheme = url.scheme == "https" or (
            url.scheme == "http" and (self.allow_http or self.allow_http_for_local_demo)
        )
        if (
            not allowed_scheme
            or not url.hostname
            or url.username is not None
            or (port is not None and port == 0)
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in self.base_url)
            or "?" in self.base_url
            or "#" in self.base_url
        ):
            raise ValueError("Charging integration requires an HTTPS base URL")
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
    password_min_length: int = Field(default=12, ge=8, le=12)
    storage_path: str = ".storage"
    sms_mode: Literal["disabled", "demo"] = "disabled"
    login_throttle_window_seconds: int = Field(
        default=DEFAULT_LOGIN_THROTTLE_SECONDS, ge=15, le=DEFAULT_LOGIN_THROTTLE_SECONDS
    )
    allowed_origins: list[str] = ["http://127.0.0.1:3000", "http://localhost:3000"]
    charging_stale_minutes: int = Field(default=5, ge=1, le=1440)
    connector_stale_minutes: int = Field(default=720, ge=1, le=10080)
    charging_integration: ChargingIntegration | None = None
    charging_interface_key: SecretStr | None = None
    charging_interface_endpoints: dict[ChargingChannel, ChargingEndpoint] | None = None
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    def is_loopback_demo(self) -> bool:
        return self.demo_mode and bool(self.allowed_origins) and all(
            urlsplit(origin).hostname in {"127.0.0.1", "localhost", "::1"}
            for origin in self.allowed_origins
        )

    @model_validator(mode="after")
    def enforce_charging_http_boundary(self):
        integration = self.charging_integration
        if integration and integration.allow_http:
            raise ValueError("allow_http belongs to the approved endpoint list, not the pilot")
        if integration and integration.allow_http_for_local_demo and not self.is_loopback_demo():
            raise ValueError("Charging integration HTTP opt-in requires a loopback-only demo")
        return self

    @model_validator(mode="after")
    def enforce_password_length_boundary(self):
        if self.password_min_length < 12 and not self.is_loopback_demo():
            raise ValueError("A shorter password minimum requires a loopback-only demo")
        return self

    @model_validator(mode="after")
    def enforce_sms_boundary(self):
        if self.sms_mode == "demo" and not self.demo_mode:
            raise ValueError("Demo SMS must never be enabled outside DEMO_MODE")
        return self

    @model_validator(mode="after")
    def enforce_login_throttle_boundary(self):
        if (
            self.login_throttle_window_seconds < DEFAULT_LOGIN_THROTTLE_SECONDS
            and not self.is_loopback_demo()
        ):
            raise ValueError("A shorter login throttle window requires a loopback-only demo")
        return self


settings = Settings()
