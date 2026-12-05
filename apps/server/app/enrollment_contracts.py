"""Applicant and reviewer responses; credentials and private storage keys never appear."""

from typing import Literal

from pydantic import BaseModel, Field

from app.company_contracts import CompanyContact
from app.material_contracts import ApplicationMaterialItem


class EnrollmentRecord(BaseModel):
    id: int
    username: str
    company_name: str
    credit_code: str
    # None for registrations submitted before district became required (0063).
    district: str | None
    registration_address: str
    contacts: list[CompanyContact]
    contact_name: str
    contact_phone: str
    status: Literal["draft", "submitted", "rejected", "approved"]
    version: int = Field(ge=1)
    operator_id: int | None
    user_id: int | None
    created_at: str
    is_demo: bool


class EnrollmentHistory(BaseModel):
    action: str
    comment: str
    created_at: str


class RegistrationMaterial(ApplicationMaterialItem):
    # None: uploaded before the licence/other slots existed.
    kind: Literal["business_license", "other"] | None


class RegistrationDetail(EnrollmentRecord):
    history: list[EnrollmentHistory]
    attachments: list[RegistrationMaterial]


class RegistrationPage(BaseModel):
    items: list[EnrollmentRecord]
    total: int = Field(ge=0)


class RegistrationRoleOption(BaseModel):
    id: int
    name: str
    version: int = Field(ge=1)


class RegistrationOptions(BaseModel):
    default_role_allowed: bool
    items: list[RegistrationRoleOption]


class RegistrationReviewResult(EnrollmentRecord):
    sms_status: Literal["demo_not_sent", "channel_not_configured"]
    # Demo only, shown once to the approving regulator because no SMS is actually sent.
    initial_password: str | None = None


class OperatorRegistrationOptions(BaseModel):
    enabled: bool
    districts: list[str]
    max_files: int
    max_file_bytes: int


class OperatorRegistrationPrefill(BaseModel):
    company_name: str
    district: str | None
    registration_address: str


class OperatorRegistrationLookup(BaseModel):
    state: Literal["new", "pending", "registered", "rejected"]
    message: str
    # Rejected applications only; enterprise facts, never contact details.
    prefill: OperatorRegistrationPrefill | None = None


class OperatorRegistrationReceipt(BaseModel):
    id: int
    status: Literal["submitted"]
    contact_phone_masked: str
