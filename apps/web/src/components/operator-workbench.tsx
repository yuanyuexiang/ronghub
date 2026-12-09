"use client";
import { useEffect, useState } from "react";
import { PlugZap, X } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { useCapability, useGlobalScope } from "./permissions";
import { pushStates, pushTime } from "./charging-push-panel";
import { StationRanking } from "./prototype-read-views";
import { StationMapPanel } from "./station-map-panel";
import { businessStates } from "./station-map-types";
import type { NavigationItem } from "./workspace-navigation";

// Prototype a5f7lKByn (接入汇总): three figure cards, map with a station card,
// access figures, message shortcuts and the station ranking.
type Overview = ApiSchemas["OperatorOverview"];
const number = (value: string | number | null | undefined) =>
  value === null || value === undefined
    ? "—"
    : typeof value === "number"
      ? value.toLocaleString("zh-CN")
      : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const syncTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

function Figure({
  label,
  value,
  wide,
}: {
  label: string;
  value: string;
  wide?: boolean;
}) {
  return (
    <article className={wide ? "workbench-figure wide" : "workbench-figure"}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}

export function OperatorWorkbench({
  onNavigate,
  onOpenStation,
}: {
  onNavigate: (item: NavigationItem) => void;
  onOpenStation: (id: number, opener: HTMLButtonElement) => void;
}) {
  const canStations = useCapability("stations.read"),
    canStats = useCapability("statistics.read"),
    canReadApplications = useCapability("applications.read");
  const revision = usePageRefresh();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [stationId, setStationId] = useState<number | null>(null);
  const inventory = data?.customer_inventory;
  const globalScope = useGlobalScope();
  const [pushChannel, setPushChannel] = useState<ApiSchemas["PushChannel"] | null>(null);
  useEffect(() => {
    if (!canReadApplications || !globalScope) return;
    const controller = new AbortController();
    typedApi.GET("/api/v1/charging-push/me", { signal: controller.signal, cache: "no-store" })
      .then(({ data }) => { if (data && !controller.signal.aborted) setPushChannel(data.channel); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [canReadApplications, globalScope, revision]);
  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/dashboard/operator-overview", {
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "接入汇总读取失败"));
        setData(data);
        setError("");
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [revision]);

  const shortcuts: {
    label: string;
    count: number | null | undefined;
    item: NavigationItem;
  }[] = [
    {
      label: "监管通知",
      count: data?.notices.supervision,
      item: { label: "监管通知", tab: "公告与通知", view: "notice" },
    },
    {
      label: "审核结果",
      count: data?.notices.review_results,
      item: { label: "审核结果", tab: "场站申请", view: "progress" },
    },
    {
      label: "隐患督办",
      count: data?.notices.hazards,
      item: { label: "隐患督办", tab: "隐患督办" },
    },
    {
      label: "巡检通知",
      count: data?.notices.inspections,
      item: { label: "巡检通知", tab: "整改任务", view: "tasks" },
    },
  ];

  return (
    <div className="operator-workbench" aria-label="运营商接入汇总">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="workbench-figures">
        <section className="panel workbench-card" aria-label="场站概览">
          <h3>场站概览</h3>
          <div className="workbench-grid">
            <Figure
              label="已接入场站（座）"
              value={number(data?.stations.accessed)}
            />
            <Figure
              label="星级站点（座）"
              value={number(data?.stations.starred)}
            />
            <Figure
              label="充电站（座）"
              value={number(data?.stations.charging)}
            />
            <Figure
              label="换电站（座）"
              value={number(data?.stations.swapping)}
            />
          </div>
        </section>
        <section className="panel workbench-card" aria-label="电桩概览">
          <h3>电桩概览</h3>
          <div className="workbench-grid">
            <Figure label="总数" value={number(data?.piles.total)} wide />
            <Figure label="直流" value={number(data?.piles.dc)} />
            <Figure label="交流" value={number(data?.piles.ac)} />
          </div>
        </section>
        <section className="panel workbench-card" aria-label="累计统计">
          <h3>累计统计</h3>
          <div className="workbench-grid">
            <Figure
              label="累计充电次数（次）"
              value={number(data?.totals.charge_count)}
            />
            <Figure
              label="累计充电量（度）"
              value={number(data?.totals.energy_kwh)}
            />
            <Figure
              label="累计充电时长（小时）"
              value={number(data?.totals.duration_hours)}
            />
            <Figure
              label="累计补贴（元）"
              value={number(data?.totals.subsidy_yuan)}
            />
          </div>
        </section>
      </div>
      {pushChannel && canReadApplications && globalScope && (
        <section className="panel workbench-card workbench-inventory" aria-label="主动推送概况">
          <header>
            <h3>主动推送</h3>
            <span>{pushStates[pushChannel.status]}</span>
            <button type="button" className="outline" onClick={() => onNavigate({ tab: "接口接入", label: "接口配置", view: "push-records" })}>查看推送记录</button>
          </header>
          <div className="workbench-inventory-figures">
            <Figure label="今日接收" value={number(pushChannel.today_received)} />
            <Figure label="今日拒绝或失败" value={number(pushChannel.today_failed)} />
            <Figure label="最近处理成功" value={pushTime(pushChannel.last_received_at)} wide />
          </div>
        </section>
      )}
      {inventory && (
        <section
          className="panel workbench-card workbench-inventory"
          aria-labelledby="customer-inventory-title"
        >
          <header>
            <h3 id="customer-inventory-title">接口同步台账</h3>
            <span>
              {inventory.last_success_at ? (
                <>
                  最近同步成功{" "}
                  <time dateTime={inventory.last_success_at}>
                    {syncTime.format(new Date(inventory.last_success_at))}
                  </time>
                </>
              ) : (
                "暂无成功同步记录"
              )}
            </span>
            {canReadApplications && (
              <button
                type="button"
                className="outline"
                onClick={() => onNavigate({ tab: "接口接入", label: "接口配置" })}
              >
                接口配置
              </button>
            )}
          </header>
          <div className="workbench-inventory-figures">
            <Figure label="同步场站（座）" value={number(inventory.stations)} />
            <Figure
              label="待接入（座）"
              value={number(inventory.pending_stations)}
            />
            <Figure
              label="同步设备（台）"
              value={number(inventory.equipment)}
            />
            <Figure
              label="充电接口（个）"
              value={number(inventory.connectors)}
            />
          </div>
          {inventory.pending_stations > 0 && (
            <p className="muted">
              待接入场站在审核通过后计入上方「已接入场站」。
            </p>
          )}
          {inventory.recent_stations.length > 0 && (
            <>
              {inventory.stations > inventory.recent_stations.length && (
                <p className="muted">显示最近同步的 10 座场站。</p>
              )}
              <div className="table-wrap">
                <table aria-label="已同步场站">
                  <thead>
                    <tr>
                      <th scope="col">场站名称</th>
                      <th scope="col">区域</th>
                      <th scope="col">业务状态</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.recent_stations.map((station) => (
                      <tr key={station.id}>
                        <td>
                          <strong>{station.name}</strong>
                        </td>
                        <td>{station.district}</td>
                        <td>{businessStates[station.status] ?? "待核对"}</td>
                        <td>
                          <div className="row-links">
                            <button
                              type="button"
                              aria-label={`查看${station.name}详情`}
                              onClick={(event) =>
                                onOpenStation(station.id, event.currentTarget)
                              }
                            >
                              详情
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
      <div className="workbench-main">
        {canStations && (
          <section className="panel workbench-map" aria-label="场站分布地图">
            <h3>场站分布地图</h3>
            <StationMapPanel compact onStationOpen={setStationId} />
          </section>
        )}
        <div className="workbench-side">
          {data?.access && (
            <section className="panel workbench-card" aria-label="接入概览">
              <h3>接入概览</h3>
              <div className="workbench-grid">
                <Figure
                  label="申请数（座）"
                  value={number(data.access.applications)}
                />
                <Figure
                  label="通过率（%）"
                  value={data.access.approval_rate ?? "—"}
                />
              </div>
            </section>
          )}
          <section className="panel workbench-card" aria-label="待办与消息">
            <h3>待办与消息</h3>
            <div className="workbench-shortcuts">
              {shortcuts
                .filter((s) => s.count !== null && s.count !== undefined)
                .map((s) => (
                  <button
                    key={s.label}
                    className="outline"
                    title={s.count ? `${s.label}：${s.count}条` : undefined}
                    onClick={() => onNavigate(s.item)}
                  >
                    {s.label}
                    {Boolean(s.count) && (
                      <b className="workbench-badge" aria-hidden="true">
                        {s.count! > 99 ? "99+" : s.count}
                      </b>
                    )}
                  </button>
                ))}
            </div>
          </section>
          {canStats && <StationRanking page={page} onPage={setPage} />}
        </div>
      </div>
      {stationId !== null && (
        <StationCard
          key={stationId}
          id={stationId}
          onClose={() => setStationId(null)}
          onMore={(opener) => onOpenStation(stationId, opener)}
        />
      )}
    </div>
  );
}

const onlineConnectorStates = new Set([
  "available",
  "charging",
  "occupied",
  "reserved",
]);
const beijingDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const stationKinds: Record<string, string> = {
  charging: "充电站",
  swapping: "换电站",
  mixed: "充换电混合站",
};

function StationCard({
  id,
  onClose,
  onMore,
}: {
  id: number;
  onClose: () => void;
  onMore: (opener: HTMLButtonElement) => void;
}) {
  const canStats = useCapability("statistics.read");
  const [todayEnergy, setTodayEnergy] = useState<
    ApiSchemas["StationEnergySource"][] | null
  >(null);
  const [energyError, setEnergyError] = useState("");
  const [station, setStation] = useState<ApiSchemas["StationDetail"] | null>(
    null,
  );
  const [equipment, setEquipment] = useState<
    ApiSchemas["EquipmentItem"][] | null
  >(null);
  const [labels, setLabels] = useState<
    Partial<ApiSchemas["MapClassifications"]>
  >({});
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    if (canStats) {
      const today = beijingDay.format(new Date());
      void typedApi
        .GET("/api/v1/stations/{station_id}/energy-history", {
          params: {
            path: { station_id: id },
            query: { start_date: today, end_date: today },
          },
          signal,
          cache: "no-store",
        })
        .then(({ data, error }) => {
          if (signal.aborted) return;
          if (!data) throw Error(apiError(error, "今日电量读取失败"));
          setTodayEnergy(data.streams.filter((source) => source.kwh !== null));
        })
        .catch((error) => {
          if (!signal.aborted)
            setEnergyError(
              error instanceof Error ? error.message : "今日电量读取失败",
            );
        });
    }
    Promise.all([
      typedApi.GET("/api/v1/stations/{station_id}", {
        params: {
          path: { station_id: id },
          query: { include_connector_snapshot: true },
        },
        signal,
        cache: "no-store",
      }),
      typedApi.GET("/api/v1/stations/{station_id}/equipment", {
        params: { path: { station_id: id } },
        signal,
        cache: "no-store",
      }),
      typedApi.GET("/api/v1/map/options", { signal, cache: "no-store" }),
    ])
      .then(([detail, devices, options]) => {
        if (signal.aborted) return;
        if (!detail.data)
          throw new Error(apiError(detail.error, "场站读取失败"));
        setStation(detail.data);
        setEquipment(devices.data?.items ?? null);
        setLabels(options.data?.classifications ?? {});
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [id, canStats]);
  const facilities = station?.facilities;
  const snapshot = station?.connector_snapshot;
  const online =
    equipment?.filter((device) =>
      device.connectors.some((connector) =>
        onlineConnectorStates.has(connector.status),
      ),
    ).length ?? 0;
  const offline =
    equipment?.filter(
      (device) =>
        device.connectors.length > 0 &&
        device.connectors.every((connector) => connector.status === "offline"),
    ).length ?? 0;
  const unknown = (equipment?.length ?? 0) - online - offline;
  const rows: [string, [string, string | number | null | undefined][]][] = [
    [
      "场站信息",
      [
        ["场站种类", station && stationKinds[station.station_type]],
        ["场站地址", station && `${station.district}${station.address}`],
        ["场站类型", station && labels.usage_type?.[station.usage_type]],
        [
          "建设场所",
          station && labels.construction_site?.[station.construction_site],
        ],
        ["车位数", facilities?.parking_spaces],
        ["总功率", station && `${number(station.power_kw)} kW`],
      ],
    ],
    [
      "运营信息",
      [
        ["正式投运时间", facilities?.commissioned_on],
        ["站点状态", station && labels.site_state?.[station.site_state]],
        ["营业时间", facilities?.business_hours],
      ],
    ],
  ];
  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="station-card"
        role="dialog"
        aria-modal="true"
        aria-label={`${station?.name ?? "场站"}场站信息`}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h3>{station?.name ?? "正在读取场站…"}</h3>
          <button
            className="icon-button"
            aria-label="关闭场站信息"
            onClick={onClose}
          >
            <X aria-hidden />
          </button>
        </header>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {rows.map(([title, fields]) => (
          <div key={title} className="station-card-block">
            <h4>{title}</h4>
            <dl>
              {fields.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    {value === null || value === undefined || value === ""
                      ? "未提供"
                      : value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
        {canStats && (
          <div className="station-card-block">
            <h4>今日电量（度）</h4>
            {energyError ? (
              <p className="error" role="alert">
                {energyError}
              </p>
            ) : todayEnergy === null ? (
              <p className="muted" role="status">
                正在读取今日电量…
              </p>
            ) : todayEnergy.length ? (
              <dl>
                {todayEnergy.map((item) => (
                  <div key={item.source}>
                    <dt>{item.source}</dt>
                    <dd>
                      {item.kwh?.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")} 度
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="muted">今日暂无电量观测</p>
            )}
          </div>
        )}
        <div className="station-card-block">
          <h4>设备运行情况</h4>
          <div className="station-card-status">
            <div>
              <h5>电桩状态</h5>
              {equipment?.length ? (
                <div className="station-card-terminals piles">
                  <StatusFigure tone="charging" value={online} label="在线" />
                  <StatusFigure tone="offline" value={offline} label="离线" />
                  {unknown > 0 && (
                    <StatusFigure tone="other" value={unknown} label="未知" />
                  )}
                </div>
              ) : (
                <p className="muted">暂无电桩状态快照</p>
              )}
            </div>
            <div>
              <h5>终端状态</h5>
              {snapshot && snapshot.observed_count > 0 ? (
                <div className="station-card-terminals">
                  {(
                    [
                      ["充电中", snapshot.charging, "charging"],
                      ["空闲", snapshot.available, "available"],
                      ["离线", snapshot.offline, "offline"],
                      ["故障", snapshot.fault, "fault"],
                      ["占用", snapshot.occupied, "occupied"],
                      ["其他", snapshot.other, "other"],
                    ] as const
                  ).map(([label, value, tone]) => (
                    <StatusFigure
                      key={label}
                      tone={tone}
                      value={value}
                      label={label}
                    />
                  ))}
                </div>
              ) : (
                <p className="muted">暂无终端状态快照</p>
              )}
            </div>
          </div>
          {snapshot && snapshot.observed_count > 0 && (
            <p className="muted">
              最近同步快照覆盖 {snapshot.observed_count} 个接口，台账{" "}
              {snapshot.inventory_count} 个。
            </p>
          )}
        </div>
        <div className="station-card-actions">
          <button
            className="outline"
            onClick={(event) => onMore(event.currentTarget)}
            disabled={!station}
          >
            更多详情
          </button>
        </div>
      </section>
    </div>
  );
}

function StatusFigure({
  tone,
  value,
  label,
}: {
  tone: string;
  value: number;
  label: string;
}) {
  return (
    <p className={`station-status ${tone}`}>
      <PlugZap aria-hidden />
      <span>
        <b>{value}</b>
        {label}
      </span>
    </p>
  );
}
