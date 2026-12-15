"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { ConfirmDialog, Pager, QueryBar, TableToolbar } from "./list-kit";
import { useCapability } from "./permissions";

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
  edit: "修改申请说明",
  material_upload: "上传ZIP材料",
  material_delete: "删除未提交材料",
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
  claimId,
  stationName,
  amount,
  fixed,
  canAdjust,
  canReview,
  busy,
  error,
  onCancel,
  onSave,
}: {
  claimId: number;
  stationName: string;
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
        className="modal registration-dialog review-dialog subsidy-decision-dialog"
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
        <div className="subsidy-decision-heading">
          <h3>补贴审核</h3>
          <p>SUB-{claimId} · {stationName}</p>
        </div>
        {canReview && (
          <fieldset className="subsidy-decision-options">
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
  reviewMode = false,
  onEnterReview,
  audience = "regulator",
  applicationYear,
  headerActions,
  editor,
  historyOpen = false,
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
  reviewMode?: boolean;
  onEnterReview?: () => void;
  /** Operator prototype f-kZwWDpiW / qaQiDwHx3u: 申请信息 + 审核结果 with the device table. */
  audience?: "regulator" | "operator";
  applicationYear?: number | null;
  headerActions?: ReactNode;
  /** Draft editing form shown under the cards instead of the read-only note and materials. */
  editor?: ReactNode;
  historyOpen?: boolean;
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
  const [deviceDraftQuery, setDeviceDraftQuery] = useState({ code: "", type: "" });
  const [deviceQuery, setDeviceQuery] = useState({ code: "", type: "" });
  const [devicePage, setDevicePage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const canExport = useCapability("subsidy.export");
  const operator = audience === "operator";
  const reviewed = ["approved", "rejected", "disbursed"].includes(claim.status);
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
  const reviewingClaim = reviewable && reviewMode;
  const editDevices = reviewingClaim && canAdjust && Boolean(calculation);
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
  const shownDevices = (devices?.items ?? []).filter(
    (item) =>
      (!deviceQuery.code || item.equipment_code.includes(deviceQuery.code)) &&
      (!deviceQuery.type || item.equipment_type === deviceQuery.type),
  );
  const pagedDevices = shownDevices.slice((devicePage - 1) * 10, devicePage * 10);
  const reviewState =
    claim.status === "draft"
      ? "待提交"
      : claim.status === "submitted"
        ? "审核中"
        : claim.status === "rejected"
          ? "已审核（驳回）"
          : claim.status === "withdrawn"
            ? "已撤回"
            : "已审核";
  async function exportDevices() {
    setExporting(true);
    setExportError("");
    try {
      const { data, error } = await typedApi.GET("/api/v1/subsidy/claims/{claim_id}/devices/export", {
        params: { path: { claim_id: claim.id } },
        parseAs: "blob",
        cache: "no-store",
      });
      if (!data) throw new Error(apiError(error, "补贴审核记录导出失败"));
      const stamp = new Date()
        .toLocaleString("sv-SE", { timeZone: "Asia/Shanghai", hour12: false })
        .replace(/[-: ]/g, "");
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `补贴审核记录${stamp}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setExportError(reason instanceof Error ? reason.message : "补贴审核记录导出失败");
    } finally {
      setExporting(false);
    }
  }
  return (
    <div className="subsidy-review">
      <div className="access-review-head subsidy-review-head">
        <div>
          <div className="subsidy-review-title">
            <h2>{reviewingClaim ? "补贴审核" : "补贴申请详情"}</h2>
            <em className={tone}>{statusLabel}</em>
          </div>
          <p>SUB-{claim.id} · {stationName}</p>
        </div>
        <div className="action-row">
          {headerActions}
          <button
            type="button"
            className="outline"
            aria-label="关闭补贴详情"
            disabled={busy}
            onClick={onClose}
          >
            返回
          </button>
          {reviewable && !reviewingClaim && (
            <button type="button" className="primary" disabled={busy} onClick={onEnterReview}>
              进入审核
            </button>
          )}
          {reviewingClaim && (
            <button
              type="button"
              className="primary"
              disabled={busy || invalidDevice || (editDevices && !devices)}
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
              ...(applicationYear !== undefined
                ? ([["补贴年度", applicationYear ?? "未留存"]] as [string, ReactNode][])
                : []),
              ["场站名称", stationName],
              ...(operator ? [] : ([["运营商", operatorName]] as [string, ReactNode][])),
              ["申请周期", `${claim.start_date} 至 ${claim.end_date}`],
              ...((editor
                ? []
                : [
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
                  ]) as [string, ReactNode][]),
            ]}
          />
        </section>
        <section className="review-block" aria-label={operator ? "审核结果" : "补贴信息"}>
          <h3>{operator ? "审核结果" : "补贴信息"}</h3>
          <Facts
            rows={[
              ...(operator ? ([["审核状态", reviewState]] as [string, ReactNode][]) : []),
              ["汇算补贴", yuan(calculation?.pre_coefficient_amount ?? claim.base_amount)],
              ["星级系数", coefficient],
              [
                "实际补贴金额",
                <strong className="subsidy-actual-amount" key="amount">
                  {operator && !reviewed ? "审核后确定" : yuan(editDevices && devices ? deviceTotal : claim.adjusted_amount)}
                </strong>,
              ],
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
      {editor}
      <section className="review-block" aria-label="设备运行明细">
        <h3>设备运行明细</h3>
        {calculation && (
          <QueryBar
            label="设备运行明细筛选"
            collapsible={false}
            searchLabel="查询设备运行明细"
            resetLabel="重置设备运行明细"
            onSearch={() => {
              setDeviceQuery(deviceDraftQuery);
              setDevicePage(1);
            }}
            onReset={() => {
              setDeviceDraftQuery({ code: "", type: "" });
              setDeviceQuery({ code: "", type: "" });
              setDevicePage(1);
            }}
          >
            <label>
              设备编码
              <input
                aria-label="设备运行明细编码"
                placeholder="请输入设备编码"
                maxLength={100}
                value={deviceDraftQuery.code}
                onChange={(e) => setDeviceDraftQuery({ ...deviceDraftQuery, code: e.target.value })}
              />
            </label>
            <label>
              设备类型
              <select
                aria-label="设备运行明细类型"
                value={deviceDraftQuery.type}
                onChange={(e) => setDeviceDraftQuery({ ...deviceDraftQuery, type: e.target.value })}
              >
                <option value="">全部设备类型</option>
                {Object.entries(deviceTypes).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </QueryBar>
        )}
        {calculation && reviewed && canExport && (
          <TableToolbar>
            <button
              type="button"
              className="outline"
              aria-label="导出补贴审核记录"
              disabled={exporting || !devices}
              onClick={() => void exportDevices()}
            >
              {exporting ? "正在导出…" : "导出"}
            </button>
          </TableToolbar>
        )}
        {exportError && (
          <p className="error" role="alert">
            {exportError}
          </p>
        )}
        {calculation ? (
          <>
            <div className="table-wrap" role="region" aria-label="设备明细表，可横向滚动" tabIndex={0}>
              <table className="fit-table subsidy-device-table" aria-label="设备运行明细表">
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
                    ].map((label, index) => (
                      <th key={label} scope="col" className={index === 3 || index >= 5 ? "numeric-cell" : undefined}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {pagedDevices.map((item) => (
                    <tr key={item.equipment_code}>
                      <td className="nowrap">{item.equipment_code}</td>
                      <td className="record-list-key">{item.name || "—"}</td>
                      <td>{deviceTypes[item.equipment_type] ?? item.equipment_type}</td>
                      <td className="numeric-cell">{item.power_kw ?? "—"}</td>
                      <td className="cell-meta">{item.production_date ?? "—"}</td>
                      <td className="numeric-cell">{item.kwh}</td>
                      <td className="numeric-cell">{item.fault_pct == null ? "—" : `${item.fault_pct}%`}</td>
                      <td className="numeric-cell">{item.offline_pct == null ? "—" : `${item.offline_pct}%`}</td>
                      <td className="numeric-cell">{item.calculated_amount}</td>
                      <td className="numeric-cell">
                        {editDevices ? (
                          <input
                            className="device-actual-input"
                            aria-label={`实际补贴金额 ${item.equipment_code}`}
                            inputMode="decimal"
                            aria-invalid={deviceDraft[item.equipment_code] !== undefined &&
                              !MONEY.test(deviceDraft[item.equipment_code].trim())}
                            value={deviceDraft[item.equipment_code] ?? item.actual_amount}
                            onChange={(e) =>
                              setDeviceDraft({ ...deviceDraft, [item.equipment_code]: e.target.value })
                            }
                          />
                        ) : operator && !reviewed ? (
                          "--"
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
            </div>
            {!devices && !deviceError && <p className="empty" role="status">正在读取设备运行明细…</p>}
            {deviceError && (
              <p className="error" role="alert">
                {deviceError}
              </p>
            )}
            {devices && !devices.items.length && <p className="empty">本次申请没有设备明细</p>}
            {devices && !!devices.items.length && !shownDevices.length && (
              <p className="empty">当前条件没有设备</p>
            )}
            {shownDevices.length > 10 && (
              <Pager
                page={devicePage}
                pageSize={10}
                total={shownDevices.length}
                onPage={setDevicePage}
                prevLabel="设备运行明细上一页"
                nextLabel="设备运行明细下一页"
              />
            )}
            <p className="muted subsidy-device-note">
              {operator
                ? "实际补贴金额由监管审核确定，审核完成后显示并可导出补贴审核记录。"
                : editDevices
                  ? "逐台金额默认按汇算补贴乘以星级系数计算。修改后，上方实际补贴金额会同步更新。"
                  : "设备金额按本次申请留存的核算依据展示。"}
            </p>
          </>
        ) : (
          <p className="muted">
            {claim.snapshot?.details
              ? "该申请为站级电量核算（历史口径），未留存设备明细；按日电量见下方办理记录。"
              : "历史核算明细未留存，未使用当前政策或零金额补写。"}
          </p>
        )}
      </section>
      <details className="review-history" open={historyOpen || undefined}>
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
          claimId={claim.id}
          stationName={stationName}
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
