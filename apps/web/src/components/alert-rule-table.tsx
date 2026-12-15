"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { requestKey } from "../lib/request-key";
import { usePageRefresh } from "./page-refresh";
import { useCapability, useGlobalScope } from "./permissions";
import {
  ConfirmDialog,
  Pager,
  QueryBar,
  RowLink,
  TableToolbar,
} from "./list-kit";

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
  [...KINDS.station, ...KINDS.device].find(([key]) => key === kind)?.[1] ??
  kind;
const stamp = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "—";
function levelName(level: Level, group: Group, name: string) {
  return group === "device" && level === "critical" ? "紧急" : name;
}

function thresholds(rule: Rule, group: Group) {
  const sign = rule.configuration.direction === "gte" ? "≥" : "≤";
  return LEVELS.filter(
    ([level]) => rule.configuration.thresholds[level] != null,
  )
    .map(
      ([level, name]) =>
        `${levelName(level, group, name)} ${sign} ${rule.configuration.thresholds[level]}${rule.unit}`,
    )
    .join("；");
}

type Draft = {
  name: string;
  kind: Kind;
  direction: "gte" | "lte";
  period: "instant" | "natural_week" | "natural_month";
  values: Record<Level, string>;
  level: Level;
};

function adjacentRecovery(trigger: string, direction: Draft["direction"]) {
  const precision = 1_000_000;
  const scaled = Math.round(Number(trigger) * precision);
  return ((scaled + (direction === "gte" ? -1 : 1)) / precision).toFixed(6);
}

function recoveryValue(
  trigger: string,
  direction: Draft["direction"],
  rule?: Rule,
) {
  const previous = rule?.configuration;
  if (previous?.direction === direction) {
    const previousTrigger = LEVELS.map(
      ([level]) => previous.thresholds[level],
    ).find((value) => value != null);
    const previousRecovery = Number(previous.recover_value);
    const stillValid =
      direction === "gte"
        ? previousRecovery < Number(trigger)
        : previousRecovery > Number(trigger);
    // Preserve existing custom recovery values while keeping automatic ones adjacent.
    if (
      stillValid &&
      previousTrigger != null &&
      previousRecovery !== Number(adjacentRecovery(previousTrigger, direction))
    ) {
      return previous.recover_value;
    }
  }
  return adjacentRecovery(trigger, direction);
}

function draftOf(group: Group, rule?: Rule, initialKind?: Kind): Draft {
  const configuration = rule?.configuration;
  const values = { general: "", severe: "", critical: "" } as Record<
    Level,
    string
  >;
  for (const [level] of LEVELS)
    values[level] = configuration?.thresholds[level] ?? "";
  const kind = configuration?.kind ?? initialKind ?? KINDS[group][0][0];
  return {
    name: rule?.name ?? (group === "station" ? kindName(kind) : ""),
    kind,
    direction: configuration?.direction ?? "gte",
    period:
      configuration?.period ??
      (group === "station" ? "natural_month" : "instant"),
    values,
    level:
      LEVELS.find(([level]) => configuration?.thresholds[level] != null)?.[0] ??
      "general",
  };
}

/** Prototype c3-UD0M6Q (指标阈值) / EtSqnUWjgg (设备充电) 新增修改. */
function RuleEditor({
  group,
  rule,
  availableKinds,
  readOnly,
  busy,
  error,
  onCancel,
  onSave,
}: {
  group: Group;
  rule?: Rule;
  availableKinds: Kind[];
  readOnly: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (
    draft: Draft,
    thresholds: Partial<Record<Level, string>>,
    recover: string,
  ) => void;
}) {
  const [draft, setDraft] = useState(() =>
    draftOf(group, rule, availableKinds[0]),
  );
  const [problem, setProblem] = useState("");
  const unit = UNITS[draft.kind];
  const station = group === "station";
  const singleLevel =
    station &&
    (!rule || Object.keys(rule.configuration.thresholds).length === 1);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const title = readOnly
    ? "告警配置详情"
    : rule
      ? "修改告警配置"
      : "新增告警配置";
  return (
    <section className="panel alert-rule-editor">
      <form
        className="alert-rule-form"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly) return onCancel();
          const levels = singleLevel
            ? [draft.level]
            : LEVELS.map(([level]) => level);
          const thresholds = Object.fromEntries(
            levels
              .map((level) => [level, draft.values[level].trim()] as const)
              .filter(([, value]) => value),
          );
          const filled = Object.values(thresholds);
          if (!draft.name.trim())
            return setProblem(station ? "请输入指标名称" : "请输入告警名称");
          if (!filled.length)
            return setProblem(
              singleLevel ? "请输入告警阈值" : "告警级别最少填写一项",
            );
          if (filled.some((value) => !NUMBER.test(value)))
            return setProblem("阈值须为数字，最多 6 位小数");
          const increasing = draft.direction === "gte";
          const values = filled.map(Number);
          if (
            values.some(
              (value, index) =>
                index > 0 &&
                (increasing
                  ? value <= values[index - 1]
                  : value >= values[index - 1]),
            )
          ) {
            return setProblem(
              `触发阈值须随告警级别严格${increasing ? "递增" : "递减"}`,
            );
          }
          const recover = recoveryValue(filled[0], draft.direction, rule);
          const min = draft.kind === "device_temperature" ? -273.15 : 0;
          const max = station ? 100 : 1_000_000;
          if (values.some((value) => value < min || value > max))
            return setProblem(`触发阈值须在 ${min} 至 ${max} 之间`);
          if (Number(recover) < min || Number(recover) > max)
            return setProblem(
              increasing
                ? `最低级别的触发阈值须大于 ${min}`
                : `最低级别的触发阈值须小于 ${max}`,
            );
          setProblem("");
          onSave(draft, thresholds, recover);
        }}
      >
        <header className="panel-title">
          <div>
            <h2 ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <p>{station ? "指标阈值告警" : "设备充电告警"}</p>
          </div>
        </header>
        <h3 className="alert-rule-section-title">基础信息</h3>
        <fieldset
          disabled={readOnly || busy}
          className="alert-rule-fields"
          aria-label="基础信息"
        >
          <label>
            <span>{station ? "指标名称" : "告警名称"}</span>
            {station && rule ? (
              <input aria-label="告警配置名称" value={draft.name} readOnly />
            ) : (
              <input
                aria-label="告警配置名称"
                placeholder={station ? "请输入指标名称" : "请输入告警名称"}
                maxLength={150}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            )}
          </label>
          <div
            className="alert-rule-row"
            role="radiogroup"
            aria-label={station ? "监控指标" : "告警类型"}
          >
            <span>{station ? "监控指标" : "告警类型"}</span>
            <span className="alert-rule-options">
              {KINDS[group].map(([kind, name]) => (
                <label key={kind}>
                  <input
                    type="radio"
                    name="alert-rule-kind"
                    checked={draft.kind === kind}
                    disabled={
                      rule
                        ? draft.kind !== kind
                        : !availableKinds.includes(kind)
                    }
                    onChange={() =>
                      setDraft({
                        ...draft,
                        kind,
                        name:
                          station && draft.name === kindName(draft.kind)
                            ? name
                            : draft.name,
                        values: station
                          ? draft.values
                          : { general: "", severe: "", critical: "" },
                      })
                    }
                  />
                  {name}
                </label>
              ))}
            </span>
          </div>
          {singleLevel && (
            <div
              className="alert-rule-row"
              role="radiogroup"
              aria-label="告警级别"
            >
              <span>告警级别</span>
              <span className="alert-rule-options">
                {LEVELS.map(([level, name]) => (
                  <label key={level}>
                    <input
                      type="radio"
                      name="alert-rule-level"
                      checked={draft.level === level}
                      onChange={() =>
                        setDraft({
                          ...draft,
                          level,
                          values: {
                            ...draft.values,
                            [level]: draft.values[draft.level],
                          },
                        })
                      }
                    />
                    {name}
                  </label>
                ))}
              </span>
            </div>
          )}
          <div
            className="alert-rule-row"
            role="radiogroup"
            aria-label="阈值方向"
          >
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
                  {direction === "gte" ? "≥" : "≤"}
                </label>
              ))}
            </span>
          </div>
          {singleLevel ? (
            <label>
              <span className="required">阈值配置</span>
              <span className="alert-rule-inline">
                <input
                  aria-label="告警阈值"
                  placeholder="请输入告警阈值"
                  inputMode="decimal"
                  value={draft.values[draft.level]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      values: {
                        ...draft.values,
                        [draft.level]: e.target.value,
                      },
                    })
                  }
                />
                {unit}
              </span>
            </label>
          ) : (
            <div className="alert-rule-row">
              <span className="required">阈值配置</span>
              <div>
                <small className="muted">至少填写一个级别的触发阈值。</small>
                <table className="alert-rule-levels">
                  <thead>
                    <tr>
                      <th>告警级别</th>
                      <th>触发阈值</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LEVELS.map(([level, label]) => {
                      const name = levelName(level, group, label);
                      return (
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
                                  setDraft({
                                    ...draft,
                                    values: {
                                      ...draft.values,
                                      [level]: e.target.value,
                                    },
                                  })
                                }
                              />
                              {unit}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {station && (
            <div
              className="alert-rule-row"
              role="radiogroup"
              aria-label="监测周期"
            >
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
          {station && (
            <small className="muted alert-recovery-help">
              每个自然周期结束后，按配置的阈值和级别判定告警。
            </small>
          )}
        </fieldset>
        {(problem || error) && (
          <p role="alert" className="error">
            {problem || error}
          </p>
        )}
        <div className="action-row">
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={onCancel}
          >
            {readOnly ? "返回列表" : "取消"}
          </button>
          {!readOnly && (
            <button className="primary" disabled={busy}>
              {busy ? "正在保存…" : "保存"}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

/**
 * Prototype Z9lOuLEwd (指标阈值告警) and Vot8SKJRl (设备充电告警): one row per rule code at
 * its latest version. 修改 saves a new version; 删除 archives every version of the code.
 */
export function AlertRuleTable({
  group,
  csrf,
  role,
}: {
  group: Group;
  csrf: string;
  role: string;
}) {
  const canRules = useCapability("alerts.rules");
  const globalScope = useGlobalScope();
  const manage = canRules && globalScope && role === "regulator";
  const revision = usePageRefresh();
  const [rules, setRules] = useState<Rule[]>([]);
  const [nonce, setNonce] = useState(0);
  const [draft, setDraft] = useState({ q: "", kind: "" });
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const opener = useRef<HTMLElement | null>(null);
  const [editor, setEditor] = useState<{
    rule?: Rule;
    readOnly: boolean;
  } | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    async function loadRules() {
      const items: Rule[] = [];
      for (let page = 1; ; page++) {
        const { data, error } = await typedApi.GET(
          "/api/v1/alerts/configured-rules",
          {
            params: { query: { kind_group: group, page, page_size: 100 } },
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!data) throw new Error(apiError(error, "告警配置读取失败"));
        items.push(...data.items);
        if (!data.items.length || page * data.page_size >= data.total)
          return items;
      }
    }
    loadRules()
      .then((items) => {
        if (!controller.signal.aborted) setRules(items);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "告警配置读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [group, revision, nonce]);
  const latest = useMemo(() => {
    const byCode = new Map<string, Rule>();
    for (const rule of rules) {
      const seen = byCode.get(rule.code);
      if (!seen || seen.version < rule.version) byCode.set(rule.code, rule);
    }
    return [...byCode.values()].sort((a, b) => b.id - a.id);
  }, [rules]);
  const missing = KINDS.station.filter(
    ([kind]) => !latest.some((rule) => rule.configuration.kind === kind),
  );
  const search = applied.q.trim();
  const filtered = latest.filter(
    (rule) =>
      (!applied.kind || rule.configuration.kind === applied.kind) &&
      (!search || rule.name.includes(search) || rule.code.includes(search)),
  );
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(filtered.length / pageSize)),
  );
  const visibleRules = filtered.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );
  function openEditor(readOnly: boolean, rule?: Rule) {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setError("");
    setEditor({ rule, readOnly });
  }
  function closeEditor() {
    setEditor(null);
    setError("");
    requestAnimationFrame(() => opener.current?.focus());
  }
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
  async function save(
    draft: Draft,
    thresholds: Partial<Record<Level, string>>,
    recover: string,
    rule?: Rule,
  ) {
    const versions = rules
      .filter((item) => item.code === rule?.code)
      .map((item) => item.version);
    const ok = await run(async () => {
      const { data, error } = await typedApi.POST(
        "/api/v1/alerts/configured-rules",
        {
          headers: { "x-csrf-token": csrf },
          body: {
            code:
              rule?.code ??
              `${draft.kind.replace("_", "-")}-${requestKey().slice(0, 8)}`,
            version: rule ? Math.max(rule.version, ...versions) + 1 : 1,
            name: draft.name.trim(),
            notifications_enabled: rule?.notifications_enabled ?? true,
            configuration: {
              configuration_version: 1,
              kind: draft.kind,
              direction: draft.direction,
              period: group === "station" ? draft.period : "instant",
              thresholds,
              recover_value: recover,
            },
          },
        },
      );
      if (!data) throw new Error(apiError(error, "告警配置保存失败"));
    });
    if (ok) closeEditor();
  }
  async function toggle(rule: Rule) {
    await run(async () => {
      const { data, error } = await typedApi.PATCH(
        "/api/v1/alerts/configured-rules/{rule_id}/availability",
        {
          headers: { "x-csrf-token": csrf },
          params: { path: { rule_id: rule.id } },
          body: { revision: rule.revision, enabled: !rule.enabled },
        },
      );
      if (!data) throw new Error(apiError(error, "启用状态修改失败"));
    });
  }
  async function remove(rule: Rule) {
    const ok = await run(async () => {
      for (const item of rules.filter((r) => r.code === rule.code)) {
        const { data, error } = await typedApi.DELETE(
          "/api/v1/alerts/configured-rules/{rule_id}",
          {
            headers: { "x-csrf-token": csrf },
            params: {
              path: { rule_id: item.id },
              query: { revision: item.revision },
            },
          },
        );
        if (!data) throw new Error(apiError(error, "告警配置删除失败"));
      }
    });
    if (ok) setRemoving(null);
  }
  const station = group === "station";
  return (
    <>
      <section
        className="panel record-list alert-rule-table"
        aria-label={station ? "指标阈值告警" : "设备充电告警"}
        hidden={editor !== null}
      >
        <QueryBar
          busy={loading}
          rememberFold={false}
          collapseLabel="隐藏"
          searchLabel="查询告警配置"
          resetLabel="重置告警配置筛选"
          onSearch={() => {
            setPage(1);
            setApplied({ ...draft });
          }}
          onReset={() => {
            setPage(1);
            setDraft({ q: "", kind: "" });
            setApplied({ q: "", kind: "" });
          }}
        >
          <label>
            {station ? "指标名称" : "告警名称"}
            <input
              aria-label="告警配置指标名称"
              placeholder={station ? "请输入指标名称" : "请输入告警名称"}
              maxLength={150}
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
          <label>
            {station ? "监控指标" : "告警类型"}
            <select
              aria-label="告警配置监控指标"
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
            >
              <option value="">全部</option>
              {KINDS[group].map(([kind, name]) => (
                <option key={kind} value={kind}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </QueryBar>
        {manage && (!station || (!loading && !error && missing.length > 0)) && (
          <TableToolbar>
            <button
              type="button"
              className="primary"
              onClick={() => openEditor(false)}
            >
              新增
            </button>
          </TableToolbar>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="table-wrap">
          <table className="fit-table">
            <thead>
              <tr>
                {(station
                  ? [
                      "指标名称",
                      "监控指标",
                      "监控周期",
                      "告警阈值",
                      "启用状态",
                      "修改人",
                      "修改日期",
                      "操作",
                    ]
                  : [
                      "告警名称",
                      "告警类型",
                      "告警阈值",
                      "启用状态",
                      "修改人",
                      "修改日期",
                      "操作",
                    ]
                ).map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRules.map((rule) => (
                <tr key={rule.code}>
                  <td>{rule.name}</td>
                  <td>{kindName(rule.configuration.kind)}</td>
                  {station && <td>{PERIODS[rule.configuration.period]}</td>}
                  <td>{thresholds(rule, group)}</td>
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
                  <td className="cell-meta">{stamp(rule.updated_at ?? rule.created_at)}</td>
                  <td>
                    <span className="row-links">
                      <RowLink
                        label={`详情 ${rule.name}`}
                        onClick={() => openEditor(true, rule)}
                      >
                        详情
                      </RowLink>
                      {manage && (
                        <RowLink
                          label={`修改 ${rule.name}`}
                          onClick={() => openEditor(false, rule)}
                        >
                          修改
                        </RowLink>
                      )}
                      {manage && !station && (
                        <RowLink
                          danger
                          label={`删除 ${rule.name}`}
                          onClick={() => setRemoving(rule)}
                        >
                          删除
                        </RowLink>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !error && !filtered.length && (
            <p className="empty">
              {search || applied.kind
                ? "没有符合条件的告警配置"
                : "暂无告警配置"}
            </p>
          )}
        </div>
        <Pager
          page={currentPage}
          pageSize={pageSize}
          total={filtered.length}
          busy={loading || busy}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
        {removing && (
          <ConfirmDialog
            message="删除后的配置将不再生效，是否继续？"
            busy={busy}
            onCancel={() => setRemoving(null)}
            onConfirm={() => void remove(removing)}
          />
        )}
      </section>
      {editor && (
        <RuleEditor
          key={editor.rule?.id ?? "new"}
          group={group}
          rule={editor.rule}
          availableKinds={(station ? missing : KINDS.device).map(
            ([kind]) => kind,
          )}
          readOnly={editor.readOnly}
          busy={busy}
          error={error}
          onCancel={closeEditor}
          onSave={(next, thresholds, recover) =>
            void save(next, thresholds, recover, editor.rule)
          }
        />
      )}
    </>
  );
}
