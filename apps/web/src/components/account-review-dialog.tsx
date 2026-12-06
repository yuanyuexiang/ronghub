"use client";

import { useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { StaffRolePicker } from "./staff-role-picker";

type Application = ApiSchemas["StaffApplicationRecord"];
const roleNames = { regulator: "监管工作人员", association: "协会工作人员" };

function temporaryPassword() {
  // 16 characters from a UUID's random hex plus a fixed suffix class mix.
  return `Rh-${requestKey().replace(/-/g, "").slice(0, 13)}`;
}

/**
 * Prototype OMp_fLzNF 审核: 账号, 审核结果 通过 / 不通过. Approval must also name the role,
 * login name, temporary password and data scope the account is opened with.
 */
export function AccountReviewDialog({
  application,
  csrf,
  onClose,
  onDone,
}: {
  application: Application;
  csrf: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [result, setResult] = useState<"approve" | "reject" | null>(null);
  const [profile, setProfile] = useState<ApiSchemas["StaffRoleOption"] | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [scope, setScope] = useState("");
  const [districts, setDistricts] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setError("");
    if (!result) return setError("请选择审核结果");
    if (!comment.trim()) return setError("请填写反馈给申请人的审核意见（勿填写密码）");
    let account: ApiSchemas["ProvisionInput"] | undefined;
    if (result === "approve") {
      const values = districts
        .split(/[,，\n]/)
        .map((value) => value.trim())
        .filter(Boolean);
      if (!profile || !scope || !username.trim() || password.length < 12 || (scope === "districts" && !values.length))
        return setError("通过须明确角色、开通账号、至少 12 位临时密码和区域范围");
      account = {
        username: username.trim(),
        temporary_password: password,
        role_profile_id: profile.id,
        role_profile_version: profile.version,
        allowed_districts: scope === "global" ? null : scope === "none" ? [] : values,
      };
    }
    setBusy(true);
    try {
      const { data, error } = await typedApi.POST("/api/v1/staff-applications/{application_id}/review", {
        params: { path: { application_id: application.id } },
        body: { action: result, version: application.version, comment, account },
        headers: { "x-csrf-token": csrf },
      });
      if (!data) throw new Error(apiError(error, "账号审核失败"));
      onDone(
        result === "approve"
          ? `已开通账号 ${account!.username}，请通过已核验渠道把临时密码交付申请人`
          : "已不通过，未开通账号；申请记录留存备查",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "账号审核失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal registration-dialog review-dialog wide account-review-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="账号审核"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3>账号审核</h3>
        <dl className="account-review-facts">
          <dt>账号</dt>
          <dd>
            {application.applicant_name}（{application.phone_masked}）· {roleNames[application.requested_role]}
          </dd>
        </dl>
        <fieldset disabled={busy}>
          <legend className="required">审核结果</legend>
          <label>
            <input
              type="radio"
              name="account-review"
              checked={result === "approve"}
              onChange={() => setResult("approve")}
            />
            通过
          </label>
          <label>
            <input
              type="radio"
              name="account-review"
              checked={result === "reject"}
              onChange={() => setResult("reject")}
            />
            不通过
          </label>
        </fieldset>
        {result === "reject" && (
          <p className="muted">账号审核不通过将不开通账号，申请记录留存备查。</p>
        )}
        {result === "approve" && (
          <div className="account-review-grant">
            <StaffRolePicker
              baseRole={application.requested_role}
              value={profile}
              onChange={setProfile}
              disabled={busy}
            />
            <label>
              <span className="required">开通账号</span>
              <input
                aria-label="审核开通账号"
                value={username}
                maxLength={100}
                autoComplete="off"
                disabled={busy}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>
            <label>
              <span className="required">临时密码（首次登录须修改）</span>
              <span className="account-review-inline">
                <input
                  aria-label="审核临时密码"
                  value={password}
                  minLength={12}
                  maxLength={200}
                  autoComplete="new-password"
                  disabled={busy}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button type="button" className="outline" disabled={busy} onClick={() => setPassword(temporaryPassword())}>
                  生成
                </button>
              </span>
            </label>
            <label>
              <span className="required">账号区域范围</span>
              <select
                aria-label="审核账号区域范围"
                value={scope}
                disabled={busy}
                onChange={(e) => setScope(e.target.value)}
              >
                <option value="">请明确选择范围</option>
                <option value="global">全域</option>
                <option value="districts">指定区域</option>
                <option value="none">暂不开放场站数据</option>
              </select>
            </label>
            {scope === "districts" && (
              <label>
                区域名称（逗号分隔）
                <input
                  aria-label="审核指定区域"
                  value={districts}
                  maxLength={2000}
                  disabled={busy}
                  onChange={(e) => setDistricts(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
        <label>
          <span className="required">审核意见</span>
          <textarea
            aria-label="账号审核意见"
            placeholder="反馈给申请人，勿填写密码"
            value={comment}
            maxLength={1000}
            disabled={busy}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "正在保存…" : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}
