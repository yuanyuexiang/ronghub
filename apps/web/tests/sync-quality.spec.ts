import { expect, test, type Page } from "@playwright/test";
import type { ApiSchemas } from "../src/lib/typed-api";

const url = "/?module=" + encodeURIComponent("数据同步");
const source = "customer-first";
const quality: ApiSchemas["SyncQuality"] = {
  schedule: { inventory_minutes: 0, status_minutes: 0, orders_daily: false },
  stations: 4, connectors: 19, missing: 2, stale: 1, stale_minutes: 720,
  charging_stale_minutes: 5, failed_24h: 1, pending: 3, orders_available: true,
  last_inventory_at: "2026-12-23T16:01:00Z", last_status_at: null, last_order_day: "2026-12-23",
};
const status: ApiSchemas["SyncTaskItem"] = {
  id: 45, source, operator_id: 1, purpose: "status", trigger: "scheduled",
  request_key: "scheduled-status-customer-first-202612240101", attempts: 1,
  status: "succeeded", created_at: "2026-12-23T17:01:00Z", completed_at: "2026-12-23T17:01:09Z",
  result: { stations: 4, connectors: 19, received: 17, changed: 12, missing: 2, stale: 1, excluded: 0 },
  error: null,
};
const orders: ApiSchemas["SyncTaskItem"] = {
  ...status, id: 44, purpose: "orders", query_day: "2026-12-23", difference_count: 1,
  request_key: "scheduled-orders-customer-first-20261223", result: { orders: 4, changed: 1 },
};

async function mock(page: Page, write = true, readOrders = true) {
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: {
    role: "regulator", operator_id: null, username: "测试监管员", allowed_districts: null,
    permissions: ["sync.read", "stations.read", ...(write ? ["sync.write"] : []),
      ...(readOrders ? ["orders.read"] : [])],
    csrf_token: "test", must_change_password: false, role_profile_id: null,
    password_min_length: 12, demo_mode: true,
  } }));
  await page.route("**/api/v1/inbox/count", (route) => route.fulfill({ json: { count: 0 } }));
  await page.route("**/api/v1/dashboard", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/v1/sync/operators", (route) => route.fulfill({ json: {
    demo_enabled: true, customer_source: source, customer_operator_id: 1,
    customer_sources: { [source]: 1, "customer-second": 2 }, demo_excluded_operator_ids: [1, 2],
    items: [{ id: 1, name: "测试运营商甲" }, { id: 2, name: "测试运营商乙" }, { id: 3, name: "模拟企业" }],
  } }));
  await page.route("**/api/v1/sync/tasks{,?*}", (route) => {
    const purpose = new URL(route.request().url()).searchParams.get("purpose");
    return route.fulfill({ json: {
      items: [status, orders].filter((task) => !purpose || task.purpose === purpose),
    } });
  });
  const current = { ...quality };
  await page.route("**/api/v1/sync/quality?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("operator_id") === "1" && query.get("source") === source)
      return route.fulfill({ json: current });
    if (query.get("operator_id") === "2" && query.get("source") === "customer-second")
      return route.fulfill({ json: { ...quality, stations: 8, connectors: 47, orders_available: false } });
    return route.fulfill({ status: 409 });
  });
  await page.route("**/api/v1/sync/schedule", (route) => {
    const { inventory_minutes, status_minutes, orders_daily } = route.request().postDataJSON();
    current.schedule = { inventory_minutes, status_minutes, orders_daily };
    return route.fulfill({ json: current });
  });
}

test("regulator schedules only the selected source, validates intervals and switches to a different grant", async ({ page }, info) => {
  await mock(page);
  await page.goto(url);
  const summary = page.getByRole("region", { name: "数据接入质量" });
  await expect(summary).toContainText("4 座场站 · 19 个枪口");
  await expect(summary).toContainText("缺失 2 · 过期 1");
  await expect(summary).toContainText("00:01:00");
  await expect(summary).toContainText("充电中超过 5 分钟");
  const row = page.getByRole("row").filter({ hasText: "SYNC-45" });
  for (const text of ["定时同步", "枪口状态同步", "匹配枪口：17", "已完成，有待核对"])
    await expect(row).toContainText(text);
  await page.screenshot({ path: info.outputPath("overview.png"), fullPage: true });
  const table = page.getByRole("region", { name: "同步任务列表" });
  expect(await table.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

  await summary.getByRole("button", { name: "设置定时同步" }).click();
  const modal = page.getByRole("dialog", { name: "设置定时同步" });
  const inventory = modal.getByLabel("场站同步间隔");
  await inventory.fill("4");
  await modal.getByRole("button", { name: "保存设置" }).click();
  await expect(modal.getByRole("alert")).toContainText("最短为 5 分钟");
  await inventory.fill("1440");
  await modal.getByLabel("枪口状态同步间隔").fill("360");
  await modal.getByRole("checkbox").check();
  const request = page.waitForRequest("**/api/v1/sync/schedule");
  await modal.getByRole("button", { name: "保存设置" }).click();
  const submitted = await request;
  expect(submitted.method()).toBe("PUT");
  expect(submitted.headers()["x-csrf-token"]).toBe("test");
  expect(submitted.postDataJSON()).toEqual({
    operator_id: 1, source, inventory_minutes: 1440, status_minutes: 360, orders_daily: true,
  });
  await expect(summary).toContainText("场站同步 · 每天一次");
  await expect(summary).toContainText("枪口状态同步 · 每 360 分钟");
  await expect(summary).toContainText("订单补拉 · 每日 01:00 后");
  await summary.getByRole("button", { name: "设置定时同步" }).click();
  await expect(inventory).toHaveValue("1440");
  await page.screenshot({ path: info.outputPath("schedule.png") });
  await inventory.fill("0");
  await modal.getByLabel("枪口状态同步间隔").fill("0");
  await modal.getByRole("checkbox").uncheck();
  await modal.getByRole("button", { name: "保存设置" }).click();
  await expect(summary).toContainText("场站同步 · 已关闭");
  await expect(summary).toContainText("枪口状态同步 · 已关闭");
  await expect(summary).toContainText("订单补拉 · 已关闭");
  await page.getByLabel("同步数据源").selectOption("customer-second");
  await expect(summary).toContainText("8 座场站 · 47 个枪口");
  await summary.getByRole("button", { name: "设置定时同步" }).click();
  await expect(modal.getByRole("checkbox")).toBeDisabled();
  await expect(inventory).toHaveValue("0");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("schedule-mobile.png") });
  await page.keyboard.press("Escape");
  await expect(modal).not.toBeVisible();
  expect(await summary.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("overview-mobile.png"), fullPage: true });
  await page.getByLabel("同步数据源").selectOption("demo");
  await expect(summary).toHaveCount(0);
  await expect(page.getByRole("button", { name: "同步枪口状态" })).toHaveCount(0);
});

test("read-only regulator filters tasks and requests the exact decimal comparison on demand", async ({ page }, info) => {
  await mock(page, false);
  let requests = 0;
  const comparison: ApiSchemas["OrderReconciliation"] = {
    upstream_orders: 3, local_orders: 3, matched_orders: 2, duplicate_orders: 1,
    recovered_orders: 1, difference_count: 1, upstream_kwh: "123.000001", local_kwh: "123.000002",
    differences: [{ order_hint: "**9208", reason: "订单电量不一致", upstream_kwh: "7.000001", local_kwh: "7.000002" }],
    truncated: false,
  };
  await page.route("**/api/v1/sync/tasks/44/reconciliation", (route) => {
    requests++;
    return route.fulfill({ json: comparison });
  });
  await page.goto(url);
  await expect(page.getByRole("region", { name: "数据接入质量" })).toBeVisible();
  await expect(page.getByRole("button", { name: "设置定时同步" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "同步枪口状态" })).toHaveCount(0);
  await page.getByLabel("任务类型").selectOption("orders");
  const detail = page.getByRole("button", { name: "查看对账详情 SYNC-44" });
  await expect(detail).toContainText("1 条差异");
  await expect(page.getByText("SYNC-45")).toHaveCount(0);
  expect(requests).toBe(0);
  await detail.click();
  const modal = page.getByRole("dialog", { name: "订单对账详情" });
  for (const text of ["123.000001 kWh", "123.000002 kWh", "**9208", "订单电量不一致", "7.000002 kWh"])
    await expect(modal).toContainText(text);
  expect(requests).toBe(1);
  await page.screenshot({ path: info.outputPath("differences.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("differences-mobile.png") });
  expect(await modal.getByRole("region", { name: "订单差异明细" })
    .evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(detail).toBeFocused();
  await expect(page.getByLabel("任务类型")).toHaveValue("orders");
});

test("sync.write without orders.read does not expose the order details action", async ({ page }) => {
  await mock(page, true, false);
  await page.goto(url);
  await expect(page.getByRole("row").filter({ hasText: "SYNC-44" })).toBeVisible();
  await expect(page.getByRole("button", { name: /查看对账详情/ })).toHaveCount(0);
});

test("status sync retains task purpose and original key on a lost response", async ({ page }) => {
  await mock(page);
  const submitted: ApiSchemas["SyncInput"][] = [];
  await page.route("**/api/v1/sync/tasks", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    submitted.push(route.request().postDataJSON());
    return submitted.length === 1 ? route.abort() : route.fulfill({ status: 202, json: { id: 45, status: "pending" } });
  });
  await page.goto(url);
  await page.getByLabel("任务类型").selectOption("orders");
  await page.getByRole("button", { name: "同步枪口状态" }).click();
  await expect(page.getByRole("complementary", { name: "同步请求回执" })).toContainText("枪口状态同步");
  await page.getByRole("button", { name: "按原编号重试同步" }).click();
  await expect(page.getByLabel("任务类型")).toHaveValue("status");
  await expect(page.getByText("SYNC-45")).toBeVisible();
  expect(submitted[0]).toMatchObject({ purpose: "status", force_full: false, source, operator_id: 1 });
  expect(submitted[1]).toEqual(submitted[0]);
});

test("a failed save keeps draft values, and a failed quality read never reports zero", async ({ page }) => {
  await mock(page);
  await page.route("**/api/v1/sync/schedule", (route) =>
    route.fulfill({ status: 409, json: { detail: "客户数据源未启用或未绑定该运营商" } }));
  await page.goto(url);
  await page.getByRole("button", { name: "设置定时同步" }).click();
  const modal = page.getByRole("dialog", { name: "设置定时同步" });
  const inventory = modal.getByLabel("场站同步间隔");
  await inventory.fill("30");
  await modal.getByRole("button", { name: "保存设置" }).click();
  await expect(modal.getByRole("alert")).toContainText("客户数据源未启用");
  await expect(inventory).toHaveValue("30");
  await modal.getByRole("button", { name: "取消" }).click();
  await page.route("**/api/v1/sync/quality?*", (route) => route.fulfill({ status: 503 }));
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "数据质量读取失败" })).toBeVisible();
  await expect(page.getByRole("region", { name: "数据接入质量" })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "SYNC-45" })).toBeVisible();
});

test("the supervision map accounts for unknown states without assigning them to a live category", async ({ page }) => {
  await mock(page);
  await page.route("https://**", (route) => route.abort());
  const totals = { operating: 0, pending_review: null, starred: null, total: 0 };
  const overview: ApiSchemas["MapOverview"] = {
    available: 9, charging: { ...totals, total: 4 }, charging_connectors: 3, fault: 1,
    latest_sync_at: "2026-12-24T01:05:30Z", observed_connectors: 19,
    occupied: 2, offline: 1, operators: 1, swapping: totals,
  };
  await page.route("**/api/v1/map/options", (route) =>
    route.fulfill({ json: { districts: [], classifications: {} } }));
  await page.route("**/api/v1/operators", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/map?*", (route) => route.fulfill({ json: {
    matching: 4, unplottable: 4, mappable: 0, in_view: 0, items: [], overview,
    generated_at: "2026-12-24T01:08:00Z",
  } }));
  await page.route("**/api/v1/map/stations?*", (route) => route.fulfill({ json: { items: [], total: 0 } }));
  await page.goto("/?module=" + encodeURIComponent("全域地图"));
  const states = page.getByLabel("充电枪状态计数");
  await expect(states.getByRole("term")).toHaveText(["占用", "充电", "空闲", "离线", "故障", "其他或未知"]);
  await expect(states.getByRole("definition")).toHaveText(["2", "3", "9", "1", "1", "3"]);
});
