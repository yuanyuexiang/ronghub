"use client";

import { useEffect, useState, type FormEvent } from "react";
import { pullTime } from "../lib/station-pull";
import { apiError, typedApi, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability } from "./permissions";
import { StatusTag } from "./ui/status-tag";

type Quality = ApiSchemas["SyncQuality"];
type Target = { source: string; operatorId: number; name: string; csrf: string };

const interval = (minutes: number) =>
  !minutes ? "已关闭" : minutes === 1440 ? "每天一次" : "每 " + minutes + " 分钟";

function ScheduleEditor({
  source, operatorId, name, csrf, quality, onSave, onCancel,
}: Target & { quality: Quality; onSave: (result: Quality) => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const inventory = Number(fields.get("inventory"));
    if (inventory > 0 && inventory < 5) {
      setError("场站同步间隔最短为 5 分钟，关闭请输入 0。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await typedApi.PUT("/api/v1/sync/schedule", {
        headers: { "x-csrf-token": csrf },
        body: {
          operator_id: operatorId, source,
          inventory_minutes: inventory,
          status_minutes: Number(fields.get("status")),
          orders_daily: fields.get("orders") === "on",
        },
      });
      if (!result.data) throw Error(apiError(result.error, "定时同步设置保存失败"));
      onSave(result.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存结果未确认，请刷新核对。");
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal" role="dialog" aria-modal="true" aria-label="设置定时同步" onSubmit={save}>
        <h3>设置定时同步</h3>
        <p>{name} · {source}</p>
        <p className="muted">输入 0 关闭对应任务。请按供数方允许的调用频率设置间隔。</p>
        <div className="sync-schedule-fields">
          <label>
            场站同步间隔（分钟）
            <input type="number" name="inventory" min={0} max={1440} required
              defaultValue={quality.schedule.inventory_minutes} disabled={busy} />
            <small>5 至 1440 分钟，首次全量，后续增量</small>
          </label>
          <label>
            枪口状态同步间隔（分钟）
            <input type="number" name="status" min={0} max={1440} required
              defaultValue={quality.schedule.status_minutes} disabled={busy} />
            <small>1 至 1440 分钟</small>
          </label>
        </div>
        <label>
          <input type="checkbox" name="orders" defaultChecked={quality.schedule.orders_daily}
            disabled={busy || (!quality.orders_available && !quality.schedule.orders_daily)} />
          每日北京时间 01:00 后补拉前一天的订单并对账
        </label>
        {!quality.orders_available && (
          <p className="muted">请先开通同一数据源的正式订单推送，才能启用订单补拉。</p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onCancel}>取消</button>
          <button className="primary" disabled={busy}>{busy ? "正在保存…" : "保存设置"}</button>
        </div>
      </form>
    </div>
  );
}

export function SyncQuality({
  refresh, disabled, ...target
}: Target & { refresh: number; disabled: boolean }) {
  const { source, operatorId, name } = target;
  const canWrite = useCapability("sync.write");
  const [quality, setQuality] = useState<Quality>();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const revision = usePageRefresh();

  useEffect(() => {
    // Freeze the edited snapshot. A background poll must not replace the operator's inputs.
    if (editing) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await typedApi.GET("/api/v1/sync/quality", {
          params: { query: { operator_id: operatorId, source } }, cache: "no-store", signal,
        });
        if (signal.aborted) return;
        if (!result.data) throw Error(apiError(result.error, "数据质量读取失败"));
        setQuality(result.data);
        setError("");
      } catch (e) {
        if (!signal.aborted) {
          setQuality(undefined);
          setError(e instanceof Error ? e.message : "数据质量读取失败");
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(load, 30000);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [source, operatorId, refresh, revision, editing]);

  if (error) return <p role="alert" className="error">{error}</p>;
  if (!quality) return <p className="muted">正在读取数据质量…</p>;
  const { schedule, missing, stale, failed_24h: failed } = quality;
  return (
    <section className="sync-request-receipt sync-interface" aria-label="数据接入质量">
      <div className="pull-heading">
        <h3>数据接入质量</h3>
        <span>{name}</span>
        {!!(missing || stale || failed) && <StatusTag tone="warning">待核对</StatusTag>}
        {canWrite && (
          <button className="outline" disabled={disabled}
            onClick={() => { setSaved(false); setEditing(true); }}>设置定时同步</button>
        )}
        {saved && <span role="status">定时同步设置已保存</span>}
      </div>
      <dl>
        <div><dt>授权台账</dt><dd>{quality.stations} 座场站 · {quality.connectors} 个枪口</dd></div>
        <div><dt>枪口状态</dt><dd>缺失 {missing} · 过期 {stale}</dd></div>
        <div><dt>任务情况</dt><dd>待处理 {quality.pending} · 近 24 小时失败 {failed}</dd></div>
      </dl>
      <dl>
        <div>
          <dt>场站同步 · {interval(schedule.inventory_minutes)}</dt>
          <dd>{quality.last_inventory_at ? pullTime(quality.last_inventory_at) : "暂无成功记录"}</dd>
        </div>
        <div>
          <dt>枪口状态同步 · {interval(schedule.status_minutes)}</dt>
          <dd>{quality.last_status_at ? pullTime(quality.last_status_at) : "暂无成功记录"}</dd>
        </div>
        <div>
          <dt>订单补拉 · {schedule.orders_daily ? "每日 01:00 后" : "已关闭"}</dt>
          <dd>{quality.last_order_day ? "业务日 " + quality.last_order_day : "暂无成功记录"}</dd>
        </div>
      </dl>
      <p>显示最近成功同步时间（北京）或业务日。充电中超过 {quality.charging_stale_minutes} 分钟、其他状态超过 {quality.stale_minutes} 分钟未更新计为过期。</p>
      {canWrite && editing && (
        <ScheduleEditor {...target} quality={quality} onCancel={() => setEditing(false)}
          onSave={(next) => { setQuality(next); setEditing(false); setSaved(true); }} />
      )}
    </section>
  );
}
