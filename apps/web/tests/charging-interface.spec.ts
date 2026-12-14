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
const url = "/?module=" + encodeURIComponent("接口接入");

test.beforeEach(async ({ page }) => {
  // The shell can request its default dashboard before resolving the deep link.
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        role: "operator",
        operator_id: 1,
        username: "operator_a",
        allowed_districts: null,
        permissions: [
          "applications.read",
          "applications.submit",
          "stations.read",
        ],
        csrf_token: "test",
        must_change_password: false,
        role_profile_id: null,
        password_min_length: 12,
        demo_mode: true,
      } satisfies ApiSchemas["CurrentUser"],
    }),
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

test("migrated pull shows historical configuration separately from current availability", async ({
  page,
}, info) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: { ...own, previous_pull: previous } }),
  );
  await page.goto(url);
  const panel = page.getByRole("region", { name: "接口配置", exact: true });
  await expect(panel.getByText("当前未启用")).toBeVisible();
  await expect(panel.getByText(previous.service_origin)).toBeVisible();
  await expect(panel.getByText(/09:32/)).toBeVisible();
  await expect(
    panel.getByText("5 座场站 · 8 台设备 · 16 个充电接口"),
  ).toBeVisible();
  await expect(panel.locator("form")).toBeHidden();
  await panel.screenshot({ path: info.outputPath("pull-history.png") });
  await panel.getByRole("button", { name: "发起接入申请" }).click();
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
  await panel.getByRole("button", { name: "收起申请表" }).click();
  await page.getByRole("button", { name: "拉取＋推送" }).click();
  await expect(page.getByRole("heading", { name: "主动推送" })).toBeVisible();
  await expect(panel.getByText(previous.service_origin)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByText(previous.service_origin)).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await panel.screenshot({ path: info.outputPath("pull-mobile.png") });
});

test("unconfigured operators see the open application", async ({ page }) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({ json: own }),
  );
  await page.goto(url);
  await expect(page.getByText("未配置", { exact: true })).toBeVisible();
  await expect(page.getByText("接口接入申请表")).toBeVisible();
  await expect(page.getByText("历史拉取配置")).toHaveCount(0);
});

test("active pilot shows its runtime status and last successful inventory", async ({
  page,
}) => {
  await page.route("**/api/v1/charging-interfaces/me", (route) =>
    route.fulfill({
      json: {
        ...own,
        pull_available: true,
        last_success_at: previous.last_success_at,
        interface: {
          operator_name: own.operator_name,
          operator_id: 1,
          status: "pilot",
          version: 0,
          service_origin: previous.service_origin,
          client_operator_id: previous.client_operator_id,
          upstream_operator_id: previous.upstream_operator_id,
          authorized_districts: ["鼓楼区"],
          review_ready: false,
          destination_ready: false,
        },
      } satisfies ApiSchemas["OwnInterface"],
    }),
  );
  await page.goto(url);
  await expect(page.getByText("已启用", { exact: true })).toBeVisible();
  await expect(page.getByText("试点接口", { exact: true })).toBeVisible();
  await expect(page.getByText(/09:32/)).toBeVisible();
  await expect(page.getByText("接口接入申请表")).toBeHidden();
});

test("read-only viewers can identify a previous connection without inventory access", async ({
  page,
}) => {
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
  await expect(page.getByText("发起接入申请")).toHaveCount(0);
  await expect(page.getByText("接口接入申请表")).toHaveCount(0);
});
