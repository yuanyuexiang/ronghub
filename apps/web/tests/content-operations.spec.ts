import { navigateWorkspace, test, expect, pagerTotal } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
test("content batch keeps cross-page versions, preserves deleted history and exports applied queries", async ({
  page,
}) => {
  const fixture = JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "create"],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
  try {
    await page.goto("/");
    await page.getByLabel("账号", { exact: true }).fill("regulator");
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录平台" }).click();
    await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
    const me = await (await page.request.get("/api/v1/auth/me")).json();
    const options = await (
      await page.request.get(
        "/api/v1/content/operator-options?q=" +
          encodeURIComponent("演示运营商甲"),
      )
    ).json();
    const ids: number[] = [];
    for (let index = 0; index < 26; index++) {
      const created = await page.request.post("/api/v1/content", {
        headers: { "x-csrf-token": me.csrf_token },
        data: {
          kind: "notice",
          title: fixture.name,
          body: "通知批量流程核查正文",
          audience: "operator",
          recipient_ids: [options.items[0].id],
        },
      });
      expect(created.status()).toBe(201);
      ids.push((await created.json()).id);
    }
    await navigateWorkspace(page, "自定义通知发布");
    await page.getByLabel("搜索内容标题", { exact: true }).fill(fixture.name);
    await page.getByRole("button", { name: "查询内容", exact: true }).click();
    await expect(
      pagerTotal(page, 26),
    ).toBeVisible();
    const first = page.getByRole("row").filter({
      has: page.getByLabel(`选择草稿 ${ids[25]}`, { exact: true }),
    });
    await first.getByRole("button", { name: "修改", exact: true }).click();
    await expect(page.getByLabel("内容标题", { exact: true })).toHaveValue(
      fixture.name,
    );
    await page
      .getByRole("button", { name: "取消正文编辑", exact: true })
      .click();
    await page.getByLabel(`选择草稿 ${ids[25]}`, { exact: true }).check();
    await page.getByLabel("跳转页码", { exact: true }).fill("3");
    await page.getByLabel("跳转页码", { exact: true }).press("Enter");
    await page.getByLabel(`选择草稿 ${ids[0]}`, { exact: true }).check();
    await page.getByRole("button", { name: "批量推送", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "批量操作确认" }),
    ).toContainText("共2份");
    await page
      .getByRole("button", { name: "确认发布所选草稿", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "清空草稿选择", exact: true }),
    ).toBeHidden();
    await expect(
      page.getByRole("row").filter({
        has: page.getByTitle(`POST-${ids[0]}`, { exact: true }),
      }),
    ).toContainText("已推送");
    await page.getByLabel(`选择草稿 ${ids[1]}`, { exact: true }).check();
    await page
      .getByRole("button", { name: "批量删除草稿", exact: true })
      .click();
    await page
      .getByRole("button", { name: "确认删除所选草稿", exact: true })
      .click();
    await expect(
      pagerTotal(page, 25),
    ).toBeVisible();
    await page.getByLabel("显示已删除内容", { exact: true }).check();
    await expect(
      pagerTotal(page, 26),
    ).toBeVisible();
    await page.getByLabel("跳转页码", { exact: true }).fill("3");
    await page.getByLabel("跳转页码", { exact: true }).press("Enter");
    const deleted = page.getByRole("row").filter({
      has: page.getByTitle(`POST-${ids[1]}`, { exact: true }),
    });
    await expect(deleted).toContainText("已删除（保留历史）");
    await deleted
      .getByRole("button", { name: "详情", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "编辑草稿正文", exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "关闭内容详情", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "自定义通知发布", level: 2, exact: true }),
    ).toBeFocused();
    await page
      .getByLabel("搜索内容标题", { exact: true })
      .fill("尚未应用的关键词");
    const exportLink = page.getByRole("link", {
      name: "导出当前查询内容元数据",
      exact: true,
    });
    const href = (await exportLink.getAttribute("href"))!;
    expect(new URL(href, "http://localhost").searchParams.get("q")).toBe(
      fixture.name,
    );
    const exported = await page.request.get(href);
    expect(exported.status()).toBe(200);
    expect((await exported.text()).trim().split(/\r?\n/)).toHaveLength(27);
    expect(await exported.text()).not.toContain("通知批量流程核查正文");
    await page
      .getByRole("button", { name: "查看企业回复记录", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "自定义通知发布", level: 2, exact: true }),
    ).toHaveCount(0);
    const beijingDay = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      dateStyle: "short",
    }).format(new Date());
    await page.getByLabel("计划生效日期起（北京）").fill(beijingDay);
    await page.getByLabel("计划生效日期止（北京）").fill(beijingDay);
    await page.getByLabel("通知记录关键词", { exact: true }).fill(fixture.name);
    await page
      .getByRole("button", { name: "查询通知记录", exact: true })
      .click();
    const records = page.locator("section.panel").filter({
      has: page.getByRole("heading", { name: "逐企业通知记录", exact: true }),
    });
    await expect(
      records.getByText("第1页 · 共2条", { exact: true }),
    ).toBeVisible();
    const recordsExport = await page.request.get(
      (await records
        .getByRole("link", { name: "导出当前查询通知记录", exact: true })
        .getAttribute("href"))!,
    );
    await expect(
      records.getByRole("columnheader", { name: "最近回复时间（北京时间）" }),
    ).toBeVisible();
    expect(recordsExport.status()).toBe(200);
    expect((await recordsExport.text()).trim().split(/\r?\n/)).toHaveLength(3);
    await page.screenshot({
      path: "test-results/content-operations.png",
      fullPage: true,
    });
  } finally {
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

test("news form stages attachments and submits with a scheduled publish time", async ({
  page,
}) => {
  const fixture = JSON.parse(
    execFileSync("uv", ["run", "python", "-m", "app.browser_fixture", "create"], {
      cwd: "../server",
      encoding: "utf8",
    }),
  );
  try {
    await page.goto("/");
    await page.getByLabel("账号", { exact: true }).fill("regulator");
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录平台" }).click();
    await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
    await navigateWorkspace(page, "新增发布资讯");
    await page.getByRole("button", { name: "新建内容草稿", exact: true }).click();
    // Prototype XewPRz7gF: 返回 / 提交 over 公告名称, 发布时间, 公告内容 and 附件上传.
    await expect(page.getByRole("heading", { name: "新增资讯", exact: true })).toBeVisible();
    await page.getByLabel("内容标题", { exact: true }).fill(fixture.name);
    await page.getByLabel("内容正文", { exact: true }).fill("定时发布的演示资讯正文");
    await page.getByLabel("上传内容附件", { exact: true }).setInputFiles({
      name: "资讯附件.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nnews attachment"),
    });
    await expect(page.getByText(/资讯附件\.pdf · \d+KB · 待上传/)).toBeVisible();
    const tomorrow = new Date(Date.now() + 86400000)
      .toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" })
      .slice(0, 10);
    await page.getByLabel("内容定时发布时间", { exact: true }).fill(`${tomorrow}T09:30`);
    const published = page.waitForResponse(
      (r) => r.url().includes("/actions") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "提交", exact: true }).click();
    const result = await published;
    expect(result.status()).toBe(200);
    const article = await result.json();
    const detail = await (
      await page.request.get(`/api/v1/content/${article.id}`, { params: { manage: true } })
    ).json();
    expect(detail.status).toBe("published");
    expect(detail.published_at).toBe(new Date(`${tomorrow}T09:30:00+08:00`).toISOString().replace(".000Z", "+00:00"));
    expect(detail.attachments.map((item: { filename: string }) => item.filename)).toEqual([
      "资讯附件.pdf",
    ]);
  } finally {
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "clean", "--station", String(fixture.station_id)],
      { cwd: "../server", stdio: "pipe" },
    );
  }
});
