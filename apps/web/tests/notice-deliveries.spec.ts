import { navigateWorkspace, test, expect, type Page, expectPager } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, username: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台" }).click();
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
  await navigateWorkspace(page, /^(公告与通知|新增发布资讯)$/);
}
test("multi-company notice creates independent records and isolates enterprise replies", async ({
  browser,
}, testInfo) => {
  const fixture = JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "create"],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext()));
  try {
    const [reg, own, other] = await Promise.all(
      contexts.map((c) => c.newPage()),
    );
    await login(reg, "regulator");
    await navigateWorkspace(reg, "自定义通知发布");
    await login(own, "operator_a");
    await login(other, "operator_b");
    for (const page of [own, other]) await navigateWorkspace(page, "通知");
    await reg
      .getByRole("button", { name: "新建内容草稿", exact: true })
      .click();
    await reg.getByLabel("内容类型", { exact: true }).selectOption("notice");
    await reg.getByLabel("内容标题", { exact: true }).fill(fixture.name);
    await reg
      .getByLabel("内容正文", { exact: true })
      .fill("请两家企业分别回复安全核查情况。");
    await reg.getByLabel("查找收件企业", { exact: true }).fill("演示运营商甲");
    await reg
      .getByRole("button", { name: "筛选收件企业", exact: true })
      .click();
    await reg
      .getByRole("checkbox", { name: "收件企业：演示运营商甲", exact: true })
      .check();
    await reg.getByLabel("查找收件企业", { exact: true }).fill("演示运营商乙");
    await reg
      .getByRole("button", { name: "筛选收件企业", exact: true })
      .click();
    await reg
      .getByRole("checkbox", { name: "收件企业：演示运营商乙", exact: true })
      .check();
    await expect(
      reg.getByText(
        "已选2/100家。发布后生成逐企业记录；不会发送短信或邮件。搜索和翻页保留选择。",
      ),
    ).toBeVisible();
    await reg
      .getByRole("button", { name: "保存内容草稿", exact: true })
      .click();
    await expect(reg.locator(".record-detail")).toContainText(fixture.name);
    await reg
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    const row = reg.getByRole("row").filter({
      has: reg.getByRole("cell", { name: fixture.name, exact: true }),
    });
    await row.getByRole("button", { name: "详情", exact: true }).click();
    await reg.getByRole("button", { name: "发布内容", exact: true }).click();
    // Per-company delivery records stay one click away under 推送记录.
    await reg.getByText(/^推送记录（\d+）$/).click();
    await expect(
      reg.getByRole("heading", { name: "逐企业站内记录", exact: true }),
    ).toBeVisible();
    await reg
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    await reg
      .getByRole("button", { name: "查看企业回复记录", exact: true })
      .click();
    await expect(
      reg.getByRole("heading", { name: "自定义通知发布", level: 2, exact: true }),
    ).toHaveCount(0);
    await reg.getByLabel("通知记录关键词", { exact: true }).fill(fixture.name);
    await reg
      .getByRole("button", { name: "查询通知记录", exact: true })
      .click();
    await expectPager(reg, "通知记录分页", 1, 2);
    for (const page of [own, other]) {
      await expect(
        page.getByRole("heading", { name: "逐企业通知记录" }),
      ).toHaveCount(0);
      await page.getByLabel("通知标题", { exact: true }).fill(fixture.name);
      await page.getByRole("button", { name: "查询通知", exact: true }).click();
      await expect(page.getByRole("table")).toHaveCount(1);
      await page
        .getByRole("row")
        .filter({
          has: page.getByRole("cell", { name: fixture.name, exact: true }),
        })
        .getByRole("button", { name: "回复", exact: true })
        .click();
    }
    const dialog = own.getByRole("dialog", { name: "回复通知", exact: true });
    const editor = dialog.getByLabel("通知回复", { exact: true });
    const reading = own.locator(".notice-detail");
    const reply = reading.getByRole("button", { name: "回复", exact: true });
    const submit = dialog.getByRole("button", { name: "提交通知回复", exact: true });
    await expect(dialog).toBeVisible();
    await expect(editor).toBeVisible();
    await dialog.screenshot({ path: testInfo.outputPath("notice-reply-desktop.png") });
    await own.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(reply).toBeFocused();
    const title = reading.getByRole("heading", { name: fixture.name, exact: true });
    const body = reading.getByText("请两家企业分别回复安全核查情况。", { exact: true });
    expect((await title.boundingBox())!.x).toBe((await body.boundingBox())!.x);

    await own.setViewportSize({ width: 390, height: 600 });
    await reply.focus();
    await own.keyboard.press("Enter");
    await editor.fill("未保存的回复");
    await expect(submit).toBeInViewport({ ratio: 1 });
    const heading = dialog.getByRole("heading", { name: "回复通知", exact: true });
    expect(await heading.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === element;
    })).toBe(true);
    await dialog.locator(".notice-reply-dialog-body").evaluate((body) => { body.scrollTop = 0; });
    await dialog.screenshot({ path: testInfo.outputPath("notice-reply-mobile.png") });
    await submit.focus();
    await own.keyboard.press("Tab");
    const paragraphFormat = dialog.getByLabel("正文段落格式", { exact: true });
    await expect(paragraphFormat).toBeFocused();
    await own.keyboard.press("Shift+Tab");
    await expect(submit).toBeFocused();
    await dialog.getByRole("button", { name: "链接", exact: true }).click();
    const linkInput = dialog.getByLabel("正文链接地址", { exact: true });
    await linkInput.focus();
    await own.keyboard.press("Escape");
    await expect(linkInput).toHaveCount(0);
    await expect(dialog).toBeVisible();
    // Closing the link box hands focus back to the reply on the next frame; Esc then targets the dialog.
    await expect(editor).toBeFocused();
    own.once("dialog", (prompt) => prompt.dismiss());
    await own.keyboard.press("Escape");
    await expect(editor).toHaveText("未保存的回复");
    own.once("dialog", (prompt) => prompt.accept());
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(reply).toBeFocused();
    await reply.click();
    await expect(editor).not.toContainText("未保存的回复");
    await editor.fill("甲企业独立反馈");
    await own.getByLabel("回复联系人", { exact: true }).fill("甲方联系人");
    await submit.click();
    await expect(dialog.getByRole("alert")).toContainText("需同时填写");
    await expect(editor).toHaveText("甲企业独立反馈");
    await own.getByLabel("回复联系方式", { exact: true }).fill("13800000000");
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect(reply).toBeFocused();
    await own.setViewportSize({ width: 1440, height: 1000 });
    await expect(
      own
        .locator(".timeline .rich-document, .timeline .article-body")
        .filter({ hasText: "甲企业独立反馈" }),
    ).toBeVisible();
    await own
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    await own.getByLabel("回复状态").selectOption("true");
    await own.getByRole("button", { name: "查询通知", exact: true }).click();
    await expect(
      own.getByRole("row").filter({ hasText: fixture.name }),
    ).toContainText("已回复");
    const exported = await own.request.get(
      (await own
        .getByRole("link", {
          name: "导出通知清单",
        })
        .getAttribute("href"))!,
    );
    expect(exported.ok()).toBeTruthy();
    expect(await exported.text()).toContain(fixture.name);
    expect(await exported.text()).not.toContain("甲企业独立反馈");
    await other.getByRole("dialog", { name: "回复通知" })
      .getByRole("button", { name: "取消", exact: true }).click();
    await other
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    await other.getByRole("button", { name: "查询通知", exact: true }).click();
    await other
      .getByRole("row")
      .filter({
        has: other.getByRole("cell", { name: fixture.name, exact: true }),
      })
      .getByRole("button", { name: "详情", exact: true })
      .click();
    await expect(
      other.getByText("甲企业独立反馈", { exact: true }),
    ).toHaveCount(0);
    await expect(other.getByText("甲方联系人", { exact: false })).toHaveCount(
      0,
    );
    await reg.getByLabel("通知记录回复", { exact: true }).selectOption("true");
    await reg
      .getByRole("button", { name: "查询通知记录", exact: true })
      .click();
    const records = reg.locator("section.panel").filter({
      has: reg.getByRole("heading", { name: "逐企业通知记录", exact: true }),
    });
    await expectPager(records, "通知记录分页", 1, 1);
    await expect(
      records.getByRole("cell", { name: "演示运营商甲", exact: true }),
    ).toBeVisible();
    await expect(
      records.getByRole("cell", { name: "1条", exact: true }),
    ).toBeVisible();
    await expect(
      records.getByRole("cell", { name: "演示运营商乙", exact: true }),
    ).toHaveCount(0);

    await records
      .getByRole("button", { name: "查看通知正文", exact: true })
      .click();
    await expect(
      reg
        .locator(".timeline .rich-document, .timeline .article-body")
        .filter({ hasText: "甲企业独立反馈" }),
    ).toBeVisible();
    await reg.screenshot({
      path: "test-results/notice-deliveries.png",
      fullPage: true,
    });
    await reg
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    await expect(reg.getByLabel("通知记录关键词", { exact: true })).toHaveValue(
      fixture.name,
    );
    await expect(reg.getByLabel("通知记录回复", { exact: true })).toHaveValue(
      "true",
    );
    await expectPager(records, "通知记录分页", 1, 1);
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
    execFileSync(
      "uv",
      [
        "run",
        "python",
        "-m",
        "app.browser_fixture",
        "clean",
        "--station",
        String(fixture.station_id),
      ],
      { cwd: "../server", stdio: "pipe" },
    );
  }
});
