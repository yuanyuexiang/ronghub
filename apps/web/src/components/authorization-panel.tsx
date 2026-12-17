"use client";
import { CircleCheck, KeyRound } from "lucide-react";
import { useBusinessView } from "./business-view-context";
import {
  WorkspaceViews,
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { usePageRefresh } from "./page-refresh";
import { AdminPasswordReset } from "./password-panel";
import { ConfirmDialog, Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { DistrictScopeEditor } from "./district-scope-editor";
import { accountApi } from "../lib/account-api";
import { typedApi, type ApiSchemas } from "../lib/typed-api";
import { AccountReviewDialog } from "./account-review-dialog";
import { RolePermissionsEditor } from "./role-permissions-editor";
import { RoleSelect, roleNames } from "./role-select";
import { useEffect, useId, useState, useRef } from "react";
import { useCapability, useGlobalScope, useDistrictScope } from "./permissions";
type Profile = ApiSchemas["RoleProfileResponse"] &
  Partial<ApiSchemas["RoleCatalogItem"]>;
type Account = ApiSchemas["ManagedAccountItem"];
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
});
const reviewStates = { approved: "审核通过", no_record: "无审核记录" } as const;
const emptyRoleFilters = { q: "", type: "", operator: "" };
const baseRoles = Object.entries(roleNames) as [Profile["base_role"], string][];
function accountScopeLabel(scope: Account["allowed_districts"]) {
  return scope === null ? "全部区域" : scope.join("、") || "无场站区域";
}

const emptyAccountFilters = {
  q: "",
  role: "",
  enabled: "",
  profile: "",
  operator: "",
  name: "",
  phone: "",
  review: "",
};
function accountQuery(
  filters: typeof emptyAccountFilters,
): NonNullable<
  import("@ronghub/api-schema").paths["/api/v1/accounts"]["get"]["parameters"]["query"]
> {
  return {
    q: filters.q || undefined,
    role: baseRoles.find(([key]) => key === filters.role)?.[0],
    enabled: filters.enabled ? filters.enabled === "on" : undefined,
    role_profile_id: filters.profile ? Number(filters.profile) : undefined,
    operator_id: filters.operator ? Number(filters.operator) : undefined,
    display_name: filters.name || undefined,
    phone: filters.phone || undefined,
    review_state:
      filters.review === "approved" || filters.review === "no_record"
        ? filters.review
        : undefined,
  };
}

function AccountDeleteDialog({
  username,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  username: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const detailsId = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function cancel() {
    if (busy) return;
    dialog.current?.close();
    onCancel();
  }

  return (
    <dialog
      ref={dialog}
      className="account-review-dialog account-delete-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={detailsId}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <div className="account-review-form">
        <header className="account-review-header">
          <h2 id={titleId}>删除账号</h2>
        </header>
        <div className="account-review-body" id={detailsId}>
          <dl className="account-review-facts">
            <dt>待删除账号</dt>
            <dd>{username}</dd>
          </dl>
          <p>删除后账号无法登录，业务记录和操作日志将保留。</p>
        </div>
        <footer className="account-review-footer">
          {error && <p className="error" role="alert">{error}</p>}
          <div className="account-review-actions">
            <button
              type="button"
              className="outline"
              autoFocus
              disabled={busy}
              onClick={cancel}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? "正在删除…" : "确认删除"}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

export function AuthorizationPanel({
  csrf,
  username,
  currentProfileId,
  permissions,
  passwordMinLength,
  onOpenPendingAccounts,
  registerLeaveGuard,
}: {
  csrf: string;
  username: string;
  currentProfileId: number | null;
  permissions: string[];
  passwordMinLength: number;
  onOpenPendingAccounts?: () => void;
  registerLeaveGuard?: LeaveGuardRegistrar;
}) {
  const globalScope = useGlobalScope();
  const ownScope = useDistrictScope();
  const [accountScope, setAccountScope] = useState<string[] | null>(null),
    [newScope, setNewScope] = useState<string[] | null>(ownScope);
  const canRoles = useCapability("roles.manage"),
    canAccounts = useCapability("accounts.manage");
  const [profiles, setProfiles] = useState<Profile[]>([]),
    [bases, setBases] = useState<Record<string, string[]>>({}),
    [users, setUsers] = useState<Account[]>([]),
    [operators, setOperators] = useState<{ id: number; name: string }[]>([]),
    [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [accountFilters, setAccountFilters] = useState(emptyAccountFilters),
    [roleDraft, setRoleDraft] = useState(emptyRoleFilters),
    [roleFilters, setRoleFilters] = useState(roleDraft),
    [profile, setProfile] = useState<Profile | null>(null),
    [showRole, setShowRole] = useState(false),
    [roleReadOnly, setRoleReadOnly] = useState(false),
    [linkedRole, setLinkedRole] = useState<Profile | null>(null),
    [linkedAccounts, setLinkedAccounts] = useState<Account[] | null>(null),
    [linkedTotal, setLinkedTotal] = useState(0),
    [linkedError, setLinkedError] = useState(""),
    [removingRole, setRemovingRole] = useState<Profile | null>(null),
    [roleName, setRoleName] = useState(""),
    [base, setBase] = useState<Profile["base_role"]>("operator"),
    [grants, setGrants] = useState<string[]>(["stations.read"]),
    [account, setAccount] = useState<Account | null>(null),
    [editingAccountScope, setEditingAccountScope] = useState(false),
    [resetAccount, setResetAccount] = useState<Account | null>(null),
    [removingAccount, setRemovingAccount] = useState<Account | null>(null),
    [chosenRole, setChosenRole] = useState(""),
    [enabled, setEnabled] = useState(true),
    [reason, setReason] = useState(""),
    [attemptedAccountSave, setAttemptedAccountSave] = useState(false),
    [showNew, setShowNew] = useState(false),
    [newName, setNewName] = useState(""),
    [newPassword, setNewPassword] = useState(""),
    [newRole, setNewRole] = useState(""),
    [newOperator, setNewOperator] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [view, setView] = useBusinessView(canAccounts ? "accounts" : "roles");
  const accountFormId = useId();
  const roleDirty =
    showRole &&
    !roleReadOnly &&
    (roleName !== (profile?.name || "") ||
      base !== (profile?.base_role || "operator") ||
      JSON.stringify([...grants].sort()) !==
        JSON.stringify(
          [...(profile?.permissions || ["stations.read"])].sort(),
        ));
  const accountDirty =
    !!account &&
    (chosenRole !== String(account.role_profile_id ?? "") ||
      enabled !== account.enabled ||
      !!reason.trim() ||
      JSON.stringify(accountScope) !==
        JSON.stringify(account.allowed_districts));
  const newDirty =
    showNew &&
    (!!(newName || newPassword || newRole || newOperator) ||
      JSON.stringify(newScope) !== JSON.stringify(ownScope));
  const canLeave = useWorkspaceLeave(
    roleDirty || accountDirty || newDirty,
    busy,
    registerLeaveGuard,
  );
  const [listLoading, setListLoading] = useState(true);
  const api = accountApi(csrf);
  const appliedListQuery = useRef(emptyAccountFilters);
  const visibleRoles = profiles.filter(
    (item) =>
      (!roleFilters.type || item.base_role === roleFilters.type) &&
      item.name.toLowerCase().includes(roleFilters.q.trim().toLowerCase()) &&
      (!roleFilters.operator ||
        item.linked_companies?.[roleFilters.operator] !== undefined),
  );
  const loadSequence = useRef(0);
  async function load() {
    const generation = ++loadSequence.current;
    setListLoading(true);
    try {
      const data = await api.catalog(canRoles);
      if (generation !== loadSequence.current) return;
      setProfiles(data.items);
      setBases(data.base_roles || {});
      if (canAccounts) {
        const filters = appliedListQuery.current;
        const result = await api.list({
          ...accountQuery(filters),
          page,
        });
        if (generation !== loadSequence.current) return;
        setUsers(result.items);
        setTotal(result.total);
      }
    } catch (error) {
      if (generation === loadSequence.current) throw error;
    } finally {
      if (generation === loadSequence.current) setListLoading(false);
    }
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
  // Prototype OMp_fLzNF lists accounts awaiting review in the same table, with 审核.
  const [pendingApps, setPendingApps] = useState<ApiSchemas["StaffApplicationRecord"][]>([]);
  const [reviewing, setReviewing] = useState<ApiSchemas["StaffApplicationRecord"] | null>(null);
  const [accountNotice, setAccountNotice] = useState<{
    title: string;
    detail?: string;
  } | null>(null);
  const [pendingRevision, setPendingRevision] = useState(0);
  useEffect(() => {
    if (!canAccounts || !globalScope) return;
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/staff-applications", {
        params: { query: { status: "pending", page: 1, page_size: 20 } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (data && !controller.signal.aborted) setPendingApps(data.items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [canAccounts, globalScope, pageRefreshRevision, pendingRevision]);
  useEffect(() => {
    if (canAccounts)
      api
        .operators()
        .then((d) => setOperators(d.items))
        .catch((e) => setError(e.message));
  }, [canAccounts, pageRefreshRevision]);
  useEffect(() => {
    if (!canAccounts || !linkedRole) return;
    let active = true;
    api
      .list({ role_profile_id: linkedRole.id, page: 1 })
      .then((data) => {
        if (!active) return;
        setLinkedAccounts(data.items);
        setLinkedTotal(data.total);
      })
      .catch((error) => {
        if (active)
          setLinkedError(error instanceof Error ? error.message : "关联账号读取失败");
      });
    return () => {
      active = false;
    };
  }, [canAccounts, linkedRole]);
  function queryAccounts(filters: typeof emptyAccountFilters) {
    setAccountFilters(filters);
    appliedListQuery.current = filters;
    if (page !== 1) setPage(1);
    else void run(load);
  }
  function startRole(p: Profile | null, readOnly = false) {
    setRoleReadOnly(readOnly);
    setProfile(p);
    setRoleName(p?.name || "");
    setBase(p?.base_role || "operator");
    setGrants(p?.permissions || ["stations.read"]);
    setShowRole(true);
  }
  function openAccount(target: Account, enabled = target.enabled, editScope = false) {
    setError("");
    setAccountNotice(null);
    setAccount(target);
    setEditingAccountScope(editScope);
    setAccountScope(target.allowed_districts);
    setChosenRole(target.role_profile_id ? String(target.role_profile_id) : "");
    setEnabled(enabled);
    setReason("");
    setAttemptedAccountSave(false);
  }
  const selectedNew = profiles.find((p) => String(p.id) === newRole);
  const accountRoles = account
    ? profiles.filter((p) => p.base_role === account.role)
    : [];
  const selectedRole = accountRoles.find((role) => String(role.id) === chosenRole);
  const missingRole = attemptedAccountSave && !selectedRole;
  const missingReason = attemptedAccountSave && !reason.trim();
  const roleUnavailable = editingAccountScope ? !selectedRole : !accountRoles.length;
  return (
    <div
      className="business-stack authorization-workspace"
      aria-busy={listLoading}
    >
      {listLoading && (
        <p role="status" className="muted">
          正在读取角色与账号…
        </p>
      )}
      <WorkspaceViews
        label="权限管理视图"
        value={view}
        items={[
          ...(canRoles ? [["roles", "角色管理"] as const] : []),
          ...(canAccounts ? [["accounts", "账号管理"] as const] : []),
        ]}
        disabled={busy}
        onChange={(next) => {
          if (canLeave()) {
            setShowRole(false);
            setShowNew(false);
            setAccount(null);
            setView(next);
          }
        }}
      />
      {error && !removingAccount && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {canRoles && (
        <section
          className="panel"
          hidden={view === "accounts" || showNew || !!account}
        >
          {showRole ? (
            // Prototype CtUT63mOI / Ikn4MTx5h: 取消 / 保存 (detail: 返回) at the top right.
            <div className="panel-title">
              <h2>{roleReadOnly ? "角色详情" : profile ? "修改角色" : "新增角色"}</h2>
              <div className="action-row view-heading-actions">
                {roleReadOnly ? (
                  <button
                    type="button"
                    className="outline"
                    aria-label="返回角色列表"
                    onClick={() => setShowRole(false)}
                  >
                    返回
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="outline"
                      aria-label="取消角色编辑"
                      disabled={busy}
                      onClick={() => {
                        if (canLeave()) setShowRole(false);
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      form="role-form"
                      className="primary"
                      aria-label="保存权限角色"
                      disabled={busy}
                    >
                      保存
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="panel-title">
              <h2>角色管理</h2>
            </div>
          )}
          {showRole && globalScope && (
            <form
              id="role-form"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const body = {
                    name: roleName,
                    base_role: base,
                    permissions: grants,
                    by_menu: true,
                  };
                  if (profile)
                    await api.editRole(profile.id, {
                      ...body,
                      version: profile.version,
                    });
                  else await api.createRole(body);
                  setShowRole(false);
                  await load();
                });
              }}
            >
              <fieldset className="role-form-body" disabled={busy}>
                <div className="role-form-grid">
                  <label>
                    角色名称
                    <input
                      aria-label="权限角色名称"
                      disabled={roleReadOnly}
                      placeholder="例如：运营商申报员"
                      value={roleName}
                      onChange={(e) => setRoleName(e.target.value)}
                      maxLength={100}
                      required
                    />
                  </label>
                  <fieldset className="role-type-options">
                    <legend>角色类型</legend>
                    <div role="radiogroup" aria-label="权限基础身份">
                      {baseRoles.map(([key, label]) => (
                        <label key={key}>
                          <input
                            type="radio"
                            name="role-base"
                            checked={base === key}
                            disabled={!!profile}
                            onChange={() => {
                              setBase(key);
                              setGrants(["stations.read"]);
                            }}
                          />
                          {label}角色
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <RolePermissionsEditor
                  key={base}
                  allowed={bases[base] ?? []}
                  baseRole={base}
                  permissions={grants}
                  onChange={setGrants}
                  disabled={busy || roleReadOnly}
                />
                {profile && !roleReadOnly && (
                  <p className="muted role-form-note">保存修改后，关联账号需重新登录。</p>
                )}
              </fieldset>
            </form>
          )}
          {!showRole && (
            <QueryBar
              searchLabel="查询角色"
              onSearch={() => setRoleFilters(roleDraft)}
              onReset={() => {
                const clear = emptyRoleFilters;
                setRoleDraft(clear);
                setRoleFilters(clear);
              }}
              more={
                <label>
                  角色类型
                  <select
                    aria-label="角色类型"
                    value={roleDraft.type}
                    onChange={(e) => setRoleDraft({ ...roleDraft, type: e.target.value })}
                  >
                    <option value="">全部</option>
                    {baseRoles.map(([key, value]) => (
                      <option key={key} value={key}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              }
            >
              <label>
                角色名称
                <input
                  aria-label="角色名称"
                  placeholder="请输入角色名称"
                  value={roleDraft.q}
                  maxLength={100}
                  onChange={(e) => setRoleDraft({ ...roleDraft, q: e.target.value })}
                />
              </label>
              {canAccounts && (
                <label>
                  角色归属企业
                  <select
                    aria-label="角色归属企业"
                    value={roleDraft.operator}
                    onChange={(e) => setRoleDraft({ ...roleDraft, operator: e.target.value })}
                  >
                    <option value="">全部</option>
                    {operators.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </QueryBar>
          )}
          {!showRole && globalScope && (
            <TableToolbar>
              <button
                type="button"
                className="primary"
                aria-label="新建权限角色"
                disabled={busy}
                onClick={() => startRole(null)}
              >
                新增
              </button>
            </TableToolbar>
          )}
          {!showRole && !globalScope && (
            <p className="muted application-list-note">区域账号可使用共享角色，修改由全域账号办理。</p>
          )}
          <div
            className="table-wrap table-list-end"
            hidden={showRole}
            role="region"
            aria-label="角色列表"
            tabIndex={0}
          >
            <table className="fit-table compact-list-table role-list-table">
              <thead>
                <tr>
                  <th>角色名称</th>
                  <th>角色类型</th>
                  <th>修改时间</th>
                  <th>修改人</th>
                  <th className="role-list-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleRoles.map((p) => (
                  <tr key={p.id}>
                    <td
                      className="record-list-key"
                      title={`（V${p.version}${
                        canAccounts && Object.values(p.linked_companies ?? {}).length
                          ? `；关联企业：${Object.values(p.linked_companies ?? {}).join("、")}`
                          : ""
                      }）`}
                    >
                      {p.name}
                    </td>
                    <td className="nowrap">{roleNames[p.base_role]}</td>
                    <td className="cell-meta">{p.modified_at ? clock.format(new Date(p.modified_at)) : "—"}</td>
                    <td>{p.modified_by ?? "—"}</td>
                    <td className="role-list-actions">
                      <div className="row-links">
                        <RowLink disabled={busy || !globalScope} onClick={() => startRole(p, true)}>
                          详情
                        </RowLink>
                        <RowLink
                          disabled={busy || !globalScope || p.id === currentProfileId}
                          onClick={() => startRole(p)}
                        >
                          修改
                        </RowLink>
                        <RowLink
                          danger
                          label={`删除角色 ${p.name}`}
                          disabled={busy || !globalScope || p.id === currentProfileId}
                          onClick={() => setRemovingRole(p)}
                        >
                          删除
                        </RowLink>
                        {canAccounts && (
                          <RowLink
                            disabled={busy}
                            onClick={() => {
                              // Prototype nvGX7ms6t 关联账号 dialog.
                              setLinkedAccounts(null);
                              setLinkedError("");
                              setLinkedRole(p);
                            }}
                          >
                            关联账号
                          </RowLink>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!listLoading && !error && !visibleRoles.length && (
              <p className="empty">
                {profiles.length
                  ? "没有符合条件的角色"
                  : globalScope
                    ? "暂无自定义角色。点击「新增」创建角色，再到同类型账号的详情中分配。"
                    : "暂无可使用的自定义角色，现有账号按基础身份授权。"}
              </p>
            )}
          </div>
          {linkedRole && (
            <div className="modal-backdrop" role="presentation">
              <div
                className="modal registration-dialog review-dialog wide"
                role="dialog"
                aria-modal="true"
                aria-label="关联账号"
              >
                <h3>关联账号 · {linkedRole.name}</h3>
                <p className="muted">
                  请在同类型账号的「详情」中选择权限角色，填写变更依据后保存。
                </p>
                {linkedError ? (
                  <p role="alert" className="error">{linkedError}</p>
                ) : !linkedAccounts ? (
                  <p role="status">正在读取关联账号…</p>
                ) : (
                  <div className="table-wrap">
                    <table className="fit-table">
                      <thead>
                        <tr>
                          {["序号", "账号", "账号类型", "归属企业", "姓名"].map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {linkedAccounts.map((u, index) => (
                          <tr key={u.id}>
                            <td>{index + 1}</td>
                            <td>{u.username}</td>
                            <td>{roleNames[u.role]}</td>
                            <td>
                              {u.operator_id == null
                                ? "—"
                                : (operators.find((item) => item.id === u.operator_id)?.name ??
                                  `企业 #${u.operator_id}`)}
                            </td>
                            <td>{u.display_name || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!linkedAccounts.length && <p className="empty">该角色暂无关联账号</p>}
                    {linkedTotal > linkedAccounts.length && (
                      <p className="muted">共 {linkedTotal} 个账号，仅显示前 {linkedAccounts.length} 个</p>
                    )}
                  </div>
                )}
                <div className="action-row">
                  <button type="button" className="outline" onClick={() => setLinkedRole(null)}>
                    关闭
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => {
                      if (!canLeave()) return;
                      queryAccounts({
                        ...emptyAccountFilters,
                        role: linkedRole.base_role,
                        profile: String(linkedRole.id),
                      });
                      setLinkedRole(null);
                      setView("accounts");
                    }}
                  >
                    前往账号管理
                  </button>
                </div>
              </div>
            </div>
          )}
          {removingRole && (
            <ConfirmDialog
              title="删除角色"
              message={`删除角色「${removingRole.name}」后不可恢复；仍关联账号的角色不能删除。是否继续？`}
              busy={busy}
              confirmLabel="确认删除"
              onCancel={() => setRemovingRole(null)}
              onConfirm={() => {
                const target = removingRole;
                setRemovingRole(null);
                void run(async () => {
                  await api.deleteRole(target.id, target.version);
                  await load();
                });
              }}
            />
          )}
        </section>
      )}
      {canAccounts && (
        <section
          className={account || showNew ? "panel account-settings-panel" : "panel record-list"}
          hidden={view === "roles" || showRole}
        >
          {!showNew && !account && (
            <div className="panel-title">
              <h2>账号管理</h2>
            </div>
          )}
          {!showNew && !account && (
            <QueryBar
              busy={busy}
              searchLabel="查询账号"
              moreLabel="更多筛选"
              onSearch={() => queryAccounts(accountFilters)}
              onReset={() => queryAccounts(emptyAccountFilters)}
              more={
                <>
              <label>
                审核状态
                <select
                  aria-label="账号审核状态"
                  value={accountFilters.review}
                  onChange={(e) =>
                    setAccountFilters({ ...accountFilters, review: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  {Object.entries(reviewStates).map(([value, name]) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                账号类型
                <select
                  aria-label="账号类型"
                  value={accountFilters.role}
                  onChange={(e) =>
                    setAccountFilters({ ...accountFilters, role: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  {baseRoles.map(([key, value]) => (
                    <option key={key} value={key}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                归属企业
                <select
                  aria-label="归属企业"
                  value={accountFilters.operator}
                  onChange={(e) =>
                    setAccountFilters({ ...accountFilters, operator: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  {operators.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                关联角色
                <select
                  aria-label="关联角色"
                  value={accountFilters.profile}
                  onChange={(e) =>
                    setAccountFilters({ ...accountFilters, profile: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  {profiles.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                账号状态
                <select
                  aria-label="账号状态"
                  value={accountFilters.enabled}
                  onChange={(e) =>
                    setAccountFilters({ ...accountFilters, enabled: e.target.value })
                  }
                >
                  <option value="">全部</option>
                  <option value="on">启用</option>
                  <option value="off">停用</option>
                </select>
              </label>
                </>
              }
            >
              <label>
                账号
                <input
                  aria-label="搜索账号"
                  value={accountFilters.q}
                  maxLength={100}
                  placeholder="请输入账号"
                  onChange={(e) => setAccountFilters({ ...accountFilters, q: e.target.value })}
                />
              </label>
              <label>
                姓名
                <input
                  aria-label="账号姓名"
                  value={accountFilters.name}
                  maxLength={100}
                  placeholder="请输入姓名"
                  onChange={(e) => setAccountFilters({ ...accountFilters, name: e.target.value })}
                />
              </label>
              <label>
                手机号
                <input
                  aria-label="账号手机号"
                  value={accountFilters.phone}
                  maxLength={11}
                  inputMode="numeric"
                  pattern="[0-9]{11}"
                  placeholder="请输入完整手机号"
                  onChange={(e) => setAccountFilters({ ...accountFilters, phone: e.target.value })}
                />
              </label>
            </QueryBar>
          )}
          {!showNew && !account && accountNotice && (
            <div className="account-feedback account-list-feedback" role="status">
              <CircleCheck size={18} aria-hidden="true" />
              <div>
                <strong>{accountNotice.title}</strong>
                {accountNotice.detail && <p>{accountNotice.detail}</p>}
              </div>
            </div>
          )}
          {!showNew && !account && (
            <TableToolbar>
              <button
                className="primary"
                aria-label="新建账号"
                disabled={busy}
                onClick={() => {
                  if (canLeave()) {
                    setAccount(null);
                    setAccountNotice(null);
                    setShowNew(true);
                  }
                }}
              >
                新增
              </button>
              {!listLoading && (
                <a
                  className="outline export-link"
                  aria-label="导出账号CSV"
                  href={
                    "/api/v1/accounts/export?" +
                    new URLSearchParams(
                      Object.entries(accountQuery(appliedListQuery.current))
                        .filter(([, value]) => value !== undefined)
                        .map(([key, value]) => [key, String(value)]),
                    )
                  }
                >
                  导出
                </a>
              )}
              {onOpenPendingAccounts && (
                <button
                  type="button"
                  className="outline"
                  aria-label="查看待审核账号"
                  disabled={busy}
                  onClick={() => {
                    if (canLeave()) onOpenPendingAccounts();
                  }}
                >
                  待审核账号
                </button>
              )}
            </TableToolbar>
          )}
          {(showNew || account) && (
            <div className="panel-title">
              {account ? (
                <div className="account-settings-heading">
                  <h2>{account.username}</h2>
                  <span className="muted">
                    {roleNames[account.role]}账号{editingAccountScope ? " · 数据范围" : ""}
                  </span>
                </div>
              ) : (
                <h2>新建业务账号</h2>
              )}
              <div className="action-row view-heading-actions">
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => {
                    if (canLeave()) {
                      setAccount(null);
                      setShowNew(false);
                      setNewPassword("");
                      setError("");
                    }
                  }}
                >
                  返回账号列表
                </button>
                <button
                  type="submit"
                  form={accountFormId}
                  className="primary"
                  disabled={busy || (account ? roleUnavailable : !selectedNew)}
                >
                  {showNew ? "创建账号" : editingAccountScope ? "保存数据范围" : "保存账号授权"}
                </button>
              </div>
            </div>
          )}
          {showNew && (
            <form
              id={accountFormId}
              className="account-settings-form account-create-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (busy || !selectedNew) return;
                run(async () => {
                  await api.create({
                    username: newName,
                    password: newPassword,
                    allowed_districts: newScope,
                    role_profile_id: Number(newRole),
                    operator_id:
                      selectedNew?.base_role === "operator"
                        ? Number(newOperator)
                        : null,
                  });
                  setNewName("");
                  setNewPassword("");
                  setShowNew(false);
                  await load();
                });
              }}
            >
              <div className="account-settings-fields">
                <label>
                  账号名称
                  <input
                    aria-label="新建账号名称"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    minLength={3}
                    maxLength={100}
                    required
                    autoComplete="off"
                  />
                </label>
                <label>
                  初始临时密码
                  <input
                    aria-label="新建账号密码"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    minLength={passwordMinLength}
                    maxLength={200}
                    required
                    autoComplete="new-password"
                  />
                  <small className="muted">
                    至少{passwordMinLength}个字符。新账号首次登录必须修改临时密码，改密后重新登录。
                  </small>
                </label>
                <label>
                  关联角色
                  <RoleSelect
                    label="新建账号角色"
                    options={profiles}
                    value={newRole}
                    groupByType
                    disabled={busy || !profiles.length}
                    required
                    emptyLabel={profiles.length ? "请选择角色" : "暂无可选角色"}
                    onChange={(value) => {
                      setNewRole(value);
                      setNewOperator("");
                    }}
                  />
                  {!profiles.length && <small className="muted">请先在「角色管理」配置角色。</small>}
                </label>
                {selectedNew?.base_role === "operator" && (
                  <label>
                    所属企业
                    <select
                      aria-label="新建账号企业"
                      value={newOperator}
                      required
                      onChange={(e) => setNewOperator(e.target.value)}
                    >
                      <option value="">请选择企业</option>
                      {operators.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <details className="account-create-scope">
                <summary>
                  <span>数据范围</span>
                  <small>{accountScopeLabel(newScope)}</small>
                </summary>
                <DistrictScopeEditor
                  label="新建账号"
                  disabled={busy}
                  value={newScope}
                  onChange={setNewScope}
                />
              </details>
            </form>
          )}
          <div
            className="table-wrap"
            hidden={showNew || !!account}
            role="region"
            aria-label="账号列表"
            tabIndex={0}
          >
            <table className="fit-table account-table">
              <thead>
                <tr>
                  {[
                    "账号",
                    "姓名",
                    "账号类型",
                    "关联角色",
                    "归属企业",
                    "手机号",
                    "修改时间",
                    "修改人",
                    "审核状态",
                    "状态",
                    "操作",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page === 1 &&
                  pendingApps.map((a) => (
                    <tr key={`application-${a.id}`} className="pending-account">
                      <td className="nowrap record-list-key">{a.username ?? "待开通"}</td>
                      <td>{a.applicant_name}</td>
                      <td className="nowrap">{roleNames[a.requested_role]}</td>
                      <td>—</td>
                      <td className="mid">—</td>
                      <td className="nowrap">{a.phone_masked}</td>
                      <td className="cell-meta">{clock.format(new Date(a.created_at))}</td>
                      <td>—</td>
                      <td className="nowrap">
                        <em className="amber">待审核</em>
                      </td>
                      <td>—</td>
                      <td className="nowrap">
                        <div className="row-links">
                          <RowLink
                            label={`审核 ${a.applicant_name}`}
                            onClick={() => {
                              setAccountNotice(null);
                              setReviewing(a);
                            }}
                          >
                            审核
                          </RowLink>
                        </div>
                      </td>
                    </tr>
                  ))}
                {users.map((u) => {
                  const manageable =
                    u.username !== username &&
                    u.permissions.every((k) => permissions.includes(k));
                  return (
                    <tr key={u.id}>
                      <td className="nowrap record-list-key">{u.username}</td>
                      <td>{u.display_name || "—"}</td>
                      <td className="nowrap">{roleNames[u.role]}</td>
                      <td>
                        {profiles.find((p) => p.id === u.role_profile_id)?.name ||
                          (u.role_profile_id ? "受限角色" : "基础身份默认")}
                      </td>
                      <td className="mid">
                        {u.operator_id == null
                          ? "—"
                          : (operators.find((operator) => operator.id === u.operator_id)?.name ??
                            `企业 #${u.operator_id}`)}
                      </td>
                      <td className="nowrap">{u.masked_phone || "—"}</td>
                      <td className="cell-meta">{u.modified_at ? clock.format(new Date(u.modified_at)) : "—"}</td>
                      <td>{u.modified_by ?? "—"}</td>
                      <td className="nowrap">{reviewStates[u.review_state]}</td>
                      <td className="account-access-state">
                        <div className="account-status-badges">
                          <em className={u.enabled ? "green" : "muted"}>{u.enabled ? "启用" : "停用"}</em>
                          {u.must_change_password && <em className="amber">待首次改密</em>}
                        </div>
                        {manageable && u.role_profile_id !== null ? (
                          <RowLink
                            label={`设置 ${u.username} 数据范围`}
                            disabled={busy}
                            onClick={() => openAccount(u, u.enabled, true)}
                          >
                            {accountScopeLabel(u.allowed_districts)}
                          </RowLink>
                        ) : (
                          <small className="muted">{accountScopeLabel(u.allowed_districts)}</small>
                        )}
                      </td>
                      <td className="nowrap">
                        <div className="row-links">
                          <RowLink
                            label="配置账号权限"
                            disabled={busy || !manageable}
                            onClick={() => openAccount(u)}
                          >
                            详情
                          </RowLink>
                          <RowLink
                            disabled={busy || !manageable}
                            onClick={() => {
                              setAccountNotice(null);
                              setResetAccount(u);
                            }}
                          >
                            重置密码
                          </RowLink>
                          <RowLink
                            disabled
                            title="该账号没有待审核的注册申请；待审核账号请在「待审核账号」中办理"
                            onClick={() => undefined}
                          >
                            审核
                          </RowLink>
                          <RowLink
                            danger={u.enabled}
                            disabled={busy || !manageable}
                            onClick={() => openAccount(u, !u.enabled)}
                          >
                            {u.enabled ? "停用" : "启用"}
                          </RowLink>
                          <RowLink
                            danger
                            disabled={busy || !manageable}
                            onClick={(event) => {
                              event.currentTarget.focus();
                              setError("");
                              setRemovingAccount(u);
                            }}
                          >
                            删除
                          </RowLink>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!users.length && <p className="empty">暂无账号</p>}
          </div>
          {reviewing && (
            <AccountReviewDialog
              application={reviewing}
              csrf={csrf}
              onClose={() => setReviewing(null)}
              onDone={(message) => {
                setReviewing(null);
                setAccountNotice({ title: message });
                setPendingRevision((n) => n + 1);
                void run(load);
              }}
            />
          )}
          {removingAccount && (
            <AccountDeleteDialog
              username={removingAccount.username}
              busy={busy}
              error={error}
              onCancel={() => {
                setRemovingAccount(null);
                setError("");
              }}
              onConfirm={() => {
                void run(async () => {
                  await api.deleteAccount(removingAccount.id, removingAccount.version);
                  setRemovingAccount(null);
                  if (page > 1 && users.length === 1) {
                    setPage(page - 1);
                  } else {
                    await load();
                  }
                });
              }}
            />
          )}
          {!showNew && !account && (
            <Pager
              page={page}
              pageSize={20}
              total={total}
              busy={busy}
              onPage={setPage}
              prevLabel="账号上一页"
              nextLabel="账号下一页"
              showTotal={!listLoading}
            />
          )}
          {account && (
            <form
              id={accountFormId}
              className="account-settings-form"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (busy || roleUnavailable) return;
                setAttemptedAccountSave(true);
                if (!selectedRole || !reason.trim()) {
                  e.currentTarget
                    .querySelector<HTMLElement>(selectedRole ? "textarea" : "select:required")
                    ?.focus();
                  return;
                }
                void run(async () => {
                  await api.edit(account.id, {
                    version: account.version,
                    role_profile_id: selectedRole.id,
                    enabled,
                    reason: reason.trim(),
                    ...(editingAccountScope ? { allowed_districts: accountScope } : {}),
                  });
                  setAccountNotice({
                    title: editingAccountScope ? "数据范围已保存" : "账号授权已保存",
                    detail: enabled
                      ? `${account.username} 需重新登录后使用新权限。`
                      : `${account.username} 已停用。`,
                  });
                  setAccount(null);
                  await load();
                });
              }}
            >
              {account.must_change_password && (
                <div className="account-feedback account-password-status">
                  <KeyRound size={18} aria-hidden="true" />
                  <div>
                    <strong>待首次改密</strong>
                    <p>该账号下次登录时须修改临时密码。</p>
                  </div>
                </div>
              )}
              {editingAccountScope && roleUnavailable && (
                <p role="alert" className="error">当前关联角色不可用，请先在账号详情中选择可分配的角色。</p>
              )}
              {editingAccountScope ? (
                <DistrictScopeEditor
                  key={account.id}
                  label="账号授权"
                  disabled={busy}
                  value={accountScope}
                  onChange={setAccountScope}
                />
              ) : (
                <div className="account-settings-fields">
                  <label>
                    <span className="account-detail-label">
                      关联角色 <span className="account-detail-required" aria-hidden="true">*</span>
                    </span>
                    <RoleSelect
                      label="账号权限角色"
                      options={accountRoles}
                      value={chosenRole}
                      disabled={busy || !accountRoles.length}
                      required
                      errorId={missingRole ? `${accountFormId}-role-error` : undefined}
                      emptyLabel={accountRoles.length ? "请选择同类型角色" : "暂无可选角色"}
                      onChange={setChosenRole}
                    />
                    {!accountRoles.length ? (
                      <small className="muted">暂无可分配的同类型角色，请先在「角色管理」中配置。</small>
                    ) : missingRole && (
                      <small id={`${accountFormId}-role-error`} role="alert">请选择关联角色</small>
                    )}
                  </label>
                  <label>
                    <span className="account-detail-label">账号状态</span>
                    <select
                      aria-label="账号启用状态"
                      value={enabled ? "enabled" : "disabled"}
                      disabled={busy}
                      onChange={(e) => setEnabled(e.target.value === "enabled")}
                    >
                      <option value="enabled">启用</option>
                      <option value="disabled">停用</option>
                    </select>
                  </label>
                </div>
              )}
              <label>
                <span className="account-detail-label">
                  变更依据 <span className="account-detail-required" aria-hidden="true">*</span>
                </span>
                <textarea
                  aria-label="账号权限变更依据"
                  aria-invalid={missingReason || undefined}
                  aria-describedby={missingReason ? `${accountFormId}-reason-error` : undefined}
                  disabled={busy}
                  required
                  rows={3}
                  placeholder="请填写本次变更原因，例如岗位调整"
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                {missingReason && (
                  <small id={`${accountFormId}-reason-error`} role="alert">请填写变更依据</small>
                )}
              </label>
              <small className="muted">
                {enabled ? "保存后，该账号需重新登录。" : "保存后，该账号将无法登录。"}
              </small>
            </form>
          )}
          {resetAccount && view === "accounts" && (
            <AdminPasswordReset
              key={`${resetAccount.id}:${resetAccount.version}`}
              account={resetAccount}
              csrf={csrf}
              minLength={passwordMinLength}
              onClose={() => setResetAccount(null)}
              onChanged={async () => {
                setResetAccount(null);
                setAccountNotice({
                  title: "密码已重置",
                  detail: `${resetAccount.username} 下次登录时须修改临时密码。`,
                });
                await run(load);
              }}
            />
          )}
        </section>
      )}
    </div>
  );
}
