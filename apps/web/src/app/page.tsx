"use client";
import {
  WorkspaceNavigation,
  AuxiliaryNavigation,
  auxiliaryNavigation,
  contextualNavigation,
  currentNavigationGroup,
  type NavigationItem,
  workspaceMenu,
  workspaceNavigation,
  workspaceDefaults,
  flattenNavigation,
  navigationMatches,
  type AlertWorkspaceView,
} from "../components/workspace-navigation";
import { useWorkspaceRoute } from "../components/use-workspace-route";
import { useWorkspaceSidebar } from "../components/use-workspace-sidebar";
import { AuthIntro } from "../components/auth-shell";
import { PlatformLogo } from "../components/platform-logo";
import { DuplicateTitleMarker } from "../components/ui/duplicate-title";
import { InboxBell, type InboxItem } from "../components/inbox-bell";
import { BusinessViewProvider } from "../components/business-view-context";
import { DashboardOperations } from "../components/dashboard-operations";
import { RegulatorOverview, StationSummary } from "../components/regulator-overview";
import { LoginCaptcha } from "../components/login-captcha";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { loginQuery } from "../lib/login-query";
import { MonitoringWorkspace } from "../components/prototype-read-views";
import { OperatorWorkbench } from "../components/operator-workbench";
import { RuntimePanel } from "../components/runtime-panel";
import { FaultsPanel } from "../components/faults-panel";
import { OrderTimeSlotsPanel } from "../components/order-time-slots-panel";
import { OrderSummaryPanel } from "../components/order-summary-panel";
import { OrdersPanel } from "../components/orders-panel";
import { AuditPanel } from "../components/audit-panel";
import { PhonePanel } from "../components/phone-panel";
import { PasswordPanel } from "../components/password-panel";
import { StationMapPanel } from "../components/station-map-panel";
import Link from "next/link";
import { StaffApplicationsPanel } from "../components/staff-applications-panel";
import { AuthorizationPanel } from "../components/authorization-panel";
import {
  PageRefreshProvider,
  PageRefreshButton,
} from "../components/page-refresh";
import { PermissionProvider } from "../components/permissions";
import { CompanyPanel } from "../components/company-panel";
import { ContentPanel } from "../components/content-panel";
import { StatisticsPanel } from "../components/statistics-panel";
import { HourlyStatistics, PrototypeStatistics } from "../components/statistics-views";
import { AlertAnalysis } from "../components/alert-analysis";
import { AlertEvents } from "../components/alert-events";
import { AlertPanel } from "../components/alert-panel";
import { ProtocolPanel } from "../components/protocol-panel";
import { HazardPanel } from "../components/hazard-panel";
import { InspectionPanel } from "../components/inspection-panel";
import { SubsidyPanel } from "../components/subsidy-panel";
import { RatingPanel } from "../components/rating-panel";
import { StationDirectory } from "../components/station-directory";
import { StationDetail } from "../components/station-detail";
import { SyncPanel } from "../components/sync-panel";
import { ChargingInterfacePanel } from "../components/charging-interface-panel";
import { OperatorPushPanel, RegulatorPushPanel } from "../components/charging-push-panel";
import { ChargingPushRecords } from "../components/charging-push-records";
import { ApplicationPanel } from "../components/application-panel";
import { useCallback, useEffect, useState, useRef, FormEvent } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Eye,
  EyeOff,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
} from "lucide-react";
type Me = ApiSchemas["CurrentUser"];
type Summary = ApiSchemas["DashboardSummary"];
const REMEMBERED_USER_KEY = "ronghub.login.username";
// Keep the view switcher mounted when navigating within these modules.
const persistentViewModules = new Set(["告警中心", "企业告警", "统计分析", "接口接入"]);
const roles: Record<string, string> = {
  regulator: "监管端",
  association: "协会端",
  operator: "运营商端",
};
export default function Home() {
  const [inboxTarget, setInboxTarget] = useState<InboxItem>();
  const [me, setMe] = useState<Me | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null),
    [tab, setTab] = useState("工作台");
  const [alertView, setAlertView] = useState<AlertWorkspaceView>("events");
  const [selectedView, setSelectedView] = useState({ module: "", view: "" });
  const workspaceView =
    (selectedView.module === tab ? selectedView.view : "") ||
    (tab === "权限与账号" && me && !me.permissions.includes("accounts.manage")
      ? "roles"
      : "");
  const [pageRevision, setPageRevision] = useState(0);
  const [pushOperator, setPushOperator] = useState<number>();
  const [stationEntry, setStationEntry] = useState<{
    id: number;
    name: string;
    kind: string;
  } | null>(null);
  const setWorkspaceView = (view: string) =>
    setSelectedView({ module: tab, view });
  const sidebar = useWorkspaceSidebar();
  const navigationGuard = useRef<(() => boolean) | null>(null);
  const registerLeaveGuard = useCallback((guard: (() => boolean) | null) => {
    navigationGuard.current = guard;
  }, []);
  const canManageAlertNotifications =
    me?.role === "regulator" &&
    (me.allowed_districts ?? null) === null &&
    me.permissions.includes("alerts.notifications");
  const allowedModules = useRef<string[]>([]);
  const allowedViews = useRef<Record<string, string[]>>({});
  let defaultModule = "工作台";
  if (me?.permissions.includes("stations.read")) {
    if (me.role === "regulator") defaultModule = "全域地图";
    if (me.role === "association") defaultModule = "场站台账";
  }
  const [detailId, setDetailId] = useState<number | null>(null);
  const detailOrigin = useRef<{ opener: HTMLButtonElement; scrollY: number } | null>(null);
  useWorkspaceRoute({
    identity: loading || me?.must_change_password ? undefined : me?.username,
    defaultModule,
    tab,
    alertView,
    view: workspaceView,
    allowedViews,
    canManageAlertNotifications,
    allowed: allowedModules,
    guard: navigationGuard,
    onRestore: (target, alert, view) => {
      setDetailId(null);
      detailOrigin.current = null;
      setStationEntry(null);
      setInboxTarget(undefined);
      setTab(target);
      setAlertView(alert);
      setSelectedView({ module: target, view });
      if (target !== tab || !persistentViewModules.has(target))
        setPageRevision((value) => value + 1);
      sidebar.closeDrawer(sidebar.drawerOpen ? "page" : undefined);
    },
  });
  const loadSequence = useRef(0);
  const [busy, setBusy] = useState(false),
    [initialUsername, setInitialUsername] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [loginSearch, setLoginSearch] = useState("");
  const [rememberUser, setRememberUser] = useState(false);
  useEffect(() => {
    if (loading || me) return;
    const params = new URLSearchParams(window.location.search);
    const search = loginQuery(params);
    setLoginSearch(search);
    if (params.has("entry")) {
      window.history.replaceState(window.history.state, "", `/${search}`);
    }
  }, [loading, me]);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(REMEMBERED_USER_KEY);
      if (saved) {
        setInitialUsername(saved);
        setRememberUser(true);
      }
    } catch {
      // Storage may be unavailable; the account field simply starts empty.
    }
  }, []);
  const loadSummary = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const { data, error, response } = await typedApi.GET("/api/v1/dashboard", {
      cache: "no-store",
    });
    if (sequence !== loadSequence.current) return;
    if (response.status === 401) throw new Error("会话已失效，请重新登录");
    if (!data) throw new Error(apiError(error, "业务数据加载失败，请重试"));
    setSummary(data);
  }, []);
  useEffect(() => {
    const expired = () => {
      ++loadSequence.current;
      sidebar.closeDrawer();
      setMe(null);
      setDetailId(null);
      setStationEntry(null);
      setSummary(null);
      setPasswordVisible(false);
      setTab("工作台");
      setError("会话已失效，请重新登录");
    };
    window.addEventListener("ronghub:session-expired", expired);
    return () => window.removeEventListener("ronghub:session-expired", expired);
  }, [sidebar.closeDrawer]);
  useEffect(() => {
    typedApi
      .GET("/api/v1/auth/me", { cache: "no-store" })
      .then(async ({ data: actor, response }) => {
        if (actor) {
          setMe(actor);
          if (!actor.must_change_password) await loadSummary();
        } else if (response.status !== 401) throw new Error("服务暂不可用");
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [loadSummary]);
  const [captcha, setCaptcha] = useState<ApiSchemas["LoginCaptcha"] | null>(
    null,
  );
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [captchaRefresh, setCaptchaRefresh] = useState(0);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("ronghub:recovery-result");
      sessionStorage.removeItem("ronghub:recovery-result");
      if (!raw) return;
      const result: unknown = JSON.parse(raw);
      if (
        result &&
        typeof result === "object" &&
        "expires" in result &&
        typeof result.expires === "number" &&
        result.expires > Date.now()
      ) {
        if (
          "account" in result &&
          typeof result.account === "string" &&
          result.account.length <= 100
        )
          setInitialUsername(result.account);
        setAuthNotice("密码已重置，全部设备已退出。请使用新密码重新登录。");
      }
    } catch {
      /* Ignore invalid local navigation state; never store a password. */
    }
  }, []);
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Password managers can fill the form without firing React change events.
    const fields = new FormData(e.currentTarget);
    const username = String(fields.get("username") ?? "");
    const password = String(fields.get("password") ?? "");
    setBusy(true);
    setError("");
    try {
      const result = await typedApi.POST("/api/v1/auth/login", {
        body: {
          username,
          password,
          captcha_id: captcha?.captcha_id ?? "",
          captcha_answer: captchaAnswer,
        },
      });
      if (!result.data) throw new Error(apiError(result.error, "登录失败"));
      const identity = await typedApi.GET("/api/v1/auth/me", {
        cache: "no-store",
      });
      const actor = identity.data;
      if (!actor)
        throw new Error(apiError(identity.error, "登录身份读取失败，请重试"));
      try {
        if (rememberUser) window.localStorage.setItem(REMEMBERED_USER_KEY, username);
        else window.localStorage.removeItem(REMEMBERED_USER_KEY);
      } catch {
        // Ignore unavailable storage.
      }
      setInitialUsername(username);
      setMe(actor);
      setPasswordVisible(false);
      setAuthNotice("");
      if (!actor.must_change_password) await loadSummary();
    } catch (e) {
      setError(e instanceof Error ? e.message : "请求失败");
      setCaptchaRefresh((v) => v + 1);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    const { response: r } = await typedApi.POST("/api/v1/auth/logout", {
      headers: { "x-csrf-token": me?.csrf_token || "" },
    });
    if (r.ok) {
      ++loadSequence.current;
      sidebar.closeDrawer();
      setMe(null);
      setDetailId(null);
      setStationEntry(null);
      setSummary(null);
      if (!rememberUser) setInitialUsername("");
      setTab("工作台");
      window.history.replaceState(window.history.state, "", "/");
    } else setError("退出失败，请重试");
  }
  if (loading) return <main className="center">正在连接平台…</main>;
  if (!me)
    return (
      <main className="login auth-layout account-login">
        <AuthIntro />
        <section className="login-form" aria-labelledby="account-login-title">
          <form method="post" onSubmit={login}>
            <div className="login-heading">
              <h1 id="account-login-title">账号登录</h1>
              <p>使用平台账号登录，进入对应工作台。</p>
            </div>
            {new URLSearchParams(loginSearch).get("service") === "publications" && (
              <p className="login-entry-note" role="status">站点公示需登录后查看。</p>
            )}
            {authNotice && <p className="login-entry-note" role="status">{authNotice}</p>}
            <label>
              账号
              <input
                name="username"
                autoComplete="username"
                defaultValue={initialUsername}
                required
                placeholder="请输入账号"
              />
            </label>
            <div className="login-password">
              <label htmlFor="login-password">密码</label>
              <div className="login-password-control">
                <input
                  id="login-password"
                  name="password"
                  autoComplete="current-password"
                  type={passwordVisible ? "text" : "password"}
                  required
                  placeholder="请输入密码"
                />
                <button
                  type="button"
                  className="login-password-toggle"
                  onClick={() => setPasswordVisible((visible) => !visible)}
                  aria-label={passwordVisible ? "隐藏密码" : "显示密码"}
                  title={passwordVisible ? "隐藏密码" : "显示密码"}
                >
                  {passwordVisible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </div>
            <LoginCaptcha
              value={captcha}
              onReady={setCaptcha}
              answer={captchaAnswer}
              onAnswer={setCaptchaAnswer}
              refreshKey={captchaRefresh}
              busy={busy}
              inline
            />
            <div className="login-options">
              <label className="login-remember">
                <input
                  type="checkbox"
                  checked={rememberUser}
                  onChange={(e) => setRememberUser(e.target.checked)}
                />
                记住账号
              </label>
              <Link href={`/recover${loginSearch}`}>忘记密码？</Link>
            </div>
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            <button className="primary" disabled={busy || !captcha}>
              {busy ? "正在登录…" : "登录平台"}
            </button>
            <Link className="login-sms-link" href={`/sms-login${loginSearch}`}>
              短信验证码登录
            </Link>
            <nav className="login-secondary-links" aria-label="账号申请与资讯门户">
              <Link href="/register">申请注册运营商账号</Link>
              <Link href="/staff-register">申请工作人员账号</Link>
              <Link href="/portal">返回资讯门户</Link>
            </nav>
          </form>
        </section>
      </main>
    );
  const securityChanged = (message: string) => {
    ++loadSequence.current;
    setMe(null);
    setDetailId(null);
    setStationEntry(null);
    setSummary(null);
    setPasswordVisible(false);
    setTab("工作台");
    setError("");
    setAuthNotice(message);
  };
  const passwordChanged = () =>
    securityChanged("密码已更新，请使用新密码重新登录。");
  if (me.must_change_password)
    return (
      <main className="content">
        <PasswordPanel
          csrf={me.csrf_token}
          minLength={me.password_min_length ?? 12}
          required
          onChanged={passwordChanged}
        />
        <button className="outline" onClick={logout}>
          退出临时登录
        </button>
      </main>
    );
  const geographicScope = me.allowed_districts ?? null;
  const has = (cap: string) => me.permissions.includes(cap);
  const menu = workspaceMenu(me.role, me.permissions, geographicScope === null);
  allowedModules.current = menu;
  const navigation = workspaceNavigation(menu, me.role, me.permissions);
  const auxiliary = auxiliaryNavigation(menu, me.role, me.permissions);
  const contextual = contextualNavigation(
    menu,
    me.role,
    me.permissions,
    canManageAlertNotifications,
  );
  const allNavigation = [
    ...flattenNavigation(navigation),
    ...auxiliary,
    ...contextual,
  ];
  const stationLedger = allNavigation.find((item) => item.tab === "场站台账");
  const stationRatingResults = allNavigation.find(
    (item) => ["星级查看", "星级评价"].includes(item.tab) && item.view === "results",
  );
  allowedViews.current = Object.fromEntries(
    menu.map((module) => [
      module,
      [
        ...new Set(
          allNavigation
            .filter((item) => item.tab === module)
            .flatMap((item) => [item.view ?? "", ...(item.matchViews ?? [])]),
        ),
      ],
    ]),
  );
  if (me.role !== "regulator" && menu.includes("统计分析"))
    allowedViews.current["统计分析"].push(
      "energy",
      "district",
      "operator",
      "power",
      ...(me.role === "operator" ? ["utilization"] : []),
    );
  const internalViews: Record<string, string[]> = {
    场站申请: [
      "all",
      "progress",
      "access",
      "acceptance",
      "commission",
      "decommission",
      "change",
    ],
    人员账号申请: ["pending"],
    巡检督办: [
      "tasks",
      ...(has("inspections.assign") ? ["plans", "quick"] : []),
    ],
    补贴管理: [
      "claims",
      "policies",
      "energy",
      "statistics",
      "statistics.operator",
      "statistics.station",
      "statistics.detail",
    ],
    补贴申报: [
      "claims",
      "records",
      "policies",
      "energy",
      "statistics",
      ...(has("subsidy.create") ? ["annual"] : []),
    ],
    星级评价: [
      "applications",
      "standards",
      "publications",
      "process",
      "results",
      "collaboration",
      ...(has("statistics.read") && has("stations.read") ? ["data"] : []),
    ],
    数据同步: ["interfaces", "push-channels", "push-records"],
    接口接入: ["push", "push-records"],
    告警中心: ["", "station_metric", "device_charging"],
    公告与通知: [
      "all",
      "information",
      "notice",
      ...(has("content.manage") ? ["protocol"] : []),
    ],
  };
  for (const [module, views] of Object.entries(internalViews))
    if (menu.includes(module))
      allowedViews.current[module] = [
        ...new Set([...(allowedViews.current[module] ?? []), ...views]),
      ];
  if (has("content.manage"))
    allowedViews.current["公告与通知"] = [
      ...(allowedViews.current["公告与通知"] ?? []),
      "protocol",
    ];
  function openStationDetail(id: number, opener: HTMLButtonElement) {
    detailOrigin.current = { opener, scrollY: window.scrollY };
    setDetailId(id);
  }
  function closeStationDetail() {
    const origin = detailOrigin.current;
    detailOrigin.current = null;
    setDetailId(null);
    if (origin) {
      requestAnimationFrame(() => {
        if (!origin.opener.isConnected) return;
        origin.opener.focus({ preventScroll: true });
        window.scrollTo(0, origin.scrollY);
      });
    }
  }
  function navigateWorkspace(
    item: NavigationItem,
    station: typeof stationEntry = null,
    notification?: InboxItem,
  ) {
    if (
      !notification && item.tab === tab &&
      (item.view ?? "") === workspaceView &&
      (item.alertView ?? "events") === alertView
    ) {
      if (detailId !== null) closeStationDetail();
      sidebar.closeDrawer(sidebar.drawerOpen ? "page" : undefined);
      return;
    }
    if (navigationGuard.current && !navigationGuard.current()) return false;
    setDetailId(null);
    detailOrigin.current = null;
    setStationEntry(station);
    setInboxTarget(notification);
    const params = new URLSearchParams({ module: item.tab });
    if (item.view) params.set("view", item.view);
    if (item.alertView && item.alertView !== "events")
      params.set("alert", item.alertView);
    const href = `/?${params}`;
    if (window.location.pathname + window.location.search !== href)
      window.history.pushState(null, "", href);
    if (notification || item.tab !== tab || !persistentViewModules.has(tab))
      setPageRevision((value) => value + 1);
    setSelectedView({ module: item.tab, view: item.view ?? "" });
    setTab(item.tab);
    setAlertView(item.alertView ?? "events");
    sidebar.closeDrawer(sidebar.drawerOpen ? "page" : undefined);
  }
  function openNotification(notification: InboxItem) {
    const operator = me?.role === "operator";
    const routes: Record<InboxItem["target"], NavigationItem> = {
      staff: { tab: "人员账号申请", label: "人员账号待审", view: "pending" },
      registration: { tab: "企业台账", label: "场站运营商管理" },
      charging_interface: operator
        ? { tab: "接口接入", label: "接口配置" }
        : { tab: "数据同步", label: "场站数据同步", view: "interfaces" },
      charging_push: operator
        ? { tab: "接口接入", label: "接口配置", view: "push" }
        : { tab: "数据同步", label: "推送接入记录", view: "push-channels" },
      application: {
        tab: "场站申请", label: "场站申请",
        view: !operator && ["commission", "decommission"].includes(notification.application_kind || "")
          ? "commission" : "all",
      },
      subsidy: { tab: operator ? "补贴申报" : "补贴管理", label: "补贴申请记录", view: "claims" },
      rating: {
        tab: operator ? "星级申报" : (me?.role === "association" ? "星级评价" : "星级查看"),
        label: "星级申报", view: "applications",
      },
      inspection: { tab: operator ? "整改任务" : "巡检督办", label: "巡检任务", view: "tasks" },
      hazard: { tab: "隐患督办", label: "隐患督办" },
      alert: { tab: "告警中心", label: "告警数据", alertView: "events" },
      notice: { tab: "公告与通知", label: "通知", view: "notice" },
      staff_account: { tab: "账号安全", label: "账号安全" },
      enterprise_account: { tab: "账号安全", label: "账号安全" },
    };
    const route = routes[notification.target];
    return menu.includes(route.tab) && navigateWorkspace(route, null, notification) !== false;
  }
  const currentItem = [...allNavigation]
    .reverse()
    .find((item) => navigationMatches(item, tab, alertView, workspaceView));
  const currentGroup = currentNavigationGroup(
    navigation,
    tab,
    alertView,
    workspaceView,
  );
  const relatedActions = contextual.filter((entry) => {
    if (entry.tab !== tab) return false;
    if (tab === "告警中心") return entry.alertView !== alertView;
    if (tab === "运行状态" || tab === "故障分析") return !workspaceView;
    if (tab === "统计分析") return workspaceView === "utilization";
    if (entry.view === "applications.publication")
      return workspaceView === "results";
    if (tab === "补贴管理") return workspaceView === "energy";
    if (tab === "补贴申报" && workspaceView.startsWith("energy"))
      return entry.view?.startsWith("energy") && entry.view !== workspaceView;
    return (
      (!workspaceView || workspaceView === workspaceDefaults[tab]) &&
      (tab !== "补贴申报" || entry.view !== "annual")
    );
  });
  const parentView =
    me.role === "regulator" && tab === "运行状态" && workspaceView === "history"
      ? { tab, label: "返回动态监控" }
      : me.role === "regulator" &&
          tab === "故障分析" &&
          workspaceView === "events"
        ? { tab, label: "返回告警分析" }
        : tab === "统计分析" && workspaceView === "runtime"
          ? { tab, view: "utilization", label: "返回利用率统计" }
          : tab === "补贴管理" && workspaceView === "energy.device"
            ? { tab, view: "energy", label: "返回电量数据" }
            : tab === "星级评价" && workspaceView === "applications.publication"
              ? { tab, view: "results", label: "返回评价结果管理" }
              : tab === "补贴申报" &&
                  ["statistics", "energy", "energy.daily"].includes(
                    workspaceView,
                  )
                ? { tab, view: "claims", label: "返回补贴申请管理" }
                : undefined;
  const moduleTitle = currentItem?.label ?? (tab === "工作台" ? "运营总览" : tab);
  const pageTitle = detailId === null ? moduleTitle : "场站详情";
  const sidebarAction = sidebar.collapsed ? "展开侧边栏" : "收起侧边栏";
  return (
    <PageRefreshProvider>
      <PermissionProvider
        permissions={me.permissions}
        allowedDistricts={geographicScope}
      >
        <div
          className={`shell prototype-workspace${sidebar.drawerOpen ? " navigation-open" : ""}${sidebar.collapsed ? " sidebar-collapsed" : ""}`}
        >
          <aside
            id="workspace-sidebar"
            ref={sidebar.sidebar}
            className="workspace-sidebar"
            aria-label="功能导航"
          >
            <div className="brand">
              <PlatformLogo size={48} />
              <div>
                充电监管平台<small>福州市 · {roles[me.role]}</small>
              </div>
            </div>
            <p className="side-sub">福州市充电监管平台</p>
            <div className="role-label">
              {roles[me.role]}
              {geographicScope !== null && (
                <p>授权区域：{geographicScope!.join("、") || "无场站区域"}</p>
              )}
            </div>
            <WorkspaceNavigation
              groups={navigation}
              activeGroup={currentGroup?.label}
              tab={tab}
              alertView={alertView}
              view={workspaceView}
              collapsed={sidebar.collapsed}
              onExpand={() => sidebar.setCollapsed(false)}
              onNavigate={(item) => {
                const result = navigateWorkspace(item);
                if (result !== false && sidebar.collapsed) sidebar.closeDrawer("page");
                return result;
              }}
            />
            <div className="side-bottom">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>{roles[me.role]} · 授权业务空间</span>
            </div>
          </aside>
          {sidebar.drawerOpen && (
            <div
              className="workspace-navigation-backdrop"
              aria-hidden="true"
              onClick={() => sidebar.closeDrawer("toggle")}
            />
          )}
          <div className="workspace">
            <header>
              <nav className="workspace-breadcrumb" aria-label="当前位置">
                <button
                  type="button"
                  className="icon-button sidebar-toggle navigation-desktop-toggle"
                  aria-label={sidebarAction}
                  title={sidebarAction}
                  aria-controls="workspace-sidebar"
                  aria-expanded={!sidebar.collapsed}
                  onClick={() => sidebar.setCollapsed(!sidebar.collapsed)}
                >
                  {sidebar.collapsed
                    ? <PanelLeftOpen size={19} aria-hidden="true" />
                    : <PanelLeftClose size={19} aria-hidden="true" />}
                </button>
                <button
                  ref={sidebar.drawerToggle}
                  type="button"
                  className="icon-button sidebar-toggle navigation-mobile-toggle"
                  aria-label="展开或收起功能导航"
                  title={sidebar.drawerOpen ? "收起侧边栏" : "展开侧边栏"}
                  aria-controls="workspace-sidebar"
                  aria-expanded={sidebar.drawerOpen}
                  onClick={sidebar.toggleDrawer}
                >
                  {sidebar.drawerOpen
                    ? <PanelLeftClose size={19} aria-hidden="true" />
                    : <PanelLeftOpen size={19} aria-hidden="true" />}
                </button>
                <span>{roles[me.role]}</span>
                <ChevronRight size={14} aria-hidden="true" />
                {currentGroup && currentGroup.label !== moduleTitle && (
                  <>
                    <span>{currentGroup.label}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </>
                )}
                {detailId !== null && (
                  <>
                    <span>{moduleTitle}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </>
                )}
                <h1
                  ref={sidebar.pageTitle}
                  id="workspace-page-title"
                  tabIndex={-1}
                  aria-current="page"
                  title={pageTitle}
                >
                  {pageTitle}
                </h1>
              </nav>
              <div>
                <AuxiliaryNavigation
                  items={[...relatedActions, ...auxiliary]}
                  onNavigate={navigateWorkspace}
                />
                <PageRefreshButton
                  variant="icon"
                  scope={tab}
                  onRefresh={async () => {
                    setError("");
                    await loadSummary();
                  }}
                />
                <InboxBell key={me.username} csrf={me.csrf_token} onNavigate={openNotification} />
                <b>{me.username}</b>
                <button onClick={logout} aria-label="退出登录">
                  <LogOut size={17} />
                </button>
              </div>
            </header>
            <main
              className="content"
              aria-labelledby="workspace-page-title"
              hidden={detailId !== null}
              inert={sidebar.drawerOpen}
            >
              <DuplicateTitleMarker title={moduleTitle} />
              {parentView && (
                <div className="workspace-page-actions">
                  <button
                    type="button"
                    className="outline"
                    onClick={() => navigateWorkspace(parentView)}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    {parentView.label}
                  </button>
                </div>
              )}
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              {tab === "工作台" && summary && me.role === "regulator" && (
                <RegulatorOverview
                  summary={summary}
                  onOpen={(target, view) => {
                    const entry = allNavigation.find((item) => item.label === target);
                    if (entry) navigateWorkspace({ ...entry, view });
                  }}
                />
              )}
              {tab === "工作台" && summary && me.role === "association" && (
                <section className="workbench-pending" aria-label="待处理事项">
                  <h2>协会评审工作台</h2>
                  <div className="action-row">
                    {(
                      ([
                          [
                            "企业申报管理",
                            "待评审",
                            summary.rating_pending,
                            "applications.pending",
                          ],
                          [
                            "待公示申报",
                            "待公示",
                            summary.rating_reviewed,
                            "applications.publication",
                          ],
                        ] as const)
                    ).map(([target, label, count, view]) => {
                      const entry = allNavigation.find(
                        (entry) => entry.label === target,
                      );
                      return (
                        entry && (
                          <button
                            type="button"
                            key={target}
                            className="outline"
                            aria-label={label}
                            onClick={() =>
                              navigateWorkspace({ ...entry, view })
                            }
                          >
                            {label}
                            <strong>{count ?? "—"}</strong>
                            <ChevronRight size={14} />
                          </button>
                        )
                      );
                    })}
                  </div>
                </section>
              )}
              {tab === "工作台" &&
                summary &&
                me.role === "operator" &&
                (workspaceView === "operations" ? (
                  <DashboardOperations />
                ) : (
                  <OperatorWorkbench
                    onNavigate={navigateWorkspace}
                    onOpenStation={openStationDetail}
                  />
                ))}
              <BusinessViewProvider
                key={pageRevision}
                view={workspaceView}
                setView={setWorkspaceView}
                inboxTarget={inboxTarget}
                sidebar={
                  (me.role === "regulator" &&
                    ["星级查看", "统计分析", "权限与账号"].includes(tab)) ||
                  (me.role === "association" && tab === "星级评价") ||
                  (me.role === "operator" &&
                    ["星级申报", "补贴申报"].includes(tab))
                }
              >
                {tab === "人员账号申请" ? (
                  <StaffApplicationsPanel
                    initialStatus={workspaceView === "pending" ? "pending" : ""}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : tab === "账号安全" ? (
                  <div className="business-stack">
                    <PhonePanel
                      csrf={me.csrf_token}
                      onBound={() =>
                        securityChanged(
                          "手机号已完成模拟验证绑定，请重新登录。",
                        )
                      }
                    />
                    <PasswordPanel
                      csrf={me.csrf_token}
                      minLength={me.password_min_length ?? 12}
                      required={false}
                      onChanged={passwordChanged}
                    />
                  </div>
                ) : ["全域地图", "场站地图"].includes(tab) ? (
                  <StationMapPanel
                    onViewRating={stationRatingResults ? (point) => {
                      navigateWorkspace(stationRatingResults, { id: point.id, name: point.name, kind: "rating" });
                    } : undefined}
                    onViewLedger={stationLedger ? (point) => {
                      if (navigateWorkspace(stationLedger) !== false) setDetailId(point.id);
                    } : undefined}
                    supervisionOverview={
                      (me.role === "association" && tab === "场站地图") ||
                      (me.role === "regulator" && tab === "全域地图")
                    }
                  />
                ) : tab === "运行状态" ? (
                  me.role === "regulator" && workspaceView !== "history" ? (
                    <MonitoringWorkspace />
                  ) : (
                    <RuntimePanel />
                  )
                ) : tab === "故障分析" ? (
                  me.role === "regulator" && workspaceView !== "events" ? (
                    <AlertAnalysis onOpenEvents={() => navigateWorkspace({ tab: "告警中心", label: "告警数据", alertView: "events" })} />
                  ) : (
                    <FaultsPanel />
                  )
                ) : tab === "充电时段" ? (
                  me.role === "regulator" ? (
                    <HourlyStatistics />
                  ) : (
                    <OrderTimeSlotsPanel />
                  )
                ) : tab === "订单汇总" ? (
                  <OrderSummaryPanel />
                ) : tab === "充电订单" ? (
                  <OrdersPanel />
                ) : tab === "操作日志" ? (
                  <AuditPanel />
                ) : tab === "权限与账号" ? (
                  <AuthorizationPanel
                    csrf={me.csrf_token}
                    username={me.username}
                    currentProfileId={me.role_profile_id}
                    permissions={me.permissions}
                    passwordMinLength={me.password_min_length ?? 12}
                    onOpenPendingAccounts={
                      menu.includes("人员账号申请")
                        ? () => {
                            navigateWorkspace({
                              label: "人员账号待审",
                              tab: "人员账号申请",
                              view: "pending",
                            });
                          }
                        : undefined
                    }
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : ["企业台账", "企业资料"].includes(tab) ? (
                  <CompanyPanel
                    role={me.role}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : tab === "公告与通知" ? (
                  <ContentPanel
                    role={me.role}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : tab === "监管协议" ? (
                  <ProtocolPanel />
                ) : tab === "统计分析" ? (
                  me.role === "regulator" &&
                  ["district", "operator", "utilization", "energy", "power"].includes(
                    workspaceView || "energy",
                  ) ? (
                    <PrototypeStatistics view={workspaceView || "energy"} />
                  ) : (
                    <StatisticsPanel role={me.role} />
                  )
                ) : tab === "告警中心" && me.role === "regulator" ? (
                  // Both stay mounted so drafts in either survive switching views.
                  <>
                    <div hidden={alertView !== "events"}>
                      <AlertEvents
                        csrf={me.csrf_token}
                        registerLeaveGuard={registerLeaveGuard}
                        active={alertView === "events"}
                      />
                    </div>
                    <div hidden={alertView === "events"}>
                      <AlertPanel
                        role={me.role}
                        csrf={me.csrf_token}
                        // While 告警数据 shows, park the configuration panel on its rules view.
                        view={alertView === "events" ? "rules" : alertView}
                        eventsElsewhere
                        onViewChange={(view) => {
                          setAlertView(view);
                          setWorkspaceView("");
                        }}
                        registerLeaveGuard={registerLeaveGuard}
                      />
                    </div>
                  </>
                ) : ["告警中心", "企业告警"].includes(tab) ? (
                  <AlertPanel
                    role={me.role}
                    csrf={me.csrf_token}
                    view={alertView}
                    onViewChange={(view) => {
                      setAlertView(view);
                      setWorkspaceView("");
                    }}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : tab === "隐患督办" ? (
                  <HazardPanel
                    role={me.role}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : ["巡检督办", "整改任务"].includes(tab) ? (
                  <InspectionPanel
                    role={me.role}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                  />
                ) : tab.startsWith("补贴") ? (
                  <SubsidyPanel
                    registerLeaveGuard={registerLeaveGuard}
                    role={me.role}
                    csrf={me.csrf_token}
                    onChanged={() => {
                      loadSummary().catch((e) => setError(e.message));
                    }}
                  />
                ) : tab.startsWith("星级") ? (
                  <RatingPanel
                    initialStation={
                      stationEntry?.kind === "rating" ? stationEntry : undefined
                    }
                    registerLeaveGuard={registerLeaveGuard}
                    role={me.role}
                    csrf={me.csrf_token}
                    onOpenStation={openStationDetail}
                    onChanged={() => {
                      loadSummary().catch((e) => setError(e.message));
                    }}
                  />
                ) : tab === "数据同步" ? (
                  workspaceView === "push-records" ? (
                    <ChargingPushRecords
                      review csrf={me.csrf_token} initialOperator={pushOperator}
                      onBack={() => navigateWorkspace({ tab, label: "场站数据同步" })}
                    />
                  ) : workspaceView === "push-channels" ? (
                    <div className="business-stack">
                      <div className="action-row charging-mode-actions">
                        <button className="outline" onClick={() => navigateWorkspace({ tab, label: "场站数据同步" })}>同步任务</button>
                        <button className="outline" onClick={() => navigateWorkspace({ tab, label: "场站数据同步", view: "interfaces" })}>拉取接入记录</button>
                      </div>
                      <RegulatorPushPanel csrf={me.csrf_token} onRecords={(id) => {
                        setPushOperator(id);
                        navigateWorkspace({ tab, label: "推送记录", view: "push-records" });
                      }} />
                    </div>
                  ) : workspaceView === "interfaces" ? (
                    <div className="business-stack">
                      <div className="action-row charging-mode-actions">
                        <button className="outline" onClick={() => navigateWorkspace({ tab, label: "推送接入记录", view: "push-channels" })}>推送接入记录</button>
                      </div>
                    <ChargingInterfacePanel
                      csrf={me.csrf_token}
                      review
                      onBack={() => navigateWorkspace({ tab, label: "场站数据同步" })}
                    />
                    </div>
                  ) : (
                    <SyncPanel
                      csrf={me.csrf_token}
                      onOpenInterfaces={() =>
                        navigateWorkspace({ tab, label: "场站数据同步", view: "interfaces" })
                      }
                      onOpenPush={() => navigateWorkspace({ tab, label: "推送接入记录", view: "push-channels" })}
                      onOpenPushRecords={() => {
                        setPushOperator(undefined);
                        navigateWorkspace({ tab, label: "推送记录", view: "push-records" });
                      }}
                    />
                  )
                ) : tab === "接口接入" ? (
                  workspaceView === "push-records" ? (
                    <ChargingPushRecords
                      review={false} csrf={me.csrf_token}
                      onBack={() => navigateWorkspace({ tab, label: "接口配置", view: "push" })}
                    />
                  ) : (
                    <div className="business-stack charging-configuration">
                      <div
                        className="tab-strip"
                        role="group"
                        aria-label="接入方式"
                        onKeyDown={(event) => {
                          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                          event.preventDefault();
                          // Only Enter or Space should switch away from an open form.
                          event.currentTarget
                            .querySelector<HTMLButtonElement>("button:not(:focus)")
                            ?.focus();
                        }}
                      >
                        {([["", "主动拉取"], ["push", "主动推送"]] as const).map(([view, label]) => (
                          <button
                            key={view}
                            type="button"
                            aria-pressed={workspaceView === view}
                            onClick={() => navigateWorkspace({ tab, label: "接口配置", view })}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {workspaceView === "push" ? (
                        <OperatorPushPanel
                          csrf={me.csrf_token}
                          onRecords={() => navigateWorkspace({ tab, label: "推送记录", view: "push-records" })}
                        />
                      ) : (
                        <ChargingInterfacePanel csrf={me.csrf_token} review={false} />
                      )}
                    </div>
                  )
                ) : tab === "场站申请" ? (
                  <ApplicationPanel
                    initialStation={
                      stationEntry?.kind !== "rating"
                        ? (stationEntry ?? undefined)
                        : undefined
                    }
                    role={me.role}
                    username={me.username}
                    csrf={me.csrf_token}
                    registerLeaveGuard={registerLeaveGuard}
                    onOpenStation={openStationDetail}
                    onOpenInterface={
                      me.role === "operator" && menu.includes("接口接入")
                        ? () => navigateWorkspace({ tab: "接口接入", label: "接口配置" })
                        : undefined
                    }
                    onBackToAccess={() =>
                      navigateWorkspace({ tab: "场站申请", label: "接入管理", view: "all" })
                    }
                  />
                ) : tab === "场站汇总" ? (
                  <StationSummary />
                ) : tab === "场站台账" ||
                  (tab === "工作台" &&
                    me.role === "association" &&
                    has("stations.read")) ? (
                  <StationDirectory
                    onOpen={openStationDetail}
                    multidimensional={tab === "场站台账"}
                    csrf={me.csrf_token}
                    actionMode={
                      me.role === "operator"
                        ? "operator"
                        : me.role === "regulator" && tab === "场站台账"
                          ? "ledger"
                          : undefined
                    }
                    onApplication={
                      me.role === "regulator"
                        ? (id, name, kind) => {
                            const view = ["commission", "decommission"].includes(kind)
                              ? "commission"
                              : "all";
                            const item = allNavigation.find(
                              (entry) => entry.tab === "场站申请" && entry.view === view,
                            );
                            if (item) navigateWorkspace(item, { id, name, kind });
                          }
                        : me.role === "operator"
                        ? (id, name, kind) => {
                            const item = allNavigation.find((entry) =>
                              kind === "rating"
                                ? entry.tab === "星级申报" &&
                                  entry.view === "create"
                                : entry.tab === "场站申请" &&
                                  entry.view === "all",
                            );
                            if (item)
                              navigateWorkspace(item, { id, name, kind });
                          }
                        : undefined
                    }
                  />
                ) : null}
              </BusinessViewProvider>
              <p className="footer">福州市充电监管平台 · 场站服务与行业协同</p>
            </main>
            {detailId !== null && (
              <main className="content" aria-labelledby="workspace-page-title" inert={sidebar.drawerOpen}>
                <StationDetail
                  key={detailId}
                  stationId={detailId}
                  onClose={closeStationDetail}
                />
                <p className="footer">福州市充电监管平台 · 场站服务与行业协同</p>
              </main>
            )}
          </div>
        </div>
      </PermissionProvider>
    </PageRefreshProvider>
  );
}
