"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ApiSchemas } from "../lib/typed-api";
import { ConfirmDialog } from "./list-kit";

type Policy = ApiSchemas["SubsidyPolicyResponse"];
type Input = ApiSchemas["PolicyInput"];
type Period = "day" | "month" | "year";
type Rules = NonNullable<Policy["device_rules"]>;

const STARS = ["0", "1", "2", "3", "4", "5"] as const;
const starNames = ["无星", "一星", "二星", "三星", "四星", "五星"];
const RATE = /^\d{1,6}(\.\d{1,6})?$/;
const PCT = /^\d{1,3}(\.\d{1,4})?$/;

function beijingToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}

/**
 * The rules regulators edit (prototype S7th1L3LL): the newest device-rule version in force
 * today, else the newest device-rule version, else the newest policy.
 */
export function currentPolicy(policies: Policy[]) {
  const today = beijingToday();
  const withRules = policies.filter((p) => p.device_rules);
  const inForce = withRules.filter((p) => p.effective_from <= today && today <= p.effective_to);
  const byId = (a: Policy, b: Policy) => b.id - a.id;
  return [...inForce].sort(byId)[0] ?? [...withRules].sort(byId)[0] ?? [...policies].sort(byId)[0];
}

function fromPolicy(policy?: Policy) {
  const rules = policy?.device_rules;
  return {
    rate: policy?.rate ?? "",
    swap: rules?.swap_rate ?? "",
    period: (rules?.generation_period ?? "day") as Period,
    fault: rules?.fault_rate_below ?? "",
    offline: rules?.offline_rate_below ?? "",
    stars: Object.fromEntries(
      STARS.map((star) => [star, rules?.star_coefficients[star] ?? ""]),
    ) as Record<string, string>,
  };
}

function Row({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return (
    <div className="rule-row">
      <span className="rule-label">{label}</span>
      <span className="rule-value">
        {children}
        {note && <small className="rule-note">{note}</small>}
      </span>
    </div>
  );
}

/**
 * Prototype S7th1L3LL (补贴规则设置): one editable form with 保存 at the top right. Saving
 * creates the next version of the current policy from today; submitted claims keep citing
 * the version they were calculated with.
 */
export function SubsidyRuleSettings({
  policies,
  editable,
  busy,
  onSave,
  onToggle,
  history,
}: {
  policies: Policy[];
  editable: boolean;
  busy: boolean;
  onSave: (body: Input) => Promise<boolean>;
  onToggle: (policy: Policy, enabled: boolean) => Promise<boolean>;
  history: ReactNode;
}) {
  const [stopping, setStopping] = useState(false);
  const current = useMemo(() => currentPolicy(policies), [policies]);
  const [form, setForm] = useState(() => fromPolicy(current));
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => {
    setForm(fromPolicy(current));
  }, [current]);
  const set = (patch: Partial<typeof form>) => {
    setForm((old) => ({ ...old, ...patch }));
    setSaved("");
  };
  const disabled = !editable || busy;
  async function save() {
    if (!current) return setProblem("尚无补贴政策，请在历史版本中新增政策版本");
    const wrong = [
      (!RATE.test(form.rate) || Number(form.rate) <= 0) && "充电补贴标准",
      !RATE.test(form.swap) && "换电补贴标准",
      !PCT.test(form.fault) && "故障率门槛",
      !PCT.test(form.offline) && "离线率门槛",
      STARS.some((star) => !RATE.test(form.stars[star])) && "评分标准系数",
    ].filter(Boolean);
    if (wrong.length) return setProblem(`请检查${wrong.join("、")}的取值`);
    setProblem("");
    const today = beijingToday();
    const version =
      Math.max(...policies.filter((p) => p.code === current.code).map((p) => p.version)) + 1;
    const base = {
      generation_period: form.period,
      swap_rate: form.swap,
      fault_rate_below: form.fault,
      offline_rate_below: form.offline,
      star_coefficients: form.stars,
    };
    const rules = current.device_rules as Rules | null;
    const device_rules: Input["device_rules"] =
      rules && rules.configuration_version === 2
        ? {
            ...base,
            configuration_version: 2,
            metric_basis: rules.metric_basis,
            device_scope_basis: rules.device_scope_basis,
            rating_reference: rules.rating_reference,
            rounding: rules.rounding,
          }
        : { ...base, configuration_version: 1 };
    const ok = await onSave({
      code: current.code,
      name: current.name,
      version,
      rate: form.rate,
      effective_from: today,
      effective_to: current.effective_to >= today ? current.effective_to : `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`,
      device_rules,
    });
    if (ok) setSaved(`已保存为 ${current.code} V${version}，自 ${today} 起生效`);
  }
  return (
    <section className="panel subsidy-rule-settings" aria-label="补贴规则设置">
      <div className="panel-title">
        <div>
          <h2>补贴规则设置</h2>
          {current && (
            <p>
              当前版本：{current.name} · {current.code} V{current.version} · 有效期{" "}
              {current.effective_from} 至 {current.effective_to}
            </p>
          )}
        </div>
        {current && (
          <div className="rule-switch">
            <span>补贴功能</span>
            <button
              type="button"
              role="switch"
              aria-checked={current.enabled}
              aria-label="补贴功能启用"
              className={`toggle-switch${current.enabled ? " on" : ""}`}
              disabled={!editable || busy}
              onClick={() =>
                current.enabled ? setStopping(true) : void onToggle(current, true)
              }
            >
              <span />
            </button>
            <em className={current.enabled ? "green" : "muted"}>
              {current.enabled ? "已启用" : "已停用"}
            </em>
          </div>
        )}
        {editable && (
          <div className="action-row view-heading-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
              {busy ? "正在保存…" : "保存"}
            </button>
          </div>
        )}
      </div>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {saved && (
        <p className="notice" role="status">
          {saved}
        </p>
      )}
      {current?.calculation_basis === "device_rules_pending" && (
        <p className="notice rule-pending-note">
          本规则已保存，但尚未用于企业补贴核算：按设备计量、故障率/离线率门槛和场站历史星级核算需要设备级数据，执行口径待确认、数据待接入。企业申报暂按可核算的政策计算，星级系数不参与。
        </p>
      )}
      <div className="rule-sections">
        <section className="review-block" aria-label="充电站补贴规则">
          <h3>充电站补贴规则</h3>
          <Row label="充电补贴标准">
            <input
              aria-label="现行充电补贴标准"
              inputMode="decimal"
              value={form.rate}
              disabled={disabled}
              onChange={(e) => set({ rate: e.target.value })}
            />
            <span className="rule-unit">元/度</span>
          </Row>
          <Row label="换电补贴标准" note="依据每次换电差量电量计算">
            <input
              aria-label="现行换电补贴标准"
              inputMode="decimal"
              value={form.swap}
              disabled={disabled}
              onChange={(e) => set({ swap: e.target.value })}
            />
            <span className="rule-unit">元/度</span>
          </Row>
          <Row label="补贴生成周期" note="建议按日生成，按月或按年生成将无法按日统计补贴">
            <select
              aria-label="现行补贴生成周期"
              value={form.period}
              disabled={disabled}
              onChange={(e) => set({ period: e.target.value as Period })}
            >
              <option value="day">日</option>
              <option value="month">月</option>
              <option value="year">年</option>
            </select>
          </Row>
        </section>
        <section className="review-block" aria-label="补贴门槛">
          <h3>补贴门槛</h3>
          <Row label="故障率 ＜">
            <input
              aria-label="现行故障率门槛"
              inputMode="decimal"
              value={form.fault}
              disabled={disabled}
              onChange={(e) => set({ fault: e.target.value })}
            />
            <span className="rule-unit">%</span>
          </Row>
          <Row label="离线率 ＜" note="设备低于对应门槛才享受补贴，达到或超过门槛的设备当日不计补贴">
            <input
              aria-label="现行离线率门槛"
              inputMode="decimal"
              value={form.offline}
              disabled={disabled}
              onChange={(e) => set({ offline: e.target.value })}
            />
            <span className="rule-unit">%</span>
          </Row>
        </section>
        <section className="review-block" aria-label="评分标准系数">
          <h3>评分标准系数</h3>
          <p className="rule-note rule-note-block">补贴按规则计算后乘以场站星级对应的系数，作为最终补贴。</p>
          <div className="rule-stars">
            {STARS.map((star, index) => (
              <label key={star}>
                <span>{starNames[index]}</span>
                <input
                  aria-label={`现行${starNames[index]}系数`}
                  inputMode="decimal"
                  value={form.stars[star]}
                  disabled={disabled}
                  onChange={(e) => set({ stars: { ...form.stars, [star]: e.target.value } })}
                />
              </label>
            ))}
          </div>
        </section>
      </div>
      {stopping && current && (
        <ConfirmDialog
          title="停用补贴功能"
          message="停用后企业不能再按该规则申报补贴，已提交的申请不受影响。是否继续？"
          busy={busy}
          confirmLabel="确认停用"
          onCancel={() => setStopping(false)}
          onConfirm={async () => {
            if (await onToggle(current, false)) setStopping(false);
          }}
        />
      )}
      <details className="review-history rule-history">
        <summary>历史版本（{policies.length}）</summary>
        {history}
      </details>
    </section>
  );
}
