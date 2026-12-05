"""Company wire shapes; public summaries never contain private profile fields."""

from typing import Literal

from pydantic import BaseModel, Field, JsonValue, StrictBool, StrictInt, StrictStr


class CompanyContact(BaseModel):
    name: StrictStr
    phone: StrictStr
    email: StrictStr = ""
    position: StrictStr = ""
    primary: StrictBool = False


class CompanySummary(BaseModel):
    station_count: int | None = None
    equipment_count: int | None = None
    id: StrictInt
    name: StrictStr
    credit_code: StrictStr | None
    enabled: StrictBool
    version: int = Field(ge=1)


class CompanyEnergyRank(BaseModel):
    source: str
    rank: int
    kwh: str


class CompanyListItem(CompanySummary):
    # Prototype fPUpVY2BW lists pending and rejected registrations with the companies;
    # for kind "registration" the id is the registration id.
    kind: Literal["company", "registration"] = "company"
    state: Literal["pending", "rejected", "approved", "disabled"]
    admin_username: str | None = None
    enrolled_at: str | None = None
    modified_at: str | None = None
    modified_by: str | None = None
    energy_ranks: list[CompanyEnergyRank] = Field(default_factory=list)


class CompanyList(BaseModel):
    items: list[CompanyListItem]
    total: int = Field(ge=0)


class CompanyProfile(CompanySummary):
    registration_address: StrictStr
    legal_representative: StrictStr
    service_phone: StrictStr
    contacts: list[CompanyContact]


class CompanyHistory(BaseModel):
    action: StrictStr
    detail: dict[str, JsonValue]
    created_at: StrictStr


class CompanyDetail(CompanyProfile):
    history: list[CompanyHistory]
