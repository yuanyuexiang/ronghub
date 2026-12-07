"use client";
import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { registrationMaterialLabel } from "../lib/registration-materials";
import { useCapability } from "./permissions";
import { RoleSelect } from "./role-select";

// Prototype yjngJl3g- (运营商审核): enterprise, contact and qualification blocks,
// review dialog with 审核结果 + 备注.
type Detail = ApiSchemas["RegistrationDetail"];
type Result = ApiSchemas["RegistrationReviewResult"];
const states: Record<string, [string, string]> = {
  submitted: ["待审核", "amber"],
  rejected: ["已驳回", "red"],
  approved: ["已通过", "green"],
  draft: ["未提交", "muted"],
};
const actions: Record<string, string> = {
  submit: "提交注册申请",
  resubmit: "重新提交注册申请",
  approve: "审核通过",
  reject: "审核驳回",
  create: "建立注册草稿",
  edit: "修改注册资料",
};
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
});

export function RegistrationReview({
  id,
  csrf,
  onClose,
  onChanged,
}: {
  id: number;
  csrf: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const canReview = useCapability("registrations.review");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [roleOptions, setRoleOptions] = useState<ApiSchemas["RegistrationOptions"] | null>(null);
  const [roleLoadError, setRoleLoadError] = useState("");
  const [dialog, setDialog] = useState(false);
  const [action, setAction] = useState<"approve" | "reject">("approve");
  const [comment, setComment] = useState("");
  const [profile, setProfile] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    const { data, error } = await typedApi.GET(
      "/api/v1/registrations/{registration_id}",
      { cache: "no-store", params: { path: { registration_id: id } } },
    );
    if (!data) throw new Error(apiError(error, "注册申请读取失败"));
    setDetail(data);
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [id]);

  async function loadRoleOptions() {
    setRoleLoadError("");
    setRoleOptions(null);
    try {
      const { data, error } = await typedApi.GET("/api/v1/registrations/options", {
        cache: "no-store",
      });
      if (!data) throw new Error(apiError(error, "角色选项读取失败"));
      setRoleOptions(data);
    } catch (e) {
      setRoleLoadError(e instanceof Error ? e.message : "角色选项读取失败");
    }
  }

  const profiles = roleOptions?.items ?? [];
  const chosen = profiles.find((p) => String(p.id) === profile);
  const usesBaseRole = profile === "default" && roleOptions?.default_role_allowed;
  const canApprove = Boolean(chosen || usesBaseRole);

  async function review() {
    if (!detail) return;
    if (action === "reject" && !comment.trim()) {
      setError("驳回时请填写备注，备注将作为原因短信通知联系人");
      return;
    }
    if (action === "approve" && !canApprove) {
      setError("请选择当前岗位可下发的运营商角色");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST(
        "/api/v1/registrations/{registration_id}/review",
        {
          headers: { "x-csrf-token": csrf },
          params: { path: { registration_id: detail.id } },
          body: {
            version: detail.version,
            action,
            comment: comment.trim(),
            role_profile_id: action === "approve" && chosen ? chosen.id : null,
            role_profile_version:
              action === "approve" && chosen ? chosen.version : null,
          },
        },
      );
      if (!data) throw new Error(apiError(error, "审核提交失败"));
      setResult(data);
      setDialog(false);
      setComment("");
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "审核提交失败");
    } finally {
      setBusy(false);
    }
  }

  const [stateLabel, tone] = states[detail?.status ?? "draft"];
  const materials = (kind: string) =>
    (detail?.attachments ?? []).filter((m) => (m.kind ?? "other") === kind);

  return (
    <div
      className="application-detail record-detail registration-review"
      role="region"
      aria-label="运营商审核"
    >
      <div className="registration-review-head">
        <h3>运营商审核</h3>
        <div className="action-row">
          <button className="outline" onClick={onClose} disabled={busy}>
            返回
          </button>
          {canReview && detail?.status === "submitted" && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                setError("");
                setProfile("");
                setDialog(true);
                void loadRoleOptions();
              }}
            >
              审核
            </button>
          )}
        </div>
      </div>
      {error && !dialog && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {result && (
        <div className="registration-result" role="status">
          {result.status === "approved" ? (
            <>
              <strong>审核通过，已开通企业账号</strong>
              <p>
                登录账号：{result.username}
                {result.initial_password ? (
                  <>
                    {" "}
                    · 初始密码：<code>{result.initial_password}</code>
                  </>
                ) : null}
              </p>
              <p className="muted">
                {result.sms_status === "demo_not_sent"
                  ? "演示环境未接入短信通道，短信未实际发送。请将账号和初始密码告知联系人；本密码仅显示一次，首次登录须修改。"
                  : "短信通道尚未配置，账号与初始密码未能发送，请联系平台管理员。"}
              </p>
            </>
          ) : (
            <>
              <strong>已驳回</strong>
              <p className="muted">
                {result.sms_status === "demo_not_sent"
                  ? "驳回原因将短信通知联系人（演示环境未实际发送）。企业可修改后重新提交申请。"
                  : "短信通道尚未配置，驳回结果未能发送。"}
              </p>
            </>
          )}
        </div>
      )}
      {!detail ? (
        <p className="empty" role="status">
          正在读取注册申请…
        </p>
      ) : (
        <>
          <section className="registration-block">
            <h4>企业信息</h4>
            <dl>
              <dt>企业名称</dt>
              <dd>
                {detail.company_name} <em className={tone}>{stateLabel}</em>
              </dd>
              <dt>统一社会信用代码</dt>
              <dd>{detail.credit_code}</dd>
              <dt>所属区域</dt>
              <dd>{detail.district ? `福州市${detail.district}` : "未填写"}</dd>
              <dt>企业注册地址</dt>
              <dd>{detail.registration_address || "未填写"}</dd>
            </dl>
          </section>
          <section className="registration-block">
            <h4>联系人</h4>
            <dl>
              <dt>联系人姓名</dt>
              <dd>{detail.contact_name || "未填写"}</dd>
              <dt>联系人手机</dt>
              <dd>{detail.contact_phone || "未填写"}</dd>
              <dt>联系人邮箱</dt>
              <dd>{detail.contacts?.[0]?.email || "未留存"}</dd>
            </dl>
          </section>
          <section className="registration-block">
            <h4>资质信息</h4>
            <dl>
              {["business_license", "other"].map((kind) => (
                <div className="registration-files" key={kind}>
                  <dt>
                    {kind === "business_license" ? "营业执照" : "其他材料"}
                  </dt>
                  <dd>
                    {materials(kind).length ? (
                      materials(kind).map((m) => (
                        <span className="registration-file" key={m.id}>
                          <FileText aria-hidden />
                          <span>
                            {m.filename}
                            {m.kind ? null : (
                              <small>
                                {" "}
                                · {registrationMaterialLabel(m.kind)}
                              </small>
                            )}
                          </span>
                          <a
                            href={`/api/v1/registrations/${detail.id}/attachments/${m.id}/download`}
                          >
                            下载
                          </a>
                        </span>
                      ))
                    ) : (
                      <span className="muted">未上传</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <details className="registration-history">
            <summary>办理记录（{detail.history.length}）</summary>
            <ol>
              {detail.history.map((h, i) => (
                <li key={i}>
                  {clock.format(new Date(h.created_at))} ·{" "}
                  {actions[h.action] ?? h.action}
                  {h.comment ? ` · ${h.comment}` : ""}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
      {dialog && detail && (
        <div className="modal-backdrop" role="presentation">
          <form
            className="modal registration-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="运营商审核"
            onSubmit={(e) => {
              e.preventDefault();
              void review();
            }}
          >
            <h3>运营商审核</h3>
            <fieldset>
              <legend className="required">审核结果</legend>
              <label>
                <input
                  type="radio"
                  name="registration-result"
                  checked={action === "approve"}
                  onChange={() => setAction("approve")}
                />
                通过
              </label>
              <label>
                <input
                  type="radio"
                  name="registration-result"
                  checked={action === "reject"}
                  onChange={() => setAction("reject")}
                />
                驳回
              </label>
            </fieldset>
            <label>
              备注
              <textarea
                aria-label="审核备注"
                placeholder={
                  action === "reject"
                    ? "请输入驳回原因（将短信通知联系人）"
                    : "请输入备注信息"
                }
                value={comment}
                maxLength={2000}
                onChange={(e) => setComment(e.target.value)}
              />
            </label>
            {action === "approve" && (
              <>
                <label>
                  关联角色
                  <RoleSelect
                    label="分配权限角色"
                    options={profiles}
                    value={profile}
                    required
                    disabled={busy || !roleOptions || (!profiles.length && !roleOptions.default_role_allowed)}
                    emptyLabel={roleLoadError ? "角色读取失败" : !roleOptions ? "正在读取角色…" :
                      profiles.length || roleOptions.default_role_allowed ? "请选择运营商角色" : "暂无可选角色"}
                    onChange={setProfile}
                  >
                    {roleOptions?.default_role_allowed && (
                      <option value="default">运营商基础权限（该端全部权限）</option>
                    )}
                  </RoleSelect>
                </label>
                {roleLoadError ? (
                  <div className="action-row">
                    <p role="alert" className="error">{roleLoadError}</p>
                    <button type="button" className="outline" onClick={() => void loadRoleOptions()}>
                      重新读取
                    </button>
                  </div>
                ) : roleOptions && !profiles.length && !roleOptions.default_role_allowed ? (
                  <p className="muted">请在「角色管理」配置可分配的运营商角色。</p>
                ) : null}
              </>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="action-row">
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => setDialog(false)}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={busy || (action === "approve" && !canApprove)}
              >
                {busy ? "正在保存…" : "保存"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
