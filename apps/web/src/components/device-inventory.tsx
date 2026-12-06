"use client";
import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { Pager } from "./list-kit";
type Device = ApiSchemas["InventoryDevice"];
type DevicePage = ApiSchemas["InventoryDevicePage"];
type ConnectorPage = ApiSchemas["InventoryConnectorPage"];
type Snapshot = ApiSchemas["StationConnectorSnapshot"];
const text = (value: string | null) => value ?? "来源未提供";
const statusTone: Record<string, string> = {
  charging: "blue",
  available: "green",
  offline: "grey",
  fault: "red",
  occupied: "amber",
};
function TerminalList({
  stationId,
  deviceId,
  status,
  labels,
}: {
  stationId: number;
  deviceId: number;
  status: string;
  labels: Record<string, string>;
}) {
  const [query, setQuery] = useState({
      q: "",
      connector_status: status,
      page: 1,
      page_size: 10,
    }),
    [result, setResult] = useState<ConnectorPage | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    setQuery((old) =>
      old.connector_status === status
        ? old
        : { ...old, connector_status: status, page: 1 },
    );
  }, [status]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET(
        "/api/v1/stations/{station_id}/equipment/{equipment_id}/connectors",
        {
          params: {
            path: { station_id: stationId, equipment_id: deviceId },
            query,
          },
          signal: controller.signal,
          cache: "no-store",
        },
      )
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "终端读取失败"));
        const last = Math.max(1, Math.ceil(data.total / query.page_size));
        if (query.page > last) {
          setQuery((old) => ({ ...old, page: last }));
          return;
        }
        setResult(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "终端读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [stationId, deviceId, query, revision]);
  const offset = ((result?.page ?? 1) - 1) * query.page_size;
  return (
    <div
      className="device-terminals"
      aria-label={`设备终端 ${deviceId}`}
      aria-busy={busy}
    >
      {error && (
        <p className="error" role="alert">
          {error}；保留上次查询结果。
        </p>
      )}
      {!result && busy && (
        <p role="status" className="muted">
          正在读取终端…
        </p>
      )}
      {result && (
        <>
          <div
            className="device-terminal-table"
            role="region"
            tabIndex={0}
            aria-label={`终端明细表 ${deviceId}`}
          >
            <table>
              <thead>
                <tr>
                  <th>序号</th>
                  <th>终端编码</th>
                  <th>终端名称</th>
                  <th>接口类型</th>
                  <th>终端状态</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((c, index) => (
                  <tr key={c.id}>
                    <td>{offset + index + 1}</td>
                    <td>{c.external_id}</td>
                    <td>{text(c.name)}</td>
                    <td>{text(c.interface_type)}</td>
                    <td>
                      <em className={`terminal-state ${statusTone[c.status] ?? "grey"}`}>
                        {labels[c.status] || c.status}
                      </em>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!result.items.length && (
            <p className="empty">未找到符合条件的终端。</p>
          )}
          {result.total > query.page_size && (
            <Pager
              page={result.page}
              pageSize={query.page_size}
              total={result.total}
              busy={busy}
              onPage={(page) => setQuery((old) => ({ ...old, page }))}
              prevLabel={`终端上一页 ${deviceId}`}
              nextLabel={`终端下一页 ${deviceId}`}
            />
          )}
        </>
      )}
    </div>
  );
}
function DeviceCard({
  row,
  stationId,
  status,
  labels,
  types,
  initialOpen,
}: {
  row: Device;
  stationId: number;
  status: string;
  labels: Record<string, string>;
  types: Record<string, string>;
  initialOpen: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <article
      className="device inventory-device"
      aria-label={`设备 ${row.external_id}`}
    >
      <div className="device-card-head">
        <dl>
          <div>
            <dt>设备编码：</dt>
            <dd>{row.external_id}</dd>
          </div>
          <div>
            <dt>设备类型：</dt>
            <dd>
              {row.equipment_type == null
                ? "类型未提供"
                : types[row.equipment_type] || row.equipment_type}
            </dd>
          </div>
          <div>
            <dt>总功率：</dt>
            <dd>{row.power_kw} kW</dd>
          </div>
          <div>
            <dt>设备名称：</dt>
            <dd>{row.name}</dd>
          </div>
          {open && (
            <>
              <div>
                <dt>设备唯一编码：</dt>
                <dd>{text(row.source_unique_code)}</dd>
              </div>
              <div>
                <dt>设备型号：</dt>
                <dd>{text(row.model_name)}</dd>
              </div>
              <div>
                <dt>设备生产日期：</dt>
                <dd>{text(row.manufactured_on)}</dd>
              </div>
              <div>
                <dt>终端数量：</dt>
                <dd>
                  {row.connector_count} 个
                  {status ? `（匹配状态 ${row.matching_connectors} 个）` : ""}
                </dd>
              </div>
            </>
          )}
        </dl>
        <button
          className="device-more"
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "收起" : "更多"}
          <span aria-hidden="true">{open ? " ▴" : " ▾"}</span>
        </button>
      </div>
      <TerminalList
        stationId={stationId}
        deviceId={row.id}
        status={status}
        labels={labels}
      />
    </article>
  );
}
const snapshotItems: [keyof Snapshot, string, string][] = [
  ["charging", "充电中", "blue"],
  ["available", "空闲", "green"],
  ["offline", "离线", "grey"],
  ["fault", "故障", "red"],
  ["occupied", "占用", "amber"],
  ["other", "其他", "teal"],
];
export function DeviceInventory({
  stationId,
  snapshot,
}: {
  stationId: number;
  /** Station connector snapshot; leave undefined where the caller shows its own. */
  snapshot?: Snapshot | null;
}) {
  const initial = {
    q: "",
    equipment_type: "",
    connector_status: "",
    page: 1,
    page_size: 10,
  };
  const [draft, setDraft] = useState(initial),
    [query, setQuery] = useState(initial),
    [result, setResult] = useState<{
      data: DevicePage;
      query: typeof initial;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/stations/{station_id}/equipment/query", {
        params: { path: { station_id: stationId }, query },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "设备台账读取失败"));
        const last = Math.max(1, Math.ceil(data.total / query.page_size));
        if (query.page > last) {
          setQuery((old) => ({ ...old, page: last }));
          return;
        }
        setResult({ data, query });
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "设备台账读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [stationId, query, revision]);
  return (
    <section className="device-inventory" aria-label="场站设备明细" aria-busy={busy}>
      <div className="device-overview">
        <section className="device-overview-card" aria-label="场站统计">
          <h3>场站统计</h3>
          <div className="device-overview-values">
            <div>
              <strong>{result?.data.station_equipment_count ?? "--"}</strong>
              <span>电桩数量</span>
            </div>
            <div>
              <strong>{result?.data.station_connector_count ?? "--"}</strong>
              <span>终端数量</span>
            </div>
          </div>
        </section>
        {snapshot !== undefined && (
        <section className="device-overview-card" aria-label="终端状态">
          <h3>终端状态</h3>
          {snapshot ? (
            <>
              <div className="device-overview-values">
                {snapshotItems.map(([key, label, tone]) => (
                  <div key={key} className={`tone-${tone}`}>
                    <strong>{snapshot[key]}</strong>
                    <span>{label}</span>
                  </div>
                ))}
              </div>
              <p className="muted">
                最近同步快照覆盖 {snapshot.observed_count} 个终端，台账 {snapshot.inventory_count} 个。
              </p>
            </>
          ) : (
            <p className="muted">暂无终端状态快照，不能据此推断设备离线。</p>
          )}
        </section>
        )}
      </div>
      <form
        className="device-query"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...draft, page: 1 });
        }}
      >
        <label>
          设备编码
          <input
            aria-label="检索场站设备"
            placeholder="请输入设备编码或名称"
            value={draft.q}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            maxLength={150}
          />
        </label>
        <label>
          设备类型
          <select
            aria-label="筛选设备类型"
            value={draft.equipment_type}
            onChange={(e) =>
              setDraft({ ...draft, equipment_type: e.target.value })
            }
          >
            <option value="">全部类型</option>
            <option value="unknown">类型未提供</option>
            {Object.entries(result?.data.equipment_type_options || {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          终端状态
          <select
            aria-label="筛选设备终端状态"
            value={draft.connector_status}
            onChange={(e) =>
              setDraft({ ...draft, connector_status: e.target.value })
            }
          >
            <option value="">全部状态</option>
            {Object.entries(result?.data.connector_status_options || {}).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </label>
        <div className="device-query-actions">
          <button className="primary" aria-label="查询设备" disabled={busy}>
            查询
          </button>
          <button
            type="button"
            className="outline"
            aria-label="重置设备查询"
            disabled={busy}
            onClick={() => {
              setDraft(initial);
              setQuery(initial);
            }}
          >
            重置
          </button>
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}；保留上次查询结果。
        </p>
      )}
      {!result && busy && (
        <p role="status" className="muted">
          正在读取设备…
        </p>
      )}
      {result && (
        <>
          {result.data.items.map((row, index) => (
            <DeviceCard
              key={row.id}
              row={row}
              stationId={stationId}
              status={result.query.connector_status}
              labels={result.data.connector_status_options}
              types={result.data.equipment_type_options}
              initialOpen={index === 0}
            />
          ))}
          {!result.data.items.length && (
            <p className="empty">
              {result.data.station_equipment_count === 0
                ? "尚无设备快照，不能据此推断设备离线。"
                : "未找到符合条件的设备，请调整查询条件。"}
            </p>
          )}
          <div aria-label="场站设备分页">
            <Pager
              page={result.data.page}
              pageSize={query.page_size}
              total={result.data.total}
              busy={busy}
              onPage={(page) => setQuery((old) => ({ ...old, page }))}
              onPageSize={(page_size) => setQuery((old) => ({ ...old, page_size, page: 1 }))}
              prevLabel="场站设备上一页"
              nextLabel="场站设备下一页"
            />
          </div>
          <p className="muted">{result.data.notice}</p>
        </>
      )}
    </section>
  );
}
