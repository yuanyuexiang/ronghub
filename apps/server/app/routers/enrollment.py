"""Anonymous operator registration (prototype HfCrDIMuhD): one submission, no applicant account."""

from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app import captcha, enrollment, sms
from app.config import settings
from app.dependencies import DB
from app.enrollment_contracts import (
    OperatorRegistrationLookup,
    OperatorRegistrationOptions,
    OperatorRegistrationReceipt,
)
from app.models import Operator, Registration, RegistrationAttachment
from app.storage import store_upload

router = APIRouter(prefix="/api/v1/auth/operator-registration", tags=["operator-registration"])
CREDIT_CODE = r"^[0-9A-Z]{18}$"


class RegistrationForm(BaseModel):
    # File parts arrive in the same multipart body and are read by their own parameters.
    model_config = ConfigDict(extra="ignore")
    company_name: str = Field(min_length=1, max_length=150)
    credit_code: str = Field(pattern=CREDIT_CODE)
    district: str = Field(min_length=1, max_length=20)
    registration_address: str = Field(min_length=1, max_length=255)
    contact_name: str = Field(min_length=1, max_length=100)
    contact_phone: str = Field(pattern=r"^1[3-9][0-9]{9}$")
    captcha_id: str = Field(min_length=32, max_length=128)
    captcha_answer: str = Field(min_length=1, max_length=12, repr=False)

    @field_validator("company_name", "registration_address", "contact_name")
    @classmethod
    def printable(cls, value):
        value = value.strip()
        if not value or any(not char.isprintable() for char in value):
            raise ValueError("请填写有效内容")
        return value

    @field_validator("credit_code", mode="before")
    @classmethod
    def code(cls, value):
        return str(value).strip().upper()

    @field_validator("contact_phone", mode="before")
    @classmethod
    def phone(cls, value):
        return str(value).strip().replace(" ", "").removeprefix("+86")

    @field_validator("district")
    @classmethod
    def known_district(cls, value):
        if value not in enrollment.DISTRICTS:
            raise ValueError("请选择福州市所属区域")
        return value


def client(request):
    return request.client.host if request.client else "unknown"


@router.get("/options", response_model=OperatorRegistrationOptions)
def options():
    return {
        "enabled": settings.demo_mode,
        "districts": enrollment.DISTRICTS,
        "max_files": enrollment.MAX_FILES,
        "max_file_bytes": enrollment.MAX_FILE_BYTES,
    }


@router.get("/lookup", response_model=OperatorRegistrationLookup)
def lookup(
    request: Request,
    response: Response,
    db: DB,
    credit_code: str = Query(pattern=r"^[0-9A-Za-z]{18}$"),
):
    enrollment.demo_only()
    sms.rate(db, "operator-register-lookup", client(request), 60, 3600, "查询过于频繁，请稍后重试")
    state, r = enrollment.lookup(db, credit_code.upper())
    response.headers["Cache-Control"] = "no-store"
    if state == "rejected":
        return {
            "state": state,
            "message": "该企业上次申请未通过，已带入上次填写的企业信息，请核对后重新提交",
            "prefill": {
                "company_name": r.company_name,
                "district": r.district,
                "registration_address": r.registration_address,
            },
        }
    return {"state": state, "message": enrollment.STATE_MESSAGES.get(state, "")}


@router.post("", status_code=201, response_model=OperatorRegistrationReceipt)
def submit(
    data: Annotated[RegistrationForm, Form()],
    request: Request,
    response: Response,
    db: DB,
    business_license: Annotated[list[UploadFile] | None, File()] = None,
    other_materials: Annotated[list[UploadFile] | None, File()] = None,
):
    enrollment.demo_only()
    captcha.verify(db, request, data.captcha_id, data.captcha_answer)
    limit = "注册申请提交过于频繁，请稍后重试"
    sms.rate(db, "operator-register-ip", client(request), 10, 3600, limit)
    sms.rate(db, "operator-register-code", data.credit_code, 5, 3600, limit)
    files = [("business_license", f) for f in business_license or [] if f.filename] + [
        ("other", f) for f in other_materials or [] if f.filename
    ]
    # Business flow G0zd1u27A: operator registration must provide the business licence.
    if not any(kind == "business_license" for kind, _ in files):
        raise HTTPException(422, "请上传营业执照")
    if len(files) > enrollment.MAX_FILES:
        raise HTTPException(422, f"资质材料最多{enrollment.MAX_FILES}份")
    state, r = enrollment.lookup(db, data.credit_code, lock=True)
    if state in enrollment.STATE_MESSAGES:
        raise HTTPException(409, enrollment.STATE_MESSAGES[state])
    if enrollment.phone_taken(db, data.contact_phone, r.id if r else None):
        raise HTTPException(409, "该手机号已存在，请更换")
    if db.scalar(select(Operator.id).where(Operator.name == data.company_name)) or db.scalar(
        select(Registration.id).where(
            Registration.company_name == data.company_name,
            Registration.credit_code != data.credit_code,
        )
    ):
        raise HTTPException(409, "该企业名称已被其他统一社会信用代码使用，请核对")
    fields = {
        "username": data.contact_phone,
        "password_hash": None,
        "company_name": data.company_name,
        "credit_code": data.credit_code,
        "district": data.district,
        "registration_address": data.registration_address,
        "contacts": [
            {
                "name": data.contact_name,
                "phone": data.contact_phone,
                "email": "",
                "position": "",
                "primary": True,
            }
        ],
        "status": "submitted",
    }
    stored = []
    try:
        materials = []
        for kind, upload in files:
            values, path = store_upload(upload, max_bytes=enrollment.MAX_FILE_BYTES)
            stored.append(path)
            materials.append((kind, values))
        if r is None:
            r = Registration(**fields, version=1, is_demo=True)
            db.add(r)
            db.flush()
            action = "submit"
        else:
            # A rejected (or legacy draft) application is resubmitted in place, keeping history.
            for key, value in fields.items():
                setattr(r, key, value)
            r.version += 1
            action = "resubmit"
        for kind, values in materials:
            db.add(
                RegistrationAttachment(
                    registration_id=r.id, kind=kind, submitted_version=r.version, **values
                )
            )
        enrollment.record(db, r, action)
        receipt = OperatorRegistrationReceipt(
            id=r.id, status="submitted", contact_phone_masked=sms.mask(data.contact_phone)
        )
        db.commit()
    except IntegrityError as e:
        db.rollback()
        for path in stored:
            path.unlink(missing_ok=True)
        raise HTTPException(409, "企业名称、统一社会信用代码或手机号与已有申请冲突") from e
    except Exception:
        db.rollback()
        for path in stored:
            path.unlink(missing_ok=True)
        raise
    response.headers["Cache-Control"] = "no-store"
    return receipt
