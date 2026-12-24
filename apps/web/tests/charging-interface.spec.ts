import { expect, test } from "@playwright/test";
import type { ApiSchemas } from "../src/lib/typed-api";

const previous = {
  service_origin: "http://supplier.example.test:8080",
  client_operator_id: "CLIENT001",
  upstream_operator_id: "UPSTRM001",
  last_success_at: "2026-01-02T01:32:00Z",
  inventory: {
    districts: ["鼓楼区", "台江区"],
    stations: 5,
    equipment: 8,
    connectors: 16,
  },
};
const own: ApiSchemas["OwnInterface"] = {
  operator_name: "测试运营商",
  submission_enabled: true,
  pull_available: false,
  interface: null,
};
const pilot = {
  operator_name: own.operator_name,
  operator_id: 1,
  status: "pilot",
  version: 0,
  service_origin: previous.service_origin,
  client_operator_id: previous.client_operator_id,
  upstream_operator_id: previous.upstream_operator_id,
  authorized_districts: ["鼓楼区"],
  credentials_saved: true,
  destination_ready: false,
} satisfies ApiSchemas["InterfaceStatus"];
const operator = {
  role: "operator",
  operator_id: 1,
  username: "operator_a",
  allowed_districts: null,
  permissions: ["applications.read", "applications.submit", "stations.read"],
  csrf_token: "test",
  must_change_password: false,
  role_profile_id: null,
  password_min_length: 12,
  demo_mode: true,
} satisfies ApiSchemas["CurrentUser"];
const url = "/?module=" + encodeURIComponent("接口接入");

test.beforeEach(async ({ page }) => {
  // The shell can request its default dashboard before resolving the deep link.
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ json: operator }),
  );
  await page.route("**/api/v1/dashboard", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.route("**/api/v1/inbox/count", (route) =>
    route.fulfill({ json: { count: 0 } }),
  );
  await page.route("**/api/v1/charging-push/me", (route) =>
    route.fulfill({
      json: {
        operator_name: own.operator_name,
        submission_enabled: true,
        channel: null,
      },
    }),
  );
});

test("the old combined link opens pull and the two configuration views stay separate", async ({
  page,
}, info) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: { ...own, previous_pull: previous } }),
  );
  await page.goto(url + "&view=both");
  const modes = page.getByRole("group", { name: "接入方式" });
  const pullTab = modes.getByRole("button", { name: "主动拉取" });
  const pushTab = modes.getByRole("button", { name: "主动推送" });
  const pull = page.getByRole("region", { name: "接口配置", exact: true });
  const push = page.getByRole("region", { name: "主动推送配置" });
  await expect(modes.getByRole("button")).toHaveText(["主动拉取", "主动推送"]);
  await expect(pullTab).toHaveAttribute("aria-pressed", "true");
  await expect(pullTab).toHaveCSS("border-bottom-width", "2px");
  await expect(pullTab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(pushTab).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(url);
  await expect(pull.getByText(previous.service_origin)).toBeVisible();
  await expect(push).toHaveCount(0);
  await page
    .locator(".business-stack")
    .filter({ has: modes })
    .screenshot({
      path: info.outputPath("pull-tabs.png"),
    });
  await pullTab.press("ArrowRight");
  await expect(pushTab).toBeFocused();
  await expect(pullTab).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url + "&view=push");
  await expect(push).toBeVisible();
  await expect(pushTab).toHaveAttribute("aria-pressed", "true");
  await expect(pullTab).toHaveAttribute("aria-pressed", "false");
  await expect(pushTab).toBeFocused();
  await expect(pull).toHaveCount(0);
  await expect(page.getByRole("button", { name: "同步电站" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await pullTab.boundingBox())!.y).toBe((await pushTab.boundingBox())!.y);
  await page.keyboard.press("ArrowLeft");
  await expect(pullTab).toBeFocused();
  await pullTab.click();
  await expect(page).toHaveURL(url);
  await expect(pull.getByText(previous.service_origin)).toBeVisible();
  await expect(push).toHaveCount(0);
  await page.goBack();
  await expect(pushTab).toHaveAttribute("aria-pressed", "true");
  await expect(push).toBeVisible();
  await page.goForward();
  await expect(pullTab).toHaveAttribute("aria-pressed", "true");
  await expect(pull).toBeVisible();
});

test("migrated pull can be completed without treating the connection as active", async ({
  page,
}, info) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: { ...own, previous_pull: previous } }),
  );
  await page.goto(url);
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  await expect(panel.getByText("待完善")).toBeVisible();
  await expect(panel.getByRole("button", { name: "同步电站" })).toBeDisabled();
  await expect(panel.getByText(previous.service_origin)).toBeVisible();
  await expect(panel.getByText(/09:32/)).toBeVisible();
  await expect(
    panel.getByText("5 座场站 · 8 台设备 · 16 个充电接口"),
  ).toBeVisible();
  await expect(panel.locator("form")).toBeHidden();
  await panel.screenshot({ path: info.outputPath("pull-incomplete.png") });
  await panel.getByRole("button", { name: "修改配置" }).click();
  await expect(panel.getByLabel("调用方运营商编号")).toHaveValue(
    previous.client_operator_id,
  );
  await expect(panel.getByLabel("上游运营商编号")).toHaveValue(
    previous.upstream_operator_id,
  );
  await expect(panel.getByLabel("互联互通接口地址")).toHaveValue("");
  await expect(panel.locator('input[type="password"]')).toHaveCount(4);
  for (const input of await panel.locator('input[type="password"]').all()) {
    await expect(input).toHaveValue("");
  }
  expect(
    await panel
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.checkValidity()),
  ).toBe(false);
  await panel.getByRole("button", { name: "取消修改" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByText(previous.service_origin)).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 390, height: 1200 });
  await panel.screenshot({ path: info.outputPath("pull-mobile.png") });
});

for (const width of [1440, 944, 390]) {
  test(`migrated HTTP submission shows field errors and preserves the supplied URL at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 740 });
    const address = previous.service_origin + "/api/";
    let submitted = false;
    const pending = { ...pilot, status: "blocked", version: 1, verification_note: "完整接口地址未匹配平台授权清单，请核对地址、端口和路径。" };
    await page.route("**/api/v1/charging-interfaces/me", (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        const field =
          body.base_url !== address
            ? "base_url"
            : body.data_iv.length !== 16
              ? "data_iv"
              : null;
        if (field) {
          return route.fulfill({
            status: 422,
            json: {
              detail: [
                { loc: ["body", field], msg: "private-validation-input" },
              ],
            },
          });
        }
        submitted = true;
        return route.fulfill({ json: pending });
      }
      return route.fulfill({
        json: {
          ...own,
          previous_pull: previous,
          interface: submitted ? pending : null,
        },
      });
    });
    await page.goto(url);
    await page.getByRole("button", { name: "修改配置" }).click();
    const form = page.locator(".charging-interface-form");
    const base = form.getByLabel("互联互通接口地址");
    const iv = form.getByLabel("初始化向量");
    const submit = form.getByRole("button", { name: "保存并校验" });
    await base.fill(address + "?bad");
    for (const input of await form.locator('input[type="password"]').all()) {
      await input.fill("0123456789ABCDEF");
    }
    await iv.fill("short");
    await form.getByLabel("对接人", { exact: true }).fill("测试人员");
    await form.getByLabel("联系电话").fill("0591-00000000");
    await submit.click();
    const alert = form.getByRole("alert");
    await expect(base).toBeFocused();
    await expect(alert).toBeInViewport();
    await expect(alert).toContainText("完整的 HTTP 或 HTTPS 接口地址");
    await expect(form).not.toContainText("private-validation-input");
    await page.screenshot({
      path: info.outputPath(`address-error-${width}.png`),
    });
    await base.fill(address);
    await submit.click();
    await expect(iv).toBeFocused();
    await expect(alert).toHaveText("初始化向量须为 16 字节。");
    await expect(base).toHaveValue(address);
    await iv.fill("FEDCBA9876543210");
    await submit.click();
    await expect(form).toHaveCount(0);
    await expect(page.getByText(/完整接口地址未匹配/)).toBeVisible();
    await expect(page.getByRole("button", { name: "修改配置" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "同步电站" })).toBeDisabled();
    await expect(page.getByText(address)).toHaveCount(0);
  });
}

test("operators can retry a failed check and see the first sync without a review", async ({ page }) => {
  const failed: ApiSchemas["InterfaceStatus"] = {
    ...pilot, status: "failed", version: 2, contact_name: "对接人",
    contact_phone: "0591-00000000", note: "上游鉴权失败，请核对运营商编号和密钥。",
  };
  const checking: ApiSchemas["InterfaceStatus"] = {
    ...failed, status: "pending", version: 3, note: null, verification_status: "running",
  };
  let state: ApiSchemas["OwnInterface"] = { ...own, interface: failed };
  await page.route("**/api/v1/charging-interfaces/me", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toMatchObject({ version: 2, sig_secret: "replacement-secret" });
      state = { ...own, interface: checking };
      return route.fulfill({ json: checking });
    }
    return route.fulfill({ json: state });
  });
  await page.goto(url);
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  await expect(panel.getByText(/上游鉴权失败/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "同步电站" })).toBeDisabled();
  await panel.getByRole("button", { name: "修改配置" }).click();
  await panel.getByLabel("签名密钥").fill("replacement-secret");
  await panel.getByRole("button", { name: "保存并校验" }).click();
  await expect(panel.getByText(/系统正在校验接口/)).toBeVisible();
  await expect(panel.getByText(/待审核|提交审核/)).toHaveCount(0);
  state = {
    ...own, pull_available: true, sync_status: "succeeded", sync_at: previous.last_success_at,
    inventory: previous.inventory, interface: { ...checking, version: 4, status: "approved", verification_status: null },
  };
  await expect(panel.getByText(/同步成功/)).toBeVisible({ timeout: 8000 });
  await expect(panel.getByRole("button", { name: "同步电站" })).toBeEnabled();
  await expect(panel.getByText(/上游鉴权失败/)).toHaveCount(0);
});

test("unconfigured operators see the open application", async ({ page }) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: own }),
  );
  await page.goto(url);
  await expect(page.getByText("未配置", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "同步电站" })).toBeDisabled();
  await expect(page.getByText("填写拉取配置")).toBeVisible();
  await expect(page.getByText("历史拉取配置")).toHaveCount(0);
});

test("active pull submits one own inventory task and refreshes its summary after retry", async ({
  page,
}, info) => {
  let status: string | null = null;
  let submissions = 0;
  await page.route("**/api/v1/sync/tasks/me", (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.headers()["x-csrf-token"]).toBe("test");
    expect(request.postDataJSON()).toEqual({ request_key: expect.any(String), force_full: false });
    submissions++;
    status = "retry";
    return route.fulfill({
      status: 202,
      json: { status: "pending", created_at: "2026-01-02T02:00:00Z" },
    });
  });
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({
      json: {
        ...own,
        pull_available: true,
        last_success_at: previous.last_success_at,
        sync_status: status,
        sync_at: status ? "2026-01-02T02:00:00Z" : null,
        inventory: {
          ...previous.inventory,
          stations: status === "succeeded" ? 6 : 5,
        },
        interface: pilot,
      } satisfies ApiSchemas["OwnInterface"],
    }),
  );
  await page.goto(url);
  await expect(page.getByText("已启用", { exact: true })).toBeVisible();
  await expect(page.getByText("试点接口", { exact: true })).toBeVisible();
  await expect(page.getByText(/09:32/)).toBeVisible();
  await expect(page.getByText("填写拉取配置")).toBeHidden();
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  const sync = panel.getByRole("button", { name: "同步电站" });
  await expect(sync).toBeEnabled();
  await panel.screenshot({ path: info.outputPath("sync-enabled.png") });
  await sync.click();
  await expect(panel.getByRole("button", { name: "同步中…" })).toBeDisabled();
  await expect(panel.getByText(/等待重试/)).toBeVisible();
  status = "succeeded";
  await expect(panel.getByText(/同步成功/)).toBeVisible({ timeout: 8000 });
  await expect(panel.getByText(/6 座场站/)).toBeVisible();
  await expect(sync).toBeEnabled();
  expect(submissions).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await panel.screenshot({ path: info.outputPath("sync-mobile.png") });
});

const unchangedPull = {
  pull_mode: "incremental",
  query_since: "2026-12-21T05:44:58Z",
  ledger_stations: 4,
  result: { stations: 0, stations_created: 0, stations_updated: 0, equipment: 0, connectors: 0 },
} satisfies ApiSchemas["StationPullSummary"];

test("manual full pull is confirmed once and does not change the default mode", async ({ page }, info) => {
  const submissions: ApiSchemas["SyncRequest"][] = [];
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: {
      ...own, pull_available: true, interface: { ...pilot, status: "approved" },
      sync_status: "succeeded", sync_at: "2026-12-21T05:49:58Z",
      latest_pull: submissions.at(-1)?.force_full
        ? { ...unchangedPull, pull_mode: "full", query_since: null } : unchangedPull,
      inventory: { districts: ["鼓楼区"], stations: 4, equipment: 7, connectors: 19 },
    } satisfies ApiSchemas["OwnInterface"] }),
  );
  await page.route("**/api/v1/sync/tasks/me", (route) => {
    expect(route.request().headers()["x-csrf-token"]).toBe("test");
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { status: "pending", created_at: "2026-12-21T05:50:00Z" } });
  });
  await page.goto(url);
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  const summary = panel.getByRole("region", { name: "同步情况" });
  await expect(summary).toContainText("增量同步");
  await expect(summary).toContainText("13:44:58");
  await expect(summary).toContainText("未发现变更");
  await expect(summary).toContainText("4 座场站");
  await expect(summary).toContainText("13:49:58");
  await panel.screenshot({ path: info.outputPath("incremental.png") });
  const full = panel.getByRole("button", { name: "全量拉取", exact: true });
  await full.click();
  const dialog = page.getByRole("alertdialog", { name: "全量拉取场站" });
  await expect(dialog).toContainText("未返回的场站会保留");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(submissions).toHaveLength(0);
  await full.click();
  await dialog.getByRole("button", { name: "确认全量拉取" }).click();
  await expect(summary).toContainText("不限时间");
  await expect(summary).toContainText("已保留原台账");
  await expect(summary).not.toContainText("未发现变更");
  await expect(summary).toContainText("4 座场站");
  await panel.screenshot({ path: info.outputPath("full-empty.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.screenshot({ path: info.outputPath("full-mobile.png") });
  await panel.getByRole("button", { name: "同步电站", exact: true }).click();
  await expect(summary).toContainText("未发现变更");
  expect(submissions.map((s) => s.force_full)).toEqual([true, false]);
  expect(submissions[1].request_key).not.toBe(submissions[0].request_key);
});

test("regulator full pull uses the selected customer source and preserves its mode on retry", async ({ page }) => {
  const attempts: ApiSchemas["SyncInput"][] = [];
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({
    json: { ...operator, role: "regulator", operator_id: null, permissions: ["sync.read", "sync.write", "stations.read"] },
  }));
  await page.route("**/api/v1/sync/operators", (route) => route.fulfill({ json: {
    demo_enabled: true, customer_source: "customer-sample", customer_operator_id: 1,
    customer_sources: { "customer-sample": 1 }, demo_excluded_operator_ids: [1],
    items: [{ id: 1, name: "测试运营商" }, { id: 2, name: "模拟运营商" }],
  } }));
  await page.route("**/api/v1/sync/tasks", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { items: [] } });
    attempts.push(route.request().postDataJSON());
    return attempts.length === 1 ? route.abort() : route.fulfill({ status: 202, json: { id: 1, status: "pending" } });
  });
  await page.goto("/?module=" + encodeURIComponent("数据同步"));
  const full = page.getByRole("button", { name: "全量拉取", exact: true });
  await full.click({ timeout: 5000 });
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("测试运营商");
  await dialog.getByRole("button", { name: "确认全量拉取" }).click();
  await page.getByRole("button", { name: "按原编号重试同步" }).click();
  await expect(full).toBeVisible();
  expect(attempts[0]).toMatchObject({ source: "customer-sample", operator_id: 1, force_full: true });
  expect(attempts[1]).toEqual(attempts[0]);
  await page.getByLabel("同步数据源").selectOption("demo");
  await expect(full).toHaveCount(0);
});

test.describe("station ledger sync", () => {
  const ledger = "/?module=场站台账";
  const station = {
    id: 1,
    name: "鼓楼充电站",
    operator_name: own.operator_name,
    district: "鼓楼区",
    station_type: "charging",
    status: "pending",
    effective_stars: 0,
  };

  test.beforeEach(async ({ page }) => {
    await page.route("**/api/v1/operators", (route) => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/map/options", (route) =>
      route.fulfill({ json: { districts: [station.district] } }),
    );
    await page.route("**/api/v1/map/stations?*", (route) =>
      route.fulfill({ json: { items: [station], total: 1 } }),
    );
  });

  test("ledger explains empty changes and keeps filtered rows distinct", async ({ page }) => {
    let excluded = 0;
    await page.route("**/api/v1/sync/tasks/me", (route) =>
      route.fulfill({ json: { available: true, task: {
        id: 1, status: "succeeded", ...unchangedPull, result: { ...unchangedPull.result, excluded },
      } } }),
    );
    await page.goto(ledger);
    const notice = page.locator(".station-sync-notice");
    await expect(notice).toContainText("增量同步成功，未发现变更");
    await expect(notice).toContainText("4 座场站");
    await expect(notice).toContainText("13:44:58");
    excluded = 1;
    await page.reload();
    await expect(notice).toContainText("授权范围外 1 座");
    await expect(notice).not.toContainText("未发现变更");
  });

  test("sync next to export refreshes the filtered ledger once on success", async ({
    page,
  }, info) => {
    const queries: (string | null)[] = [];
    let submissions = 0;
    let finished = false;
    await page.route("**/api/v1/auth/me", (route) =>
      route.fulfill({
        json: { ...operator, permissions: ["applications.read", "stations.read", "stations.export"] },
      }),
    );
    await page.route("**/api/v1/map/stations?*", (route) => {
      queries.push(new URL(route.request().url()).searchParams.get("q"));
      const items = finished
        ? [
            { ...station, address: "鼓楼路 1 号" },
            { ...station, id: 2, name: "鼓楼东站", address: "鼓楼路 2 号" },
          ]
        : [station];
      return route.fulfill({ json: { items, total: items.length } });
    });
    await page.route("**/api/v1/sync/tasks/me", (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        expect(request.headers()["x-csrf-token"]).toBe("test");
        expect(request.postDataJSON()).toEqual({ request_key: expect.any(String), force_full: false });
        submissions++;
        return route.fulfill({ status: 202, json: { id: 2, status: "pending" } });
      }
      const task = !submissions
        ? { id: 1, status: "succeeded", result: { stations: 1, equipment: 1, connectors: 2 } }
        : finished
          ? {
              id: 2,
              status: "succeeded",
              result: {
                stations: 2,
                stations_created: 1,
                stations_updated: 1,
                equipment: 3,
                connectors: 6,
              },
            }
          : { id: 2, status: "retry" };
      return route.fulfill({ json: { available: true, task } });
    });
    await page.goto(ledger);
    const panel = page.getByRole("region", { name: "场站信息查询" });
    const toolbar = panel.locator(".table-toolbar");
    await expect(toolbar.getByRole("button")).toHaveText(["导出", "同步电站"]);
    await expect(toolbar.getByRole("status")).toHaveText(
      "最近一次同步完成，处理 1 座场站、1 台设备、2 个枪口。",
    );
    await expect(panel.getByText(station.name)).toBeVisible();
    expect(queries).toHaveLength(1);
    const search = panel.getByLabel("搜索场站");
    await search.fill("鼓楼");
    await panel.getByRole("button", { name: "查询", exact: true }).click();
    await toolbar.getByRole("button", { name: "同步电站" }).click();
    await expect(toolbar.getByRole("button", { name: "同步中…" })).toBeDisabled();
    await expect(toolbar.getByText(/后台将重试/)).toBeVisible();
    finished = true;
    await expect(panel.getByText("鼓楼东站")).toBeVisible({ timeout: 8000 });
    await expect(panel.getByText("鼓楼路 1 号")).toBeVisible();
    await expect(toolbar.getByRole("status")).toContainText("新增 1 座，更新 1 座");
    await expect(toolbar.getByRole("button", { name: "同步电站" })).toBeEnabled();
    await expect(search).toHaveValue("鼓楼");
    expect(queries.slice(1)).toEqual(["鼓楼", "鼓楼"]);
    expect(submissions).toBe(1);
    await panel.screenshot({ path: info.outputPath("ledger-sync.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await toolbar.screenshot({ path: info.outputPath("ledger-sync-mobile.png") });
  });

  test("without export rights the disabled sync action still explains how to enable pull", async ({
    page,
  }) => {
    await page.route("**/api/v1/sync/tasks/me", (route) =>
      route.fulfill({ json: { available: false, task: null } }),
    );
    await page.goto(ledger);
    await expect(page.getByRole("button", { name: "导出场站CSV" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "同步电站" })).toBeDisabled();
    await expect(page.getByText(/主动拉取尚未启用.*接口配置/)).toBeVisible();
  });

  test("a failed task keeps the existing rows and allows a retry", async ({ page }) => {
    let loads = 0;
    let started = false;
    await page.route("**/api/v1/map/stations?*", (route) => {
      loads++;
      return route.fallback();
    });
    await page.route("**/api/v1/sync/tasks/me", (route) => {
      if (route.request().method() === "POST") {
        started = true;
        return route.fulfill({ status: 202, json: { id: 3, status: "pending" } });
      }
      const task = started ? { id: 3, status: "failed", error: "签名校验失败" } : null;
      return route.fulfill({ json: { available: true, task } });
    });
    await page.goto(ledger);
    const sync = page.getByRole("button", { name: "同步电站" });
    await sync.click();
    await expect(page.locator(".table-toolbar").getByRole("alert")).toHaveText("签名校验失败");
    await expect(sync).toBeEnabled();
    await expect(page.getByText(station.name)).toBeVisible();
    expect(loads).toBe(1);
  });

  for (const [name, overrides] of [
    ["operator without access menu", { permissions: ["stations.read"] }],
    ["district operator", { allowed_districts: ["鼓楼区"] }],
    ["regulator", { role: "regulator", operator_id: null }],
    ["association", { role: "association", operator_id: null }],
  ] as const) {
    test(`${name} does not load or display the operator sync action`, async ({ page }) => {
      let requests = 0;
      await page.route("**/api/v1/auth/me", (route) =>
        route.fulfill({ json: { ...operator, ...overrides } }),
      );
      await page.route("**/api/v1/sync/tasks/me", (route) => {
        requests++;
        return route.fulfill({ json: { available: true } });
      });
      await page.goto(ledger);
      if (name === "operator without access menu") {
        await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
        await expect(page.getByText("接入申请", { exact: true })).toHaveCount(0);
        await expect(page.getByText(station.name)).toHaveCount(0);
      } else {
        await expect(page.getByText(station.name)).toBeVisible();
      }
      await expect(page.getByRole("button", { name: "同步电站" })).toHaveCount(0);
      expect(requests).toBe(0);
    });
  }
});

test("the station application toolbar explains why sync is disabled and links to pull settings", async ({
  page,
}, info) => {
  const reason = "台账已迁入，主动拉取尚未启用。请在「接口配置 → 主动拉取」补齐完整接口地址、四项凭据和对接人信息，保存后自动校验。";
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        ...operator,
        permissions: [...operator.permissions, "applications.create", "applications.export"],
      },
    }),
  );
  await page.route("**/api/v1/applications?*", (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 10 } }),
  );
  await page.route("**/api/v1/sync/tasks/me", (route) =>
    route.fulfill({ json: { available: false, task: null, unavailable_reason: reason } }),
  );
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: { ...own, previous_pull: previous } }),
  );
  await page.goto("/?module=场站申请&view=all");
  await expect(page.getByText(reason)).toBeVisible();
  const toolbar = page.locator(".table-toolbar");
  await expect(
    toolbar.getByRole("button", { name: "同步电站" }),
  ).toBeDisabled();
  await expect(toolbar.getByRole("button", { name: "新增接入申请" })).toBeEnabled();
  await expect(toolbar.getByRole("link", { name: "导出申请清单" })).toBeVisible();
  await toolbar.screenshot({ path: info.outputPath("sync-toolbar.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toolbar.getByText(reason)).toBeVisible();
  expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await toolbar.screenshot({ path: info.outputPath("sync-toolbar-mobile.png") });
  await toolbar.getByRole("button", { name: "接口配置" }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByText("待完善")).toBeVisible();
});

test("the application toolbar follows verification and enables sync without a reload", async ({ page }) => {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ json: { ...operator, permissions: ["applications.read", "stations.read"] } }),
  );
  await page.route("**/api/v1/applications?*", (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 10 } }),
  );
  let available = false;
  let submissions = 0;
  await page.route("**/api/v1/sync/tasks/me", (route) => {
    if (route.request().method() === "POST") {
      submissions++;
      return route.fulfill({ status: 202, json: { id: 5, status: "pending" } });
    }
    const task = submissions ? { id: 5, status: "pending" } : null;
    return route.fulfill({ json: {
      available, task, verifying: !available,
      unavailable_reason: available ? null : "主动拉取正在自动校验，通过后将自动启用并同步电站。",
    } });
  });
  await page.goto("/?module=场站申请&view=all");
  const toolbar = page.locator(".table-toolbar");
  const sync = toolbar.getByRole("button", { name: "同步电站" });
  await expect(toolbar.getByText(/主动拉取正在自动校验/)).toBeVisible();
  await expect(sync).toBeDisabled();
  available = true;
  await expect(sync).toBeEnabled();
  await sync.click();
  await expect(toolbar.getByText("同步任务已提交，等待执行。")).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "同步中…" })).toBeDisabled();
  expect(submissions).toBe(1);
});

test("read-only viewers can identify a previous connection without inventory access", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        ...operator,
        permissions: ["applications.read"],
      },
    }),
  );
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({
      json: {
        ...own,
        submission_enabled: false,
        previous_pull: { ...previous, inventory: null },
      },
    }),
  );
  await page.goto(url);
  await expect(page.getByText(previous.service_origin)).toBeVisible();
  await expect(page.getByText("场站所在区县")).toHaveCount(0);
  await expect(page.getByText("修改配置")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "同步电站" })).toHaveCount(0);
  await expect(page.getByText("填写拉取配置")).toHaveCount(0);
});

test("district-scoped operators cannot trigger a company-wide sync", async ({
  page,
}) => {
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({ json: { ...operator, allowed_districts: ["鼓楼区"] } }),
  );
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({
      json: {
        ...own,
        interface: pilot,
        submission_enabled: false,
        pull_available: true,
      },
    }),
  );
  await page.goto(url);
  await expect(page.getByText("已启用", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "同步电站" })).toHaveCount(0);
});

test("editing one contact preserves saved pull credentials and shows the pending version separately", async ({
  page,
}, info) => {
  const active = {
    operator_id: 1,
    operator_name: own.operator_name,
    version: 4,
    status: "approved",
    service_origin: "https://supplier.example.test",
    client_operator_id: previous.client_operator_id,
    upstream_operator_id: previous.upstream_operator_id,
    contact_name: "原对接人",
    contact_phone: "00000",
    authorized_districts: ["鼓楼区"],
    credentials_saved: true,
    destination_ready: true,
  } satisfies ApiSchemas["InterfaceStatus"];
  let current: ApiSchemas["InterfaceStatus"] = active;
  await page.route("**/api/v1/charging-interfaces/me", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        version: 4,
        contact_name: "新对接人",
        base_url: "",
        operator_secret: "",
        sig_secret: "",
        data_secret: "",
        data_iv: "",
      });
      current = {
        ...active,
        contact_name: body.contact_name,
        status: "pending",
        version: 5,
        effective: active,
        changed_fields: ["contact_name"],
      };
      return route.fulfill({ json: current });
    }
    return route.fulfill({
      json: {
        ...own,
        interface: current,
        pull_available: true,
        inventory: previous.inventory,
        sync_status: "succeeded",
        sync_at: previous.last_success_at,
        events: [
          {
            version: 4,
            action: "approve",
            fields: [],
            created_at: previous.last_success_at,
            note: null,
          },
        ],
      },
    });
  });
  await page.goto(url);
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  await expect(panel.getByText("已启用", { exact: true })).toBeVisible();
  await panel.getByText("配置变更与校验记录").click();
  await expect(panel.getByText("V4 · 通过并启用")).toBeVisible();
  await panel.screenshot({ path: info.outputPath("pull-active.png") });
  await panel.getByRole("button", { name: "修改配置" }).click();
  await expect(panel.getByLabel("对接人", { exact: true })).toHaveValue(
    "原对接人",
  );
  await panel.getByLabel("对接人", { exact: true }).fill("新对接人");
  await panel.screenshot({ path: info.outputPath("pull-edit.png") });
  await panel.getByRole("button", { name: "保存并校验" }).click();
  await expect(panel.getByText("新配置正在自动校验，原配置继续同步。")).toBeVisible();
  await expect(panel.getByRole("button", { name: "同步电站" })).toBeEnabled();
  await expect(panel.getByText("本次修改 · 对接人")).toBeVisible();
  await expect(panel.getByText("原对接人")).toBeVisible();
  await expect(panel.getByText("新对接人")).toBeVisible();
  await expect(panel.getByRole("button", { name: "修改配置" })).toHaveCount(0);
  await panel.screenshot({ path: info.outputPath("pull-pending.png") });
});

test("push changes reuse the returned version and keep the bound identity read only", async ({
  page,
}, info) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: own }),
  );
  const channel = {
    status: "active",
    version: 4,
    sender_id: "SENDER001",
    upstream_operator_id: "SOURCE001",
    contact_name: "原对接人",
    contact_phone: "00000",
    operator_name: own.operator_name,
    methods: ["notification_stationStatus"],
    districts: ["鼓楼区"],
    callback_path: "/test",
    test_credentials_ready: true,
    active_credentials_ready: true,
  };
  let change = {
    ...channel,
    status: "rejected",
    version: 6,
    note: "请核对联系方式",
    contact_name: "新对接人",
  };
  await page.route("**/api/v1/charging-push/me", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        version: 6,
        contact_phone: "11111",
        sender_id: channel.sender_id,
        methods: ["notification_stationStatus", "notification_orderInfo"],
      });
      change = {
        ...body,
        status: "pending",
        needs_test: true,
        verified_methods: [],
        version: 7,
      };
      return route.fulfill({ json: { ...channel, change } });
    }
    return route.fulfill({
      json: {
        operator_name: own.operator_name,
        submission_enabled: true,
        channel: { ...channel, change },
      },
    });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "主动推送", exact: true }).click();
  const panel = page.getByRole("region", { name: "主动推送配置" });
  await expect(panel.getByText(/请核对联系方式/)).toBeVisible();
  await panel.getByRole("button", { name: "修改配置" }).click();
  await expect(panel.getByLabel("推送方编号")).not.toBeEditable();
  await expect(panel.getByLabel("上游运营商编号")).not.toBeEditable();
  await expect(panel.getByLabel("对接人", { exact: true })).toHaveValue(
    "新对接人",
  );
  await panel.getByLabel("联系方式").fill("11111");
  await panel.getByLabel("充电订单").check();
  await panel.getByRole("button", { name: "提交修改" }).click();
  await expect(panel.getByText("正式推送仍按原配置接收。")).toBeVisible();
  await expect(panel.getByText(/充电订单待验证/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "修改配置" })).toHaveCount(0);
  await panel.screenshot({ path: info.outputPath("push-pending.png") });
});

test("push address matches the copied URL and stays aligned on wide and narrow screens", async ({
  page,
}, info) => {
  const path = "/api/v1/charging-callbacks";
  let status = "testing";
  let copied = "";
  await page.exposeFunction("captureCopy", (value: string) => {
    copied = value;
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: Reflect.get(window, "captureCopy") },
    });
  });
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: own }),
  );
  await page.route("**/api/v1/charging-push/me", (route) =>
    route.fulfill({
      json: {
        operator_name: own.operator_name,
        submission_enabled: true,
        channel: {
          status,
          operator_name: own.operator_name,
          sender_id: "SENDER001",
          upstream_operator_id: "SOURCE001",
          methods: [
            "notification_stationStatus",
            "notification_alarmInfo",
            "notification_orderInfo",
            "notification_stationInfo",
          ],
          districts: ["鼓楼区", "台江区"],
          contact_name: "联调人员",
          contact_phone: "0591-00000000",
          callback_path: path,
          test_credentials_ready: true,
          active_credentials_ready: status === "active",
          last_received_at: previous.last_success_at,
          note: "联调凭据已更新，请使用新凭据完成各类数据的推送验证。",
        },
      },
    }),
  );
  const panel = page.getByRole("region", { name: "主动推送配置" });
  const address = panel.locator("code");
  const copy = panel.getByRole("button", { name: "复制联调地址" });
  await page.goto(url + "&view=push");
  const fullUrl = new URL(path + "/", page.url()).href;
  await expect(address).toHaveText(fullUrl);
  for (const width of [1470, 390]) {
    await page.setViewportSize({ width, height: 1250 });
    const a = (await address.boundingBox())!;
    const b = (await copy.boundingBox())!;
    expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2)).toBeLessThan(1);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await panel.screenshot({
      path: info.outputPath("callback-" + width + ".png"),
    });
  }
  const before = await copy.boundingBox();
  await copy.click();
  await expect(copy).toHaveText("已复制");
  expect(copied).toBe(fullUrl);
  expect(await copy.boundingBox()).toEqual(before);
  status = "active";
  await page.reload();
  await expect(
    panel.getByRole("button", { name: "复制正式地址" }),
  ).toBeVisible();
  await expect(address).toHaveText(fullUrl);
});

const pushReceipt: ApiSchemas["ReceiptSummary"] = {
  id: 23, operator_id: 1, operator_name: own.operator_name, method: "notification_stationInfo",
  source: "demo-operator", status: "rejected", is_test: true, attempts: 0,
  received_at: "2026-12-17T07:06:03Z", source_at: "2026-12-17T07:06:02Z",
  processed_at: "2026-12-17T07:06:03Z", error: "场站未获授权或未完成台账绑定",
  accepted: false, changed: null, references: [], retryable: false,
};
const pushLog: ApiSchemas["ReceiptLogView"] = {
  request_json: JSON.stringify({
    OperatorID: "TEST00001", TimeStamp: "20261217150602", Seq: "0001",
    Data: "a8kQ".repeat(125), Sig: "D5AC".repeat(8),
  }, null, 2),
  decoded_complete: true,
  decoded_json: JSON.stringify({
    ChannelID: "demo",
    StationID: "9000000000000000001",
    StationInfo: {
      StationName: "示例充电站", Address: "示例路 1 号", AreaCode: "350102",
      BarrierFlag: 0, BusineHours: "08:00-21:00", CanopyFlag: 1, Construction: 2,
      CountryCode: "CN", ElectricityFee: "0.8000", StationTel: "0591-00000000",
      EquipmentInfos: [{ EquipmentID: "CS-001", ConnectorInfos: [
        { ConnectorID: "CS-001-02", ConnectorName: "二号枪", Current: 120 },
      ] }],
    },
  }, null, 2),
  response_json: JSON.stringify({ Ret: 0, Msg: "", Data: "rxtj1x4TqAc=", Sig: "A09E".repeat(8) }, null, 2),
  response_status: 1, expires_at: "2027-01-16T07:06:03Z",
};

test.describe("push record diagnostics", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/charging-push/receipts?*", (route) =>
      route.fulfill({ json: { items: [pushReceipt], page: 1, page_size: 20, total: 1,
        today_received: 1, pending: 0, today_failed: 1 } }),
    );
  });

  test("fetch on demand, copy full JSON and show the actual rejection", async ({ page }, info) => {
    let requests = 0;
    await page.route("**/charging-push/receipts/23/log", (route) => {
      requests++;
      return route.fulfill({ json: pushLog });
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (text: string) => { document.body.dataset.copied = text; },
      } });
    });
    await page.goto(url + "&view=push-records");
    await page.getByRole("button", { name: "查看推送记录 #23" }).click();
    const panel = page.getByRole("region", { name: "推送记录", exact: true });
    await expect(panel.getByRole("tab", { name: "基本信息" })).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByText("已拒绝", { exact: true })).toBeVisible();
    expect(requests).toBe(0);
    await panel.getByRole("tab", { name: "原始报文" }).click();
    await expect(panel.locator("pre")).toHaveText(pushLog.request_json);
    await page.keyboard.press("ArrowRight");
    await expect(panel.getByText("完整业务报文", { exact: false })).toBeVisible();
    await expect(panel.getByText(pushReceipt.error!)).toBeVisible();
    await expect(panel.locator("pre")).toHaveText(pushLog.decoded_json!);
    await panel.getByRole("button", { name: "复制内容" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", pushLog.decoded_json!);
    await panel.screenshot({ path: info.outputPath("push-log.png") });
    await panel.getByRole("tab", { name: "响应报文" }).click();
    await expect(panel.getByText(/Status 1 · 已拒绝/)).toBeVisible();
    await expect(panel.locator("pre")).toHaveText(pushLog.response_json);
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("tab", { name: "原始报文" }).click();
    await expect(panel.locator("pre")).toHaveText(pushLog.request_json);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.screenshot({ path: info.outputPath("push-log-mobile.png") });
    expect(requests).toBe(1);
    await panel.getByRole("button", { name: "返回推送记录" }).click();
    await expect(panel.locator("pre")).toHaveCount(0);
  });

  test("labels old redacted snapshots when recovery is unavailable", async ({ page }) => {
    const redacted = JSON.stringify({ StationInfo: { Address: "****" } });
    await page.route("**/charging-push/receipts/23/log", (route) =>
      route.fulfill({ json: { ...pushLog, decoded_json: redacted, decoded_complete: false } }),
    );
    await page.goto(url + "&view=push-records");
    await page.getByRole("button", { name: "查看推送记录 #23" }).click();
    await page.getByRole("tab", { name: "解密数据" }).click();
    await expect(page.getByText(/无法重新解密，当前显示旧版脱敏数据/)).toBeVisible();
    await expect(page.locator(".receipt-log pre")).toHaveText(redacted);
  });

  test("distinguishes unavailable decoded data from expired records", async ({ page }) => {
    let expired = false;
    await page.route("**/charging-push/receipts/23/log", (route) => expired
      ? route.fulfill({ status: 404, json: { detail: "missing" } })
      : route.fulfill({ json: { ...pushLog, decoded_json: null, decoded_complete: false } }));
    await page.goto(url + "&view=push-records");
    await page.getByRole("button", { name: "查看推送记录 #23" }).click();
    await page.getByRole("tab", { name: "解密数据" }).click();
    await expect(page.getByText(/未能解密或解析/)).toBeVisible();
    expired = true;
    await page.getByRole("region", { name: "推送记录", exact: true })
      .getByRole("button", { name: "刷新", exact: true }).click();
    await expect(page.getByText(/未留存报文或已过期/)).toBeVisible();
    await expect(page.getByRole("button", { name: "复制内容" })).toHaveCount(0);
  });

  test("regulators can inspect responses and refresh after a key error", async ({ page }) => {
    await page.route("**/api/v1/auth/me", (route) => route.fulfill({
      json: { ...operator, role: "regulator", username: "regulator", operator_id: null,
        permissions: ["sync.read", "sync.write"] },
    }));
    await page.route("**/charging-push/channels", (route) => route.fulfill({ json: { items: [] } }));
    let available = false;
    await page.route("**/charging-push/receipts/23/log", (route) => available
      ? route.fulfill({ json: pushLog })
      : route.fulfill({ status: 503, json: { detail: "推送报文保管密钥不可用" } }));
    await page.goto("/?module=" + encodeURIComponent("数据同步") + "&view=push-records");
    await page.getByRole("button", { name: "查看推送记录 #23" }).click();
    const panel = page.getByRole("region", { name: "推送记录", exact: true });
    await panel.getByRole("tab", { name: "响应报文" }).click();
    await expect(panel.getByRole("alert")).toHaveText("推送报文保管密钥不可用");
    available = true;
    await panel.getByRole("button", { name: "刷新", exact: true }).click();
    await expect(panel.locator("pre")).toHaveText(pushLog.response_json);
    await panel.getByRole("tab", { name: "解密数据" }).click();
    await expect(panel.locator("pre")).toHaveText(pushLog.decoded_json!);
  });

  test("read-only viewers see the summary without fetching any log", async ({ page }) => {
    let requests = 0;
    await page.route("**/api/v1/auth/me", (route) => route.fulfill({
      json: { ...operator, permissions: ["applications.read"] },
    }));
    await page.route("**/charging-push/receipts/23/log", (route) => {
      requests++;
      return route.fulfill({ status: 403 });
    });
    await page.goto(url + "&view=push-records");
    await page.getByRole("button", { name: "查看推送记录 #23" }).click();
    await expect(page.getByText("协议回执")).toBeVisible();
    await expect(page.getByRole("tab", { name: "解密数据" })).toHaveCount(0);
    expect(requests).toBe(0);
  });
});

test.describe("station pull diagnostics", () => {
  const record = {
    id: 83, status: "succeeded", purpose: "inventory", trigger: "operator",
    created_at: "2026-12-01T03:01:00Z", completed_at: "2026-12-01T03:01:01Z",
    attempts: 1, error: null, result: { stations: 3, stations_created: 1, stations_updated: 2, equipment: 4, connectors: 9 },
    duration_ms: 532, last_http_status: 200, call_count: 2, methods: ["query_token", "query_stations_info"],
  } satisfies ApiSchemas["PullRecord"];
  const calls = (["query_token", "query_stations_info"] as const).map((method, index) => ({
    method, id: index + 1, sequence: index + 1, attempt: 1, http_status: 200,
    duration_ms: 266, error: null, requested_at: record.created_at, available: true, page: index || null,
  }));
  test.beforeEach(async ({ page }) => {
    await page.route("**/charging-interfaces/me", (route) =>
      route.fulfill({ json: { ...own, interface: { ...pilot, status: "approved" }, pull_available: true } }));
    await page.route("**/charging-interfaces/me/records?*", (route) =>
      route.fulfill({ json: { items: [record], total: 1, page: 1, page_size: 20 } }));
    await page.route("**/charging-interfaces/me/records/83", (route) =>
      route.fulfill({ json: { ...record, calls } }));
  });

  test("empty incremental pull shows the query window and the ledger count after log expiry", async ({ page }, info) => {
    const item = { ...record, ...unchangedPull, trigger: "scheduled", created_at: "2026-12-21T05:49:58Z", completed_at: "2026-12-21T05:49:59Z" };
    await page.route("**/charging-interfaces/me/records?*", (route) =>
      route.fulfill({ json: { items: [item], total: 1, page: 1, page_size: 20 } }));
    await page.route("**/charging-interfaces/me/records/83", (route) =>
      route.fulfill({ json: { ...item, calls: calls.map((c) => ({ ...c, requested_at: item.created_at, available: false })) } }));
    await page.goto(url + "&view=pull-records");
    const panel = page.getByRole("region", { name: "拉取记录", exact: true });
    for (const text of ["定时同步", "增量同步", "13:44:58", "未发现变更", "4 座场站"])
      await expect(panel).toContainText(text);
    const table = panel.getByRole("region", { name: "拉取记录列表" });
    expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.screenshot({ path: info.outputPath("history.png") });
    await panel.getByRole("button", { name: "详情 #83" }).click();
    await expect(panel.getByText(/未留存报文/)).toBeVisible();
    for (const text of ["定时同步", "增量同步", "13:44:58", "未发现变更", "4 座场站"])
      await expect(panel).toContainText(text);
    await panel.screenshot({ path: info.outputPath("detail.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("preserves filters, changes calls, and copies unrounded JSON", async ({ page }) => {
    const decoded = '{\n  "StationLng": 119.30000000000000001\n}';
    const log: ApiSchemas["PullLogView"] = {
      url: "https://example.test/v1/query_stations_info", request_json: '{"Seq":"0002"}',
      params_json: '{"PageNo":1,"PageSize":10,"LastQueryTime":"2026-12-01 10:56:00"}', response_json: '{"Ret":0}', decoded_json: decoded,
      parsed_json: '[{"入库":"新增"}]', masked: false, expires_at: "2026-12-08T03:01:00Z",
    };
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (text: string) => { document.body.dataset.copied = text; },
      } });
    });
    const reads: string[] = [];
    await page.route("**/charging-interfaces/me/records/83/calls/*", (route) => {
      reads.push(route.request().url());
      return route.fulfill({ json: reads.length === 1 ? log : { ...log, decoded_json: '{"AccessToken":"****"}', masked: true } });
    });
    await page.goto(url);
    await page.getByRole("button", { name: "查看拉取记录" }).click();
    await expect(page).toHaveURL(url + "&view=pull-records");
    const panel = page.getByRole("region", { name: "拉取记录", exact: true });
    await panel.getByLabel("接口名称").selectOption("query_stations_info");
    await panel.getByLabel("执行状态").selectOption("succeeded");
    await panel.getByLabel("拉取开始日期").fill("2026-12-01");
    await panel.getByLabel("拉取结束日期").fill("2026-12-02");
    const query = page.waitForRequest((r) => r.url().includes("records?") && r.url().includes("from_at="));
    await panel.getByRole("button", { name: /查询/ }).click();
    const params = new URL((await query).url()).searchParams;
    expect(params.get("to_at")).toBe("2026-12-03T00:00:00+08:00");
    expect(params.get("method")).toBe("query_stations_info");
    expect(params.get("status")).toBe("succeeded");
    expect(reads).toHaveLength(0);
    await panel.getByText("详情", { exact: true }).click();
    await expect(panel.getByLabel("请求报文内容")).toContainText("0002");
    await expect(panel).toContainText("增量同步 · 查询起始时间（北京）2026-12-01 10:56:00");
    await panel.getByRole("tab", { name: "解析与入库" }).click();
    await expect(panel.getByLabel("解析与入库内容")).toContainText("新增");
    await panel.getByRole("tab", { name: "解密数据" }).click();
    await panel.getByRole("button", { name: "折叠" }).click();
    await expect(panel.locator("pre")).toHaveCount(0);
    await panel.getByRole("button", { name: "展开" }).click();
    await panel.getByRole("button", { name: "复制内容" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", decoded);
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: "上一个请求" }).click();
    await expect(panel.getByLabel("解密数据内容")).toContainText("****");
    await expect(panel.getByLabel("解密数据内容")).not.toContainText("StationLng");
    expect(reads).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await panel.getByRole("button", { name: "返回拉取记录" }).click();
    await expect(panel.getByLabel("执行状态")).toHaveValue("succeeded");
    await panel.getByLabel("接口名称").selectOption("query_token");
    await panel.getByRole("button", { name: /查询/ }).click();
    await panel.getByRole("button", { name: "查看拉取记录 #83" }).click();
    await expect(panel.getByLabel("选择请求")).toHaveValue("1");
    await expect(panel.getByText("POST query_token", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "返回拉取记录" }).click();
    await panel.getByRole("button", { name: "返回拉取配置" }).click();
    await expect(page).toHaveURL(url);
  });

  for (const mode of ["read-only", "expired", "history"]) {
    test(mode + " records do not request a body", async ({ page }) => {
      const readOnly = mode === "read-only";
      if (readOnly) await page.route("**/auth/me", (route) =>
        route.fulfill({ json: { ...operator, permissions: ["applications.read", "stations.read"] } }));
      await page.route("**/charging-interfaces/me/records/83", (route) =>
        route.fulfill({ json: { ...record, calls: mode === "history" ? [] : calls.map(c => ({ ...c, available: readOnly })) } }));
      let reads = 0;
      await page.route("**/records/83/calls/*", (route) => { reads++; return route.abort(); });
      await page.goto(url + "&view=pull-records");
      await page.getByText("详情", { exact: true }).click();
      await expect(page.getByText(readOnly ? /查看报文需要/ : /未留存报文/)).toBeVisible();
      await expect(page.getByRole("tab", { name: "解密数据" })).toHaveCount(0);
      expect(reads).toBe(0);
    });
  }
});
