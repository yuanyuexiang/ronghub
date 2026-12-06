import { navigateWorkspace, test, expect, type Page, pagerTotal } from "./fixtures";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chooseRatingStandard, pickStation } from "./station";
import { returnToBusinessList } from "./business-workspace";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
function fixture(...args: string[]) {
  return JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "create", ...args],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
}
function clean(id: number) {
  execFileSync(
    "uv",
    [
      "run",
      "python",
      "-m",
      "app.browser_fixture",
      "clean",
      "--station",
      String(id),
    ],
    { cwd: "../server", stdio: "pipe" },
  );
}
async function login(page: Page, account: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(account);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
}

async function openAlertTab(page: import("@playwright/test").Page, name: string) {
  // Tabs sit on the list; an open event detail keeps them hidden.
  const tab = page.getByRole("tab", { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

test("safety details preserve paged queries and protect unsaved replies and acknowledgment", async ({
  browser,
}) => {
  const value = fixture("--inspection-history", "25", "--alert-history", "25");
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    const [op, reg] = await Promise.all(contexts.map((c) => c.newPage()));
    await login(op, "operator_a");
    await login(reg, "regulator");
    await navigateWorkspace(op, "整改任务");
    await op.getByLabel("巡检检索名称", { exact: true }).fill(value.name);
    await op.getByRole("button", { name: "查询巡检记录", exact: true }).click();
    await expect(
      pagerTotal(op, 25),
    ).toBeVisible();
    await op.getByRole("button", { name: "巡检下一页", exact: true }).click();
    await op
      .getByRole("row")
      .filter({
        has: op.getByTitle(`TASK-${value.task_ids[0]}`, { exact: true }),
      })
      .getByRole("button", { name: "执行", exact: true })
      .click();
    await expect(
      op.getByLabel("巡检检索名称", { exact: true }),
    ).not.toBeVisible();
    await op
      .getByLabel("巡检处理说明", { exact: true })
      .fill("尚未提交的现场整改反馈");
    op.once("dialog", (d) => d.dismiss());
    await op.getByRole("button", { name: "关闭任务详情", exact: true }).click();
    await expect(op.getByLabel("巡检处理说明", { exact: true })).toHaveText(
      "尚未提交的现场整改反馈",
    );
    op.once("dialog", (d) => d.dismiss());
    await navigateWorkspace(op, "企业资料");
    await expect(op.getByLabel("巡检处理说明", { exact: true })).toBeVisible();
    const taskDetail = op.locator('[aria-label="巡检任务详情"]');
    const alignment = await taskDetail.evaluate((detail) => {
      const title = detail.querySelector(".detail-heading h2")!;
      const cards = [...detail.querySelectorAll(".inspection-detail-main .review-block")];
      const left = (element: Element) => Math.round(element.getBoundingClientRect().left);
      return {
        title: left(title),
        cards: cards.map(left),
        headingInset: left(cards[0].querySelector("h3")!) +
          parseFloat(getComputedStyle(cards[0].querySelector("h3")!).paddingLeft),
        label: left(cards[0].querySelector("dt")!),
        labelAlign: getComputedStyle(cards[0].querySelector("dt")!).textAlign,
      };
    });
    expect(alignment.cards).toEqual(Array(3).fill(alignment.title));
    expect(alignment.label).toBe(alignment.headingInset);
    expect(alignment.labelAlign).toBe("start");
    await op.screenshot({
      path: "../../.backups/batch34-current-inspection-detail.png",
      fullPage: true,
    });
    op.once("dialog", (d) => d.accept());
    await returnToBusinessList(op, "巡检");
    await expect(op.getByLabel("巡检检索名称", { exact: true })).toHaveValue(
      value.name,
    );
    await expect(
      pagerTotal(op, 25),
    ).toBeVisible();
    await navigateWorkspace(reg, "告警数据");
    await reg.getByLabel("告警检索名称", { exact: true }).fill(value.name);
    await reg
      .getByRole("button", { name: "查询告警记录", exact: true })
      .click();
    // Offline-duration events sit under the 设备离线告警 tab (prototype dbqFMGSjf).
    await openAlertTab(reg, "设备离线告警");
    // Prototype 告警原因 offers only the reasons this tab's events can carry.
    await expect(
      reg.getByLabel("告警原因", { exact: true }).locator("option"),
    ).toHaveText(["全部", "设备离线超时"]);
    await expect(
      pagerTotal(reg, 25),
    ).toBeVisible();
    await reg.getByRole("button", { name: "告警下一页", exact: true }).click();
    await reg
      .getByRole("row")
      .filter({
        has: reg.getByTitle(`ALERT-${value.event_ids[0]}`, { exact: true }),
      })
      .getByRole("button", { name: "详情", exact: true })
      .click();
    await reg
      .getByLabel("告警确认依据", { exact: true })
      .fill("未提交的确认依据");
    reg.once("dialog", (d) => d.dismiss());
    await reg
      .getByRole("button", { name: "关闭告警详情", exact: true })
      .click();
    await expect(reg.getByLabel("告警确认依据", { exact: true })).toHaveValue(
      "未提交的确认依据",
    );
    await reg.screenshot({
      path: "../../.backups/batch34-current-alert-detail.png",
      fullPage: true,
    });
    reg.once("dialog", (d) => d.accept());
    await returnToBusinessList(reg, "告警");
    await expect(
      pagerTotal(reg, 25),
    ).toBeVisible();
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
    clean(value.station_id);
  }
});

test("subsidy workspaces separate policy and statistics while protecting the statement draft", async ({
  page,
}) => {
  const value = fixture("--operating");
  try {
    await login(page, "operator_a");
    await navigateWorkspace(page, "补贴申报");
    await expect(
      page.getByRole("navigation", { name: "补贴业务视图", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "查询补贴记录", exact: true }),
    ).toBeEnabled();
    const main = page.locator("main.content");
    const tools = ["政策与单站申报", "补贴统计", "设备电量数据", "电量日汇总"];
    for (const name of tools)
      await expect(main.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    const more = page.getByRole("button", { name: "更多功能", exact: true });
    await more.click();
    const auxiliary = page.getByRole("navigation", {
      name: "辅助功能导航",
      exact: true,
    });
    for (const name of tools)
      await expect(
        auxiliary.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 900 });
    await more.click();
    const policyLink = auxiliary.getByRole("button", {
      name: "政策与单站申报",
      exact: true,
    });
    await expect(policyLink).toHaveCSS("font-size", "13px");
    await page.keyboard.press("Escape");
    const station = await page
      .getByLabel("补贴申请场站", { exact: true })
      .boundingBox();
    const year = await page
      .getByLabel("补贴申请年度筛选", { exact: true })
      .boundingBox();
    // Folded extras (年度) follow the prototype's own conditions (场站).
    expect(year!.y).toBeGreaterThanOrEqual(station!.y);
    await page.setViewportSize(desktop);
    await page.screenshot({
      path: "../../.backups/batch34-current-subsidy-list.png",
      fullPage: true,
    });
    await expect(
      page.getByRole("heading", { name: "补贴申请记录", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("补贴场站", { exact: true }),
    ).not.toBeVisible();
    await pickStation(page, "补贴场站", value);
    await page
      .getByLabel("补贴政策", { exact: true })
      .selectOption({ label: "演示按电量补贴（非正式政策） V1" });
    await page
      .getByLabel("补贴申请说明", { exact: true })
      .fill("校正验证申报说明");
    await page
      .getByRole("button", { name: "核算并创建草稿", exact: true })
      .click();
    await expect(
      page.getByLabel("修改补贴申请说明", { exact: true }),
    ).toHaveValue("校正验证申报说明");
    await page
      .getByLabel("修改补贴申请说明", { exact: true })
      .fill("暂未保存的申请说明");
    page.once("dialog", (d) => d.dismiss());
    await page
      .getByRole("button", { name: "关闭补贴详情", exact: true })
      .click();
    await expect(
      page.getByLabel("修改补贴申请说明", { exact: true }),
    ).toHaveValue("暂未保存的申请说明");
    page.once("dialog", (d) => d.dismiss());
    await navigateWorkspace(page, "企业资料");
    await expect(
      page.getByLabel("修改补贴申请说明", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: "../../.backups/batch34-current-subsidy-detail.png",
      fullPage: true,
    });
    page.once("dialog", (d) => d.accept());
    await page
      .getByRole("button", { name: "关闭补贴详情", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "补贴申请记录", exact: true }),
    ).toBeVisible();
    await navigateWorkspace(page, "补贴统计");
    await expect(
      page.getByRole("region", { name: "补贴统计", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("补贴检索名称", { exact: true }),
    ).not.toBeVisible();
    await navigateWorkspace(page, "设备电量数据");
    await expect(
      page.getByRole("region", { name: "设备日观测", exact: true }),
    ).toBeVisible();
    await navigateWorkspace(page, "电量日汇总");
    await page.reload();
    await expect(
      page.getByRole("region", { name: "电量与补贴日汇总", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
  } finally {
    clean(value.station_id);
  }
});

test("rating details distinguish proposed and effective stars and preserve list return and score edits", async ({
  page,
}) => {
  const value = fixture("--operating", "--business-history", "25");
  try {
    await login(page, "operator_a");
    await navigateWorkspace(page, "星级申报");
    await page.getByLabel("星级检索名称", { exact: true }).fill(value.name);
    await page
      .getByRole("button", { name: "查询星级记录", exact: true })
      .click();
    await expect(
      pagerTotal(page, 25),
    ).toBeVisible();
    await page.getByRole("button", { name: "星级下一页", exact: true }).click();
    await page
      .getByRole("row")
      .filter({
        has: page.getByRole("cell", {
          name: `RATE-${value.rating_ids[0]}`,
          exact: true,
        }),
      })
      .getByRole("button", { name: "详情", exact: true })
      .click();
    await expect(
      page.getByLabel("星级检索名称", { exact: true }),
    ).not.toBeVisible();
    await expect(
      page.getByLabel("评审结果概况", { exact: true }),
    ).toContainText("当前有效星级");
    await returnToBusinessList(page, "星级");
    await expect(
      pagerTotal(page, 25),
    ).toBeVisible();
    await navigateWorkspace(page, /^(评价结果与公示|公示查询查看)$/);
    await expect(
      page.getByRole("heading", { name: "星级公示查询", exact: true }),
    ).toBeVisible();
    await pickStation(page, "评星场站", value);
    await chooseRatingStandard(page, { label: "演示星级标准（非正式标准） V1" });
    await page.getByLabel("自评-service", { exact: true }).fill("90");
    await page.getByLabel("自评-safety", { exact: true }).fill("90");
    await page
      .getByLabel("评星依据说明", { exact: true })
      .fill("评星页面校正验证依据");
    await page
      .getByRole("button", { name: "保存评星草稿", exact: true })
      .click();
    await page
      .getByLabel("修改评星依据", { exact: true })
      .fill("尚未保存的评星依据");
    page.once("dialog", (d) => d.dismiss());
    await page
      .getByRole("button", { name: "关闭评价详情", exact: true })
      .click();
    await expect(page.getByLabel("修改评星依据", { exact: true })).toHaveValue(
      "尚未保存的评星依据",
    );
    await page.screenshot({
      path: "../../.backups/batch34-current-rating-detail.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: "../../.backups/batch34-current-rating-390.png",
      fullPage: true,
    });
    page.once("dialog", (d) => d.accept());
    await page
      .getByRole("button", { name: "关闭评价详情", exact: true })
      .click();
    await expect(
      page.getByLabel("星级检索名称", { exact: true }),
    ).toBeVisible();
  } finally {
    clean(value.station_id);
  }
});
