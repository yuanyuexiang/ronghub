"use client";
import { useEffect, useState } from "react";
import { Missing } from "./ui/missing";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { useCapability } from "./permissions";
import {
  loadRatingQueue,
  QueuePagination,
  submissionTime,
  useBusinessQueue,
} from "./business-queue";
import { usePageRefresh } from "./page-refresh";
import { QueryBar, StationSearch } from "./list-kit";
import { ConnectorSnapshot, EnergyHistory } from "./station-observations";
import { RatingPublications, resultStates, usePreferredRatingStation } from "./rating-publications";

type Station = ApiSchemas["StationDetail"];
type Publication = ApiSchemas["RatingPublication"];
export function RatingStationResults({
  role,
  onOpen,
  busy,
  revision,
  initialStation,
}: {
  role: string;
  onOpen: (id: number) => void;
  busy: boolean;
  revision: number;
  initialStation?: { id: number; name: string };
}) {
  const canStations = useCapability("stations.read"),
    canStatistics = useCapability("statistics.read"),
    canDelist = useCapability("ratings.delist");
  const [draft, setDraft] = useState<{ id: number; name: string } | null>(initialStation ?? null),
    [stationId, setStationId] = useState<number | null>(initialStation?.id ?? null);
  const [station, setStation] = useState<Station | null>(null),
    [result, setResult] = useState<Publication | null>(null),
    [score, setScore] = useState<string | null>(null);
  const [operatorName, setOperatorName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [help, setHelp] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const currentStation = station?.id === stationId ? station : null;
  const refresh = usePageRefresh();
  const preferred = usePreferredRatingStation(canStations && !initialStation);
  useEffect(() => {
    if (stationId === null || !canStations) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setStation(null);
    setOperatorName(null);
    setResult(null);
    setScore(null);
    setHelp(false);
    (async () => {
      const [profile, publication, operators] = await Promise.all([
        typedApi.GET("/api/v1/stations/{station_id}", {
          params: {
            path: { station_id: stationId },
            query: { include_connector_snapshot: true },
          },
          signal: controller.signal,
          cache: "no-store",
        }),
        typedApi.GET("/api/v1/ratings/publications", {
          params: { query: { station_id: stationId, page_size: 1 } },
          signal: controller.signal,
          cache: "no-store",
        }),
        typedApi.GET("/api/v1/operators", {
          signal: controller.signal,
          cache: "no-store",
        }),
      ]);
      if (!profile.data || !publication.data || !operators.data)
        throw Error(
          apiError(
            profile.error ?? publication.error ?? operators.error,
            "场站结果读取失败",
          ),
        );
      const item = publication.data.items[0] ?? null;
      let total: string | null = null;
      if (item) {
        const detail = await typedApi.GET(
          "/api/v1/ratings/applications/{application_id}",
          {
            params: { path: { application_id: item.id } },
            signal: controller.signal,
            cache: "no-store",
          },
        );
        if (!detail.data)
          throw Error(apiError(detail.error, "评定档案读取失败"));
        total = detail.data.calculation.total ?? null;
      }
      if (!controller.signal.aborted) {
        setStation(profile.data);
        setOperatorName(
          operators.data.items.find(
            (row) => row.id === profile.data.operator_id,
          )?.name ?? null,
        );
        setResult(item);
        setScore(total);
      }
    })()
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [stationId, refresh, revision, canStations]);
  return (
    <section
      className="panel rating-station-results record-list"
      aria-label="场站评价结果工作区"
    >
      {canStations ? (
        <>
          <QueryBar
            collapsible={false}
            busy={busy || loading}
            searchLabel="查询场站结果"
            onSearch={() => draft && setStationId(draft.id)}
            onReset={() => {
              setDraft(null);
              setStationId(null);
              setError("");
              setResetCount((count) => count + 1);
            }}
          >
            <StationSearch
              key={resetCount}
              ariaLabel="评价结果场站"
              value={draft}
              requireSelection
              autoFirst={resetCount === 0 && preferred !== undefined}
              preferred={preferred}
              onSelect={(next) => {
                setDraft(next);
                if (next && stationId === null && resetCount === 0) setStationId(next.id);
              }}
            />
          </QueryBar>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {loading && (
            <p className="empty" role="status">
              正在读取场站评价结果…
            </p>
          )}
          {stationId === null && (preferred === undefined ? (
            <p className="rating-loading muted" role="status">正在读取场站…</p>
          ) : (
            <p className="empty">请输入场站名称后查询</p>
          ))}
          {currentStation && (
            <>
              <article
                className="rating-station-card"
                aria-label="场站概况与评价结果"
              >
                <div className="rating-station-profile">
                  <h3>{currentStation.name}</h3>
                  <dl>
                    <div>
                      <dt>场站地址</dt>
                      <dd>{currentStation.address || "来源未提供"}</dd>
                    </div>
                    <div>
                      <dt>运营商</dt>
                      <dd>
                        {result?.operator_name ?? operatorName ?? "名称未提供"}
                      </dd>
                    </div>
                    <div>
                      <dt>场站功率</dt>
                      <dd>{currentStation.power_kw} kW</dd>
                    </div>
                    <div>
                      <dt>联系人</dt>
                      <dd>
                        {currentStation.contact_accessible
                          ? (currentStation.contact?.name ?? "来源未提供")
                          : "当前岗位不可查看"}
                      </dd>
                    </div>
                    <div>
                      <dt>服务电话</dt>
                      <dd>
                        {currentStation.contact_accessible
                          ? currentStation.operator_service_phone || "来源未提供"
                          : "当前岗位不可查看"}
                      </dd>
                    </div>
                  </dl>
                  <ConnectorSnapshot snapshot={currentStation.connector_snapshot} />
                </div>
                <div className="rating-station-grade">
                  <span>评审总分</span>
                  <strong className={score == null ? "is-missing" : undefined}>
                    {score ?? <Missing reason="评审总分未留存" />}
                  </strong>
                  <b className={result?.effective_stars == null ? "is-missing" : undefined}>
                    {result?.effective_stars == null
                      ? "尚未定级"
                      : `${result.effective_stars} 星`}
                  </b>
                  <p>
                    {result
                      ? (resultStates[result.result_state] ??
                        result.result_state)
                      : "暂无已提交评定结果"}
                  </p>
                  <small>有效期至：{result?.valid_until ?? "未确认"}</small>
                  {result && (
                    <div className="action-row">
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => onOpen(result.id)}
                      >
                        查看评定档案
                      </button>
                      {role === "association" && (
                        <>
                          <button
                            className="outline"
                            onClick={() => setHelp(!help)}
                          >
                            升降级
                          </button>
                          {canDelist && result.result_state !== "delisted" && (
                            <button
                              className="outline"
                              disabled={busy}
                              onClick={() => onOpen(result.id)}
                            >
                              摘牌办理
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </article>
              {help && (
                <StationReassessments
                  key={currentStation.id}
                  stationId={currentStation.id}
                  busy={busy}
                  onOpen={onOpen}
                />
              )}
              <section className="rating-result-history">
                {canStatistics ? (
                  <EnergyHistory
                    key={stationId}
                    stationId={currentStation.id}
                    ratingColumns
                  />
                ) : (
                  <p className="empty">当前岗位无运营统计查看权限</p>
                )}
              </section>
            </>
          )}
        </>
      ) : (
        <p className="empty">
          当前岗位无场站档案查看权限，可在结果目录中查阅授权结果。
        </p>
      )}
      {!canStations && (
        <RatingPublications
          title="场站结果目录"
          layout="table"
          testIdPrefix="rating-result"
          revision={revision}
          onOpen={onOpen}
          busy={busy}
        />
      )}
    </section>
  );
}

const reassessmentStates: Record<string, string> = {
  draft: "草稿",
  submitted: "待评审",
  reviewed: "待公示",
  published: "已公示",
  rejected: "已驳回",
  withdrawn: "已撤回",
  delisted: "已摘牌",
};

function StationReassessments({
  stationId,
  onOpen,
  busy,
}: {
  stationId: number;
  onOpen: (id: number) => void;
  busy: boolean;
}) {
  const queue = useBusinessQueue(loadRatingQueue, {
    station_id: String(stationId),
    kind: "reassessment",
  });
  return (
    <section className="rating-result-history" aria-label="当前场站升降级">
      <h3>升降级办理</h3>
      <p className="muted">运营商提交复评申请，协会评审并公示新结果。</p>
      {queue.loading && (
        <p role="status" className="empty">
          正在读取复评申请…
        </p>
      )}
      {queue.error && (
        <p role="alert" className="error">
          {queue.error}
        </p>
      )}
      {!queue.loading && !queue.error && !queue.rows.length && (
        <p className="empty">该场站暂无复评申请</p>
      )}
      {queue.rows.length > 0 && (
        <div className="record-table-frame" role="region" aria-label="复评记录" tabIndex={0}>
          <table className="aligned-records">
            <thead>
              <tr>
                <th>申报编号</th>
                <th>提交时间（北京）</th>
                <th>办理状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {queue.rows.map((row) => (
                <tr key={row.id}>
                  <td className="cell-meta">RATE-{row.id}</td>
                  <td className="cell-meta">{submissionTime(row.last_submitted_at)}</td>
                  <td>{reassessmentStates[row.status] ?? row.status}</td>
                  <td>
                    <button
                      className="outline"
                      disabled={busy}
                      onClick={() => onOpen(row.id)}
                    >
                      查看复评申请
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {queue.total > 20 && (
        <QueuePagination queue={queue} label="复评" busy={busy} />
      )}
    </section>
  );
}
