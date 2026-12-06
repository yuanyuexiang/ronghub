"use client";

import { useEffect, useMemo, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { usePageRefresh } from "./page-refresh";
import { useCapability, useGlobalScope } from "./permissions";
import { ConfirmDialog, QueryBar, RowLink, TableToolbar } from "./list-kit";

type Rule = ApiSchemas["RuleResponse"];
type Kind = Rule["configuration"]["kind"];
type Level = "general" | "severe" | "critical";
type Group = "station" | "device";

const KINDS: Record<Group, [Kind, string][]> = {
  station: [
    ["station_utilization", "场站利用率"],
    ["station_fault", "场站故障率"],
    ["station_offline", "场站离线率"],
  ],
  device: [
    ["device_temperature", "设备过温"],
    ["device_current", "设备过流"],
    ["device_leakage", "设备漏电"],
  ],
};
const UNITS: Record<Kind, string> = {
  device_temperature: "℃",
  device_current: "%额定电流",
  device_leakage: "mA",
  station_utilization: "%",
  station_fault: "%",
  station_offline: "%",
};
const LEVELS: [Level, string][] = [
  ["general", "一般"],
  ["severe", "严重"],
  ["critical", "重大"],
];
const PERIODS: Record<string, string> = {
  natural_week: "自然周（周一至周日）",
  natural_month: "自然月（每月 1 日至月末）",
  instant: "即时",
};
const NUMBER = /^-?\d{1,12}(\.\d{1,6})?$/;
const kindName = (kind: Kind) =>
  [...KINDS.station, ...KINDS.device].find(([key]) => key === kind)?.[1] ?? kind;
const stamp = (value: string | null) =>
  value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";
function thresholds(rule: Rule) {
  const sign = rule.configuration.direction === "gte" ? "≥" : "≤";
  return LEVELS.filter(([level]) => rule.configuration.thresholds[level] != null)
    .map(([level, name]) => `${name} ${sign} ${rule.configuration.thresholds[level]}${rule.unit}`)
    .join("；");
}

type Draft = {
  name: string;
  kind: Kind;
  direction: "gte" | "lte";
  period: "instant" | "natural_week" | "natural_month";
  values: Record<Level, string>;
  level: Level;
  recover: string;
};
function draftOf(group: Group, rule?: Rule, initialKind?: Kind): Draft {
  const configuration = rule?.configuration;
  const values = { general: "", severe: "", critical: "" } as Record<Level, string>;
  for (const [level] of LEVELS) values[level] = configuration?.thresholds[level] ?? "";
  const kind = configuration?.kind ?? initialKind ?? KINDS[group][0][0];
  return {
    name: rule?.name ?? (group === "station" ? kindName(kind) : ""),
    kind,
    direction: configuration?.direction ?? "gte",
    period: configuration?.period ?? (group === "station" ? "natural_month" : "instant"),
    values,
    level: LEVELS.find(([level]) => configuration?.thresholds[level] != null)?.[0] ?? "general",
    recover: configuration?.recover_value ?? "",
  };
}

/** Prototype c3-UD0M6Q (指标阈值) / EtSqnUWjgg (设备充电) 新增修改 dialogs. */
function RuleDialog({
  group,
  rule,
  initialKind,
  readOnly,
  busy,
  error,
  onCancel,
  onSave,
}: {
  group: Group;
  rule?: Rule;
  initialKind?: Kind;
  readOnly: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(group, rule, initialKind));
  const [problem, setProblem] = useState("");
  const unit = UNITS[draft.kind];
  const station = group === "station";
  const title = readOnly ? "告警配置详情" : rule ? "修改告警配置" : "新增告警配置";
  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal registration-dialog review-dialog wide alert-rule-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly) return onCancel();
          const filled = station
            ? [draft.values[draft.level]]
            : LEVELS.map(([level]) => draft.values[level]).filter((value) => value.trim());
          if (!draft.name.trim()) return setProblem("请输入告警名称");
          if (!filled.length) return setProblem("告警级别最少填写一项");
          if (filled.some((value) => !NUMBER.test(value.trim())) || !NUMBER.test(draft.recover.trim()))
            return setProblem("阈值须为数字，最多 6 位小数");
          setProblem("");
          onSave(draft);
        }}
      >
        <h3>{title}</h3>
        <fieldset disabled={readOnly || busy} className="alert-rule-fields">
          <label>
            <span>{station ? "指标名称" : "告警名称"}</span>
            {station && rule ? (
              <input aria-label="告警配置名称" value={draft.name} readOnly />
            ) : (
              <input
                aria-label="告警配置名称"
                placeholder="请输入告警名称"
                maxLength={150}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            )}
          </label>
          <div className="alert-rule-row" role="radiogroup" aria-label={station ? "监控指标" : "告警类型"}>
            <span>{station ? "监控指标" : "告警类型"}</span>
            <span className="alert-rule-options">
              {KINDS[group].map(([kind, name]) => (
                <label key={kind}>
                  <input
                    type="radio"
                    name="alert-rule-kind"
                    checked={draft.kind === kind}
                    disabled={Boolean(rule)}
                    onChange={() => setDraft({ ...draft, kind })}
                  />
                  {name}
                </label>
              ))}
            </span>
          </div>
          {station && (
            <div className="alert-rule-row" role="radiogroup" aria-label="告警级别">
              <span>告警级别</span>
              <span className="alert-rule-options">
                {LEVELS.map(([level, name]) => (
                  <label key={level}>
                    <input
                      type="radio"
                      name="alert-rule-level"
                      checked={draft.level === level}
                      onChange={() => setDraft({ ...draft, level })}
                    />
                    {name}
                  </label>
                ))}
              </span>
            </div>
          )}
          <div className="alert-rule-row" role="radiogroup" aria-label="阈值方向">
            <span className="required">阈值方向</span>
            <span className="alert-rule-options">
              {(["gte", "lte"] as const).map((direction) => (
                <label key={direction}>
                  <input
                    type="radio"
                    name="alert-rule-direction"
                    checked={draft.direction === direction}
                    onChange={() => setDraft({ ...draft, direction })}
                  />
                  {direction === "gte" ? ">=" : "<="}
                </label>
              ))}
            </span>
          </div>
          {station ? (
            <label>
              <span className="required">阈值配置</span>
              <span className="alert-rule-inline">
                <input
                  aria-label="告警阈值"
                  placeholder="请输入告警阈值"
                  inputMode="decimal"
                  value={draft.values[draft.level]}
                  onChange={(e) =>
                    setDraft({ ...draft, values: { ...draft.values, [draft.level]: e.target.value } })
                  }
                />
                {unit}
              </span>
            </label>
          ) : (
            <div className="alert-rule-row">
              <span className="required">阈值配置</span>
              <div>
                <small className="muted">提示：告警级别最少填写一项</small>
                <table className="alert-rule-levels">
                  <thead>
                    <tr>
                      <th>告警级别</th>
                      <th>触发阈值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LEVELS.map(([level, name]) => (
                      <tr key={level}>
                        <td>{name}</td>
                        <td>
                          <span className="alert-rule-inline">
                            <input
                              aria-label={`${name}触发阈值`}
                              placeholder="请输入告警阈值"
                              inputMode="decimal"
                              value={draft.values[level]}
                              onChange={(e) =>
                                setDraft({ ...draft, values: { ...draft.values, [level]: e.target.value } })
                              }
                            />
                            {unit}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <label>
            <span className="required">恢复阈值</span>
            <span className="alert-rule-inline">
              <input
                aria-label="恢复阈值"
                inputMode="decimal"
                value={draft.recover}
                onChange={(e) => setDraft({ ...draft, recover: e.target.value })}
              />
              {unit}
              <small className="muted">指标回到该值{draft.direction === "gte" ? "以下" : "以上"}视为恢复</small>
            </span>
          </label>
          {station && (
            <div className="alert-rule-row" role="radiogroup" aria-label="监测周期">
              <span className="required">监测周期</span>
              <span className="alert-rule-options">
                {(["natural_week", "natural_month"] as const).map((period) => (
                  <label key={period}>
                    <input
                      type="radio"
                      name="alert-rule-period"
                      checked={draft.period === period}
                      onChange={() => setDraft({ ...draft, period })}
                    />
                    {PERIODS[period]}
                  </label>
                ))}
              </span>
            </div>
          )}
          {station && <p className="muted">提示：到达监测周期，按照告警规则生成对应级别告警。</p>}
        </fieldset>
        {(problem || error) && (
          <p role="alert" className="error">
            {problem || error}
          </p>
        )}
        <div className="action-row">
          <button type="button" className="outline" disabled={busy} onClick={onCancel}>
            {readOnly ? "关闭" : "取消"}
          </button>
          {!readOnly && (
            <button className="primary" disabled={busy}>
              {busy ? "正在保存…" : "保存"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * Prototype Z9lOuLEwd (指标阈值告警) and Vot8SKJRl (设备充电告警): one row per rule code at
 * its latest version. 修改 saves a new version; 删除 archives every version of the code.
 */
export function AlertRuleTable({ group, csrf, role }: { group: Group; csrf: string; role: string }) {
  const canRules = useCapability("alerts.rules");
  const globalScope = useGlobalScope();
  const manage = canRules && globalScope && role === "regulator";
  const revision = usePageRefresh();
  const [rules, setRules] = useState<Rule[]>([]);
  const [nonce, setNonce] = useState(0);
  const [draft, setDraft] = useState({ q: "", kind: "" });
  const [applied, setApplied] = useState(draft);
  const [dialog, setDialog] = useState<{ rule?: Rule; readOnly: boolean } | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    typedApi
      .GET("/api/v1/alerts/configured-rules", {
        params: {
          query: {
            kind_group: group,
            q: applied.q || undefined,
            kind: (applied.kind || undefined) as Kind | undefined,
            page_size: 100,
          },
        },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "告警配置读取失败"));
        setRules(data.items);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "告警配置读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [group, applied, revision, nonce]);
  const latest = useMemo(() => {
    const byCode = new Map<string, Rule>();
    for (const rule of rules) {
      const seen = byCode.get(rule.code);
      if (!seen || seen.version < rule.version) byCode.set(rule.code, rule);
    }
    return [...byCode.values()].sort((a, b) => b.id - a.id);
  }, [rules]);
  const missing = KINDS.station.filter(([kind]) => !latest.some((rule) => rule.configuration.kind === kind));
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
      setNonce((n) => n + 1);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(draft: Draft, rule?: Rule) {
    const levels = group === "station" ? [draft.level] : LEVELS.map(([level]) => level);
    const thresholds = Object.fromEntries(
      levels.filter((level) => draft.values[level].trim()).map((level) => [level, draft.values[level].trim()]),
    );
    const versions = rules.filter((item) => item.code === rule?.code).map((item) => item.version);
    const ok = await run(async () => {
      const { data, error } = await typedApi.POST("/api/v1/alerts/configured-rules", {
        headers: { "x-csrf-token": csrf },
        body: {
          code: rule?.code ?? `${draft.kind.replace("_", "-")}-${requestKey().slice(0, 8)}`,
          version: rule ? Math.max(rule.version, ...versions) + 1 : 1,
          name: draft.name.trim(),
          notifications_enabled: rule?.notifications_enabled ?? true,
          configuration: {
            configuration_version: 1,
            kind: draft.kind,
            direction: draft.direction,
            period: group === "station" ? draft.period : "instant",
            thresholds,
            recover_value: draft.recover.trim(),
          },
        },
      });
      if (!data) throw new Error(apiError(error, "告警配置保存失败"));
    });
    if (ok) setDialog(null);
  }
  async function toggle(rule: Rule) {
    await run(async () => {
      const { data, error } = await typedApi.PATCH("/api/v1/alerts/configured-rules/{rule_id}/availability", {
        headers: { "x-csrf-token": csrf },
        params: { path: { rule_id: rule.id } },
        body: { revision: rule.revision, enabled: !rule.enabled },
      });
      if (!data) throw new Error(apiError(error, "启用状态修改失败"));
    });
  }
  async function remove(rule: Rule) {
    const ok = await run(async () => {
      for (const item of rules.filter((r) => r.code === rule.code)) {
        const { data, error } = await typedApi.DELETE("/api/v1/alerts/configured-rules/{rule_id}", {
          headers: { "x-csrf-token": csrf },
          params: { path: { rule_id: item.id }, query: { revision: item.revision } },
        });
        if (!data) throw new Error(apiError(error, "告警配置删除失败"));
      }
    });
    if (ok) setRemoving(null);
  }
  const station = group === "station";
  return (
    <section className="panel alert-rule-table" aria-label={station ? "指标阈值告警" : "设备充电告警"}>
      <QueryBar
        busy={loading}
        searchLabel="查询告警配置"
        resetLabel="重置告警配置筛选"
        onSearch={() => setApplied({ ...draft })}
        onReset={() => {
          setDraft({ q: "", kind: "" });
          setApplied({ q: "", kind: "" });
        }}
      >
        <label>
          指标名称
          <input
            aria-label="告警配置指标名称"
            placeholder="请输入指标名称"
            maxLength={150}
            value={draft.q}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <label>
          监控指标
          <select
            aria-label="告警配置监控指标"
            value={draft.kind}
            onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
          >
            <option value="">请选择告警类型</option>
            {KINDS[group].map(([kind, name]) => (
              <option key={kind} value={kind}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </QueryBar>
      {manage && (!station || missing.length > 0) && (
        <TableToolbar>
          <button type="button" className="primary" onClick={() => setDialog({ readOnly: false })}>
            新增
          </button>
        </TableToolbar>
      )}
      {error && !dialog && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="fit-table">
          <thead>
            <tr>
              {(station
                ? ["指标名称", "监控指标", "监控周期", "告警阈值", "启用状态", "修改人", "修改日期", "操作"]
                : ["告警名称", "告警类型", "告警阈值", "启用状态", "修改人", "修改日期", "操作"]
              ).map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {latest.map((rule) => (
              <tr key={rule.code}>
                <td>{rule.name}</td>
                <td>{kindName(rule.configuration.kind)}</td>
                {station && <td>{PERIODS[rule.configuration.period]}</td>}
                <td>{thresholds(rule)}</td>
                <td>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`启用 ${rule.name}`}
                    className={`toggle-switch${rule.enabled ? " on" : ""}`}
                    disabled={!manage || busy}
                    onClick={() => void toggle(rule)}
                  >
                    <span />
                  </button>
                </td>
                <td>{rule.updated_by_name ?? rule.created_by_name ?? "—"}</td>
                <td>{stamp(rule.updated_at ?? rule.created_at)}</td>
                <td>
                  <span className="row-links">
                    <RowLink label={`详情 ${rule.name}`} onClick={() => setDialog({ rule, readOnly: true })}>
                      详情
                    </RowLink>
                    {manage && (
                      <RowLink label={`修改 ${rule.name}`} onClick={() => setDialog({ rule, readOnly: false })}>
                        修改
                      </RowLink>
                    )}
                    {manage && !station && (
                      <RowLink danger label={`删除 ${rule.name}`} onClick={() => setRemoving(rule)}>
                        删除
                      </RowLink>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && !latest.length && <p className="empty">暂无告警配置</p>}
      </div>
      {dialog && (
        <RuleDialog
          key={dialog.rule?.id ?? "new"}
          group={group}
          rule={dialog.rule}
          initialKind={station ? missing[0]?.[0] : undefined}
          readOnly={dialog.readOnly}
          busy={busy}
          error={error}
          onCancel={() => {
            setDialog(null);
            setError("");
          }}
          onSave={(next) => void save(next, dialog.rule)}
        />
      )}
      {removing && (
        <ConfirmDialog
          message="删除后的配置将不再生效，是否继续？"
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => void remove(removing)}
        />
      )}
    </section>
  );
}
