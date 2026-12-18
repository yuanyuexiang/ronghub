import { test, expect, navigateWorkspace, type Page } from "./fixtures";
import { readFileSync } from "node:fs";
import { ratingNavigation } from "./fixtures/current-navigation";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, user: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(user);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
}
for (const [account, leaf] of [
  ["regulator", "电量数据"],
  ["operator_a", "电量日汇总"],
]) {
  test(`daily energy opens with visible dates for ${account}`, async ({ page }) => {
    await login(page, account);
    await page.evaluate(() => localStorage.setItem("ronghub.query.folded", "1"));
    await navigateWorkspace(page, leaf);

    const daily = page.getByRole("region", { name: "电量与补贴日汇总", exact: true });
    const from = daily.getByLabel("日汇总开始日期");
    const to = daily.getByLabel("日汇总结束日期");
    await expect(from).toBeVisible();
    await expect(to).toBeVisible();
    const exportButton = daily.getByRole("button", { name: "导出日汇总", exact: true });
    const searchButton = daily.getByRole("button", { name: "查询日汇总", exact: true });
    await expect(exportButton).toBeEnabled();
    const [dateBox, exportBox, searchBox, tableBox] = await Promise.all([
      from.boundingBox(), exportButton.boundingBox(), searchButton.boundingBox(),
      daily.getByRole("table").boundingBox(),
    ]);
    expect(Math.abs(dateBox!.x - exportBox!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(dateBox!.x - tableBox!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(dateBox!.y + dateBox!.height - searchBox!.y - searchBox!.height))
      .toBeLessThanOrEqual(2);
    await expect(daily.getByRole("columnheader")).toHaveText([
      "日期", "电量汇总（度）", "补贴汇总（元）",
    ]);

    const initialDate = await from.inputValue();
    await from.fill("2025-01-01");
    await daily.getByRole("button", { name: "隐藏", exact: true }).click();
    await expect(from).toBeHidden();
    await daily.getByRole("button", { name: "展开", exact: true }).click();
    await expect(from).toHaveValue("2025-01-01");
    await daily.getByRole("button", { name: "重置日汇总", exact: true }).click();
    await expect(from).toHaveValue(initialDate);

    const download = page.waitForEvent("download");
    await exportButton.click();
    expect((await download).suggestedFilename()).toBe("ronghub-daily-energy.csv");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(from).toBeVisible();
    const frame = daily.locator(".table-wrap");
    expect(await frame.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
  });
}
test("remaining regulator primary views follow prototype business objects", async ({
  page,
}) => {
  await login(page, "regulator");
  await page.evaluate(() => window.localStorage.setItem("ronghub.query.folded", "1"));
  await navigateWorkspace(page, "动态监控");
  const monitor = page.getByRole("region", {
    name: "动态监控工作区",
    exact: true,
  });
  await expect(
    monitor.getByRole("heading", { name: "监控数据", exact: true }),
  ).toBeVisible();
  await expect(
    monitor.getByRole("button", { name: "查询监控", exact: true }),
  ).toBeEnabled();
  await expect(monitor.getByRole("button", { name: /导出/ })).toHaveCount(0);
  await expect(monitor.getByLabel("每分钟刷新")).toHaveCount(0);
  await expect(monitor.getByLabel("监控场站名称")).toBeVisible();
  await expect(monitor.getByLabel("监控所属区域")).toBeVisible();
  await monitor.getByRole("button", { name: "隐藏", exact: true }).click();
  await expect(monitor.getByLabel("监控场站名称")).toBeHidden();
  await monitor.getByRole("button", { name: "展开", exact: true }).click();
  await monitor.getByLabel("监控要素类别").selectOption("electrical");
  const response = page.waitForResponse(
    (r) =>
      r.url().includes("/page-views/monitoring?") &&
      r.url().includes("element=electrical"),
  );
  await monitor.getByRole("button", { name: "查询监控", exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(monitor).toContainText("该类测点尚未接入");
  const refreshResponse = page.waitForResponse(
    (r) =>
      r.url().includes("/page-views/monitoring?") &&
      r.url().includes("element=electrical"),
  );
  await monitor.getByRole("button", { name: "更新", exact: true }).click();
  expect((await refreshResponse).status()).toBe(200);
  await expect(monitor).toContainText("该类测点尚未接入");
  await page.evaluate(() => window.localStorage.setItem("ronghub.query.folded", "0"));
  await navigateWorkspace(page, "历史运行与质量观测");
  await expect(page).toHaveURL(/view=history/);
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "历史运行与质量观测" }),
  ).toBeVisible();
  await expect(monitor).toBeHidden();
  await navigateWorkspace(page, "返回动态监控");
  await expect(monitor).toBeVisible();
  await navigateWorkspace(page, "接入管理");
  const directory = page.getByRole("region", { name: "场站信息查询", exact: true });
  const filters = directory.getByRole("form", { name: "查询条件" });
  const stationSearch = filters.getByPlaceholder("请输入电站名称");
  await expect(stationSearch).toBeVisible();
  await expect(filters.getByRole("combobox")).toHaveCount(3);
  await expect(filters.getByRole("button", { name: "更多筛选" })).toHaveCount(0);
  await expect(directory.getByRole("heading", { name: "场站列表" })).toHaveCount(0);
  await expect(directory.getByRole("columnheader")).toHaveText([
    "场站名称", "运营商", "区域", "详细地址", "场站种类", "接入状态",
    "首次接入时间", "投运核销", "星级评级", "操作",
  ]);
  await expect(directory.getByRole("button", { name: "导出场站CSV" })).toBeEnabled();
  await expect(directory.getByRole("button", { name: "查看申请记录" })).toHaveCount(0);
  await expect(directory.getByLabel("每页条数", { exact: true })).toHaveValue("10");
  await stationSearch.fill("尚未查询的场站条件");
  await filters.getByRole("button", { name: "隐藏", exact: true }).click();
  await expect(stationSearch).toBeHidden();
  await filters.getByRole("button", { name: "展开", exact: true }).click();
  await expect(stationSearch).toHaveValue("尚未查询的场站条件");
  await navigateWorkspace(page, "场站申请记录");
  await expect(page).toHaveURL(/view=queue/);
  await expect(directory).toBeHidden();
  await page.getByRole("button", { name: "返回场站列表", exact: true }).click();
  await expect(page).toHaveURL(/view=all/);
  await expect(stationSearch).toBeVisible();
  await page.evaluate(() => window.localStorage.setItem("ronghub.query.folded", "1"));
  await navigateWorkspace(page, "投运与核销管理");
  await expect(directory.getByRole("heading", { name: "场站列表" })).toHaveCount(0);
  await expect(directory.getByRole("columnheader", { name: "星级评级" })).toBeVisible();
  const moreFilters = filters.getByRole("button", { name: "更多筛选" });
  await expect(moreFilters).toHaveAttribute("aria-expanded", "false");
  await moreFilters.click();
  await expect(directory.getByLabel("星级评级筛选")).toBeVisible();
  await navigateWorkspace(page, "补贴规则配置");
  await expect(
    page.getByRole("region", { name: "补贴规则设置", exact: true }),
  ).toBeVisible();
  await navigateWorkspace(page, "电量数据");
  await expect(
    page.getByRole("columnheader", { name: "日期", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: /补贴/ }).first(),
  ).toBeVisible();
  await navigateWorkspace(page, "设备日电量与核算证据");
  await expect(
    page.getByRole("region", { name: "设备日观测", exact: true }),
  ).toBeVisible();
  await navigateWorkspace(page, "返回电量数据");
  // The prototype alert analysis is a summary plus a per-station table.
  await navigateWorkspace(page, "告警分析");
  const analysis = page.getByRole("region", { name: "告警分析", exact: true });
  await expect(
    page.getByRole("heading", { level: 1, name: "告警分析", exact: true }),
  ).toBeVisible();
  await expect(
    analysis.getByRole("heading", { name: "统计汇总", exact: true }),
  ).toBeVisible();
  // The prototype utilization page is a filtered per-object table.
  await navigateWorkspace(page, "利用率统计");
  const utilization = page.getByRole("region", { name: "利用率统计", exact: true });
  await expect(
    utilization.getByRole("heading", { name: "利用率统计", exact: true }),
  ).toBeVisible();
  await expect(utilization.getByLabel("统计周期", { exact: true })).toBeVisible();
  await navigateWorkspace(page, "用电分析");
  await expect(page.getByText("同比", { exact: false }).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "查询统计", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: "../../.backups/remaining-regulator-power.png",
  });
});
test("publication filters, construction exports and alert configuration preserve the sidebar workflow", async ({
  page,
}) => {
  await login(page, "regulator");
  await navigateWorkspace(page, "自定义通知发布");
  await page.getByLabel("推送状态", { exact: true }).selectOption("published");
  await page
    .getByLabel("运营商回复状态", { exact: true })
    .selectOption("false");
  const noticeQuery = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/content" &&
      url.searchParams.get("publish_state") === "published" &&
      url.searchParams.get("replied") === "false"
    );
  });
  await page.getByRole("button", { name: "查询内容", exact: true }).click();
  expect((await noticeQuery).status()).toBe(200);
  const noticeExport = await page
    .getByRole("link", { name: "导出当前查询内容元数据" })
    .getAttribute("href");
  expect(new URL(noticeExport!, page.url()).searchParams.get("replied")).toBe(
    "false",
  );
  for (const leaf of ["运营商充电及补贴统计分析", "运营商统计"]) {
    await navigateWorkspace(page, leaf);
    await expect(page.getByLabel("补贴统计周期")).toHaveValue("month");
  }
  for (const [leaf, name] of [
    ["建站统计（区域）", "区域名称"],
    ["建站统计（运营商）", "运营商名称"],
  ]) {
    await navigateWorkspace(page, leaf);
    await expect(
      page.getByRole("columnheader", { name, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "场站数环比", exact: true }),
    ).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出建站统计CSV" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toContain("建站统计");
    const { readFileSync } = await import("node:fs");
    const csv = readFileSync((await file.path())!, "utf8");
    expect(csv.replace(/^\ufeff/, "").split(/\r?\n/)[0]).toContain(name + ",排名,场站数");
  }
  await navigateWorkspace(page, "告警配置");
  const categories = page.getByRole("navigation", { name: "告警配置分类" });
  const deviceRules = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/alerts/configured-rules" &&
      url.searchParams.get("kind_group") === "device"
    );
  });
  await categories
    .getByRole("button", { name: "设备充电告警", exact: true })
    .click();
  expect((await deviceRules).status()).toBe(200);
  await categories
    .getByRole("button", { name: "通知配置", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "告警通知配置", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "告警配置", level: 1, exact: true }),
  ).toBeVisible();
});
test("regulator indicators and collaboration expose classified standards and application queue", async ({
  page,
}) => {
  await login(page, "regulator");
  await navigateWorkspace(page, "评价标准管理");
  await expect(
    page.getByRole("region", { name: "分类评价指标", exact: true }),
  ).toBeVisible();
  const catalogue = page.getByRole("region", {
    name: "分类评价指标",
    exact: true,
  });
  const firstDetail = catalogue
    .getByRole("button", { name: "详情", exact: true })
    .first();
  await firstDetail.click();
  const indicator = catalogue.getByRole("region", {
    name: "指标详情",
    exact: true,
  });
  await expect(
    indicator.getByRole("heading", { name: "阈值配置", exact: true }),
  ).toBeVisible();
  await indicator
    .getByRole("button", { name: "返回指标列表", exact: true })
    .click();
  await expect(page.getByText("版本管理", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("指标目录标准版本")).toHaveCount(0);
  const add = catalogue.getByRole("button", { name: "新增指标", exact: true });
  await add.click();
  await expect(
    page.getByRole("heading", { name: "新增指标", exact: true }),
  ).toBeVisible();
  await expect(add).toBeHidden();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "返回评价标准", exact: true }).click();
  await expect(add).toBeVisible();
  await navigateWorkspace(page, "监管协同应用");
  const area = page.getByRole("region", { name: "监管协同应用", exact: true });
  await expect(
    area.getByRole("columnheader", { name: "申报时间", exact: true }),
  ).toBeVisible();
  await expect(
    area.getByRole("button", { name: "全部同步", exact: true }),
  ).toBeDisabled();
  await expect(
    area.getByRole("button", { name: "查询协同申报记录", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: "../../.backups/remaining-regulator-collaboration.png",
  });
  await navigateWorkspace(page, "公示查询服务");
  const stationType = page.getByLabel("公示场站种类", { exact: true });
  await expect(stationType).toHaveValue("");
  const stationName = page.getByLabel("公示场站企业", { exact: true });
  await stationName.focus();
  await stationName.press("Tab");
  await expect(page.getByLabel("公示结果状态", { exact: true })).toBeFocused();
  const changed = page.waitForResponse(
    (r) =>
      r.url().includes("/ratings/publications?") &&
      r.url().includes("station_type=swapping"),
  );
  await stationType.selectOption("swapping");
  await page.getByRole("button", { name: "查询公示", exact: true }).click();
  expect((await changed).status()).toBe(200);
});
test("operator dedicated overview exposes map, ranking and scoped shortcuts on desktop and mobile", async ({
  page,
}) => {
  await login(page, "operator_a");
  // Prototype a5f7lKByn: figure cards, access figures, messages, ranking and map card.
  const workbench = page.getByLabel("运营商接入汇总", { exact: true });
  await expect(workbench).toBeVisible();
  for (const section of [
    "场站概览",
    "电桩概览",
    "累计统计",
    "接入概览",
    "待办与消息",
  ])
    await expect(page.getByLabel(section, { exact: true })).toBeVisible();
  await expect(page.getByLabel("电桩概览", { exact: true })).toContainText(
    "直流",
  );
  // The prototype card is map-only; the keyboard-reachable list is folded below it.
  await expect(
    page.getByRole("form", { name: "地图快速筛选", exact: true }),
  ).toBeVisible();
  await page.getByText(/^场站列表（\d+）$/).click();
  await expect(workbench.locator(".map-list-fold-count")).toBeHidden();
  await expect(
    workbench.getByRole("navigation", { name: "地图列表分页", exact: true }).getByRole("status"),
  ).toHaveText(/^共 \d+ 站$/);
  await page
    .getByRole("button", { name: /^查看地图场站：/ })
    .first()
    .click();
  const card = page.getByRole("dialog", { name: /场站信息$/ });
  for (const block of [
    "场站信息",
    "运营信息",
    "今日电量（度）",
    "设备运行情况",
  ])
    await expect(card.getByRole("heading", { name: block })).toBeVisible();
  await expect(card).toContainText("终端状态");
  const moreDetail = card.getByRole("button", { name: "更多详情", exact: true });
  await moreDetail.click();
  await expect(page.getByRole("complementary", { name: "功能导航" })).toBeVisible();
  await expect(card).toBeHidden();
  const detail = page.getByRole("region", { name: "场站详情", exact: true });
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(moreDetail).toBeFocused();
  await card.getByRole("button", { name: "关闭场站信息" }).click();
  await expect(
    page.getByRole("region", { name: "昨日电量排名", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "监管通知", exact: true }),
  ).toBeVisible();
  // No loading or error notice remains; the pager's own total is a status too.
  await expect(
    page
      .getByLabel("昨日电量排名", { exact: true })
      .locator('[role="status"]:not(.pager-total)'),
  ).toHaveCount(0);
  await page.screenshot({
    path: "../../.backups/remaining-operator-overview.png",
  });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.backups/remaining-operator-overview-390.png",
  });
});

test("all 58 canvas menu leaves render settled business content and use the shared table style", async ({
  browser,
}) => {
  test.setTimeout(180000);
  const fs = await import("node:fs");
  fs.mkdirSync("../../.backups/page-alignment-followup", { recursive: true });
  type Entry = { label: string; children: Entry[] };
  const leaves = (entries: Entry[]): string[] =>
    entries.flatMap((e) =>
      e.children.length ? leaves(e.children) : [e.label],
    );
  const inventory: unknown[] = [];
  for (const role of ["regulator", "association", "operator"] as const) {
    const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
      }),
      page = await context.newPage();
    const errors: string[] = [],
      failed: string[] = [],
      pending = new Set<unknown>();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/")) pending.add(r);
    });
    page.on("requestfinished", (r) => pending.delete(r));
    page.on("requestfailed", (r) => pending.delete(r));
    page.on("response", (r) => {
      if (
        r.url().includes("/api/v1/") &&
        r.status() >= 400 &&
        !r.url().includes("/auth/me")
      )
        failed.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    try {
      await login(page, role === "operator" ? "operator_a" : role);
      let i = 0;
      for (const name of leaves(ratingNavigation(role))) {
        await navigateWorkspace(page, name);
        await expect
          .poll(
            async () => {
              await page.evaluate(
                () =>
                  new Promise<void>((resolve) =>
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() => resolve()),
                    ),
                  ),
              );
              return pending.size;
            },
            { timeout: 20000 },
          )
          .toBe(0);
        const title = page
          .getByRole("navigation", { name: "当前位置", exact: true })
          .getByRole("heading", { level: 1 });
        await expect(title).toBeVisible();
        await expect(title).toHaveAttribute("aria-current", "page");
        await expect(page.locator("main")).toBeVisible();
        await expect(page.locator("main > .heading")).toHaveCount(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        const topGap = await page.locator("main.content").evaluate((main) => {
          function firstContent(element: Element): Element | undefined {
            for (const child of element.children) {
              const style = getComputedStyle(child);
              const rect = child.getBoundingClientRect();
              if (
                style.visibility === "hidden" ||
                style.position === "absolute" || style.position === "fixed" ||
                rect.width === 0 || rect.height === 0 ||
                child.matches(".footer")
              ) continue;
              if (
                style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
                parseFloat(style.borderTopWidth) > 0 ||
                child.matches("h1, h2, h3, p, button, a, input, select")
              ) return child;
              const content = firstContent(child);
              if (content) return content;
            }
          }
          const first = firstContent(main);
          const header = main.previousElementSibling;
          return first && header
            ? first.getBoundingClientRect().top - header.getBoundingClientRect().bottom
            : null;
        });
        expect(topGap, `${role} / ${name}`).toBe(12);
        const unstyledTables = await page.locator("main").evaluate((main) =>
          [...main.querySelectorAll("table:not(.sr-only)")].flatMap((table) => {
            if (!table.getClientRects().length || table.closest(".rich-table-wrap")) return [];
            const headings = [...table.querySelectorAll("thead th")];
            if (!headings.length) return [];
            const frame = getComputedStyle(table.parentElement!);
            const styled = frame.borderTopWidth === "1px" &&
              frame.borderTopLeftRadius === "8px" &&
              headings.every((cell) => getComputedStyle(cell).backgroundColor === "rgb(238, 242, 247)");
            return styled ? [] : [headings.map((cell) => cell.textContent?.trim())];
          }),
        );
        expect(unstyledTables, `${role} / ${name}`).toEqual([]);
        await page.screenshot({
          path: `../../.backups/page-alignment-followup/${role}-${++i}.png`,
        });
        inventory.push({
          role,
          name,
          url: page.url(),
          pageTitle: await title.innerText(),
          headings: await page
            .locator("main h1,main h2")
            .filter({ visible: true })
            .allTextContents(),
          columns: await page.getByRole("columnheader").allTextContents(),
        });
      }
      expect(errors).toEqual([]);
      expect(failed).toEqual([]);
    } finally {
      await context.close();
    }
  }
  expect(inventory).toHaveLength(58);
  fs.writeFileSync(
    "../../.backups/page-alignment-followup/58-pages.json",
    JSON.stringify(inventory, null, 2),
  );
});
