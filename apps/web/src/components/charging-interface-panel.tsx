"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { useInboxTarget } from "./business-view-context";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { StatusTag } from "./ui/status-tag";

type Interface = ApiSchemas["InterfaceStatus"];
type ReviewAction = ApiSchemas["InterfaceReview"]["action"];
const labels: Record<Interface["status"], string> = {
  pilot: "已启用试点接口",
  pending: "待审核",
  rejected: "已退回",
  approved: "已启用",
  paused: "已暂停",
};
const submittedTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});
const verificationLabels: Record<string, string> = {
  pending: "待校验",
  running: "校验中",
  retry: "等待重试",
  succeeded: "校验完成",
  failed: "校验失败",
};

function ConnectionFields({
  item,
}: {
  item: Interface | ApiSchemas["PreviousPull"];
}) {
  return (
    <>
      <div>
        <dt>服务主机</dt>
        <dd>{item.service_origin}</dd>
      </div>
      <div>
        <dt>调用方编号</dt>
        <dd>{item.client_operator_id}</dd>
      </div>
      <div>
        <dt>上游运营商编号</dt>
        <dd>{item.upstream_operator_id}</dd>
      </div>
    </>
  );
}

function PullHistory({ history }: { history: ApiSchemas["PreviousPull"] }) {
  const inventory = history.inventory;
  return (
    <section
      className="sync-request-receipt sync-interface pull-history"
      aria-label="历史拉取配置"
    >
      <h3>历史拉取配置</h3>
      <dl>
        <ConnectionFields item={history} />
        <div>
          <dt>原环境最近成功拉取（北京时间）</dt>
          <dd>{submittedTime.format(new Date(history.last_success_at))}</dd>
        </div>
        {inventory && (
          <>
            <div>
              <dt>场站所在区县</dt>
              <dd>{inventory.districts.join("、") || "—"}</dd>
            </div>
            <div>
              <dt>该接口对应的台账</dt>
              <dd>
                {inventory.stations} 座场站 · {inventory.equipment} 台设备 ·{" "}
                {inventory.connectors} 个充电接口
              </dd>
            </div>
          </>
        )}
      </dl>
      <p>
        原环境的拉取凭据未迁入。如需启用主动拉取，请使用供数方提供的完整 HTTPS
        地址和密钥提交接入申请。
      </p>
    </section>
  );
}

function InterfaceDetails({
  item,
  own,
}: {
  item: Interface;
  own?: ApiSchemas["OwnInterface"];
}) {
  return (
    <div className="sync-request-receipt sync-interface">
      <h3>{own ? "当前接入资料" : item.operator_name}</h3>
      <dl>
        <div>
          <dt>接入状态</dt>
          <dd>
            {own && item.status === "approved"
              ? "审核通过"
              : own && item.status === "pilot"
                ? "试点接口"
                : labels[item.status]}
          </dd>
        </div>
        <ConnectionFields item={item} />
        {own?.last_success_at && (
          <div>
            <dt>最近成功拉取（北京时间）</dt>
            <dd>{submittedTime.format(new Date(own.last_success_at))}</dd>
          </div>
        )}
        {item.submitted_at && (
          <div>
            <dt>提交时间（北京）</dt>
            <dd>{submittedTime.format(new Date(item.submitted_at))}</dd>
          </div>
        )}
        {item.contact_name && (
          <div>
            <dt>对接人</dt>
            <dd>{item.contact_name}</dd>
          </div>
        )}
        {item.contact_phone && (
          <div>
            <dt>联系电话</dt>
            <dd>{item.contact_phone}</dd>
          </div>
        )}
        {item.authorized_districts.length > 0 && (
          <div>
            <dt>同步区县</dt>
            <dd>{item.authorized_districts.join("、")}</dd>
          </div>
        )}
      </dl>
      {item.verification_status && (
        <p>
          {verificationLabels[item.verification_status] ??
            item.verification_status}
          {item.verified_stations != null &&
            ` · 范围内 ${item.verified_stations} 座场站`}
          {item.verification_note && ` · ${item.verification_note}`}
        </p>
      )}
      {item.note && <p>监管意见 · {item.note}</p>}
    </div>
  );
}

const connectionFields = [
  { key: "base_url", label: "互联互通接口地址", type: "url", max: 1000 },
  {
    key: "client_operator_id",
    label: "调用方运营商编号",
    type: "text",
    max: 9,
  },
  {
    key: "upstream_operator_id",
    label: "上游运营商编号",
    type: "text",
    max: 9,
  },
] as const;
const credentialFields = [
  { key: "operator_secret", label: "运营商密钥", type: "password", max: 256 },
  { key: "sig_secret", label: "签名密钥", type: "password", max: 256 },
  { key: "data_secret", label: "数据加密密钥", type: "password", max: 16 },
  { key: "data_iv", label: "初始化向量", type: "password", max: 16 },
] as const;
const contactFields = [
  { key: "contact_name", label: "对接人", type: "text", max: 80 },
  { key: "contact_phone", label: "联系电话", type: "tel", max: 80 },
] as const;
type InterfaceField = (
  typeof connectionFields | typeof credentialFields | typeof contactFields
)[number];

export function ChargingInterfacePanel({
  csrf,
  review,
  onBack,
}: { csrf: string } & (
  { review: true; onBack: () => void } | { review: false; onBack?: never }
)) {
  const revision = usePageRefresh();
  const canSubmit = useCapability("applications.submit");
  const canReviewSync = useCapability("sync.write");
  const canReviewApplication = useCapability("applications.review");
  const [own, setOwn] = useState<ApiSchemas["OwnInterface"] | null>(null);
  const [items, setItems] = useState<Interface[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useInboxTarget("charging_interface", (id) => {
    if (review) setSelected(id);
  });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = items?.find((item) => item.operator_id === selected);
  const ownItem = own?.interface;
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const collapsible = Boolean(
    own?.previous_pull || ownItem?.status === "pilot",
  );
  const waiting = review
    ? items?.some((item) =>
        ["pending", "running", "retry"].includes(
          item.verification_status ?? "",
        ),
      )
    : ownItem?.status === "pending";

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const options = {
          cache: "no-store" as const,
          signal: controller.signal,
        };
        if (review) {
          const result = await typedApi.GET(
            "/api/v1/charging-interfaces",
            options,
          );
          if (!result.data)
            throw Error(apiError(result.error, "接口申请读取失败"));
          if (!controller.signal.aborted) setItems(result.data.items);
        } else {
          const result = await typedApi.GET(
            "/api/v1/charging-interfaces/me",
            options,
          );
          if (!result.data)
            throw Error(apiError(result.error, "接口接入状态读取失败"));
          if (!controller.signal.aborted) setOwn(result.data);
        }
      } catch (reason) {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "读取失败");
      }
    }
    if (!busy) void load();
    const timer = waiting && !busy ? window.setInterval(load, 5000) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [review, revision, waiting, busy]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !own) return;
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<
      InterfaceField["key"],
      string
    >;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await typedApi.POST("/api/v1/charging-interfaces/me", {
        headers: { "x-csrf-token": csrf },
        body: { ...values, version: ownItem?.version ?? 0 },
      });
      if (!result.data) throw Error(apiError(result.error, "提交接口申请失败"));
      setOwn({ ...own, previous_pull: null, interface: result.data });
      setExpanded(false);
      form.reset();
      setMessage("接口资料已提交，等待监管审核。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "提交失败");
    } finally {
      setBusy(false);
    }
  }

  async function decide(action: ReviewAction) {
    if (!current || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await typedApi.POST(
        "/api/v1/charging-interfaces/{operator_id}/review",
        {
          params: { path: { operator_id: current.operator_id } },
          headers: { "x-csrf-token": csrf },
          body: { version: current.version, action, note },
        },
      );
      if (!result.data) throw Error(apiError(result.error, "接口审核操作失败"));
      setItems(
        (previous) =>
          previous?.map((item) =>
            item.operator_id === result.data.operator_id ? result.data : item,
          ) ?? [],
      );
      setNote("");
      setMessage(
        {
          verify: "接口校验已提交，结果会自动更新。",
          approve: "接口已启用，已安排首次台账同步。",
          reject: "申请已退回运营商。",
          pause: "接口已暂停。",
        }[action],
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  const formAvailable =
    own?.submission_enabled &&
    canSubmit &&
    (!ownItem || ["pilot", "rejected", "paused"].includes(ownItem.status));
  const loading = review ? items === null : own === null;

  function renderField({ key, label, type, max }: InterfaceField) {
    return (
      <label key={key} data-interface-field={key}>
        {label}
        <input
          name={key}
          type={type}
          maxLength={max}
          required
          disabled={busy}
          autoComplete={type === "password" ? "new-password" : "off"}
          pattern={key.endsWith("_id") ? "[A-Z0-9]{9}" : undefined}
          defaultValue={
            key === "client_operator_id" || key === "upstream_operator_id"
              ? (ownItem?.[key] ?? own?.previous_pull?.[key] ?? "")
              : key === "contact_name" || key === "contact_phone"
                ? (ownItem?.[key] ?? "")
                : ""
          }
        />
      </label>
    );
  }

  return (
    <section
      className="panel charging-interface-panel"
      aria-label={review ? "接口接入记录" : "接口配置"}
    >
      {review && (
        <div className="panel-title">
          <h2>{current ? "接口接入详情" : "接口接入记录"}</h2>
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={() => {
              if (!current) {
                onBack();
                return;
              }
              setSelected(null);
              setNote("");
              setError("");
              setMessage("");
            }}
          >
            {current ? "返回接口记录" : "返回同步任务"}
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="sync-request-receipt" role="status">
          {message}
        </p>
      )}
      {loading && !error && <p className="empty">正在读取接口接入资料…</p>}
      {!review && own && (
        <>
          <div className="panel-title pull-heading">
            <div>
              <h2>主动拉取</h2>
              {own.pull_available ? (
                <StatusTag tone="success">已启用</StatusTag>
              ) : ownItem || own.previous_pull ? (
                <StatusTag tone="warning">当前未启用</StatusTag>
              ) : (
                <StatusTag tone="neutral">未配置</StatusTag>
              )}
              <span className="muted">{own.operator_name}</span>
            </div>
            {formAvailable && collapsible && (
              <button
                type="button"
                className={expanded ? "outline" : "primary"}
                aria-expanded={expanded}
                aria-controls={formId}
                disabled={busy}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "收起申请表" : "发起接入申请"}
              </button>
            )}
          </div>
          {ownItem && <InterfaceDetails item={ownItem} own={own} />}
          {own.previous_pull && <PullHistory history={own.previous_pull} />}
          {ownItem?.status === "pending" && (
            <p className="sync-request-receipt">
              等待监管核验。接入后可在「接入汇总」查看同步台账。
            </p>
          )}
          {!own.submission_enabled && canSubmit && (
            <p className="sync-request-receipt">
              当前账号或环境未开通接口资料提交。
            </p>
          )}
          {ownItem?.status === "pilot" && !canSubmit && (
            <p className="sync-request-receipt">
              当前账号可查看试点资料。提交申请需本企业的接入申报权限。
            </p>
          )}
          {formAvailable && (
            <form
              id={formId}
              hidden={collapsible && !expanded}
              className="charging-interface-form"
              onSubmit={submit}
              autoComplete="off"
            >
              <h3>接口接入申请表</h3>
              <p className="muted">
                {own.previous_pull
                  ? "已填入历史运营商编号，请核对后补充接入资料，提交后由监管端核验。"
                  : "填写供数方发放的接入资料，提交后由监管端核验。"}
              </p>
              <fieldset>
                <legend>接入信息</legend>
                <div className="charging-interface-fields">
                  <label data-interface-field="company">
                    企业名称
                    <input value={own.operator_name} readOnly />
                  </label>
                  {connectionFields.map(renderField)}
                </div>
              </fieldset>
              <fieldset>
                <legend>接口凭据</legend>
                <div className="charging-interface-fields">
                  {credentialFields.map(renderField)}
                </div>
              </fieldset>
              <fieldset>
                <legend>对接人信息</legend>
                <div className="charging-interface-fields">
                  {contactFields.map(renderField)}
                </div>
              </fieldset>
              <div className="action-row">
                <button type="submit" className="primary" disabled={busy}>
                  提交审核
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {review && items && !current && (
        <div className="table-wrap">
          <table aria-label="接口接入申请">
            <thead>
              <tr>
                <th>运营商</th>
                <th>调用方编号</th>
                <th>上游运营商编号</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.operator_id}>
                  <td>
                    <strong>{item.operator_name}</strong>
                  </td>
                  <td>{item.client_operator_id}</td>
                  <td>{item.upstream_operator_id}</td>
                  <td>{labels[item.status]}</td>
                  <td>
                    <div className="row-links">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setSelected(item.operator_id)}
                      >
                        查看
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!items.length && <p className="empty">暂无接口接入申请。</p>}
        </div>
      )}
      {review && current && (
        <>
          <InterfaceDetails item={current} />
          {canReviewSync &&
            canReviewApplication &&
            ["pending", "approved"].includes(current.status) && (
              <div className="charging-interface-form">
                {current.status === "pending" && !current.destination_ready && (
                  <p>该地址尚未获部署授权。请核对供数地址后安排联调。</p>
                )}
                <label>
                  处理意见（退回、暂停时必填）
                  <textarea
                    rows={2}
                    maxLength={300}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <div className="action-row">
                  {current.status === "pending" ? (
                    <>
                      <button
                        type="button"
                        className="outline"
                        disabled={
                          busy ||
                          !current.destination_ready ||
                          ["pending", "running", "retry"].includes(
                            current.verification_status ?? "",
                          )
                        }
                        onClick={() => decide("verify")}
                      >
                        校验接口
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || !current.review_ready}
                        onClick={() => decide("approve")}
                      >
                        通过并启用
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={busy || !note.trim()}
                        onClick={() => decide("reject")}
                      >
                        退回
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="outline"
                      disabled={busy || !note.trim()}
                      onClick={() => decide("pause")}
                    >
                      暂停同步
                    </button>
                  )}
                </div>
              </div>
            )}
        </>
      )}
    </section>
  );
}
