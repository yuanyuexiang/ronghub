"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { EnergyHistory, StationFlow } from "./station-observations";
import { DeviceInventory } from "./device-inventory";
import { businessStates, stationTypes } from "./station-map-types";

type Detail = ApiSchemas["StationDetail"];
const labels: Record<string, string> = {
  direct: "直供电",
  transferred: "转供电",
  commercial: "商业用电",
  general_industrial: "普通工业用电",
  large_industrial: "大工业用电",
  other: "其他",
  free: "免费",
  paid: "收费",
  limited_free: "限时免费停车",
  charging_discount: "充电限时减免",
  onsite: "参考场地实际收费标准",
  public: "公共",
  personal: "个人",
  bus: "公交专用",
  sanitation: "环卫专用",
  logistics: "物流专用",
  taxi: "出租车专用",
  car_sharing: "分时租赁专用",
  community_shared: "小区共享",
  workplace: "单位专用",
  private_shared: "私人共享桩",
  public_institution: "公共机构",
  residential: "居民区",
  enterprise: "企事业单位",
  office: "写字楼",
  industrial: "工业园区",
  transit: "交通枢纽",
  culture_sports: "大型文体设施",
  highway: "城际高速服务区",
  green_space: "城市绿地",
  roadside: "路边停车位",
  building_parking: "大型建筑配建停车场",
  scenic_area: "风景区",
  bus_depot: "公交场站",
  fuel_station: "加油加气站",
  taxi_site: "出租车场所",
  constructing: "建设中",
  offline: "关闭下线",
  maintenance: "维护中",
  normal: "正常使用",
  active: "正常同步",
  removed: "来源已下架",
};
const display = (value: string | null | undefined) =>
  !value || value === "unknown" ? "来源未提供" : labels[value] || value;
const timestamp = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "来源未提供";
function Item({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
export function StationDetail({
  stationId,
  onClose,
  inWorkspace = false,
}: {
  stationId: number;
  onClose: () => void;
  inWorkspace?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (inWorkspace) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else {
      dialog.current?.showModal();
    }
  }, [inWorkspace]);
  const [station, setStation] = useState<Detail | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setStation(null);
    typedApi
      .GET("/api/v1/stations/{station_id}", {
        params: {
          path: { station_id: stationId },
          query: { include_connector_snapshot: true },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "场站详情读取失败"));
        setStation(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "场站详情读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [stationId]);
  const [tab, setTab] = useState("basic");
  const canHistory = useCapability("statistics.read"),
    canFlow = useCapability("applications.read");
  const [operatorName, setOperatorName] = useState<string | null>(null);
  useEffect(() => {
    if (!station) return;
    const controller = new AbortController();
    setOperatorName(null);
    typedApi
      .GET("/api/v1/operators", {
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!controller.signal.aborted)
          setOperatorName(
            data?.items.find((item) => item.id === station.operator_id)?.name ??
              null,
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setOperatorName(null);
      });
    return () => controller.abort();
  }, [station?.operator_id]);
  const f = station?.facilities;
  const tabs: [string, string][] = [
    ["basic", "基本信息"],
    ["devices", "设备信息"],
    ...(canFlow ? ([["flow", "接入与流转记录"]] as [string, string][]) : []),
    ...(canHistory ? ([["energy", "历史电量"]] as [string, string][]) : []),
  ];
  const hiddenContact = "当前岗位未授权查看";
  const content = (
    <>
      <div className="panel-title station-detail-head">
        <div>
          <h2 ref={heading} id="station-detail-title" tabIndex={inWorkspace ? -1 : undefined}>
            {station?.name || "场站与设备详情"}
            {station && (
              <span className="station-detail-tags">
                {station.status === "pending" ? (
                  <em className="amber">未接入</em>
                ) : (
                  <em className="green">已接入</em>
                )}
                {["accepted", "operating", "decommissioned"].includes(station.status) ? (
                  <em className="green">已验收</em>
                ) : (
                  <em className="amber">未验收</em>
                )}
                {station.status === "decommissioned" && <em className="red">已核销</em>}
                {station.status === "operating" && <em className="blue">{businessStates.operating}</em>}
              </span>
            )}
          </h2>
          <p>{station?.address || "正在读取场站信息"}</p>
        </div>
        <button type="button" className="outline" aria-label="关闭详情" onClick={onClose}>
          返回
        </button>
      </div>
      {loading ? (
        <p className="empty" role="status">
          正在加载场站与设备…
        </p>
      ) : error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : (
        station &&
        f && (
          <div className="station-detail-body">
            <nav className="record-tabs station-detail-tabs" aria-label="场站详情分区">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </nav>
            <div className="record-pane station-basic-sections" hidden={tab !== "basic"}>
              <section className="station-info-block" aria-label="场站基本资料">
                <h3>场站信息</h3>
                <dl className="station-facts">
                  <Item name="场站编码">{station.external_id}</Item>
                  <Item name="场站种类">
                    {stationTypes[station.station_type] || station.station_type}
                  </Item>
                  <Item name="区域">{station.district}</Item>
                  <Item name="详细地址">{station.address}</Item>
                  <Item name="经纬度">
                    {station.longitude == null || station.latitude == null
                      ? "来源未提供"
                      : `E ${station.longitude}, N ${station.latitude}（${station.coordinate_system.toUpperCase()}${station.location_is_demo ? "，演示坐标" : ""}）`}
                  </Item>
                  <Item name="场站类型">{display(station.usage_type)}</Item>
                  <Item name="建设场所">{display(station.construction_site)}</Item>
                  <Item name="车位数量">
                    {f.parking_spaces == null ? "来源未提供" : `${f.parking_spaces} 个`}
                  </Item>
                  <Item name="全省唯一备案号">{display(f.filing_code)}</Item>
                  <Item name="所属运营商">{operatorName ?? "未读取到名称"}</Item>
                  <Item name="站点照片">来源未推送</Item>
                  <Item name="数据来源">
                    {station.source} · 同步于 {timestamp(station.synced_at)}
                  </Item>
                </dl>
              </section>
              <section className="station-info-block" aria-label="场站运营与停车">
                <h3>运营信息</h3>
                <dl className="station-facts">
                  <Item name="正式投运时间">{display(f.commissioned_on)}</Item>
                  <Item name="站点状态">{display(station.site_state)}</Item>
                </dl>
                <dl className="station-facts" aria-label="场站联系方式">
                  <Item name="联系人">
                    {station.contact_accessible ? display(station.contact?.name) : hiddenContact}
                  </Item>
                  <Item name="联系电话">
                    {station.contact_accessible ? display(station.contact?.phone) : hiddenContact}
                  </Item>
                </dl>
                <dl className="station-facts">
                  <Item name="停车费类型">{display(f.parking_fee_type)}</Item>
                  <Item name="停车费描述">{display(f.parking_fee_description)}</Item>
                  <Item name="开放时间">{display(f.business_hours)}</Item>
                  <Item name="来源接入状态">{display(station.source_sync_state)}</Item>
                </dl>
              </section>
              <section className="station-info-block" aria-label="场站供电配套">
                <h3>供电信息</h3>
                <dl className="station-facts">
                  <Item name="是否独立报装">
                    {f.independent_connection == null
                      ? "来源未提供"
                      : f.independent_connection
                        ? "是"
                        : "否"}
                  </Item>
                  <Item name="报装电源容量">
                    {f.supply_capacity == null
                      ? "来源未提供"
                      : `${f.supply_capacity} ${f.supply_capacity_unit === "unknown" ? "（来源未注明单位）" : f.supply_capacity_unit}`}
                  </Item>
                  <Item name="站点额定总功率">{station.power_kw} kW</Item>
                  <Item name="供电类型">{display(f.supply_type)}</Item>
                  <Item name="电费类型">{display(f.electricity_tariff)}</Item>
                </dl>
              </section>
            </div>
            <div className="record-pane" hidden={tab !== "devices"}>
              <DeviceInventory
                key={stationId}
                stationId={stationId}
                snapshot={station.connector_snapshot ?? null}
              />
            </div>
            {canFlow && tab === "flow" && (
              <div className="record-pane">
                <StationFlow key={`flow-${stationId}`} stationId={stationId} />
              </div>
            )}
            {canHistory && tab === "energy" && (
              <div className="record-pane">
                <EnergyHistory key={`energy-${stationId}`} stationId={stationId} />
              </div>
            )}
          </div>
        )
      )}
    </>
  );

  if (inWorkspace) {
    return (
      <section
        className="station-detail-workspace station-detail-inline"
        aria-label="场站详情"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) onClose();
        }}
      >
        {content}
      </section>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="station-dialog station-detail-workspace"
      onCancel={onClose}
      aria-labelledby="station-detail-title"
    >
      {content}
    </dialog>
  );
}
