"use client";
import { useInboxTarget } from "./business-view-context";
import { useRecordFocus } from "./use-record-focus";
import {
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { usePageRefresh } from "./page-refresh";
import { useEffect, useRef, useState } from "react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { AccountReviewDialog } from "./account-review-dialog";
import { QueryBar } from "./list-kit";
const roles = { regulator: "监管工作人员", association: "协会工作人员" };
const statuses = { pending: "待审核", approved: "已开通", rejected: "已驳回" };
export function StaffApplicationsPanel({
  csrf,
  registerLeaveGuard,
  initialStatus = "",
}: {
  csrf: string;
  registerLeaveGuard?: LeaveGuardRegistrar;
  initialStatus?: string;
}) {
  const [draft, setDraft] = useState({
      q: "",
      status: initialStatus,
      requested_role: "",
    }),
    [query, setQuery] = useState({ ...draft, page: 1 });
  const [data, setData] = useState<ApiSchemas["StaffApplicationPage"] | null>(
      null,
    ),
    [detail, setDetail] = useState<ApiSchemas["StaffApplicationDetail"] | null>(
      null,
    );
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [notice, setNotice] = useState("");
  const workspaceRef = useRecordFocus(detail?.id);
  const canLeave = useWorkspaceLeave(reviewing, false, registerLeaveGuard);
  const detailController = useRef<AbortController | null>(null);
  const preservedQuery = useRef<typeof query | null>(null);
  const pageRefreshRevision = usePageRefresh();
  useEffect(() => {
    if (preservedQuery.current === query) {
      preservedQuery.current = null;
      return;
    }
    detailController.current?.abort();
    setReviewing(false);
    setDetail(null);
  }, [query, revision]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    typedApi
      .GET("/api/v1/staff-applications", {
        params: { query: { ...query, page_size: 20 } },
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "人员申请读取失败"));
        const last = Math.max(1, Math.ceil(data.total / 20));
        if (query.page > last) {
          const next = { ...query, page: last };
          preservedQuery.current = next;
          setQuery(next);
          return;
        }
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, revision, pageRefreshRevision]);
  useEffect(() => () => detailController.current?.abort(), []);
  useInboxTarget("staff", (id) => { void open(id); });
  async function open(id: number) {
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setError("");
    setNotice("");
    setDetail(null);
    try {
      const { data, error } = await typedApi.GET(
        "/api/v1/staff-applications/{application_id}",
        {
          params: { path: { application_id: id } },
          cache: "no-store",
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      if (!data) throw new Error(apiError(error, "详情读取失败"));
      setDetail(data);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "详情读取失败");
    }
  }
  return (
    <section className="business-stack" ref={workspaceRef}>
      {notice && <p role="status">{notice}</p>}
      {detail && error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section
        className="panel staff-applications record-pane"
        hidden={!!detail}
      >
        <div className="panel-title">
          <h2>工作人员账号申请审核</h2>
          <button
            className="outline"
            onClick={() => setRevision((value) => value + 1)}
          >
            刷新人员申请
          </button>
        </div>
        <QueryBar
          collapsible={false}
          busy={loading}
          searchLabel="查询人员申请"
          onSearch={() => setQuery({ ...draft, page: 1 })}
        >
          <label>
            姓名、联系电话或登录账号
            <input
              aria-label="人员申请关键词"
              value={draft.q}
              maxLength={150}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </label>
          <label>
            申请身份
            <select
              aria-label="人员申请身份筛选"
              value={draft.requested_role}
              onChange={(e) =>
                setDraft({ ...draft, requested_role: e.target.value })
              }
            >
              <option value="">全部身份</option>
              <option value="regulator">监管工作人员</option>
              <option value="association">协会工作人员</option>
            </select>
          </label>
          <label>
            审核状态
            <select
              aria-label="人员申请状态筛选"
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value })}
            >
              <option value="">全部状态</option>
              {Object.entries(statuses).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </QueryBar>
        {error && (
          <p className="error staff-error" role="alert">
            {error}
          </p>
        )}
        {loading && <p role="status">正在读取申请…</p>}
        {data && (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>申请编号</th>
                    <th>申请人</th>
                    <th>联系电话（未验证）</th>
                    <th>申请身份</th>
                    <th>状态</th>
                    <th>提交时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.id}>
                      <td>STAFF-{row.id}</td>
                      <td>{row.applicant_name}</td>
                      <td>{row.contact_phone}</td>
                      <td>{roles[row.requested_role]}</td>
                      <td>{statuses[row.status]}</td>
                      <td>
                        {new Date(row.created_at).toLocaleString("zh-CN", {
                          timeZone: "Asia/Shanghai",
                        })}
                      </td>
                      <td>
                        <button
                          className="outline"
                          onClick={() => void open(row.id)}
                        >
                          查看人员申请
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!data.total && <p className="empty">暂无符合条件的人员账号申请</p>}
            <div className="business-form">
              <button
                className="outline"
                disabled={loading || query.page <= 1}
                onClick={() => setQuery({ ...query, page: query.page - 1 })}
              >
                上一页人员申请
              </button>
              <span>
                第{query.page}页 · 共{data.total}条
              </span>
              <button
                className="outline"
                disabled={loading || query.page * 20 >= data.total}
                onClick={() => setQuery({ ...query, page: query.page + 1 })}
              >
                下一页人员申请
              </button>
            </div>
          </>
        )}
      </section>
      {detail && (
        <section className="panel record-detail">
          <div className="panel-title">
            <div>
              <h2>人员申请 #{detail.id}</h2>
              <p>
                {detail.applicant_name} · {roles[detail.requested_role]} ·{" "}
                {statuses[detail.status]} · V{detail.version}
              </p>
            </div>
            <button
              className="outline"
              onClick={() => {
                if (!canLeave()) return;
                detailController.current?.abort();
                setDetail(null);
              }}
            >
              关闭人员申请详情
            </button>
          </div>
          {detail.status === "pending" ? (
            <div className="business-form">
              <p>申请账号：{detail.username ?? "旧申请未留存可用账号"}</p>
              <button className="primary" onClick={() => setReviewing(true)}>
                审核人员申请
              </button>
              {reviewing && (
                <AccountReviewDialog
                  application={detail}
                  csrf={csrf}
                  scoped
                  onClose={() => setReviewing(false)}
                  onDone={(message) => {
                    setReviewing(false);
                    setDetail(null);
                    setNotice(message);
                    setRevision((value) => value + 1);
                  }}
                />
              )}
            </div>
          ) : (
            <div className="business-form">
              <p>审核反馈：{detail.review_comment}</p>
              <p>
                开通账号：
                {detail.status === "approved" ? detail.username : "未开通"}
              </p>
              {detail.grant_snapshot && (
                <div className="wide-field">
                  <p>
                    审核时角色：{detail.grant_snapshot.profile_name} · V
                    {detail.grant_snapshot.profile_version}
                  </p>
                  <p>
                    审核时区域：
                    {detail.grant_snapshot.allowed_districts === null
                      ? "全域"
                      : detail.grant_snapshot.allowed_districts.join("、") ||
                        "暂不开放场站数据"}
                  </p>
                  <p className="muted">
                    以上是审核时快照；当前权限和启用状态以账号管理为准。
                  </p>
                </div>
              )}
              <p className="wide-field muted">
                通知未发送，初始凭据需通过已核验渠道另行交付，不可从历史记录取回。
              </p>
            </div>
          )}
          <div className="business-form staff-review-history">
            <h3>审核记录</h3>
            {!detail.history.length && <p className="muted">暂无审核记录</p>}
            {detail.history.map((row, index) => (
              <article className="timeline" key={index}>
                <b>
                  {row.action === "approve" ? "审核通过并开通" : "驳回申请"}
                </b>
                <small>审核账号：{row.actor_name}</small>
                <p>
                  {new Date(row.created_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}
                </p>
              </article>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}
