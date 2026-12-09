import { navigateWorkspace, test, expect, Page, pagerTotal } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, username: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/auth/login") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "登录平台" }).click();
  expect((await response).status()).toBe(200);
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
}
test("global regulator searches committed audit events while enterprise cannot access audit logs", async ({
  browser,
}) => {
  const fixture = JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.company_fixture", "create"],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    const owner = await contexts[0].newPage(),
      reg = await contexts[1].newPage();
    await login(owner, fixture.username);
    await expect(
      owner.getByRole("button", { name: "系统操作日志", exact: true }),
    ).toHaveCount(0);
    expect((await owner.request.get("/api/v1/audits")).status()).toBe(403);
    for (let index = 0; index < 23; index++)
      expect(
        (await owner.request.get("/api/v1/companies/export")).status(),
      ).toBe(200);
    await login(reg, "regulator");
    await navigateWorkspace(reg, "系统操作日志");
    await reg.getByLabel("操作人账号").fill(fixture.username);
    await reg
      .getByLabel("操作日志业务模块", { exact: true })
      .selectOption("companies");
    await reg.getByLabel("操作类型", { exact: true }).selectOption("export");
    await expect(reg.getByRole("button", { name: "查询日志" })).toBeEnabled();
    await reg.getByRole("button", { name: "查询日志" }).click();
    await expect(pagerTotal(reg, 23)).toBeVisible();
    await expect(reg.getByRole("cell", { name: "导出" }).first()).toBeVisible();
    const firstEntry = reg
      .getByRole("button", { name: "导出运营商 · 1 条" })
      .first();
    await firstEntry.press("Enter");
    await expect(firstEntry).toHaveAttribute("aria-expanded", "true");
    const detailRow = reg.locator(".audit-detail-row");
    await expect(detailRow.getByText("导出条数")).toBeVisible();
    await expect(detailRow.locator("pre")).toBeHidden();
    await detailRow.getByText("技术详情", { exact: true }).click();
    await expect(detailRow.locator("pre")).toBeVisible();
    await expect(detailRow.locator("pre")).toContainText('"rows": 1');
    await firstEntry.click();
    await expect(detailRow).toHaveCount(0);
    await expect(
      reg.getByRole("heading", { name: "系统操作日志", exact: true }),
    ).toHaveCount(0);
    const pageSize = reg.getByLabel("每页条数", { exact: true });
    await expect(pageSize).toHaveValue("10");
    await pageSize.selectOption("40");
    await expect(reg.locator(".audit-panel tbody tr")).toHaveCount(23);
    await pageSize.selectOption("10");
    await expect(reg.locator(".audit-panel tbody tr")).toHaveCount(10);
    await reg.getByRole("button", { name: "日志下一页" }).click();
    await expect(reg.getByRole("button", { name: "第2页" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await reg.getByLabel("操作类型", { exact: true }).selectOption("delete");
    const downloaded = reg.waitForEvent("download");
    await reg.getByRole("button", { name: "导出操作日志" }).click();
    const csv = readFileSync(await (await downloaded).path(), "utf8");
    expect(csv).toContain("运营商管理");
    expect(
      csv.split("\r\n").filter((line) => line.includes("company.export")),
    ).toHaveLength(23);
    await expect(reg.locator(".audit-panel tbody tr")).toHaveCount(10);
    await reg.getByLabel("操作类型", { exact: true }).selectOption("seed");
    await reg.getByRole("button", { name: "查询日志" }).click();
    await expect(reg.getByText("当前条件下没有操作日志")).toBeVisible();
    await reg.getByLabel("操作类型", { exact: true }).selectOption("export");
    await reg.getByRole("button", { name: "查询日志" }).click();
    await expect(pagerTotal(reg, 23)).toBeVisible();
    for (const width of [1440, 390]) {
      await reg.setViewportSize({ width, height: 920 });
      const list = reg.locator(".audit-panel");
      const spacing = await list.evaluate((panel) => {
        const form = panel.querySelector(".query-bar")!;
        const table = panel.querySelector(".audit-table-wrap")!;
        const panelBox = panel.getBoundingClientRect();
        const tableBox = table.getBoundingClientRect();
        const formStyle = getComputedStyle(form);
        const panelStyle = getComputedStyle(panel);
        return {
          top: form.getBoundingClientRect().top - panelBox.top,
          borderTop: parseFloat(panelStyle.borderTopWidth),
          left: tableBox.left - panelBox.left,
          right: panelBox.right - tableBox.right,
          inset: parseFloat(formStyle.paddingLeft)
            + parseFloat(panelStyle.borderLeftWidth),
        };
      });
      expect(spacing.top).toBeCloseTo(spacing.borderTop);
      expect(spacing.left).toBeCloseTo(spacing.inset);
      expect(spacing.right).toBeCloseTo(spacing.inset);
      const filters = reg.locator(".audit-panel .query-bar");
      const actions = filters.locator(".query-actions");
      const [form, search, reset] = await Promise.all([
        filters.boundingBox(),
        actions.getByRole("button", { name: "查询日志" }).boundingBox(),
        actions.getByRole("button", { name: "重置条件" }).boundingBox(),
      ]);
      expect(form && search && reset).toBeTruthy();
      expect(Math.abs(search!.height - reset!.height)).toBeLessThan(1);
      expect(search!.width).toBeLessThan(form!.width / 2);
      await reg.screenshot({
        path: `../../.backups/20261201-parity-audit-${width}.png`,
      });
    }
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
    execFileSync(
      "uv",
      [
        "run",
        "python",
        "-m",
        "app.company_fixture",
        "clean",
        "--company",
        String(fixture.id),
      ],
      { cwd: "../server", stdio: "pipe" },
    );
  }
});
