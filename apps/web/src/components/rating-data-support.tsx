"use client";
import type React from "react";

import { useEffect, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { usePageRefresh } from "./page-refresh";
import { QueryBar, StationSearch } from "./list-kit";
import { usePreferredRatingStation } from "./rating-publications";
import { ConnectorSnapshot, EnergyHistory } from "./station-observations";
import { StationDetail } from "./station-detail";

/** Reuse the source-separated, authorized station history rather than estimating daily facts. */
export function RatingDataSupport({
  initialStation,
  returnLabel = "返回申报列表",
  onReturn,
  title = "数据支撑评价",
}: {
  initialStation?: { id: number; name: string };
  returnLabel?: string;
  onReturn?: () => void;
  title?: string;
}) {
  const [draft, setDraft] = useState<{ id: number; name: string } | null>(initialStation ?? null);
  const [station, setStation] = useState<{ id: number; name: string } | null>(initialStation ?? null);
  const [showProfile, setShowProfile] = useState(false);
  const stationId = station?.id ?? null;
  const preferred = usePreferredRatingStation(!initialStation);
  return (
    <section className="panel rating-data-support" aria-label="评价数据支撑工作区">
      <div className="panel-title">
        <h2>{title}</h2>
        <div className="action-row view-heading-actions">
          {onReturn && (
            <button className="outline" type="button" onClick={onReturn}>
              {returnLabel}
            </button>
          )}
          {stationId !== null && (
            <button type="button" className="outline" onClick={() => setShowProfile(true)}>
              查看场站档案
            </button>
          )}
        </div>
      </div>
      <QueryBar
        searchLabel="查询评价支撑数据"
        onSearch={() => draft && setStation(draft)}
        onReset={() => {
          setDraft(null);
          setStation(null);
        }}
      >
        <StationSearch
          ariaLabel="评价数据场站"
          value={draft}
          autoFirst={preferred !== undefined}
          preferred={preferred}
          onSelect={(next) => {
            setDraft(next);
            if (next && station === null) setStation(next);
          }}
        />
      </QueryBar>
      {stationId === null ? (
        preferred === undefined ? (
          <p className="rating-loading muted" role="status">正在读取场站…</p>
        ) : (
          <p className="empty">请输入场站名称后查询</p>
        )
      ) : (
        <div className="rating-data-history">
          <StationSupportProfile key={`profile-${stationId}`} stationId={stationId} />
          <EnergyHistory key={stationId} stationId={stationId} ratingColumns />
        </div>
      )}
      {stationId !== null && showProfile && (
        <StationDetail stationId={stationId} onClose={() => setShowProfile(false)} />
      )}
    </section>
  );
}

export function StationSupportProfile({
  stationId,
  aside,
  label = "评价支撑场站概况",
}: {
  stationId: number;
  aside?: React.ReactNode;
  label?: string;
}) {
  const [profile, setProfile] = useState<ApiSchemas["StationDetail"] | null>(
      null,
    ),
    [error, setError] = useState("");
  const [operatorName, setOperatorName] = useState("");
  const revision = usePageRefresh();
  useEffect(() => {
    const c = new AbortController();
    setProfile(null);
    setError("");
    setOperatorName("");
    Promise.all([
      typedApi.GET("/api/v1/stations/{station_id}", {
        params: {
          path: { station_id: stationId },
          query: { include_connector_snapshot: true },
        },
        signal: c.signal,
        cache: "no-store",
      }),
      typedApi.GET("/api/v1/operators", {
        signal: c.signal,
        cache: "no-store",
      }),
    ])
      .then(([r, operators]) => {
        if (c.signal.aborted) return;
        if (!r.data) throw Error(apiError(r.error, "场站概况读取失败"));
        setProfile(r.data);
        setOperatorName(
          operators.data?.items.find(
            (operator) => operator.id === r.data?.operator_id,
          )?.name ?? "",
        );
      })
      .catch((e) => {
        if (!c.signal.aborted)
          setError(e instanceof Error ? e.message : "读取失败");
      });
    return () => c.abort();
  }, [stationId, revision]);
  return (
    <section aria-label={label} className={`rating-station-card${aside ? " with-aside" : ""}`}>
      {aside && <div className="rating-station-aside">{aside}</div>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {profile ? (
        <>
          <h3>{profile.name}</h3>
          <ConnectorSnapshot snapshot={profile.connector_snapshot} />
          <dl>
            {[
              ["场站地址", profile.address],
              ["运营商", operatorName],
              ["服务电话", profile.contact_accessible ? profile.operator_service_phone : "当前岗位不可查看"],
              ["联系人", profile.contact_accessible ? profile.contact?.name : "当前岗位不可查看"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}：</dt>
                <dd>{value || "未提供"}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        !error && <p role="status">正在读取场站概况…</p>
      )}
    </section>
  );
}
