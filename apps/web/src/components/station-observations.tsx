"use client";
import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";
import { businessStates } from "./station-map-types";
import { Pager, RowLink } from "./list-kit";
const number = (value: string | null) =>
  value == null
    ? "暂无观测"
    : value.includes(".")
      ? value.replace(/0+$/, "").replace(/\.$/, "")
      : value;
const time = (value: string | null) =>
  value == null
    ? "未留存 / 来源未提供"
    : new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
const kinds: Record<string, string> = {
  access: "接入",
  acceptance: "验收",
  commission: "投运",
  decommission: "核销",
  change: "信息变更",
};
const states: Record<string, string> = {
  draft: "草稿",
  submitted: "待审核",
  rejected: "驳回",
  approved: "已通过",
  withdrawn: "已撤回",
};
const actions: Record<string, string> = {
  create: "创建",
  submit: "提交",
  approve: "审核通过",
  reject: "驳回",
  withdraw: "撤回",
  edit: "编辑",
  upload: "上传材料",
  delete_attachment: "移除材料",
};
function initialDates() {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = format.format(new Date());
  return {
    start_date: format.format(
      new Date(new Date(`${today}T00:00:00+08:00`).getTime() - 29 * 86400000),
    ),
    end_date: today,
    source: "",
  };
}
export function ConnectorSnapshot({
  snapshot,
}: {
  snapshot: ApiSchemas["StationConnectorSnapshot"] | null | undefined;
}) {
  return (
    <section className="connector-snapshot" aria-label="枪口状态快照">
      <h4>枪口状态快照</h4>
      {snapshot && snapshot.observed_count > 0 ? (
        <>
          <div className="rating-live-states">
            <span>占用 {snapshot.occupied}</span>
            <span>充电中 {snapshot.charging}</span>
            <span>空闲 {snapshot.available}</span>
            <span>离线 {snapshot.offline}</span>
            <span>故障 {snapshot.fault}</span>
            {snapshot.other > 0 && <span>其他或未知 {snapshot.other}</span>}
          </div>
          <p className="muted">
            最近同步快照覆盖 {snapshot.observed_count} 个接口，台账{" "}
            {snapshot.inventory_count} 个。
          </p>
        </>
      ) : (
        <p className="muted">暂无枪口状态快照。</p>
      )}
    </section>
  );
}

export function EnergyHistory({
  stationId,
  ratingColumns = false,
}: {
  stationId: number;
  ratingColumns?: boolean;
}) {
  const [draft, setDraft] = useState(initialDates),
    [query, setQuery] = useState(initialDates),
    [data, setData] = useState<ApiSchemas["StationEnergyHistory"] | null>(null),
    [selected, setSelected] = useState(""),
    [dailyPage, setDailyPage] = useState(1),
    [dailySize, setDailySize] = useState(10),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/stations/{station_id}/energy-history", {
        params: {
          path: { station_id: stationId },
          query: { ...query, source: ratingColumns ? undefined : query.source },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error, response }) => {
        if (controller.signal.aborted) return;
        if (!data) {
          const message = apiError(error, "历史电量读取失败");
          throw new Error(ratingColumns && response.status === 422
            ? `${message}。可调整日期范围，或在场站详情的「历史电量」按来源查询`
            : message);
        }
        setData(data);
        setDailyPage(1);
        setSelected((old) =>
          data.streams.some((s) => s.source === old)
            ? old
            : data.streams[0]?.source || "",
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "历史电量读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [stationId, query, ratingColumns, revision]);
  const stream = data?.streams.find((s) => s.source === selected);
  const dailyRows = ratingColumns
    ? stream?.days.slice().sort((a, b) => b.day.localeCompare(a.day))
        .slice((dailyPage - 1) * dailySize, dailyPage * dailySize)
    : stream?.days;
  const sources = data?.streams.length ? (
    <div
      className={ratingColumns ? "station-history-table record-table-frame" : "station-history-table"}
      role="region"
      tabIndex={0}
      aria-label="单站电量来源汇总"
    >
      <table>
        <thead>
          <tr>
            <th>独立来源</th>
            <th className={ratingColumns ? "numeric-cell" : undefined}>已知电量 kWh</th>
            <th className={ratingColumns ? "numeric-cell" : undefined}>观测 / 未观测天</th>
            <th className={ratingColumns ? "numeric-cell" : undefined}>参与 / 未参与记录</th>
            <th className={ratingColumns ? "numeric-cell" : undefined}>同日额外记录</th>
          </tr>
        </thead>
        <tbody>
          {data.streams.map((s) => (
            <tr key={s.source}>
              <td>{s.source}</td>
              <td className={ratingColumns ? "numeric-cell" : undefined}>{number(s.kwh)}</td>
              <td className={ratingColumns ? "numeric-cell" : undefined}>
                {s.observed_days} / {s.missing_days}
              </td>
              <td className={ratingColumns ? "numeric-cell" : undefined}>
                {s.records} / {s.excluded_records}
              </td>
              <td className={ratingColumns ? "numeric-cell" : undefined}>{s.extra_records_on_observed_days}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : null;
  return (
    <div aria-label="单站历史电量" aria-busy={busy} className={ratingColumns ? "rating-energy-history" : undefined}>
      {ratingColumns && <h3>每日运营数据</h3>}
      <form
        className="device-query"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...draft });
        }}
      >
        <label>
          开始日期
          <input
            aria-label="单站电量开始日期"
            type="date"
            max={draft.end_date || undefined}
            value={draft.start_date}
            onChange={(e) => setDraft({ ...draft, start_date: e.target.value })}
            required
          />
        </label>
        <label>
          结束日期
          <input
            aria-label="单站电量结束日期"
            type="date"
            min={draft.start_date || undefined}
            value={draft.end_date}
            onChange={(e) => setDraft({ ...draft, end_date: e.target.value })}
            required
          />
        </label>
        {!ratingColumns && (
          <label>
            电量来源（留空查全部）
            <input
              aria-label="单站电量来源"
              value={draft.source}
              onChange={(e) => setDraft({ ...draft, source: e.target.value })}
              maxLength={50}
            />
          </label>
        )}
        <button className="outline" disabled={busy}>
          查询单站电量
        </button>
      </form>
      {busy && (
        <p role="status" className="muted">
          正在读取历史电量…
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}；保留上次查询结果。
        </p>
      )}
      {data && (
        <>
          <div className={ratingColumns ? "rating-energy-context" : undefined}>
            <p className="muted">
              {!ratingColumns && `场站 #${data.station_id} · `}
              已应用日期 {data.start_date} 至 {data.end_date} · {data.requested_days}天（业务日期）
            </p>
            {ratingColumns && data.streams.length > 0 && (
              <label className="station-history-source">
                明细来源
                <select
                  aria-label="历史电量明细来源"
                  value={selected}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    setDailyPage(1);
                  }}
                >
                  {data.streams.map((source) => (
                    <option key={source.source} value={source.source}>{source.source}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {!data.streams.length ? (
            <>
              {ratingColumns && (
                <div
                  className="station-history-table record-table-frame"
                  role="region"
                  tabIndex={0}
                  aria-label="每日运营数据空表"
                >
                  <table>
                    <thead>
                      <tr>
                        {[
                          "日期",
                          "充电量（度）",
                          "充电时长（小时）",
                          "充电次数（次）",
                          "离线次数",
                          "故障次数",
                        ].map((name) => (
                          <th key={name}>{name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td colSpan={6}>
                          所选日期内暂无每日运营记录。
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              {!ratingColumns && (
                <p className="empty">
                  该窗口及来源没有留存独立日电量，不能据此判断电量为零。
                </p>
              )}
            </>
          ) : (
            <>
              {!ratingColumns && (
                <>
                  <p className="device-scroll-hint muted">左右滚动可查看完整来源记录。</p>
                  {sources}
                  <label className="station-history-source">
                    查看逐日电量
                    <select
                      aria-label="历史电量明细来源"
                      value={selected}
                      onChange={(e) => setSelected(e.target.value)}
                    >
                      {data.streams.map((s) => (
                        <option key={s.source} value={s.source}>
                          {s.source}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {stream && (
                <div
                  className={ratingColumns
                    ? "station-history-table station-history-days record-table-frame"
                    : "station-history-table station-history-days"}
                  role="region"
                  tabIndex={0}
                  aria-label={`逐日电量 ${stream.source}`}
                >
                  <table>
                    <thead>
                      <tr>
                        <th>{ratingColumns ? "日期" : "业务日"}</th>
                        <th className={ratingColumns ? "numeric-cell" : undefined}>
                          {ratingColumns ? "充电量（度）" : "电量 kWh"}
                        </th>
                        {ratingColumns && (
                          <>
                            <th>充电时长（小时）</th>
                            <th>充电次数（次）</th>
                            <th>离线次数</th>
                            <th>故障次数</th>
                          </>
                        )}
                        {!ratingColumns && (
                          <>
                            <th>参与记录</th>
                            <th>未参与记录</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {dailyRows?.map((d) => (
                        <tr key={d.day}>
                          <td>{d.day}</td>
                          <td className={ratingColumns ? "numeric-cell" : undefined}>{number(d.kwh)}</td>
                          {ratingColumns && (
                            <>
                              <td>来源未提供</td>
                              <td>来源未提供</td>
                              <td>来源未提供</td>
                              <td>来源未提供</td>
                            </>
                          )}
                          {!ratingColumns && (
                            <>
                              <td>{d.records}</td>
                              <td>{d.excluded_records}</td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {ratingColumns && stream && (
                <Pager
                  page={dailyPage}
                  pageSize={dailySize}
                  total={stream.days.length}
                  onPage={setDailyPage}
                  onPageSize={(size) => {
                    setDailySize(size);
                    setDailyPage(1);
                  }}
                  busy={busy}
                />
              )}
              {ratingColumns && (
                <details className="rating-energy-sources">
                  <summary>电量来源汇总</summary>
                  {sources}
                  <p className="muted">{data.notice}</p>
                </details>
              )}
            </>
          )}
          {!ratingColumns && <p className="muted">{data.notice}</p>}
        </>
      )}
    </div>
  );
}
function ActionHistory({
  stationId,
  applicationId,
}: {
  stationId: number;
  applicationId: number;
}) {
  const [page, setPage] = useState(1),
    [data, setData] = useState<ApiSchemas["StationFlowActions"] | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/stations/{station_id}/flow/{application_id}/actions", {
        params: {
          path: { station_id: stationId, application_id: applicationId },
          query: { page, page_size: 10 },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "流转动作读取失败"));
        const last = Math.max(1, Math.ceil(data.total / 10));
        if (page > last) {
          setPage(last);
          return;
        }
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "流转动作读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [stationId, applicationId, page, revision]);
  return (
    <div
      className="station-flow-actions"
      aria-label={`申请流转动作 ${applicationId}`}
      aria-busy={busy}
    >
      <h4>申请 #{applicationId} · 实际动作记录</h4>
      {busy && (
        <p role="status" className="muted">
          正在读取动作…
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {data && (
        <>
          <ol className="timeline-list">
            {data.items.map((a) => (
              <li className="timeline" key={a.id}>
                <b>{actions[a.action] || a.action}</b> · {time(a.created_at)}
                （北京时间）<p>操作账号：{a.actor_username}</p>
                {a.comment && <p>{a.comment}</p>}
              </li>
            ))}
          </ol>
          {!data.items.length && (
            <p className="empty">未留存动作记录，不从当前状态补造办理过程。</p>
          )}
          <div className="device-pagination">
            <small>
              第{data.page}页 · 共{data.total}条动作
            </small>
            <div>
              <button
                className="outline pager-step-text"
                aria-label="流转动作上一页"
                disabled={busy || page <= 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </button>
              <button
                className="outline pager-step-text"
                aria-label="流转动作下一页"
                disabled={busy || page * 10 >= data.total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
export function StationFlow({ stationId }: { stationId: number }) {
  const [page, setPage] = useState(1),
    [data, setData] = useState<ApiSchemas["StationFlowPage"] | null>(null),
    [selected, setSelected] = useState<number | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    typedApi
      .GET("/api/v1/stations/{station_id}/flow", {
        params: {
          path: { station_id: stationId },
          query: { page, page_size: 10 },
        },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "接入流转读取失败"));
        const last = Math.max(1, Math.ceil(data.total / 10));
        if (page > last) {
          setPage(last);
          return;
        }
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "接入流转读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [stationId, page, revision]);
  return (
    <div className="station-flow" aria-label="单站接入流转" aria-busy={busy}>
      {busy && (
        <p role="status" className="muted">
          正在读取接入流转…
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {data && (
        <>
          <section className="station-info-block" aria-label="接入概况">
            <h3>接入概况</h3>
            <dl className="station-facts">
              <div>
                <dt>当前接入状态</dt>
                <dd>{businessStates[data.platform_status] || data.platform_status}</dd>
              </div>
              <div>
                <dt>申请通过时间</dt>
                <dd>{time(data.last_access_approved_at)}</dd>
              </div>
              <div>
                <dt>数据上报状态</dt>
                <dd>{data.reporting_state ?? "待确认正式时效规则"}</dd>
              </div>
              <div>
                <dt>首次上报时间</dt>
                <dd>{time(data.source_first_reported_at)}</dd>
              </div>
              <div>
                <dt>首次接入时间</dt>
                <dd>{time(data.source_first_connected_at)}</dd>
              </div>
              <div>
                <dt>最近同步时间</dt>
                <dd>{time(data.source_synced_at)}</dd>
              </div>
            </dl>
          </section>
          <section className="station-info-block" aria-label="接入申请记录">
            <h3>接入申请记录</h3>
            <div
              className="station-history-table"
              role="region"
              tabIndex={0}
              aria-label="场站申请记录"
            >
              <table>
                <thead>
                  <tr>
                    <th>申请编号</th>
                    <th>申请类型</th>
                    <th>申请人</th>
                    <th>提交时间</th>
                    <th>状态</th>
                    <th>流转记录</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((a) => (
                    <tr key={a.id}>
                      <td>#{a.id}</td>
                      <td>{kinds[a.kind] || a.kind}</td>
                      <td>{a.applicant_username}</td>
                      <td>{a.last_submitted_at ? time(a.last_submitted_at) : "未提交"}</td>
                      <td>{states[a.status] || a.status}</td>
                      <td>
                        <RowLink onClick={() => setSelected(a.id)} label={`查看流转动作 ${a.id}`}>
                          {a.action_count} 条动作
                        </RowLink>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!data.items.length && <p className="empty">未留存场站申请记录。</p>}
            <Pager
              page={data.page}
              pageSize={10}
              total={data.total}
              busy={busy}
              onPage={setPage}
              prevLabel="场站流转上一页"
              nextLabel="场站流转下一页"
            />
            <p className="muted">时间均按北京时间显示。{data.notice}</p>
          </section>
        </>
      )}
      {selected != null && (
        <section className="station-info-block station-flow-actions-block" aria-label="流转动作">
          <button type="button" className="outline" onClick={() => setSelected(null)}>
            关闭流转动作
          </button>
          <ActionHistory key={selected} stationId={stationId} applicationId={selected} />
        </section>
      )}
    </div>
  );
}
export function StationObservations({ stationId }: { stationId: number }) {
  const stats = useCapability("statistics.read"),
    flow = useCapability("applications.read");
  const [energyEnabled, setEnergyEnabled] = useState(false),
    [flowEnabled, setFlowEnabled] = useState(false);
  if (!stats && !flow) return null;
  return (
    <section className="station-observations" aria-label="场站历史与流转">
      {stats && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open) setEnergyEnabled(true);
          }}
        >
          <summary>历史电量（独立来源）</summary>
          {energyEnabled && <EnergyHistory stationId={stationId} />}
        </details>
      )}
      {flow && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open) setFlowEnabled(true);
          }}
        >
          <summary>接入与流转记录</summary>
          {flowEnabled && <StationFlow stationId={stationId} />}
        </details>
      )}
    </section>
  );
}
