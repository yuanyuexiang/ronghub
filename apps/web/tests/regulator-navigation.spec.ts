import { test, expect, navigateWorkspace, type Page } from "./fixtures";
import { readFileSync } from "node:fs";
import { ratingNavigation } from "./fixtures/current-navigation";
import type { ApiSchemas } from "../src/lib/typed-api";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, username = "regulator") {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
}
for (const role of ["regulator", "association", "operator"] as const)
  test(`rendered ${role} canvas menu matches actual hierarchy and opens a desktop flyout`, async ({
    page,
  }) => {
    await login(page, role === "operator" ? "operator_a" : role);
    const nav = page.getByRole("navigation", {
      name: "业务模块导航",
      exact: true,
    });
    const actual = await nav.evaluate((el) => {
      const items = (parent: Element): unknown[] =>
        Array.from(parent.querySelectorAll(":scope > .navigation-entry")).map(
          (entry) => ({
            label: entry.querySelector(":scope > button > span")!.textContent,
            children: entry.querySelector(":scope > .navigation-flyout")
              ? items(entry.querySelector(":scope > .navigation-flyout")!)
              : [],
          }),
        );
      return Array.from(el.querySelectorAll(":scope > section")).map(
        (group) => ({
          label: group.querySelector(":scope > button > span")!.textContent,
          children: group.querySelector(":scope > .navigation-flyout")
            ? items(group.querySelector(":scope > .navigation-flyout")!)
            : [],
        }),
      );
    });
    const expected = ratingNavigation(role);
    if (role === "association") {
      const overview = expected.find(({ label }) => label === "全域监管");
      expect(overview).toBeDefined();
      overview!.label = "全域总览";
    }
    if (role === "operator") {
      const group = expected.find(({ label }) => label === "接入申请");
      expect(group).toBeDefined();
      group!.children.push({ label: "接口配置", children: [] });
    }
    if (role === "regulator") {
      const group = expected.find(({ label }) => label === "信息发布");
      expect(group).toBeDefined();
      group!.children.push({ label: "监管协议维护", children: [] });
    }
    expect(actual).toEqual(expected);
    await expect(
      nav.locator('.navigation-group-toggle[aria-expanded="true"]'),
    ).toHaveCount(0);
    await page.screenshot({
      path: `../../.backups/canvas-corrected-${role}-collapsed.png`,
    });
    const groupLabel = role === "operator" ? "待办事项" : expected[0].label;
    const group = nav.locator(".navigation-group").filter({
      has: page.getByRole("button", {
        name: `${groupLabel}模块，展开或收起`,
        exact: true,
      }),
    });
    const trigger = group.locator(":scope > button");
    await trigger.click();
    const panel = group.locator(":scope > .navigation-flyout");
    await expect(panel).toBeVisible();
    await expect(trigger).toHaveCSS("font-size", "15px");
    await expect(panel.locator(".navigation-leaf").first()).toHaveCSS("font-size", "14px");
    const side = await page
      .getByRole("complementary", { name: "功能导航" })
      .boundingBox();
    const bounds = await panel.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 1);
    await page.screenshot({
      path: `../../.backups/canvas-corrected-${role}-flyout.png`,
    });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    if (role === "association") {
      const search = page.getByRole("textbox", { name: "筛选功能菜单" });
      await search.fill("全域总览");
      await expect(panel.getByRole("button", { name: "可视化一张图" })).toBeVisible();
      await panel.getByRole("button", { name: "多维度数据筛选" }).click();
      const breadcrumb = page.getByRole("navigation", { name: "当前位置" });
      await expect(breadcrumb).toContainText("多维度数据筛选");
      await expect(breadcrumb).toContainText("全域总览");
      await search.clear();
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await navigateWorkspace(
      page,
      role === "regulator"
        ? "企业申报管理"
        : role === "association"
          ? "企业申报查看"
          : "评定进度查询",
    );
    await expect(nav).toBeHidden();
    if (role !== "operator")
      await expect(page.getByRole("button", { name: "导出申请清单", exact: true })).toBeEnabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `../../.backups/canvas-corrected-${role}-390.png`,
    });
  });

test("desktop sidebar keeps navigation and search usable when collapsed", async ({ page }, testInfo) => {
  await login(page, "operator_a");
  const sidebar = page.getByRole("complementary", { name: "功能导航", exact: true });
  const collapse = page.getByRole("button", { name: "收起侧边栏", exact: true });
  const expand = page.getByRole("button", { name: "展开侧边栏", exact: true });
  const search = page.getByRole("textbox", { name: "筛选功能菜单", exact: true });
  const group = sidebar.getByRole("button", { name: "待办事项模块，展开或收起", exact: true });
  const label = group.locator(".navigation-rail-label");
  const notice = sidebar.getByRole("button", { name: "通知", exact: true });
  const fullWidth = (await sidebar.boundingBox())!.width;

  await search.fill("巡检");
  await collapse.click();
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(search).toHaveCount(0);
  expect((await sidebar.boundingBox())!.width).toBeLessThan(fullWidth / 2);
  await expect(label).toBeHidden();
  await group.hover();
  await expect(label).toBeVisible();
  expect((await label.boundingBox())!.x).toBeGreaterThanOrEqual(
    (await sidebar.boundingBox())!.width,
  );
  await group.click();
  await expect(notice).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(notice).toBeHidden();
  await expect(group).toBeFocused();
  await group.press("Enter");
  await notice.click();
  const heading = page.getByRole("heading", { name: "通知", level: 1, exact: true });
  await expect(heading).toBeFocused();
  await expect(sidebar.locator(".active-group > button"))
    .toHaveAccessibleName("待办事项模块，展开或收起");

  await page.reload();
  await expect(heading).toBeVisible();
  await expect(expand).toBeVisible();
  await page.mouse.move(850, 60);
  await page.screenshot({ path: testInfo.outputPath("sidebar-collapsed.png") });
  const query = page.getByLabel("通知标题", { exact: true });
  await query.fill("尚未查询的通知");
  await expand.click();
  await expect(query).toHaveValue("尚未查询的通知");
  await collapse.click();
  await expect(query).toHaveValue("尚未查询的通知");
  await sidebar.getByRole("button", { name: "搜索功能菜单", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(collapse).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("sidebar-expanded.png") });
});

test("mobile sidebar closes from Escape, backdrop, and module selection", async ({ page }, testInfo) => {
  await login(page, "operator_a");
  await page.getByRole("button", { name: "收起侧边栏", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const sidebar = page.getByRole("complementary", { name: "功能导航", exact: true });
  const toggle = page.getByRole("button", { name: "展开或收起功能导航", exact: true });
  const search = sidebar.getByRole("textbox", { name: "筛选功能菜单", exact: true });
  const backdrop = page.locator(".workspace-navigation-backdrop");

  await expect(sidebar).toBeHidden();
  await toggle.click();
  await expect(search).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".module-navigation button").first()).toBeFocused();
  await expect(page.locator("main.content")).toHaveAttribute("inert", "");
  await expect(backdrop).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("sidebar-mobile-drawer.png") });
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeHidden();
  await expect(toggle).toBeFocused();

  await toggle.click();
  await backdrop.click({ position: { x: 375, y: 40 } });
  await expect(sidebar).toBeHidden();
  await expect(toggle).toBeFocused();

  await navigateWorkspace(page, "通知");
  const heading = page.getByRole("heading", { name: "通知", level: 1, exact: true });
  await expect(heading).toBeFocused();
  await expect(sidebar).toBeHidden();
  await expect(page.locator("main.content")).not.toHaveAttribute("inert", "");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("button", { name: "展开侧边栏", exact: true })).toBeVisible();
});

test("page actions stay inside their business workspace and auxiliary tools stay out of the sidebar", async ({
  page,
}) => {
  await login(page);
  const nav = page.getByRole("navigation", { name: "业务模块导航" });
  for (const name of [
    "运营商审核",
    "巡检计划创建",
    "设备离线告警",
    "通知配置",
    "场站统计",
    "人员账号申请",
    "账号安全",
  ])
    await expect(
      nav.getByRole("button", { name, exact: true, includeHidden: true }),
    ).toHaveCount(0);
  await navigateWorkspace(page, "巡检任务管理");
  await expect(
    page.getByRole("button", { name: "新增", exact: true }),
  ).toBeVisible();
  await navigateWorkspace(page, "告警数据");
  await page.getByRole("tab", { name: "设备离线告警", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "设备离线告警", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await navigateWorkspace(page, "角色管理");
  await expect(page).toHaveURL(/view=roles/);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "角色管理", level: 1 }),
  ).toBeVisible();
  await navigateWorkspace(page, "账号安全");
  await expect(
    page.getByRole("heading", { name: "账号手机验证", exact: true }),
  ).toBeVisible();
});
test("interface review opens from an inbox task and stays under station data sync", async ({ page }) => {
  const existing = {
    operator_id: 101,
    operator_name: "已暂停的测试运营商",
    status: "paused",
    version: 3,
    service_origin: "https://charging.example.test",
    client_operator_id: "CLIENT001",
    upstream_operator_id: "SOURCE001",
    authorized_districts: ["鼓楼区"],
    review_ready: false,
    credentials_saved: true,
    destination_ready: true,
  } satisfies ApiSchemas["InterfaceStatus"];
  const pending = {
    ...existing,
    operator_id: 102,
    operator_name: "待核验的测试运营商",
    status: "pending",
  } satisfies ApiSchemas["InterfaceStatus"];
  await page.route("**/api/v1/charging-interfaces", (route) =>
    route.fulfill({ json: { items: [existing, pending] } }),
  );
  await page.route("**/api/v1/inbox/count", (route) =>
    route.fulfill({ json: { pending: 1, unread: 0 } }),
  );
  await page.route("**/api/v1/inbox?*", (route) =>
    route.fulfill({
      json: {
        pending: 1,
        unread: 0,
        has_more: false,
        items: [
          {
            key: "charging_interface:102:task",
            target: "charging_interface",
            record_id: pending.operator_id,
            application_kind: null,
            title: "接口接入待审核",
            subject: pending.operator_name,
            note: "",
            task: true,
            urgent: false,
            unread: false,
            occurred_at: "2026-12-09T00:00:00Z",
          },
        ],
      } satisfies ApiSchemas["InboxPage"],
    }),
  );
  await login(page);
  const nav = page.getByRole("navigation", { name: "业务模块导航" });
  await expect(nav.getByRole("button", { name: "接口接入审核", exact: true, includeHidden: true })).toHaveCount(0);

  await page.getByRole("button", { name: /^通知中心/ }).click();
  await page.getByRole("button", { name: /接口接入待审核/ }).click();
  await expect(page).toHaveURL(/view=interfaces/);
  await expect(page.getByRole("heading", { name: "场站数据同步", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: pending.operator_name, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "校验接口", exact: true })).toBeEnabled();

  await page.getByRole("button", { name: "返回接口记录" }).click();
  const records = page.getByRole("table", { name: "接口接入申请" });
  await expect(records.getByRole("row", { name: /已暂停的测试运营商/ })).toContainText("已暂停");
  await page.getByRole("button", { name: "返回同步任务" }).click();
  await expect(page.getByRole("heading", { name: "数据同步任务" })).toBeVisible();
  await page.getByRole("button", { name: "接口接入记录" }).click();
  await expect(records).toBeVisible();

  await page.goto("/?module=" + encodeURIComponent("接口接入审核"));
  await expect(page).toHaveURL(/view=interfaces/);
  await expect(records).toBeVisible();
});

test("regulator collaboration distinguishes shared published results from an unavailable external sync", async ({
  page,
}) => {
  await login(page, "regulator");
  await navigateWorkspace(page, "监管协同应用");
  await expect(
    page.getByRole("region", { name: "监管协同应用", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "全部同步", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("外部监管系统尚未接通", { exact: false }),
  ).toBeVisible();
});

test("subsidy statistics keeps only the real third-level menu and station drill-down stays in the page", async ({
  page,
}) => {
  await login(page);
  const nav = page.getByRole("navigation", { name: "业务模块导航" });
  await nav
    .getByRole("button", { name: "补贴管理模块，展开或收起", exact: true })
    .click();
  const branch = nav.getByRole("button", { name: "补贴统计", exact: true });
  await branch.click();
  await expect(branch).toHaveAttribute("aria-expanded", "true");
  const panel = branch
    .locator("xpath=..")
    .locator(":scope > .navigation-flyout");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button")).toHaveText([
    "运营商统计",
    "补贴明细",
  ]);
  const parent = branch
    .locator('xpath=ancestor::div[contains(@class,"navigation-flyout")]')
    .first();
  const a = await parent.boundingBox(),
    b = await panel.boundingBox();
  expect(b!.x).toBeGreaterThanOrEqual(a!.x + a!.width - 1);
  await page.screenshot({
    path: "../../.backups/canvas-corrected-regulator-third-level.png",
  });
  await panel.getByRole("button", { name: "运营商统计", exact: true }).click();
  await expect(
    page.getByRole("navigation", { name: "补贴业务视图" }),
  ).toHaveCount(0);
  // Prototype 394U07opk enters on the current month.
  await expect(page.getByLabel("补贴统计周期", { exact: true })).toHaveValue(
    "month",
  );
  await page.getByLabel("补贴统计周期", { exact: true }).selectOption("year");
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/v1/subsidy/statistics" &&
      new URL(r.url()).searchParams.get("dimension") === "operator" &&
      new URL(r.url()).searchParams.get("start_date")!.endsWith("-01-01"),
  );
  await page
    .getByRole("button", { name: "查询运营商统计", exact: true })
    .click();
  expect((await response).status()).toBe(200);
  await expect(page).toHaveURL(/view=statistics.operator/);
  await expect(
    page.getByRole("heading", { name: "运营商统计", level: 1, exact: true }),
  ).toBeVisible();
  const listTitle = page.getByRole("heading", { name: "运营商统计", level: 2, exact: true });
  await expect(listTitle).toHaveCSS("position", "absolute");
  await expect(nav.locator(".active-group > button")).toContainText("补贴管理");
  await navigateWorkspace(page, "运营商充电及补贴统计分析", false);
  await expect(
    page.getByRole("heading", { name: "运营商充电及补贴统计分析", level: 1, exact: true }),
  ).toBeVisible();
  await expect(listTitle).toHaveCSS("position", "absolute");
});
