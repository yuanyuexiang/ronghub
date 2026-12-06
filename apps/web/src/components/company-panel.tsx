"use client";
import { useRecordFocus } from "./use-record-focus";
import { usePageRefresh } from "./page-refresh";
import { companyApi } from "../lib/company-api";
import type { ApiSchemas } from "../lib/typed-api";
import { useCapability, useGlobalScope } from "./permissions";
import { useEffect, useState, useRef } from "react";
import { MultiSelect, Pager, QueryBar, RecordListSummary, RowLink, TableToolbar } from "./list-kit";
import { RegistrationReview } from "./registration-review";
type Contact = ApiSchemas["CompanyContact"];
type CompanyState = ApiSchemas["CompanyListItem"]["state"];
// Prototype fPUpVY2BW: one directory for applications and companies.
const stateLabels: Record<CompanyState, [string, string]> = {
  pending: ["待审核", "amber"],
  rejected: ["已驳回", "red"],
  approved: ["已通过", "green"],
  disabled: ["已停用", "muted"],
};
type Company = ApiSchemas["CompanyDetail"];
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});
function lastBeijingDay() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() - 86_400_000));
}
const emptyContact: Contact = {
  name: "",
  phone: "",
  email: "",
  position: "",
  primary: false,
};
export function CompanyPanel({
  role,
  csrf,
  registerLeaveGuard,
}: {
  role: string;
  csrf: string;
  registerLeaveGuard?: (guard: (() => boolean) | null) => void;
}) {
  const globalScope = useGlobalScope();
  const isRegulator = role === "regulator";
  const canRank = useCapability("statistics.read") && isRegulator;
  const showEnrollment = isRegulator && globalScope;
  const canEdit = useCapability("companies.write") && globalScope,
    canStatus = useCapability("companies.status") && globalScope,
    canExport = useCapability("companies.export");
  const [items, setItems] = useState<ApiSchemas["CompanyListItem"][]>([]),
    [q, setQ] = useState(""),
    [credit, setCredit] = useState(""),
    [status, setStatus] = useState(""),
    [rankDate, setRankDate] = useState(lastBeijingDay),
    [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [detail, setDetail] = useState<Company | null>(null),
    [reviewing, setReviewing] = useState<number | null>(null),
    [editing, setEditing] = useState(false),
    [reason, setReason] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [leaveRequested, setLeaveRequested] = useState(false);
  const savedProfile = useRef("");
  const hasUnsaved =
    (editing && JSON.stringify(detail) !== savedProfile.current) ||
    !!reason.trim();
  useEffect(() => {
    registerLeaveGuard?.(
      () =>
        !hasUnsaved ||
        window.confirm("当前企业资料或启停原因尚未保存，确定离开此模块？"),
    );
    return () => registerLeaveGuard?.(null);
  }, [hasUnsaved, registerLeaveGuard]);
  function closeDetail() {
    setDetail(null);
    setEditing(false);
    setReason("");
    setLeaveRequested(false);
    setError("");
  }
  function requestClose() {
    if (busy) return;
    if (hasUnsaved) setLeaveRequested(true);
    else closeDetail();
  }
  const workspaceRef = useRecordFocus(detail?.id);
  const api = companyApi(csrf);
  const loadSequence = useRef(0);
  const appliedListQuery = useRef({
    q: "",
    credit_code: "",
    state: "",
    rank_date: canRank ? rankDate : "",
  });
  const [exportQuery, setExportQuery] = useState<
    typeof appliedListQuery.current | null
  >(null);
  async function load() {
    const sequence = ++loadSequence.current;
    const selected = appliedListQuery.current;
    try {
      const { state, rank_date, ...params } = selected;
      const d = await api.list({
        ...params,
        page,
        state: (state || undefined) as CompanyState | undefined,
        rank_date: canRank ? rank_date || undefined : undefined,
      });
      if (sequence !== loadSequence.current) return;
      setItems(d.items);
      setTotal(d.total);
      setExportQuery(selected);
    } catch (error) {
      if (sequence === loadSequence.current) throw error;
    }
  }
  async function open(id: number) {
    setReviewing(null);
    const value = await api.detail(id);
    savedProfile.current = JSON.stringify(value);
    setDetail(value);
    setLeaveRequested(false);
    setEditing(false);
    setReason("");
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [page, pageRefreshRevision]);
  function contact(index: number, change: Partial<Contact>) {
    if (!detail) return;
    setDetail({
      ...detail,
      contacts: detail.contacts?.map((c, i) =>
        i === index ? { ...c, ...change } : c,
      ),
    });
  }
  const exportLink = canExport && exportQuery && (
    <a
      className={isRegulator ? "outline export-link" : "primary export-link"}
      aria-label="导出企业CSV"
      title="按已查询的企业条件导出，最多 10,000 家"
      href={
        "/api/v1/companies/export?" +
        new URLSearchParams(
          Object.entries(exportQuery).filter(([, value]) => value !== ""),
        )
      }
    >
      导出
    </a>
  );
  return (
    <div className="business-stack">
      <section ref={workspaceRef} className="panel company-workspace">
        <div
          className={isRegulator ? "record-pane record-list company-list" : "record-pane"}
          hidden={!!detail || reviewing !== null}
        >
          <div className="panel-title">
            <h2>{role === "operator" ? "本企业资料" : "运营商企业台账"}</h2>
            {isRegulator && (
              <RecordListSummary total={exportQuery ? total : undefined}>
                {exportLink}
              </RecordListSummary>
            )}
          </div>
          <QueryBar
            busy={busy}
            searchLabel="查询企业"
            resetLabel="重置筛选"
            moreLabel={canRank ? "更多筛选" : undefined}
            onSearch={() => {
              appliedListQuery.current = {
                q,
                credit_code: credit,
                state: status,
                rank_date: canRank ? rankDate : "",
              };
              if (page !== 1) setPage(1);
              else void run(load);
            }}
            onReset={() => {
              const date = lastBeijingDay();
              setQ("");
              setCredit("");
              setStatus("");
              setRankDate(date);
              appliedListQuery.current = {
                q: "",
                credit_code: "",
                state: "",
                rank_date: canRank ? date : "",
              };
              if (page !== 1) setPage(1);
              else void run(load);
            }}
            more={
              canRank ? (
                <label title="电量排名按授权范围内的运营商计算，使用所选北京时间日期">
                  排名日期
                  <input
                    type="date"
                    aria-label="排名日期（北京）"
                    required
                    value={rankDate}
                    onChange={(e) => setRankDate(e.target.value)}
                  />
                </label>
              ) : undefined
            }
          >
            <label>
              企业名称
              <input
                aria-label="搜索企业名称"
                placeholder="请输入企业名称"
                value={q}
                maxLength={150}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <label>
              统一社会信用代码
              <input
                aria-label="搜索信用代码"
                placeholder="请输入信用代码"
                value={credit}
                maxLength={18}
                onChange={(e) => setCredit(e.target.value)}
              />
            </label>
            <MultiSelect
              label="状态"
              ariaLabel="企业状态"
              options={[
                ...(showEnrollment
                  ? ([
                      ["pending", "待审核"],
                      ["rejected", "已驳回"],
                    ] as const)
                  : []),
                ["approved", "已通过"],
                ["disabled", "已停用"],
              ]}
              value={status}
              onChange={setStatus}
            />
          </QueryBar>
          {!isRegulator && exportLink && <TableToolbar>{exportLink}</TableToolbar>}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div
            className="table-wrap"
            tabIndex={isRegulator ? 0 : undefined}
            role={isRegulator ? "region" : undefined}
            aria-label={isRegulator ? "运营商企业列表" : undefined}
          >
            <table className="aligned-records company-table fit-table">
              <thead>
                <tr>
                  <th scope="col">企业名称</th>
                  <th scope="col">统一社会信用代码</th>
                  <th scope="col" className="numeric-cell">接入场站数量</th>
                  <th scope="col" className="numeric-cell">接入设备数量</th>
                  {canRank && <th scope="col" className="numeric-cell">电量排名</th>}
                  <th scope="col">企业状态</th>
                  {showEnrollment && (
                    <>
                      <th scope="col">管理员账号</th>
                      <th scope="col">入驻时间</th>
                    </>
                  )}
                  <th scope="col">修改人</th>
                  <th scope="col">修改时间</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => {
                  const registration = c.kind === "registration";
                  const [label, tone] = stateLabels[c.state];
                  return (
                    <tr key={`${c.kind}-${c.id}`}>
                      <td className="record-list-key">{c.name}</td>
                      <td>{c.credit_code || "尚未补充"}</td>
                      <td className="numeric-cell">
                        {registration ? "—" : (c.station_count ?? "未统计")}
                      </td>
                      <td className="numeric-cell">
                        {registration ? "—" : (c.equipment_count ?? "未统计")}
                      </td>
                      {canRank && (
                        <td className="numeric-cell">
                          {c.energy_ranks?.length ? (
                            <span
                              title={c.energy_ranks
                                .map((entry) => `${entry.kwh.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")} 度`)
                                .join("；")}
                            >
                              {c.energy_ranks[0].rank}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      )}
                      <td>
                        <em className={tone}>{label}</em>
                      </td>
                      {showEnrollment && (
                        <>
                          <td>{c.admin_username || "未留存"}</td>
                          <td>
                            {c.enrolled_at
                              ? clock.format(new Date(c.enrolled_at))
                              : "—"}
                          </td>
                        </>
                      )}
                      <td>
                        {c.modified_by || (registration ? "申请人" : "—")}
                      </td>
                      <td>
                        {c.modified_at
                          ? clock.format(new Date(c.modified_at))
                          : "—"}
                      </td>
                      <td>
                        <div className="row-links">
                          <RowLink
                            disabled={busy}
                            onClick={() =>
                              registration
                                ? (setDetail(null), setReviewing(c.id))
                                : void run(() => open(c.id))
                            }
                          >
                            详情
                          </RowLink>
                          {canStatus && isRegulator && (
                            <RowLink
                              danger={!registration && c.enabled}
                              disabled={busy || registration}
                              title={registration ? "审核通过后才可停用或恢复" : undefined}
                              onClick={() =>
                                void run(async () => {
                                  await open(c.id);
                                  setTimeout(
                                    () => document.getElementById("company-status-reason")?.focus(),
                                    0,
                                  );
                                })
                              }
                            >
                              {registration || c.enabled ? "停用" : "恢复"}
                            </RowLink>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!items.length && <p className="empty">当前条件下没有企业</p>}
          </div>
          <Pager
            page={page}
            pageSize={20}
            total={total}
            busy={busy}
            onPage={setPage}
            showTotal={!isRegulator}
            prevLabel="企业上一页"
            nextLabel="企业下一页"
          />
        </div>
        {reviewing !== null && (
          <RegistrationReview
            key={reviewing}
            id={reviewing}
            csrf={csrf}
            onClose={() => setReviewing(null)}
            onChanged={() => void run(load)}
          />
        )}
        {detail && (
          <div
            className="application-detail record-detail"
            role="region"
            aria-label="企业详情工作区"
          >
            {error && (
              <p role="alert" className="error application-list-note">
                {error}
              </p>
            )}
            {leaveRequested && (
              <div className="record-leave-warning" role="alert">
                <p>企业资料或启停原因尚未保存。返回列表会放弃这些修改。</p>
                <button
                  className="outline"
                  onClick={() => setLeaveRequested(false)}
                >
                  继续编辑企业资料
                </button>
                <button className="outline" onClick={closeDetail}>
                  放弃修改并返回运营商列表
                </button>
              </div>
            )}
            <div className="record-backline">
              <span>
                {role === "operator"
                  ? "本企业资料 / 企业档案"
                  : "场站运营商管理 / 企业档案"}
              </span>
            </div>
            <div className="panel-title">
              <div>
                <h2>{detail.name} · 企业档案</h2>
                <p>
                  资料版本V{detail.version} ·{" "}
                  {detail.enabled ? "正常" : "企业已停用"}
                </p>
              </div>
              <div className="action-row">
                {canEdit && (
                  <button
                    className="outline"
                    disabled={busy}
                    onClick={() => {
                      if (editing) run(() => open(detail.id));
                      else setEditing(true);
                    }}
                  >
                    {editing ? "取消编辑" : "维护企业资料"}
                  </button>
                )}
                <button
                  className="outline"
                  disabled={busy}
                  onClick={requestClose}
                >
                  {role === "operator" ? "返回企业列表" : "返回运营商列表"}
                </button>
              </div>
            </div>
            {editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run(async () => {
                    await api.edit(detail.id, {
                      version: detail.version,
                      name: detail.name,
                      credit_code: detail.credit_code || null,
                      registration_address: detail.registration_address || "",
                      legal_representative: detail.legal_representative || "",
                      service_phone: detail.service_phone || "",
                      contacts: detail.contacts || [],
                    });
                    await load();
                    await open(detail.id);
                  });
                }}
              >
                <div className="business-form">
                  {[
                    ["name", "企业名称", 150],
                    ["credit_code", "信用代码", 18],
                    ["registration_address", "注册地址", 255],
                    ["legal_representative", "法定代表人", 100],
                    ["service_phone", "客服电话", 80],
                  ].map(([field, label, max]) => (
                    <label key={String(field)}>
                      {label}
                      <input
                        aria-label={String(label)}
                        required={field === "name"}
                        maxLength={Number(max)}
                        value={String(detail[field as keyof Company] || "")}
                        onChange={(e) =>
                          setDetail({
                            ...detail,
                            [String(field)]: e.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <section className="company-contacts">
                  <h3>联系人</h3>
                  {detail.contacts?.map((c, i) => (
                    <div className="business-form contact-card" key={i}>
                      {[
                        ["name", "姓名"],
                        ["phone", "电话"],
                        ["email", "邮箱"],
                        ["position", "职务"],
                      ].map(([field, label]) => (
                        <label key={field}>
                          {label}
                          <input
                            aria-label={`联系人${i + 1}${label}`}
                            required={["name", "phone"].includes(field)}
                            maxLength={
                              field === "email"
                                ? 150
                                : field === "phone"
                                  ? 80
                                  : 100
                            }
                            value={String(c[field as keyof Contact] || "")}
                            onChange={(e) =>
                              contact(i, { [field]: e.target.value })
                            }
                          />
                        </label>
                      ))}
                      <label>
                        主要联系人
                        <input
                          aria-label={`联系人${i + 1}主要联系人`}
                          type="checkbox"
                          checked={c.primary}
                          onChange={(e) =>
                            contact(i, { primary: e.target.checked })
                          }
                        />
                      </label>
                      <button
                        className="outline"
                        type="button"
                        onClick={() =>
                          setDetail({
                            ...detail,
                            contacts: detail.contacts?.filter(
                              (_, j) => j !== i,
                            ),
                          })
                        }
                      >
                        移除此联系人
                      </button>
                    </div>
                  ))}
                  <div className="action-row">
                    <button
                      className="outline"
                      type="button"
                      disabled={(detail.contacts?.length || 0) >= 10}
                      onClick={() =>
                        setDetail({
                          ...detail,
                          contacts: [
                            ...(detail.contacts || []),
                            { ...emptyContact },
                          ],
                        })
                      }
                    >
                      添加联系人
                    </button>
                    <button className="outline" disabled={busy}>
                      保存企业资料
                    </button>
                  </div>
                </section>
              </form>
            ) : (
              <div className="detail-grid">
                <div>
                  <h3>基本资料</h3>
                  <p>信用代码：{detail.credit_code || "尚未补充"}</p>
                  <p>注册地址：{detail.registration_address || "尚未补充"}</p>
                  <p>法定代表人：{detail.legal_representative || "尚未补充"}</p>
                  <p>客服电话：{detail.service_phone || "尚未补充"}</p>
                  <h3>联系人</h3>
                  {detail.contacts?.map((c, i) => (
                    <article className="timeline" key={i}>
                      <b>
                        {c.name}
                        {c.primary ? " · 主要联系人" : ""}
                      </b>
                      <p>
                        {c.position} {c.phone}
                      </p>
                      <p>{c.email}</p>
                    </article>
                  ))}
                  {!detail.contacts?.length && (
                    <p className="muted">暂无联系人</p>
                  )}
                </div>
                <div>
                  {canStatus && role === "regulator" && (
                    <section className="materials">
                      <h3>企业账号启停</h3>
                      <p className="muted">
                        停用将撤销本企业全部账号会话，重新启用后需重新登录。
                      </p>
                      <label>
                        启停依据
                        <textarea
                          id="company-status-reason"
                          aria-label="企业启停原因"
                          disabled={busy}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          maxLength={1000}
                        />
                      </label>
                      <button
                        className="outline"
                        disabled={busy || !reason.trim()}
                        onClick={() =>
                          run(async () => {
                            await api.status(detail.id, {
                              version: detail.version,
                              enabled: !detail.enabled,
                              reason,
                            });
                            await load();
                            await open(detail.id);
                          })
                        }
                      >
                        {detail.enabled ? "停用企业账号" : "恢复企业账号"}
                      </button>
                    </section>
                  )}
                  <h3>资料维护记录</h3>
                  {detail.history?.map((h, i) => (
                    <article className="timeline" key={i}>
                      <b>
                        {h.action === "company.update"
                          ? "更新企业资料"
                          : "变更企业账号状态"}
                      </b>
                      <p>{new Date(h.created_at).toLocaleString("zh-CN")}</p>
                    </article>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
