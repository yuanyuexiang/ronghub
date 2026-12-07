"use client";

import { useEffect, useId, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { StaffRolePicker } from "./staff-role-picker";

type Application = ApiSchemas["StaffApplicationRecord"];
type Credentials = { username: string; temporary_password: string };
const roleNames = { regulator: "监管工作人员", association: "协会工作人员" };

// The reviewer sets the login name when approving an application.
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
  const dialog = useRef<HTMLDialogElement>(null);
  const completionButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [result, setResult] = useState<"approve" | "reject" | null>(null);
  const [profile, setProfile] = useState<ApiSchemas["StaffRoleOption"] | null>(
    null,
  );
  const [username, setUsername] = useState("");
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
    if (result === "approve" && !profile) return setError("请选择要绑定的角色");
    const loginName = username.trim();
    if (result === "approve") {
      if (!loginName) return setError("请输入登录账号");
      if (!/^[A-Za-z0-9_.-]{3,100}$/.test(loginName)) {
        return setError(
          "登录账号须为 3–100 位英文字母、数字、点、下划线或连字符",
        );
      }
    }

    const account =
      result === "approve" && profile
        ? {
            username: loginName,
            temporary_password: `Rh-${requestKey().replaceAll("-", "")}`,
            role_profile_id: profile.id,
            role_profile_version: profile.version,
            allowed_districts: [],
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
            comment: account ? "审核通过" : "审核不通过",
            account,
          },
          headers: { "x-csrf-token": csrf },
        },
      );
      if (!data) throw new Error(apiError(error, "账号审核失败"));
      if (account) {
        setCredentials({
          username: account.username,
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
                请通过已核验的渠道交付凭据。申请人首次登录须修改密码。
              </p>
            </>
          ) : (
            <>
              <dl className="account-review-facts">
                <dt>账号申请</dt>
                <dd>
                  {application.applicant_name}
                  <small className="muted">
                    {application.phone_masked} ·{" "}
                    {roleNames[application.requested_role]}
                  </small>
                </dd>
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
              {result === "approve" && (
                <>
                  <StaffRolePicker
                    baseRole={application.requested_role}
                    value={profile}
                    onChange={(role) => {
                      setProfile(role);
                      setError("");
                    }}
                    disabled={busy}
                    compact
                  />
                  <div className="account-review-field">
                    <label htmlFor={`${titleId}-login`}>
                      <span className="required" aria-hidden="true" />
                      登录账号
                    </label>
                    <input
                      id={`${titleId}-login`}
                      aria-required="true"
                      aria-describedby={`${titleId}-login-rules`}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={100}
                      value={username}
                      disabled={busy}
                      placeholder="例如 zhangsan"
                      onChange={(event) => {
                        setUsername(event.target.value);
                        setError("");
                      }}
                    />
                    <small className="muted" id={`${titleId}-login-rules`}>
                      3–100 位英文字母、数字、点、下划线或连字符。
                    </small>
                  </div>
                </>
              )}
              {result === "reject" && (
                <p className="account-review-note">
                  审核不通过时保留申请记录。
                </p>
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
