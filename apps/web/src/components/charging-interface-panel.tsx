"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { inventoryResult, pullMode, pullTime, queryStart } from "../lib/station-pull";
import { useInboxTarget } from "./business-view-context";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import {
  isSyncRunning,
  StationSyncButton,
  useCanSyncStations,
} from "./station-sync-action";
import { changedFields, ConfigEvents } from "./charging-config-events";
import { StatusTag } from "./ui/status-tag";

type Interface = ApiSchemas["InterfaceStatus"];
const labels: Record<Interface["status"], string> = {
  pilot: "已启用试点接口",
  pending: "待校验",
  blocked: "无法校验",
  failed: "校验失败",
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
  item: ApiSchemas["PullDetails"] | ApiSchemas["PreviousPull"];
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

type Own = ApiSchemas["OwnInterface"];
type Details = ApiSchemas["PullDetails"];

function SyncSummary({ own }: { own: Own }) {
  const inventory = own.inventory ?? own.previous_pull?.inventory;
  const last = own.last_success_at ?? own.previous_pull?.last_success_at;
  const awaitingScope = own.sync_status === "pending" && !own.latest_pull?.pull_mode;
  if (!inventory && !last && !own.sync_status) return null;
  const statuses: Record<string, string> = {
    pending: "等待同步",
    running: "同步中",
    retry: "等待重试",
    failed: "同步失败",
    succeeded: "同步成功",
  };
  return (
    <section
      className="sync-request-receipt sync-interface pull-summary"
      aria-label="同步情况"
      aria-live="polite"
    >
      <h3>同步情况</h3>
      <dl>
        <div>
          <dt>
            {own.previous_pull
              ? "迁移前最近成功拉取（北京时间）"
              : "最近同步（北京时间）"}
          </dt>
          <dd>
            {own.sync_status && <span>{statuses[own.sync_status]} · </span>}
            {own.sync_at || last
              ? pullTime((own.sync_at || last)!)
              : "暂无同步记录"}
          </dd>
          {last && own.sync_status && own.sync_status !== "succeeded" && (
            <small>最近成功 · {pullTime(last)}</small>
          )}
        </div>
        {inventory && (
          <>
            <div>
              <dt>场站所在区县</dt>
              <dd>{inventory.districts.join("、") || "—"}</dd>
            </div>
            <div>
              <dt>场站台账</dt>
              <dd>
                {inventory.stations} 座场站 · {inventory.equipment} 台设备 ·{" "}
                {inventory.connectors} 个充电接口
              </dd>
            </div>
          </>
        )}
        {own.latest_pull && (
          <>
            <div>
              <dt>同步模式</dt>
              <dd>{awaitingScope ? "待执行" : pullMode(own.latest_pull)}</dd>
            </div>
            <div>
              <dt>查询起始时间（北京）</dt>
              <dd>{awaitingScope ? "待执行" : queryStart(own.latest_pull)}</dd>
            </div>
            <div>
              <dt>本次结果</dt>
              <dd>{own.sync_status === "succeeded"
                ? inventoryResult(own.latest_pull)
                : statuses[own.sync_status ?? ""] || "—"}</dd>
            </div>
          </>
        )}
      </dl>
    </section>
  );
}

function InterfaceDetails({
  item,
  title,
}: {
  item: Interface | Details | ApiSchemas["PreviousPull"];
  title: string;
}) {
  const config = "status" in item ? item : null;
  const check = "destination_ready" in item ? item : null;
  return (
    <section className="sync-interface pull-info">
      <h3>{title}</h3>
      {!!check?.changed_fields?.length && (
        <p className="pull-changes">
          本次修改 · {changedFields(check.changed_fields)}
        </p>
      )}
      <dl>
        <ConnectionFields item={item} />
        <div>
          <dt>对接人</dt>
          <dd>{config?.contact_name || "待填写"}</dd>
        </div>
        <div>
          <dt>联系电话</dt>
          <dd>{config?.contact_phone || "待填写"}</dd>
        </div>
        <div>
          <dt>接口凭据</dt>
          <dd>{config?.credentials_saved ? "••••••••　已保存" : "待补全"}</dd>
        </div>
        {config && (
          <>
            <div>
              <dt>接入状态</dt>
              <dd>
                {config.status === "pilot"
                  ? "试点接口"
                  : config.status === "approved"
                    ? "校验通过"
                    : labels[config.status]}
              </dd>
            </div>
            {config.submitted_at && (
              <div>
                <dt>保存时间（北京）</dt>
                <dd>{submittedTime.format(new Date(config.submitted_at))}</dd>
              </div>
            )}
            {!!config.authorized_districts.length && (
              <div>
                <dt>同步区县</dt>
                <dd>{config.authorized_districts.join("、")}</dd>
              </div>
            )}
          </>
        )}
      </dl>
      {check?.verification_status && (
        <p>
          {verificationLabels[check.verification_status] ??
            check.verification_status}
          {check.verified_stations != null &&
            ` · 范围内 ${check.verified_stations} 座场站`}
          {check.verification_note && ` · ${check.verification_note}`}
        </p>
      )}
      {check?.status === "blocked" && !check.verification_status && (
        <p className="pull-hint" role="status">{check.verification_note}</p>
      )}
      {config?.note && (
        <p className="pull-hint">{config.status === "failed" ? "失败原因" : "监管意见"} · {config.note}</p>
      )}
    </section>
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

const fieldErrors: Record<InterfaceField["key"], string> = {
  base_url:
    "请填写完整的 HTTP 或 HTTPS 接口地址，不能包含账号、查询参数或片段。",
  client_operator_id: "调用方编号须为 9 位大写字母或数字。",
  upstream_operator_id: "上游运营商编号须为 9 位大写字母或数字。",
  operator_secret: "请填写有效的运营商密钥。",
  sig_secret: "请填写有效的签名密钥。",
  data_secret: "数据加密密钥须为 16 字节。",
  data_iv: "初始化向量须为 16 字节。",
  contact_name: "请填写对接人姓名。",
  contact_phone: "联系电话至少需要 5 个字符。",
};

function invalidField(error: unknown) {
  if (
    !error ||
    typeof error !== "object" ||
    !("detail" in error) ||
    !Array.isArray(error.detail)
  )
    return;
  // Use only the field location. Never echo validation inputs from a credential form.
  const key = error.detail[0]?.loc?.[1];
  return [...connectionFields, ...credentialFields, ...contactFields].find(
    (field) => field.key === key,
  )?.key;
}

export function ChargingInterfacePanel({
  csrf,
  review,
  onRecords,
  onBack,
}: { csrf: string } & (
  { review: true; onBack: () => void; onRecords?: never } |
  { review: false; onBack?: never; onRecords: () => void }
)) {
  const revision = usePageRefresh();
  const canSubmit = useCapability("applications.submit");
  const canSyncStations = useCanSyncStations();
  const [syncRevision, setSyncRevision] = useState(0);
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
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState<InterfaceField["key"]>();
  const invalidInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const current = items?.find((item) => item.operator_id === selected);
  const ownItem = own?.interface;
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const existing = Boolean(ownItem || own?.previous_pull);
  const canKeep = Boolean(ownItem?.credentials_saved);
  const editing = !existing || expanded;
  const syncing = !!own?.pull_available && isSyncRunning(own.sync_status);
  const waiting = review
    ? items?.some((item) => item.status === "pending")
    : ownItem?.status === "pending";
  const blocked = !editing && ownItem?.status === "blocked";

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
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
            throw Error(apiError(result.error, "接口配置读取失败"));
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
        if (!controller.signal.aborted) setLoadError("");
      } catch (reason) {
        if (!controller.signal.aborted)
          setLoadError(reason instanceof Error ? reason.message : "读取失败");
      } finally {
        if (!controller.signal.aborted && (waiting || syncing || blocked))
          timer = window.setTimeout(load, syncing ? 2500 : blocked ? 15000 : 3000);
      }
    }
    if (!busy) void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [review, revision, syncRevision, waiting, syncing, blocked, busy]);

  useEffect(() => {
    if (invalid && !busy) {
      invalidInput.current?.focus({ preventScroll: true });
      invalidInput.current?.scrollIntoView({ block: "center" });
    }
  }, [invalid, busy]);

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
    setInvalid(undefined);
    setMessage("");
    try {
      const result = await typedApi.POST("/api/v1/charging-interfaces/me", {
        headers: { "x-csrf-token": csrf },
        body: { ...values, version: ownItem?.version ?? 0 },
      });
      if (!result.data) {
        const field = invalidField(result.error);
        if (field) {
          setInvalid(field);
          return;
        }
        throw Error(
          apiError(result.error, "保存配置失败，请核对接入资料。"),
        );
      }
      setOwn({ ...own, interface: result.data });
      setExpanded(false);
      form.reset();
      setMessage("拉取配置已保存。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function pause() {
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
          body: {
            version: current.effective?.version ?? current.version,
            action: "pause",
            note,
          },
        },
      );
      if (!result.data) throw Error(apiError(result.error, "暂停同步失败"));
      setItems(
        (previous) =>
          previous?.map((item) =>
            item.operator_id === result.data.operator_id ? result.data : item,
          ) ?? [],
      );
      setNote("");
      setMessage("接口已暂停。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  const formAvailable =
    own?.submission_enabled && canSubmit && ownItem?.status !== "pending";
  const showForm = !review && formAvailable && editing;
  const loading = review ? items === null : own === null;

  function renderField({ key, label, type, max }: InterfaceField) {
    return (
      <label key={key} data-interface-field={key}>
        {label}
        <input
          ref={invalid === key ? invalidInput : undefined}
          aria-label={label}
          aria-invalid={invalid === key || undefined}
          aria-describedby={invalid === key ? formId + "-error" : undefined}
          onChange={() => {
            if (invalid === key) setInvalid(undefined);
          }}
          name={key}
          type={type}
          maxLength={max}
          required={!(canKeep && (type === "password" || type === "url"))}
          placeholder={
            type === "password" && canKeep
              ? "••••••••　留空保留"
              : type === "url"
                ? canKeep
                  ? ownItem?.service_origin + "　留空保留完整地址"
                  : "请输入供数方提供的完整接口地址"
                : undefined
          }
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
        {invalid === key && (
          <span className="error" id={formId + "-error"} role="alert">
            {fieldErrors[key]}
          </span>
        )}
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
      {((!showForm && error) || loadError) && (
        <p className="error" role="alert">
          {loadError || error}
        </p>
      )}
      {message && (
        <p className="sync-request-receipt" role="status">
          {message}
        </p>
      )}
      {loading && !loadError && <p className="empty">正在读取接口接入资料…</p>}
      {!review && own && (
        <>
          <div className="panel-title pull-heading">
            <div>
              <h2>主动拉取配置</h2>
              {own.pull_available ? (
                <StatusTag tone="success">已启用</StatusTag>
              ) : ownItem ? (
                <StatusTag tone="warning">
                  {ownItem.status === "approved" || ownItem.status === "pilot"
                    ? "当前未启用"
                    : ownItem.status === "pending"
                      ? verificationLabels[ownItem.verification_status ?? "pending"]
                      : labels[ownItem.status]}
                </StatusTag>
              ) : own.previous_pull ? (
                <StatusTag tone="warning">待完善</StatusTag>
              ) : (
                <StatusTag tone="neutral">未配置</StatusTag>
              )}
              <span className="muted">{own.operator_name}</span>
            </div>
            <div className="action-row">
              {canSyncStations && !expanded && (
                <button type="button" className="outline" onClick={onRecords} disabled={busy}>
                  查看拉取记录
                </button>
              )}
              {canSyncStations && !expanded && (
                <StationSyncButton
                  csrf={csrf}
                  disabled={busy || !!loadError || !own.pull_available}
                  running={syncing}
                  allowFull
                  onResult={({ task, error }) => {
                    setError(error ?? "");
                    setMessage("");
                    if (task) {
                      setOwn(
                        (current) =>
                          current && {
                            ...current,
                            latest_pull: task,
                            sync_status: task.status,
                            sync_at: task.completed_at ?? task.created_at,
                          },
                      );
                    }
                    setSyncRevision((value) => value + 1);
                  }}
                />
              )}
              {formAvailable && existing && (
                <button
                  type="button"
                  className={expanded ? "outline" : "primary"}
                  aria-expanded={expanded}
                  aria-controls={expanded ? formId : undefined}
                  disabled={busy}
                  onClick={() => {
                    setExpanded(!expanded);
                    setInvalid(undefined);
                    setError("");
                    setMessage("");
                  }}
                >
                  {expanded ? "取消修改" : "修改配置"}
                </button>
              )}
            </div>
          </div>
          {!editing && (
            <>
              {ownItem?.effective && (
                <InterfaceDetails
                  item={ownItem.effective}
                  title="当前生效配置"
                />
              )}
              {ownItem ? (
                <InterfaceDetails
                  item={ownItem}
                  title={ownItem.effective ? "新配置" : "接入信息"}
                />
              ) : (
                own.previous_pull && (
                  <>
                    <InterfaceDetails
                      item={own.previous_pull}
                      title="接入信息"
                    />
                    <p className="pull-hint">
                      已迁入场站台账。请补全接口地址、四项凭据和对接人信息，保存后系统将自动校验，通过后自动同步电站。
                    </p>
                  </>
                )
              )}
              {ownItem?.status === "pending" && (
                <p className="pull-hint" role="status">
                  {own.pull_available
                    ? "新配置正在自动校验，原配置继续同步。"
                    : "系统正在校验接口和场站归属，通过后将自动启用并同步电站。"}
                </p>
              )}
              {ownItem && ["blocked", "failed", "rejected"].includes(ownItem.status) && (
                <p className="pull-hint">
                  {own.pull_available && "原配置继续同步。"}
                  {canSubmit && "可点击「修改配置」更正资料或重新校验。"}
                </p>
              )}
            </>
          )}
          {!own.submission_enabled && canSubmit && (
            <p className="sync-request-receipt">
              当前账号或环境暂不支持保存配置，请核对企业状态、全区域权限和平台加密密钥。
            </p>
          )}
          {ownItem?.status === "pilot" && !canSubmit && (
            <p className="sync-request-receipt">
              当前账号可查看试点资料。修改配置需本企业的接入申报权限。
            </p>
          )}
          {showForm && (
            <form
              key={ownItem?.version ?? 0}
              id={formId}
              className="charging-interface-form"
              onSubmit={submit}
              autoComplete="off"
            >
              <h3>{existing ? "修改拉取配置" : "填写拉取配置"}</h3>
              <p className="muted">
                {canKeep
                  ? ownItem?.status === "rejected"
                    ? "修改配置时，地址和密钥留空将沿用上次保存的值。"
                    : "只需填写要更换的内容，地址和密钥留空即可沿用。"
                  : own.previous_pull
                    ? `已带入双方编号，原服务主机为 ${own.previous_pull.service_origin}。请按供数方提供的原地址填写，包含完整接口路径。`
                    : "填写供数方发放的接入资料，保存后系统将自动校验，通过后自动同步电站。"}
                {own.pull_available && "新配置校验通过前，原配置继续同步。"}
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
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="action-row">
                <button type="submit" className="primary" disabled={busy}>
                  保存并校验
                </button>
              </div>
            </form>
          )}
          {!editing && (
            <>
              {canSyncStations && own.pull_available && (
                <p className="pull-hint muted">
                  「同步电站」默认增量同步，从上次有效同步时间往前回溯 5 分钟。首次同步或选择「全量拉取」时，查询全部授权场站。
                </p>
              )}
              <SyncSummary own={own} />
              <ConfigEvents events={own.events} pull />
            </>
          )}
        </>
      )}
      {review && items && !current && (
        <div className="table-wrap">
          <table aria-label="拉取配置记录">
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
                  <td>
                    {item.effective ? "变更" : ""}
                    {labels[item.status]}
                  </td>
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
          {!items.length && <p className="empty">暂无拉取配置记录。</p>}
        </div>
      )}
      {review && current && (
        <>
          {current.effective && (
            <InterfaceDetails
              item={current.effective}
              title={current.operator_name + " · 当前生效配置"}
            />
          )}
          <InterfaceDetails
            item={current}
            title={current.effective ? "新配置" : current.operator_name}
          />
          {canReviewSync &&
            canReviewApplication &&
            (current.status === "approved" || current.effective?.status === "approved") && (
              <div className="charging-interface-form">
                <label>
                  暂停原因（必填）
                  <textarea
                    rows={2}
                    maxLength={300}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
                <div className="action-row">
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || !note.trim()}
                    onClick={pause}
                  >
                    {current.effective ? "暂停同步并终止变更" : "暂停同步"}
                  </button>
                </div>
              </div>
            )}
        </>
      )}
    </section>
  );
}
