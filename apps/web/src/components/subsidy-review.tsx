"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { ConfirmDialog } from "./list-kit";

type Claim = ApiSchemas["SubsidyClaimDetail"];
type Devices = ApiSchemas["ClaimDeviceSummaryList"];
type Material = ApiSchemas["SubsidyMaterialItem"];

const tones: Record<string, string> = {
  submitted: "amber",
  approved: "green",
  disbursed: "green",
  rejected: "red",
};
const actions: Record<string, string> = {
  create: "创建申请",
  edit: "编辑申请",
  submit: "提交审核",
  withdraw: "撤回申请",
  adjust: "调整实际补贴",
  approve: "审核通过",
  reject: "审核驳回",
  record_disbursement: "确认发放",
};
const deviceTypes: Record<string, string> = {
  dc: "直流设备",
  ac: "交流设备",
  swapping: "换电设备",
  unknown: "未识别",
};
const starNames = ["无星", "一星", "二星", "三星", "四星", "五星"];
const clock = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const yuan = (value: string | null | undefined) => (value == null ? "—" : `${value} 元`);
const MONEY = /^\d{1,13}(\.\d{1,2})?$/;
function cents(value: string) {
  const [whole, fraction = ""] = value.trim().split(".");
  return BigInt(whole || "0") * BigInt(100) + BigInt((fraction + "00").slice(0, 2));
}
function yuanOf(value: bigint) {
  const sign = value < BigInt(0) ? "-" : "";
  const abs = value < BigInt(0) ? -value : value;
  return `${sign}${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, "0")}`;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="review-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Prototype 补贴审核: 审核结果, the actual subsidy (pre-filled with the current amount) and 备注. */
function ReviewDialog({
  amount,
  fixed,
  canAdjust,
  canReview,
  busy,
  error,
  onCancel,
  onSave,
}: {
  amount: string;
  /** Set when per-device amounts decide the total; the field is then read-only. */
  fixed: boolean;
  canAdjust: boolean;
  canReview: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (result: "approve" | "reject" | null, actual: string, comment: string) => void;
}) {
  const [result, setResult] = useState<"approve" | "reject" | null>(null);
  const [actual, setActual] = useState(amount);
  const [comment, setComment] = useState("");
  const [problem, setProblem] = useState("");
  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal registration-dialog review-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="补贴审核"
        onSubmit={(event) => {
          event.preventDefault();
          if (canReview && !result) return setProblem("请选择审核结果");
          if (canAdjust && !fixed && result !== "reject" && !MONEY.test(actual.trim()))
            return setProblem("实际补贴金额须为不小于零、最多两位小数的数字");
          if (!comment.trim()) return setProblem("请填写审核备注");
          setProblem("");
          onSave(result, actual.trim(), comment.trim());
        }}
      >
        <h3>补贴审核</h3>
        {canReview && (
          <fieldset>
            <legend className="required">审核结果</legend>
            <label>
              <input
                type="radio"
                name="subsidy-result"
                checked={result === "approve"}
                onChange={() => setResult("approve")}
              />
              通过
            </label>
            <label>
              <input
                type="radio"
                name="subsidy-result"
                checked={result === "reject"}
                onChange={() => setResult("reject")}
              />
              驳回
            </label>
          </fieldset>
        )}
        {canAdjust && result !== "reject" && (
          <label>
            <span className="required">实际补贴金额（元）</span>
            <input
              aria-label="实际补贴金额"
              inputMode="decimal"
              value={fixed ? amount : actual}
              readOnly={fixed}
              onChange={(e) => setActual(e.target.value)}
            />
            {fixed && <small className="muted">按设备运行明细中的逐台实际补贴合计</small>}
          </label>
        )}
        <label>
          <span className="required">备注</span>
          <textarea
            aria-label="补贴审核备注"
            placeholder={result === "reject" ? "请输入驳回原因" : "请输入审核意见或金额调整依据"}
            value={comment}
            maxLength={2000}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {(problem || error) && (
          <p role="alert" className="error">
            {problem || error}
          </p>
        )}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onCancel}>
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

/**
 * Prototype agcD3RUmq (审核) / AGN6rzwsz (详情): 申请信息 beside 补贴信息, then 设备运行明细
 * per device. Device-day evidence and the review trail stay in the folded 办理记录.
 */
export function SubsidyReview({
  claim,
  statusLabel,
  stationName,
  operatorName,
  busy,
  canReview,
  canAdjust,
  canDisburse,
  error,
  evidence,
  onClose,
  onDecide,
  onDisburse,
}: {
  claim: Claim;
  statusLabel: string;
  stationName: string;
  operatorName: string;
  busy: boolean;
  canReview: boolean;
  canAdjust: boolean;
  canDisburse: boolean;
  error: string;
  evidence: ReactNode;
  onClose: () => void;
  onDecide: (
    result: "approve" | "reject" | null,
    actual: string,
    comment: string,
    deviceAmounts?: Record<string, string>,
  ) => Promise<boolean>;
  onDisburse: (comment: string) => Promise<boolean>;
}) {
  const [devices, setDevices] = useState<Devices | null>(null);
  // Prototype agcD3RUmq *实际补贴金额: per-device amounts typed on the review page.
  const [deviceDraft, setDeviceDraft] = useState<Record<string, string>>({});
  const [deviceError, setDeviceError] = useState("");
  const [materials, setMaterials] = useState<Material[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [disbursing, setDisbursing] = useState(false);
  const [voucher, setVoucher] = useState("");
  const [voucherError, setVoucherError] = useState("");
  const calculation = claim.snapshot?.device_calculation;
  useEffect(() => {
    if (!calculation) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/subsidy/claims/{claim_id}/devices", {
        params: { path: { claim_id: claim.id } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "设备运行明细读取失败"));
        setDevices(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setDeviceError(e instanceof Error ? e.message : "设备运行明细读取失败");
      });
    return () => controller.abort();
  }, [claim.id, calculation]);
  useEffect(() => {
    if (claim.snapshot?.submission) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/subsidy/claims/{claim_id}/attachments", {
        params: { path: { claim_id: claim.id } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (data && !controller.signal.aborted) setMaterials(data.items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [claim.id, claim.snapshot?.submission]);
  const submission = claim.snapshot?.submission;
  const files = submission?.materials ?? materials;
  const note = submission?.note || claim.application_note || "未填写";
  const tone = tones[claim.status] ?? "muted";
  const reviewable = claim.status === "submitted" && (canReview || canAdjust);
  const editDevices = claim.status === "submitted" && canAdjust && Boolean(calculation);
  const changed = Object.fromEntries(
    (devices?.items ?? [])
      .filter((item) => {
        const value = deviceDraft[item.equipment_code];
        return value !== undefined && MONEY.test(value.trim()) && cents(value) !== cents(item.actual_amount);
      })
      .map((item) => [item.equipment_code, deviceDraft[item.equipment_code].trim()]),
  );
  const invalidDevice = (devices?.items ?? []).some((item) => {
    const value = deviceDraft[item.equipment_code];
    return value !== undefined && !MONEY.test(value.trim());
  });
  const deviceTotal = yuanOf(
    cents(claim.adjusted_amount) +
      (devices?.items ?? []).reduce(
        (sum, item) =>
          changed[item.equipment_code] !== undefined
            ? sum + cents(changed[item.equipment_code]) - cents(item.actual_amount)
            : sum,
        BigInt(0),
      ),
  );
  const coefficient = calculation
    ? `${starNames[calculation.rating.stars] ?? `${calculation.rating.stars}星`}（${calculation.star_coefficient}）`
    : "—";
  return (
    <div className="subsidy-review">
      <div className="access-review-head">
        <div>
          <h2>{reviewable ? "补贴审核" : "补贴详情"}</h2>
          <p>
            SUB-{claim.id} · {stationName}
            <em className={tone}>{statusLabel}</em>
          </p>
        </div>
        <div className="action-row">
          <button
            type="button"
            className="outline"
            aria-label="关闭补贴详情"
            disabled={busy}
            onClick={onClose}
          >
            返回
          </button>
          {reviewable && (
            <button
              type="button"
              className="primary"
              disabled={busy || invalidDevice}
              title={invalidDevice ? "设备实际补贴须为不小于零、最多两位小数的金额" : undefined}
              onClick={() => setReviewing(true)}
            >
              审核
            </button>
          )}
          {claim.status === "approved" && canDisburse && (
            <button type="button" className="primary" disabled={busy} onClick={() => setDisbursing(true)}>
              确认发放
            </button>
          )}
        </div>
      </div>
      {error && !reviewing && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="subsidy-review-cards">
        <section className="review-block" aria-label="申请信息">
          <h3>申请信息</h3>
          <Facts
            rows={[
              ["场站名称", stationName],
              ["运营商", operatorName],
              ["申请说明", note],
              [
                "补贴申请资料",
                files.length ? (
                  <span className="material-links" key="files">
                    {files.map((item) => (
                      <span className="review-file" key={item.id}>
                        <FileText aria-hidden />
                        <span title={item.filename}>{item.filename}</span>
                        <a href={`/api/v1/subsidy/claims/${claim.id}/attachments/${item.id}/download`}>
                          下载
                        </a>
                      </span>
                    ))}
                  </span>
                ) : (
                  "未上传"
                ),
              ],
              ["申请周期", `${claim.start_date} ~ ${claim.end_date}`],
            ]}
          />
        </section>
        <section className="review-block" aria-label="补贴信息">
          <h3>补贴信息</h3>
          <Facts
            rows={[
              ["汇算补贴", yuan(calculation?.pre_coefficient_amount ?? claim.base_amount)],
              ["星级系数", coefficient],
              ["实际补贴金额", yuan(claim.adjusted_amount)],
              [
                "发放状态",
                <em key="paid" className={claim.status === "disbursed" ? "green" : "muted"}>
                  {claim.status === "disbursed" ? "已发放" : "未发放"}
                </em>,
              ],
            ]}
          />
        </section>
      </div>
      <section className="review-block" aria-label="设备运行明细">
        <h3>设备运行明细</h3>
        {calculation ? (
          <div className="table-wrap">
            <table className="fit-table">
              <thead>
                <tr>
                  {[
                    "设备编码",
                    "电桩名称",
                    "设备类型",
                    "总功率（kW）",
                    "设备生产日期",
                    "周期内累计电量（度）",
                    "故障率",
                    "离线率",
                    "汇算补贴金额（元）",
                    editDevices ? "*实际补贴金额（元）" : "实际补贴金额（元）",
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {devices?.items.map((item) => (
                  <tr key={item.equipment_code}>
                    <td>{item.equipment_code}</td>
                    <td>{item.name || "—"}</td>
                    <td>{deviceTypes[item.equipment_type] ?? item.equipment_type}</td>
                    <td>{item.power_kw ?? "—"}</td>
                    <td>{item.production_date ?? "—"}</td>
                    <td>{item.kwh}</td>
                    <td>{item.fault_pct == null ? "—" : `${item.fault_pct}%`}</td>
                    <td>{item.offline_pct == null ? "—" : `${item.offline_pct}%`}</td>
                    <td>{item.calculated_amount}</td>
                    <td>
                      {editDevices ? (
                        <input
                          className="device-actual-input"
                          aria-label={`实际补贴金额 ${item.equipment_code}`}
                          inputMode="decimal"
                          value={deviceDraft[item.equipment_code] ?? item.actual_amount}
                          onChange={(e) =>
                            setDeviceDraft({ ...deviceDraft, [item.equipment_code]: e.target.value })
                          }
                        />
                      ) : (
                        <>
                          {item.actual_amount}
                          {item.adjusted && <small className="muted"> 已调整</small>}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {deviceError && (
              <p className="error" role="alert">
                {deviceError}
              </p>
            )}
            {devices && !devices.items.length && <p className="empty">本次申请没有设备明细</p>}
            <p className="muted subsidy-device-note">
              设备实际补贴默认为汇算补贴乘以星级系数，审核时可逐台调整；整单实际补贴以「补贴信息」为准。
            </p>
          </div>
        ) : (
          <p className="muted">该申请为站级电量核算（历史口径），未留存设备明细；按日电量见下方办理记录。</p>
        )}
      </section>
      <details className="review-history">
        <summary>办理记录（{claim.history?.length ?? 0}）</summary>
        <ol className="review-timeline">
          {(claim.history ?? []).map((item, index) => (
            <li key={index}>
              <b>{actions[item.action] ?? item.action}</b>
              <small>
                {clock(item.created_at)}
                {item.action === "adjust" ? ` · 调整 ${item.delta} 元` : ""}
              </small>
              {item.comment && <p>{item.comment}</p>}
            </li>
          ))}
        </ol>
        {evidence}
      </details>
      {reviewing && (
        <ReviewDialog
          amount={editDevices ? deviceTotal : claim.adjusted_amount}
          fixed={editDevices}
          canAdjust={canAdjust}
          canReview={canReview}
          busy={busy}
          error={error}
          onCancel={() => setReviewing(false)}
          onSave={async (result, actual, comment) => {
            const done = await onDecide(
              result,
              actual,
              comment,
              editDevices && result !== "reject" && Object.keys(changed).length ? changed : undefined,
            );
            if (done) {
              setReviewing(false);
              setDeviceDraft({});
            }
          }}
        />
      )}
      {disbursing && (
        <ConfirmDialog
          title="确认发放"
          message={`确认 SUB-${claim.id} 实际补贴 ${claim.adjusted_amount} 元已发放？本操作只登记发放状态，不发起付款。`}
          busy={busy}
          onCancel={() => {
            setDisbursing(false);
            setVoucher("");
            setVoucherError("");
          }}
          onConfirm={async () => {
            if (!voucher.trim()) {
              setVoucherError("请填写发放凭证说明");
              return;
            }
            if (await onDisburse(voucher.trim())) {
              setDisbursing(false);
              setVoucher("");
            }
          }}
        >
          <label className="confirm-field">
            发放凭证说明
            <textarea
              aria-label="发放凭证说明"
              value={voucher}
              maxLength={2000}
              onChange={(e) => setVoucher(e.target.value)}
            />
          </label>
          {voucherError && (
            <p className="error" role="alert">
              {voucherError}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
