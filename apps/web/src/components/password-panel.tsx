"use client";
import { useEffect, useId, useRef, useState } from "react";
import { typedApi, apiError } from "../lib/typed-api";
export function PasswordPanel({
  csrf,
  minLength,
  required,
  onChanged,
}: {
  csrf: string;
  minLength: number;
  required: boolean;
  onChanged: () => void;
}) {
  const [current, setCurrent] = useState(""),
    [next, setNext] = useState(""),
    [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <section className="panel">
      <div className="panel-title">
        <div>
          <h2>{required ? "首次登录请修改临时密码" : "修改本人密码"}</h2>
          <p>至少{minLength}个字符。修改后请重新登录。</p>
        </div>
      </div>
      <form
        className="business-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          if (next !== confirm) {
            setError("两次新密码不一致");
            return;
          }
          setBusy(true);
          try {
            const result = await typedApi.POST("/api/v1/auth/password", {
              headers: {
                "x-csrf-token": csrf,
              },
              body: {
                current_password: current,
                new_password: next,
              },
            });
            if (!result.data)
              throw new Error(apiError(result.error, "请检查密码长度"));
            setCurrent("");
            setNext("");
            setConfirm("");
            onChanged();
          } catch (e) {
            setError(e instanceof Error ? e.message : "修改失败");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          当前密码
          <input
            aria-label="本人当前密码"
            type="password"
            autoComplete="current-password"
            required
            maxLength={200}
            disabled={busy}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label>
          新密码
          <input
            aria-label="本人新密码"
            type="password"
            autoComplete="new-password"
            required
            minLength={minLength}
            maxLength={200}
            disabled={busy}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <label>
          确认新密码
          <input
            aria-label="确认本人新密码"
            type="password"
            autoComplete="new-password"
            required
            minLength={minLength}
            maxLength={200}
            disabled={busy}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        <button className="outline" disabled={busy}>
          {busy ? "正在修改…" : "更新密码并重新登录"}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
export function AdminPasswordReset({
  account,
  csrf,
  minLength,
  onClose,
  onChanged,
}: {
  account: { id: number; username: string; version: number };
  csrf: string;
  minLength: number;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const [temporary, setTemporary] = useState(""),
    [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <dialog
      ref={dialog}
      className="account-review-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        className="account-review-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setError("");
          if (temporary !== confirm) {
            setError("两次临时密码不一致");
            return;
          }
          setBusy(true);
          try {
            const result = await typedApi.POST(
              "/api/v1/accounts/{user_id}/password-reset",
              {
                params: { path: { user_id: account.id } },
                headers: {
                  "x-csrf-token": csrf,
                },
                body: {
                  version: account.version,
                  temporary_password: temporary,
                },
              },
            );
            if (!result.data)
              throw new Error(apiError(result.error, "重置失败，请检查输入"));
            setTemporary("");
            setConfirm("");
            await onChanged();
          } catch (e) {
            setError(e instanceof Error ? e.message : "重置失败");
          } finally {
            setBusy(false);
          }
        }}
      >
        <header className="account-review-header">
          <h2 id={titleId}>重置密码</h2>
        </header>
        <div className="account-review-body">
          <dl className="account-review-facts">
            <dt>待重置账号</dt>
            <dd>{account.username}</dd>
          </dl>
          <p className="account-review-note">
            重置后旧会话失效，账号持有人首次登录时须修改临时密码。
          </p>
          <div className="account-reset-fields">
            <label>
              临时密码
              <input
                type="password"
                aria-label="账号临时密码"
                autoComplete="new-password"
                required
                minLength={minLength}
                maxLength={200}
                disabled={busy}
                value={temporary}
                onChange={(e) => setTemporary(e.target.value)}
              />
            </label>
            <label>
              确认临时密码
              <input
                type="password"
                aria-label="确认账号临时密码"
                autoComplete="new-password"
                required
                minLength={minLength}
                maxLength={200}
                disabled={busy}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
          </div>
        </div>
        <footer className="account-review-footer">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="account-review-actions">
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button
              className="primary"
              aria-label="重置并要求首次改密"
              disabled={busy}
            >
              {busy ? "正在重置…" : "确认重置"}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
