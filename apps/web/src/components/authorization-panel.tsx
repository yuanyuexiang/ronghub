"use client";
import { useBusinessView } from "./business-view-context";
import {
  WorkspaceViews,
  useWorkspaceLeave,
  type LeaveGuardRegistrar,
} from "./business-workspace";
import { usePageRefresh } from "./page-refresh";
import { AdminPasswordReset } from "./password-panel";
import { Pager, QueryBar, RowLink, TableToolbar } from "./list-kit";
import { DistrictScopeEditor } from "./district-scope-editor";
import { accountApi } from "../lib/account-api";
import type { ApiSchemas } from "../lib/typed-api";
import { useEffect, useState, useRef } from "react";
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
const permissionModules: Record<string, string> = {
  stations: "场站",
  applications: "接入申请",
  subsidy: "补贴",
  ratings: "星级评价",
  hazards: "隐患督办",
  inspections: "巡检",
  alerts: "告警",
  content: "信息发布",
  companies: "企业档案",
  orders: "充电订单",
  statistics: "统计",
  accounts: "账号",
  roles: "角色",
  audits: "审计",
  sync: "同步",
  registrations: "企业注册",
  staff_applications: "工作人员",
};
const roleNames = {
  regulator: "监管",
  association: "协会",
  operator: "运营商",
};
const baseRoles = Object.entries(roleNames) as [Profile["base_role"], string][];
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
export function AuthorizationPanel({
  csrf,
  username,
  currentProfileId,
  permissions,
  onOpenPendingAccounts,
  registerLeaveGuard,
}: {
  csrf: string;
  username: string;
  currentProfileId: number | null;
  permissions: string[];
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
    [catalog, setCatalog] = useState<{ code: string; name: string }[]>([]),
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
    [roleName, setRoleName] = useState(""),
    [base, setBase] = useState("operator"),
    [grants, setGrants] = useState<string[]>(["stations.read"]),
    [account, setAccount] = useState<Account | null>(null),
    [chosenRole, setChosenRole] = useState(""),
    [enabled, setEnabled] = useState(true),
    [reason, setReason] = useState(""),
    [showNew, setShowNew] = useState(false),
    [newName, setNewName] = useState(""),
    [newPassword, setNewPassword] = useState(""),
    [newRole, setNewRole] = useState(""),
    [newOperator, setNewOperator] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [view, setView] = useBusinessView(canAccounts ? "accounts" : "roles");
  const roleDirty =
    showRole &&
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
      setCatalog(data.catalog || []);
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
  useEffect(() => {
    if (canAccounts)
      api
        .operators()
        .then((d) => setOperators(d.items))
        .catch((e) => setError(e.message));
  }, [canAccounts, pageRefreshRevision]);
  function queryAccounts(filters: typeof emptyAccountFilters) {
    setAccountFilters(filters);
    appliedListQuery.current = filters;
    if (page !== 1) setPage(1);
    else void run(load);
  }
  function startRole(p: Profile | null) {
    setProfile(p);
    setRoleName(p?.name || "");
    setBase(p?.base_role || "operator");
    setGrants(p?.permissions || ["stations.read"]);
    setShowRole(true);
  }
  const selectedNew = profiles.find((p) => String(p.id) === newRole);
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
      {error && (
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
            <div className="panel-title">
              <h2>{profile ? "编辑权限角色" : "新建权限角色"}</h2>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => {
                  if (canLeave()) setShowRole(false);
                }}
              >
                返回角色列表
              </button>
            </div>
          ) : (
            <div className="panel-title">
              <h2>角色管理</h2>
            </div>
          )}
          {showRole && globalScope && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const body = {
                    name: roleName,
                    base_role: base,
                    permissions: grants,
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
              <div className="business-form">
                <label>
                  角色名称
                  <input
                    aria-label="权限角色名称"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    maxLength={100}
                    required
                    disabled={busy}
                  />
                </label>
                <label>
                  基础身份
                  <select
                    aria-label="权限基础身份"
                    value={base}
                    disabled={busy || !!profile}
                    onChange={(e) => {
                      setBase(e.target.value);
                      setGrants(["stations.read"]);
                    }}
                  >
                    {Object.entries(roleNames).map(([key, value]) => (
                      <option key={key} value={key}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="permission-groups">
                {Object.entries(
                  catalog
                    .filter((c) => bases[base]?.includes(c.code))
                    .reduce<Record<string, typeof catalog>>(
                      (groups, capability) => {
                        const module = capability.code.split(".")[0];
                        (groups[module] ??= []).push(capability);
                        return groups;
                      },
                      {},
                    ),
                ).map(([module, capabilities]) => (
                  <fieldset className="permission-group" key={module}>
                    <legend>{permissionModules[module] ?? "其他业务"}</legend>
                    <div className="capability-grid">
                      {capabilities.map((c) => (
                        <label key={c.code}>
                          <input
                            aria-label={`权限-${c.code}`}
                            type="checkbox"
                            checked={grants.includes(c.code)}
                            disabled={busy || c.code === "stations.read"}
                            onChange={(e) =>
                              setGrants(
                                e.target.checked
                                  ? [...grants, c.code]
                                  : grants.filter((k) => k !== c.code),
                              )
                            }
                          />
                          {c.name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
              <div className="business-form">
                <p className="muted">
                  办理、回复、启停及导出需同时授予对应查看权限。修改角色将撤销使用该角色的账号会话。
                </p>
                <button className="outline" disabled={busy}>
                  保存权限角色
                </button>
                <button
                  className="outline"
                  type="button"
                  onClick={() => {
                    if (canLeave()) setShowRole(false);
                  }}
                >
                  取消角色编辑
                </button>
              </div>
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
          <div className="table-wrap" hidden={showRole}>
            <table className="fit-table">
              <thead>
                <tr>
                  <th>角色名称</th>
                  <th>角色类型</th>
                  <th>修改时间</th>
                  <th>修改人</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleRoles.map((p) => (
                  <tr key={p.id}>
                    <td
                      title={`${p.permissions
                        .map((k) => catalog.find((c) => c.code === k)?.name || k)
                        .join("、")}（V${p.version}${
                        canAccounts && Object.values(p.linked_companies ?? {}).length
                          ? `；关联企业：${Object.values(p.linked_companies ?? {}).join("、")}`
                          : ""
                      }）`}
                    >
                      {p.name}
                    </td>
                    <td className="nowrap">{roleNames[p.base_role]}</td>
                    <td>{p.modified_at ? clock.format(new Date(p.modified_at)) : "—"}</td>
                    <td>{p.modified_by ?? "—"}</td>
                    <td className="nowrap">
                      <div className="row-links">
                        <RowLink
                          disabled={busy || !globalScope || p.id === currentProfileId}
                          onClick={() => startRole(p)}
                        >
                          详情
                        </RowLink>
                        <RowLink
                          disabled={busy || !globalScope || p.id === currentProfileId}
                          onClick={() => startRole(p)}
                        >
                          修改
                        </RowLink>
                        {canAccounts && (
                          <RowLink
                            disabled={busy}
                            onClick={() => {
                              if (!canLeave()) return;
                              setView("accounts");
                              queryAccounts({ ...emptyAccountFilters, profile: String(p.id) });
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
            {!listLoading && !visibleRoles.length && (
              <p className="empty">
                {profiles.length ? "没有符合条件的角色" : "暂无自定义角色，现有账号按基础身份授权"}
              </p>
            )}
          </div>
        </section>
      )}
      {canAccounts && (
        <section className="panel" hidden={view === "roles" || showRole}>
          {!showNew && !account && (
            <div className="panel-title">
              <h2>账号管理</h2>
            </div>
          )}
          {!showNew && !account && (
            <QueryBar
              busy={busy}
              searchLabel="查询账号"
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
          {!showNew && !account && (
            <TableToolbar>
              <button
                className="primary"
                aria-label="新建账号"
                disabled={busy}
                onClick={() => {
                  if (canLeave()) {
                    setAccount(null);
                    setShowNew(true);
                  }
                }}
              >
                新增
              </button>
              {!listLoading && (
                <a
                  className="primary export-link"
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
              <h2>
                {showNew ? "新建业务账号" : `${account?.username} · 账号授权`}
              </h2>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => {
                  if (canLeave()) {
                    setAccount(null);
                    setShowNew(false);
                    setNewPassword("");
                  }
                }}
              >
                返回账号列表
              </button>
            </div>
          )}
          {showNew && (
            <form
              className="business-form"
              onSubmit={(e) => {
                e.preventDefault();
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
                  minLength={12}
                  maxLength={200}
                  required
                  autoComplete="new-password"
                />
                <small className="muted">
                  至少12个字符。新账号首次登录必须修改临时密码，改密后重新登录。
                </small>
              </label>
              <label>
                配置角色
                <select
                  aria-label="新建账号角色"
                  value={newRole}
                  required
                  onChange={(e) => {
                    setNewRole(e.target.value);
                    setNewOperator("");
                  }}
                >
                  <option value="">请选择角色</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（{roleNames[p.base_role]}）
                    </option>
                  ))}
                </select>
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
              <DistrictScopeEditor
                label="新建账号"
                disabled={busy}
                value={newScope}
                onChange={setNewScope}
              />
              <button className="outline" disabled={busy || !newRole}>
                创建账号
              </button>
            </form>
          )}
          <div className="table-wrap" hidden={showNew || !!account}>
            <table className="fit-table">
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
                {users.map((u) => {
                  const manageable =
                    u.username !== username &&
                    u.permissions.every((k) => permissions.includes(k));
                  const configure = (enable: boolean) => {
                    setAccount(u);
                    setAccountScope(u.allowed_districts);
                    setChosenRole(u.role_profile_id ? String(u.role_profile_id) : "");
                    setEnabled(enable);
                    setReason("");
                  };
                  return (
                    <tr key={u.id}>
                      <td className="nowrap">{u.username}</td>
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
                      <td>{u.modified_at ? clock.format(new Date(u.modified_at)) : "—"}</td>
                      <td>{u.modified_by ?? "—"}</td>
                      <td className="nowrap">{reviewStates[u.review_state]}</td>
                      <td className="nowrap">
                        <em className={u.enabled ? "green" : "muted"}>{u.enabled ? "启用" : "停用"}</em>
                        {u.must_change_password && <em className="amber">待首次改密</em>}
                        <small className="muted">
                          {u.allowed_districts === null
                            ? "全部区域"
                            : u.allowed_districts.join("、") || "无场站区域"}
                        </small>
                      </td>
                      <td className="nowrap">
                        <div className="row-links">
                          <RowLink
                            label="配置账号权限"
                            disabled={busy || !manageable}
                            onClick={() => configure(u.enabled)}
                          >
                            详情
                          </RowLink>
                          <RowLink
                            disabled={busy || !manageable}
                            onClick={() => {
                              configure(u.enabled);
                              setTimeout(
                                () =>
                                  document
                                    .getElementById("account-password-reset")
                                    ?.scrollIntoView({ block: "start" }),
                                0,
                              );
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
                            onClick={() => configure(!u.enabled)}
                          >
                            {u.enabled ? "停用" : "启用"}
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
          {!showNew && !account && (
            <Pager
              page={page}
              pageSize={20}
              total={total}
              busy={busy}
              onPage={setPage}
              prevLabel="账号上一页"
              nextLabel="账号下一页"
            />
          )}
          {account && (
            <form
              className="business-form"
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await api.edit(account.id, {
                    version: account.version,
                    role_profile_id: Number(chosenRole),
                    enabled,
                    reason,
                    allowed_districts: accountScope,
                  });
                  setAccount(null);
                  await load();
                });
              }}
            >
              <h3>{account.username} · 授权配置</h3>
              <label>
                权限角色
                <select
                  aria-label="账号权限角色"
                  value={chosenRole}
                  required
                  onChange={(e) => setChosenRole(e.target.value)}
                >
                  <option value="">请选择配置角色</option>
                  {profiles
                    .filter((p) => p.base_role === account.role)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                账号启用
                <input
                  aria-label="账号启用"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
              </label>
              <DistrictScopeEditor
                key={account.id}
                label="账号授权"
                disabled={busy}
                value={accountScope}
                onChange={setAccountScope}
              />
              <label>
                变更依据
                <input
                  aria-label="账号权限变更依据"
                  required
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <button
                className="outline"
                disabled={busy || !chosenRole || !reason.trim()}
              >
                保存账号授权
              </button>
              <button
                className="outline"
                type="button"
                onClick={() => {
                  if (canLeave()) setAccount(null);
                }}
              >
                取消账号配置
              </button>
            </form>
          )}
          {account && account.username !== username && (
            <div id="account-password-reset">
            <AdminPasswordReset
              key={`${account.id}:${account.version}`}
              account={account}
              csrf={csrf}
              onChanged={async () => {
                setAccount(null);
                await load();
              }}
            />
            </div>
          )}
        </section>
      )}
    </div>
  );
}
