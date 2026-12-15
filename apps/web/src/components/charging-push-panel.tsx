"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Info } from "lucide-react";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { useInboxTarget } from "./business-view-context";
import { ConfirmDialog, RowLink } from "./list-kit";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { ConfigEvents } from "./charging-config-events";

export const pushMethods = {
  notification_stationStatus: "枪口状态",
  notification_alarmInfo: "告警与恢复",
  notification_orderInfo: "充电订单",
  notification_stationInfo: "场站变更",
};
export const pushStates = {
  pending: "待审核", testing: "联调中", active: "已启用", paused: "已暂停", rejected: "已退回",
};
export const pushTime = (time?: string | null) => time
  ? new Date(time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })
  : "—";
type Channel = ApiSchemas["PushChannel"];
type Action = ApiSchemas["PushAction"]["action"];
type Method = keyof typeof pushMethods;
const methodChoices = Object.keys(pushMethods) as Method[];
const actionLabels: Record<Action, string> = {
  open_test: "开通联调", activate: "启用正式推送", pause: "暂停推送", resume: "恢复推送", reject: "退回申请",
  test_change: "开通变更联调", approve_change: "通过变更", reject_change: "退回变更",
};

function ChangeDetails({ change, status }: { change: NonNullable<Channel["change"]>; status: Channel["status"] }) {
  return (
    <section className="sync-interface pull-info">
      <h3>变更申请 · {pushStates[change.status]}</h3>
      <dl>
        <div><dt>对接人</dt><dd>{change.contact_name}</dd></div>
        <div><dt>联系方式</dt><dd>{change.contact_phone}</dd></div>
        <div><dt>数据类型</dt><dd>{change.methods.map((method) => pushMethods[method]).join("、")}</dd></div>
      </dl>
      {change.note && <p>监管意见 · {change.note}</p>}
      {status === "active" && <p>正式推送仍按原配置接收。</p>}
      {change.needs_test && change.status !== "rejected" && (
        <p>新增数据类型需用联调凭据验证本次变更。{change.methods.map((method) =>
          pushMethods[method] + (change.verified_methods.includes(method) ? "已验证" : "待验证")).join("、")}</p>
      )}
    </section>
  );
}

function PushCallback({ path, testing }: { path: string; testing: boolean }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const label = testing ? "联调地址" : "正式地址";
  const address = new URL(path + "/", window.location.origin).href;
  const copied = feedback === "copied";

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }

  return (
    <div className="push-callback">
      <dt>{label}</dt>
      <dd>
        <div className="push-address">
          <code>{address}</code>
          <button type="button" aria-label={`复制${label}`} onClick={copyAddress}>
            {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            <span role="status">{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
        {feedback === "failed" && <span role="alert" className="error">无法自动复制，请选中上方地址手动复制。</span>}
      </dd>
    </div>
  );
}

function ChannelDetails({ channel }: { channel: Channel }) {
  return (
    <>
    <div className="sync-interface pull-info">
      <h3>{channel.change ? "当前推送配置" : "接入信息"}</h3>
      <dl>
        <div><dt>企业</dt><dd>{channel.operator_name}</dd></div>
        <div><dt>推送状态</dt><dd>{pushStates[channel.status]}</dd></div>
        <div><dt>推送方编号</dt><dd>{channel.sender_id}</dd></div>
        <div><dt>上游运营商编号</dt><dd>{channel.upstream_operator_id}</dd></div>
        <div><dt>数据类型</dt><dd>{channel.methods.map((method) => pushMethods[method]).join("、")}</dd></div>
        <div><dt>授权区域</dt><dd>{channel.districts.join("、") || "待监管核对"}</dd></div>
        <div><dt>对接人</dt><dd>{channel.contact_name}</dd></div>
        <div><dt>联系方式</dt><dd>{channel.contact_phone}</dd></div>
        <div><dt>推送凭据</dt><dd>联调{channel.test_credentials_ready ? "已配置" : "待配置"} · 正式{channel.active_credentials_ready ? "已配置" : "待配置"}</dd></div>
        <div><dt>最近处理成功</dt><dd>{pushTime(channel.last_received_at)}</dd></div>
        <div><dt>正式启用时间</dt><dd>{pushTime(channel.activated_at)}</dd></div>
        {(channel.status === "testing" || channel.status === "active") && (
          <PushCallback path={channel.callback_path} testing={channel.status === "testing"} />
        )}
      </dl>
      {channel.note && <p className="push-note"><Info size={15} aria-hidden />{channel.note}</p>}
    </div>
    {channel.change && <ChangeDetails change={channel.change} status={channel.status} />}
    </>
  );
}

export function OperatorPushPanel({ csrf, onRecords }: { csrf: string; onRecords: () => void }) {
  const [own, setOwn] = useState<ApiSchemas["OwnPush"] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reload, setReload] = useState(0);
  const canSubmit = useCapability("applications.submit");
  const revision = usePageRefresh();
  const channel = own?.channel;
  const initial = channel?.change ?? channel;
  const bound = !!channel && ["testing", "active", "paused"].includes(channel.status);
  const canEdit = own?.submission_enabled && canSubmit && channel?.status !== "pending" &&
    (!channel?.change || channel.change.status === "rejected");
  const showForm = canEdit && (!channel || editing);
  useEffect(() => {
    const controller = new AbortController();
    typedApi.GET("/api/v1/charging-push/me", { signal: controller.signal, cache: "no-store" })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (data) setOwn(data);
        else setError(apiError(error, "读取推送接入信息失败"));
      }).catch(() => { if (!controller.signal.aborted) setError("读取推送接入信息失败"); });
    return () => controller.abort();
  }, [revision, reload]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!own || busy || !canEdit) return;
    const fields = new FormData(event.currentTarget);
    const methods = methodChoices.filter((method) => fields.has(method));
    if (!methods.length) { setError("请选择至少一种推送数据"); return; }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/charging-push/me", {
        headers: { "x-csrf-token": csrf },
        body: {
          version: initial?.version ?? 0, methods,
          sender_id: String(fields.get("sender_id")),
          upstream_operator_id: String(fields.get("upstream_operator_id")),
          contact_name: String(fields.get("contact_name")),
          contact_phone: String(fields.get("contact_phone")),
        },
      });
      if (!data) throw Error(apiError(error, "提交推送申请失败"));
      setOwn({ ...own, channel: data });
      setEditing(false);
      setReload((value) => value + 1);
      setNotice(bound ? "配置修改已提交，等待监管审核。" : "推送申请已提交，等待监管审核。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "提交推送申请失败");
    } finally { setBusy(false); }
  }
  return (
    <section className="panel charging-interface-panel" aria-label="主动推送配置">
      <div className="panel-title">
        <h2>主动推送配置</h2>
        {channel && <div className="action-row">
          <button className="outline" onClick={onRecords}>查看推送记录</button>
          {canEdit && <button type="button" className={editing ? "outline" : "primary"} disabled={busy}
            aria-expanded={editing} onClick={() => { setEditing(!editing); setError(""); setNotice(""); }}>
            {editing ? "取消修改" : "修改配置"}
          </button>}
        </div>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="sync-request-receipt" role="status">{notice}</p>}
      {!own && !error && <p className="empty" role="status">正在读取推送接入信息…</p>}
      {channel && !showForm && <ChannelDetails channel={channel} />}
      {own && !channel && !own.submission_enabled && <p className="empty">当前环境尚未开通推送申请。</p>}
      {own && showForm && (
        <form key={initial?.version ?? 0} className="charging-interface-form" onSubmit={submit}>
          <fieldset disabled={busy}>
            <legend>{channel ? "修改推送配置" : "推送申请"}</legend>
            {bound && <p className="muted">双方编号已绑定台账，更换编号需重新核验归属。推送凭据由平台单独配置。</p>}
            <div className="charging-interface-fields">
              <label>企业名称<input value={own.operator_name} readOnly /></label>
              <label>推送方编号<input name="sender_id" pattern="[A-Z0-9]{9}" maxLength={9} required readOnly={bound} defaultValue={initial?.sender_id} /></label>
              <label>上游运营商编号<input name="upstream_operator_id" pattern="[A-Z0-9]{9}" maxLength={9} required readOnly={bound} defaultValue={initial?.upstream_operator_id} /></label>
              <label>对接人<input name="contact_name" required maxLength={80} defaultValue={initial?.contact_name} /></label>
              <label>联系方式<input name="contact_phone" type="tel" minLength={5} required maxLength={80} defaultValue={initial?.contact_phone} /></label>
            </div>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>推送数据类型</legend>
            <div className="push-check-options">
              {methodChoices.map((method) => (
                <label key={method}><input type="checkbox" name={method} disabled={channel?.status === "paused" && !channel.methods.includes(method)} defaultChecked={initial?.methods.includes(method) ?? (method === "notification_stationStatus" || method === "notification_alarmInfo")} />{pushMethods[method]}</label>
              ))}
            </div>
            {channel?.status === "paused" && <p className="muted">恢复推送后才能新增数据类型。</p>}
          </fieldset>
          <div className="action-row"><button className="primary" disabled={busy}>{channel ? "提交修改" : "提交推送申请"}</button></div>
        </form>
      )}
      {!showForm && <ConfigEvents events={own?.events} />}
    </section>
  );
}

export function RegulatorPushPanel({ csrf, onRecords }: { csrf: string; onRecords: (id: number) => void }) {
  const [items, setItems] = useState<Channel[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<ApiSchemas["PushChannelDetail"] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [source, setSource] = useState("");
  const [districts, setDistricts] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [day, setDay] = useState("");
  const canWrite = useCapability("sync.write");
  const canReview = useCapability("applications.review") && canWrite;
  const revision = usePageRefresh();
  const channel = detail?.channel;
  const change = channel?.change?.status !== "rejected" ? channel?.change : null;
  const needsNote = confirm === "pause" || confirm === "reject" || confirm === "reject_change";
  useInboxTarget("charging_push", (id) => setSelected(id));
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setDetail(null);
    async function load() {
      if (selected === null) {
        const { data, error } = await typedApi.GET("/api/v1/charging-push/channels", { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!data) throw Error(apiError(error, "读取推送申请失败"));
        setItems(data.items);
      } else {
        const { data, error } = await typedApi.GET("/api/v1/charging-push/channels/{operator_id}", {
          params: { path: { operator_id: selected } }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!data) throw Error(apiError(error, "读取推送详情失败"));
        setDetail(data);
        setSource(data.channel.source ?? "");
        setDistricts(data.channel.districts);
        setNote("");
      }
    }
    void load().catch((error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [selected, refresh, revision]);
  async function act(action: Action) {
    if (!channel || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/charging-push/channels/{operator_id}/actions", {
        params: { path: { operator_id: channel.operator_id } }, headers: { "x-csrf-token": csrf },
        body: { action, version: action.endsWith("_change") && change ? change.version : channel.version,
          source: source || null, districts, note },
      });
      if (!data) throw Error(apiError(error, "推送接入操作失败"));
      setConfirm(null);
      setNotice(`${actionLabels[action]}已完成`);
      setRefresh((value) => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "推送接入操作失败"); }
    finally { setBusy(false); }
  }
  async function backfill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channel || busy) return;
    setBusy(true);
    setError("");
    try {
      const { data, error } = await typedApi.POST("/api/v1/charging-push/channels/{operator_id}/order-backfill", {
        params: { path: { operator_id: channel.operator_id } }, headers: { "x-csrf-token": csrf },
        body: { day, request_key: requestKey() },
      });
      if (!data) throw Error(apiError(error, "提交订单补拉失败"));
      setNotice(`已提交订单补拉任务 SYNC-${data.id}，可在「同步任务」查看结果。`);
    } catch (error) { setError(error instanceof Error ? error.message : "提交订单补拉失败"); }
    finally { setBusy(false); }
  }
  const selectedSource = detail?.sources.find((item) => item.source === source);
  return (
    <section className={selected === null ? "panel record-list" : "panel charging-interface-panel"} aria-label="推送接入记录">
      <div className="panel-title">
        <h2>{selected === null ? "推送接入记录" : "推送接入详情"}</h2>
        <div className="action-row">
          {selected !== null && <button className="outline" disabled={busy} onClick={() => { setSelected(null); setNotice(""); }}>返回推送接入记录</button>}
          <button className="outline" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>刷新</button>
        </div>
      </div>
      {error && !confirm && <p role="alert" className="error">{error}</p>}
      {notice && <p className="sync-request-receipt" role="status">{notice}</p>}
      {selected === null ? (
        <div className="table-wrap" role="region" aria-label="推送申请列表" tabIndex={0}>
          <table>
            <thead><tr>{["运营商", "推送方编号", "接入状态", "最近处理成功", "操作"].map((text) => <th key={text}>{text}</th>)}</tr></thead>
            <tbody>{items.map((item) => (
              <tr key={item.operator_id}>
                <td>{item.operator_name}</td><td>{item.sender_id}</td><td>{pushStates[item.status]}{item.change && " · 变更" + pushStates[item.change.status]}</td><td className="cell-meta">{pushTime(item.last_received_at)}</td>
                <td><RowLink onClick={() => { setSelected(item.operator_id); setNotice(""); }}>查看</RowLink></td>
              </tr>
            ))}</tbody>
          </table>
          {!items.length && <p className="empty">暂无推送申请</p>}
        </div>
      ) : channel && detail ? (
        <>
          <ChannelDetails channel={channel} />
          <div className="charging-interface-form">
            <fieldset>
              <legend>联调结果</legend>
              <div className="push-check-options">
                {channel.methods.map((method) => <span key={method}>{pushMethods[method]} · {channel.verified_methods.includes(method) ? "已验证" : "待验证"}</span>)}
              </div>
              <p className="muted">联调凭据 {channel.test_credentials_ready ? "已配置" : "待配置"} · 正式凭据 {channel.active_credentials_ready ? "已配置" : "待配置"} · 最近配置 {pushTime(channel.credentials_changed_at)}</p>
              <button className="outline" onClick={() => onRecords(channel.operator_id)}>查看该企业推送记录</button>
            </fieldset>
            {canReview && !change && (channel.status === "pending" || channel.status === "testing") && (
              <details className="push-scope-editor" open={channel.status === "pending"}>
                <summary>授权台账</summary>
                <fieldset disabled={busy}>
                <div className="charging-interface-fields">
                  <label>台账来源<select value={source} onChange={(event) => { setSource(event.target.value); setDistricts([]); }}>
                    <option value="">请选择台账来源</option>
                    {detail.sources.map((item) => <option key={item.source}>{item.source}</option>)}
                  </select></label>
                </div>
                <div className="push-check-options">
                  {selectedSource?.districts.map((value) => <label key={value}><input type="checkbox" checked={districts.includes(value)} onChange={(event) => setDistricts(event.target.checked ? [...districts, value] : districts.filter((item) => item !== value))} />{value}</label>)}
                </div>
                {!detail.sources.length && <p className="muted">请先完成场站、设备和枪口台账绑定。</p>}
                </fieldset>
              </details>
            )}
            {canReview && change && (
              <div className="action-row">
                {channel.status === "active" && <button className="outline" disabled={busy} onClick={() => { setNote(""); setError(""); setConfirm("pause"); }}>暂停推送并终止变更</button>}
                <button className="outline" disabled={busy} onClick={() => { setNote(""); setError(""); setConfirm("reject_change"); }}>退回变更</button>
                {change.needs_test && change.status === "pending" ?
                  <button className="primary" disabled={busy || !channel.test_credentials_ready} onClick={() => void act("test_change")}>开通变更联调</button> :
                  <button className="primary" disabled={busy || (change.needs_test && !change.methods.every((method) => change.verified_methods.includes(method)))}
                    onClick={() => { setNote(""); setError(""); setConfirm("approve_change"); }}>通过变更</button>}
              </div>
            )}
            {canReview && !change && channel.status !== "rejected" && (
              <div className="action-row">
                {(channel.status === "pending" || channel.status === "testing") && <button className="outline" disabled={busy} onClick={() => { setNote(""); setError(""); setConfirm("reject"); }}>退回申请</button>}
                {channel.status === "pending" && <button className="primary" disabled={busy || !source || !districts.length || !channel.test_credentials_ready} onClick={() => void act("open_test")}>开通联调</button>}
                {channel.status === "testing" && <>
                  <button className="outline" disabled={busy || !source || !districts.length || (source === channel.source && districts.slice().sort().join() === channel.districts.join())} onClick={() => void act("open_test")}>更新范围并重新联调</button>
                  <button className="primary" disabled={busy || !channel.active_credentials_ready || !channel.methods.every((method) => channel.verified_methods.includes(method))} onClick={() => { setNote(""); setError(""); setConfirm("activate"); }}>启用正式推送</button>
                </>}
                {channel.status === "active" && <button className="outline" disabled={busy} onClick={() => { setNote(""); setError(""); setConfirm("pause"); }}>暂停推送</button>}
                {channel.status === "paused" && <button className="primary" disabled={busy} onClick={() => void act("resume")}>恢复推送</button>}
              </div>
            )}
          </div>
          {canWrite && detail.can_backfill && (
            <form className="charging-interface-form" onSubmit={backfill}>
              <fieldset className="push-backfill">
                <legend>订单补拉</legend>
                <label>业务日期<input type="date" required value={day} onChange={(event) => setDay(event.target.value)} /></label>
                <button className="outline" disabled={busy}>补拉订单</button>
              </fieldset>
            </form>
          )}
          {confirm && (
            <ConfirmDialog title={actionLabels[confirm]} message={channel.operator_name + (confirm === "pause" && change ? " · 暂停后将终止本次变更" : "")} busy={busy}
              confirmLabel={actionLabels[confirm]} confirmDisabled={needsNote && !note.trim()}
              onCancel={() => { setConfirm(null); setError(""); }} onConfirm={() => void act(confirm)}>
              {needsNote && <label>处理原因<textarea value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} /></label>}
              {error && <p className="error" role="alert">{error}</p>}
            </ConfirmDialog>
          )}
        </>
      ) : !error ? <p className="empty" role="status">正在读取推送详情…</p> : null}
    </section>
  );
}
