"use client";

import { useEffect, useId, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { StaffRolePicker } from "./staff-role-picker";

type Application = ApiSchemas["StaffApplicationRecord"];
type Credentials = { username: string; temporary_password: string };
const roleNames = { regulator: "监管工作人员", association: "协会工作人员" };

export function AccountReviewDialog({
  application,
  csrf,
  onClose,
  onDone,
  scoped = false,
}: {
  application: Application;
  csrf: string;
  onClose: () => void;
  onDone: (message: string) => void;
  scoped?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const completionButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [result, setResult] = useState<"approve" | "reject" | null>(null);
  const [profile, setProfile] = useState<ApiSchemas["StaffRoleOption"] | null>(
    null,
  );
  const [scope, setScope] = useState("none");
  const [districts, setDistricts] = useState("");
  const [comment, setComment] = useState("");
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (credentials) completionButton.current?.focus();
  }, [credentials]);

  function close() {
    if (busy) return;
    if (credentials) onDone(`已开通账号 ${credentials.username}`);
    else onClose();
  }

  async function save() {
    if (busy || credentials) return;
    setError("");
    if (!result) return setError("请选择审核结果");
    const values = districts
      .split(/[,，\n]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (result === "approve") {
      if (!application.username)
        return setError("请驳回旧申请并请申请人重新提交");
      if (!profile) return setError("请选择要绑定的角色");
      if (scope === "districts" && !values.length)
        return setError("请填写授权区域");
    }

    const account =
      result === "approve" && profile
        ? {
            temporary_password: `Rh-${requestKey().replaceAll("-", "")}`,
            role_profile_id: profile.id,
            role_profile_version: profile.version,
            allowed_districts:
              scope === "global" ? null : scope === "districts" ? values : [],
          }
        : undefined;

    setBusy(true);
    try {
      const { data, error } = await typedApi.POST(
        "/api/v1/staff-applications/{application_id}/review",
        {
          params: { path: { application_id: application.id } },
          body: {
            action: result,
            version: application.version,
            comment: comment.trim() || (account ? "审核通过" : "审核不通过"),
            account,
          },
          headers: { "x-csrf-token": csrf },
        },
      );
      if (!data) throw new Error(apiError(error, "账号审核失败"));
      if (account && data.username) {
        setCredentials({
          username: data.username,
          temporary_password: account.temporary_password,
        });
      } else {
        onDone("已驳回申请，记录留存备查");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "账号审核失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="account-review-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <form
        className="account-review-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <header className="account-review-header">
          <h2 id={titleId}>{credentials ? "账号已开通" : "账号审核"}</h2>
        </header>
        <div className="account-review-body">
          {credentials ? (
            <>
              <dl className="account-review-facts">
                <dt>登录账号</dt>
                <dd>
                  <code>{credentials.username}</code>
                </dd>
                <dt>临时密码</dt>
                <dd>
                  <code>{credentials.temporary_password}</code>
                </dd>
              </dl>
              <p className="account-review-note">
                请核验申请人身份后口头告知临时密码。申请人首次登录须修改密码。
              </p>
            </>
          ) : (
            <>
              <dl className="account-review-facts">
                <dt>申请人</dt>
                <dd>
                  {application.applicant_name}
                  <small className="muted">
                    {application.phone_masked} ·{" "}
                    {roleNames[application.requested_role]}
                  </small>
                </dd>
                <dt>申请账号</dt>
                <dd>{application.username ?? "旧申请未留存可用账号"}</dd>
              </dl>
              <fieldset className="account-review-decision" disabled={busy}>
                <legend className="required">审核结果</legend>
                <div className="account-review-choices">
                  {(
                    [
                      ["approve", "通过"],
                      ["reject", "不通过"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="account-review"
                        checked={result === value}
                        onChange={() => {
                          setResult(value);
                          setError("");
                        }}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {result === "approve" && !application.username && (
                <p className="account-review-note">
                  请驳回这份旧申请，并请申请人在注册页填写登录账号后重新提交。
                </p>
              )}
              {result === "approve" && application.username && (
                <>
                  <StaffRolePicker
                    baseRole={application.requested_role}
                    value={profile}
                    onChange={(role) => {
                      setProfile(role);
                      setError("");
                    }}
                    disabled={busy}
                  />
                  {scoped && (
                    <div className="account-review-field">
                      <label htmlFor={`${titleId}-scope`}>账号区域范围</label>
                      <select
                        id={`${titleId}-scope`}
                        value={scope}
                        onChange={(event) => setScope(event.target.value)}
                        disabled={busy}
                      >
                        <option value="none">暂不开放场站数据</option>
                        <option value="districts">指定区域</option>
                        <option value="global">全域</option>
                      </select>
                    </div>
                  )}
                  {scoped && scope === "districts" && (
                    <label className="account-review-field">
                      区域名称（逗号分隔）
                      <input
                        value={districts}
                        onChange={(event) => setDistricts(event.target.value)}
                        maxLength={2000}
                        disabled={busy}
                      />
                    </label>
                  )}
                </>
              )}
              {result === "reject" && (
                <p className="account-review-note">
                  审核不通过时保留申请记录。
                </p>
              )}
              {scoped && result && (
                <label className="account-review-field">
                  给申请人的审核意见
                  <textarea
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    maxLength={1000}
                    disabled={busy}
                  />
                </label>
              )}
            </>
          )}
        </div>
        <footer className="account-review-footer">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="account-review-actions">
            {credentials ? (
              <button
                type="button"
                className="primary"
                onClick={close}
                ref={completionButton}
              >
                完成
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={close}
                >
                  取消
                </button>
                <button className="primary" disabled={busy}>
                  {busy ? "正在提交…" : "确认"}
                </button>
              </>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
