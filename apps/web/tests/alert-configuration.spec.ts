import {
  navigateWorkspace,
  openAdvancedAlertConfig,
  test,
  expect,
  type Page,
} from "./fixtures";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, name: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(name);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
  await navigateWorkspace(
    page,
    name === "operator_a" ? "企业告警" : "告警数据",
  );
  await navigateWorkspace(page, "规则配置");
  await openAdvancedAlertConfig(page);
}
test("multi-level rule form previews exact evidence, preserves drafts, copies immutable versions and archives safely", async ({
  browser,
}) => {
  const code = "browser-alertcfg-" + randomBytes(8).toString("hex"),
    contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    const manager = await contexts[0].newPage(),
      owner = await contexts[1].newPage();
    await login(manager, "regulator");
    const panel = manager.getByRole("region", {
      name: "分级与周期告警配置",
      exact: true,
    });
    await panel
      .getByRole("button", { name: "新增分级规则", exact: true })
      .click();
    const form = panel.getByRole("form", { name: "分级规则表单", exact: true });
    await form.getByLabel("分级规则代码", { exact: true }).fill(code);
    await form.getByLabel("分级规则名称", { exact: true }).fill("演示过流分级");
    await form
      .getByLabel("分级告警类型", { exact: true })
      .selectOption("device_current");
    await form
      .getByLabel("分级general阈值", { exact: true })
      .fill("100.000001");
    await form.getByLabel("分级critical阈值", { exact: true }).fill("120");
    await form.getByLabel("分级恢复阈值", { exact: true }).fill("90");
    await form.getByLabel("分级预览观测值", { exact: true }).fill("1");
    await form.getByLabel("分级预览额定电流", { exact: true }).fill(".999999");
    await form
      .getByRole("button", { name: "预览分级判断", exact: true })
      .click();
    await expect(form.getByRole("status")).toContainText("覆盖未知");
    await form
      .getByText("预览观测覆盖完整（仅演示声明）", { exact: true })
      .check();
    await form
      .getByRole("button", { name: "预览分级判断", exact: true })
      .click();
    await expect(form.getByRole("status")).toContainText("100.000100");
    await manager
      .getByRole("button", { name: "刷新数据", exact: true })
      .click();
    await expect(
      form.getByLabel("分级general阈值", { exact: true }),
    ).toHaveValue("100.000001");
    await navigateWorkspace(manager, "事件跟踪");
    await navigateWorkspace(manager, "规则配置");
    await expect(
      form.getByLabel("分级general阈值", { exact: true }),
    ).toHaveValue("100.000001");
    const save = manager.waitForResponse(
      (r) =>
        r.url().endsWith("/alerts/configured-rules") &&
        r.request().method() === "POST",
    );
    await form
      .getByRole("button", { name: "保存分级规则版本", exact: true })
      .click();
    const saved = await save;
    expect(saved.status(), await saved.text()).toBe(201);
    const first = await saved.json();
    await panel.getByLabel("分级规则名称或代码", { exact: true }).fill(code);
    await panel
      .getByRole("button", { name: "查询分级规则", exact: true })
      .click();
    const row = panel.getByRole("row").filter({ hasText: code });
    await expect(row).toHaveCount(1);
    await row
      .getByRole("button", { name: "复制为新版本", exact: true })
      .click();
    await expect(form.getByLabel("分级规则版本", { exact: true })).toHaveValue(
      "2",
    );
    await form
      .getByLabel("分级告警类型", { exact: true })
      .selectOption("station_offline");
    await form.getByLabel("分级阈值方向", { exact: true }).selectOption("lte");
    await form
      .getByLabel("分级监控周期", { exact: true })
      .selectOption("natural_month");
    await form.getByLabel("分级general阈值", { exact: true }).fill("30");
    await form.getByLabel("分级critical阈值", { exact: true }).fill("10");
    await form.getByLabel("分级恢复阈值", { exact: true }).fill("40");
    await form.getByLabel("分级预览观测值", { exact: true }).fill("9");
    await form
      .getByLabel("分级预览周期开始", { exact: true })
      .fill("2026-10-01");
    await form
      .getByLabel("分级预览周期结束", { exact: true })
      .fill("2026-11-01");
    await form
      .getByRole("button", { name: "预览分级判断", exact: true })
      .click();
    await expect(form.getByRole("status")).toContainText("触发重大");
    const secondSave = manager.waitForResponse(
      (r) =>
        r.url().endsWith("/alerts/configured-rules") &&
        r.request().method() === "POST",
    );
    await form
      .getByRole("button", { name: "保存分级规则版本", exact: true })
      .click();
    expect((await secondSave).status()).toBe(201);
    await expect(row).toHaveCount(2);
    const firstRow = row.filter({ hasText: "/ V1" });
    await firstRow
      .getByRole("button", { name: "停用分级规则", exact: true })
      .click();
    await expect(
      firstRow.getByRole("button", { name: "启用分级规则", exact: true }),
    ).toBeEnabled();
    await firstRow
      .getByRole("button", { name: "归档分级规则", exact: true })
      .click();
    await manager
      .getByRole("alertdialog", { name: "归档分级规则", exact: true })
      .getByRole("button", { name: "归档", exact: true })
      .click();
    await expect(row).toHaveCount(1);
    await panel.getByText("包含已归档", { exact: true }).check();
    await expect(row).toHaveCount(2);
    const result = await (
      await manager.request.get(
        `/api/v1/alerts/configured-rules?q=${code}&include_archived=true`,
      )
    ).json();
    const frozen = result.items.find(
      (item: { id: number }) => item.id === first.id,
    );
    expect(frozen.configuration).toEqual(first.configuration);
    expect(frozen.archived).toBe(true);
    await panel.screenshot({
      path: "../../.backups/alert-configuration-browser.png",
    });
    await login(owner, "operator_a");
    const readOnly = owner.getByRole("region", {
      name: "分级与周期告警配置",
      exact: true,
    });
    await expect(
      readOnly.getByRole("button", { name: "新增分级规则", exact: true }),
    ).toHaveCount(0);
    await readOnly.getByLabel("分级规则名称或代码", { exact: true }).fill(code);
    await readOnly
      .getByRole("button", { name: "查询分级规则", exact: true })
      .click();
    await expect(
      readOnly.getByRole("row").filter({ hasText: code }),
    ).toHaveCount(1);
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
    execFileSync(
      "uv",
      [
        "run",
        "python",
        "-m",
        "app.alert_configuration_fixture",
        "--code",
        code,
      ],
      { cwd: "../server" },
    );
  }
});

test("prototype device charging table adds, toggles, revises and deletes a rule through the workspace editor", async ({
  page,
}) => {
  const name = "浏览器设备告警-" + randomBytes(5).toString("hex");
  const owned = "browser-alertcfg-" + randomBytes(8).toString("hex");
  let code = "";
  // New rules get a generated code; rename it so the local fixture can clean it up.
  await page.route("**/api/v1/alerts/configured-rules", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const body = request.postDataJSON();
    if (String(body.code).startsWith("device-")) body.code = owned;
    await route.continue({ postData: JSON.stringify(body) });
  });
  try {
    await login(page, "regulator");
    await page
      .getByRole("navigation", { name: "告警配置分类" })
      .getByRole("button", { name: "设备充电告警", exact: true })
      .click();
    const table = page.getByRole("region", {
      name: "设备充电告警",
      exact: true,
    });
    await table.getByRole("button", { name: "新增", exact: true }).click();
    const dialog = page.getByRole("form", {
      name: "新增告警配置",
      exact: true,
    });
    await expect(
      dialog.getByRole("heading", { name: "基础信息" }),
    ).toBeVisible();
    await expect(dialog.getByLabel("恢复阈值", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "业务模块导航" }),
    ).toBeVisible();
    await expect(table).toBeHidden();
    expect(
      await dialog
        .locator("fieldset")
        .evaluate((field) => getComputedStyle(field).display),
    ).toBe("grid");
    await dialog.getByLabel("告警配置名称", { exact: true }).fill(name);
    await dialog.getByLabel("设备过流", { exact: true }).check();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText("告警级别最少填写一项");
    await dialog.getByLabel("一般触发阈值", { exact: true }).fill("110");
    await dialog.getByLabel("紧急触发阈值", { exact: true }).fill("130");
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/alerts/configured-rules") &&
        r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const saved = await response.json();
    code = saved.code;
    expect(saved.configuration.recover_value).toBe("109.999999");
    const row = table.getByRole("row").filter({ hasText: name });
    await expect(row).toContainText("一般 ≥ 110");
    await expect(row).toContainText("紧急 ≥ 130");
    const toggle = row.getByRole("switch", { name: `启用 ${name}` });
    const enabled = await toggle.getAttribute("aria-checked");
    await toggle.click();
    await expect(toggle).not.toHaveAttribute("aria-checked", enabled!);
    await row
      .getByRole("button", { name: `修改 ${name}`, exact: true })
      .click();
    const edit = page.getByRole("form", { name: "修改告警配置", exact: true });
    await expect(edit.getByLabel("恢复阈值", { exact: true })).toHaveCount(0);
    await edit.getByLabel("一般触发阈值", { exact: true }).fill("115");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await expect(row).toContainText("一般 ≥ 115");
    const versions = (
      await (
        await page.request.get("/api/v1/alerts/configured-rules", {
          params: { q: code, page_size: 100 },
        })
      ).json()
    ).items.filter((item: { code: string }) => item.code === code);
    expect(
      versions.map((item: { version: number }) => item.version).sort(),
    ).toEqual([1, 2]);
    expect(
      versions.find((item: { version: number }) => item.version === 2)
        .configuration.recover_value,
    ).toBe("114.999999");
    await row
      .getByRole("button", { name: `详情 ${name}`, exact: true })
      .click();
    const detail = page.getByRole("form", {
      name: "告警配置详情",
      exact: true,
    });
    await expect(
      detail.getByLabel("一般触发阈值", { exact: true }),
    ).toHaveValue("115");
    await expect(detail.getByLabel("恢复阈值", { exact: true })).toHaveCount(0);
    await detail.getByRole("button", { name: "返回列表", exact: true }).click();
    await row
      .getByRole("button", { name: `删除 ${name}`, exact: true })
      .click();
    const confirm = page.getByRole("alertdialog", {
      name: "提示",
      exact: true,
    });
    await expect(confirm).toContainText("删除后的配置将不再生效，是否继续？");
    await confirm.getByRole("button", { name: "确认", exact: true }).click();
    await expect(row).toHaveCount(0);
  } finally {
    if (code)
      execFileSync(
        "uv",
        [
          "run",
          "python",
          "-m",
          "app.alert_configuration_fixture",
          "--code",
          code,
        ],
        { cwd: "../server" },
      );
  }
});
