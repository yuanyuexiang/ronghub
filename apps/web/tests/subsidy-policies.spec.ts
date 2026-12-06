import { navigateWorkspace, test, expect, type Page } from "./fixtures";
import { openPolicyHistory } from "./business-workspace";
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
    page.getByRole("heading", {
      name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/,
      exact: true,
    }),
  ).toBeVisible();
}

test("complete device policy versions persist precise rules and remain outside legacy claim selection", async ({
  browser,
}) => {
  const code = "browser-policy-" + randomBytes(8).toString("hex");
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    const manager = await contexts[0].newPage(),
      owner = await contexts[1].newPage();
    await login(manager, "regulator");
    await navigateWorkspace(manager, "补贴申请记录");
    await navigateWorkspace(manager, "补贴规则配置");
    for (const version of [1, 2]) {
      await openPolicyHistory(manager);
      await manager
        .getByRole("button", { name: "新增政策版本", exact: true })
        .click();
      await expect(
        manager.getByLabel("补贴规则口径", { exact: true }),
      ).toHaveValue("device");
      for (const [label, value] of [
        ["政策代码", code],
        ["政策名称", code],
        ["版本号", String(version)],
        ["充电补贴标准（元/度）", "0.100001"],
        ["生效日期", "2026-01-01"],
        ["结束日期", "2026-12-31"],
        ["换电补贴标准（元/度）", "0.200001"],
        ["故障率门槛（%）", "10.2500"],
        ["离线率门槛（%）", "20.0000"],
      ])
        await manager.getByLabel(label, { exact: true }).fill(value);
      for (let star = 0; star <= 5; star++)
        await manager
          .getByLabel(star === 0 ? "无星系数" : `${star}星系数`, {
            exact: true,
          })
          .fill(
            star === 5 ? (version === 1 ? "1.200001" : "1.500001") : "1.000000",
          );
      await manager
        .getByLabel("补贴生成周期", { exact: true })
        .selectOption(version === 1 ? "day" : "month");
      if (version === 1) {
        const reread = manager.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/v1/subsidy/policies" &&
            response.request().method() === "GET",
        );
        await manager
          .getByRole("button", { name: "刷新数据", exact: true })
          .click();
        expect((await reread).status()).toBe(200);
        await expect(
          manager.getByLabel("5星系数", { exact: true }),
        ).toHaveValue("1.200001");
        await expect(
          manager.getByLabel("故障率门槛（%）", { exact: true }),
        ).toHaveValue("10.2500");
      }
      const saved = manager.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v1/subsidy/policies" &&
          response.request().method() === "POST",
      );
      await manager
        .getByRole("button", { name: "保存不可变政策版本", exact: true })
        .click();
      const response = await saved;
      expect(response.status()).toBe(201);
      const data = await response.json();
      expect(data.claim_supported).toBe(false);
      expect(data.device_rules.star_coefficients["5"]).toBe(
        version === 1 ? "1.200001" : "1.500001",
      );
      expect(data.device_rules.swap_rate).toBe("0.200001");
      await manager
        .getByRole("button", {
          name: `查看设备规则 ${code} V${version}`,
          exact: true,
        })
        .click();
      await expect(
        manager.getByRole("row").filter({
          has: manager.getByRole("cell", {
            name: `${code} / V${version}`,
            exact: true,
          }),
        }),
      ).toContainText("设备规则 · 暂不可申报");
    }
    await manager.reload();
    const policies = (
      await (await manager.request.get("/api/v1/subsidy/policies")).json()
    ).items.filter((row: { code: string }) => row.code === code);
    expect(policies).toHaveLength(2);
    expect(
      policies.find((row: { version: number }) => row.version === 1)
        .device_rules.star_coefficients["5"],
    ).toBe("1.200001");
    await navigateWorkspace(manager, "补贴申请记录");
    await navigateWorkspace(manager, "补贴规则配置");
    await openPolicyHistory(manager);
    await manager
      .getByRole("button", { name: `查看设备规则 ${code} V2`, exact: true })
      .click();
    await expect(
      manager.getByRole("region", { name: "补贴规则详情", exact: true }),
    ).toContainText("1.500001");
    expect(
      await manager
        .locator(".subsidy-policy-table")
        .evaluate(
          (table) =>
            table.getBoundingClientRect().width <=
            table.parentElement!.clientWidth + 1,
        ),
    ).toBe(true);
    await manager.screenshot({
      path: "../../.backups/subsidy-device-rules.png",
      fullPage: true,
    });
    await login(owner, "operator_a");
    await navigateWorkspace(owner, "补贴申报");
    await expect(
      owner
        .getByLabel("补贴政策", { exact: true })
        .locator("option")
        .filter({ hasText: code }),
    ).toHaveCount(0);
    await navigateWorkspace(owner, "年度多站申报");
    await owner.getByLabel("补贴年度", { exact: true }).fill("2026");
    await expect(
      owner
        .getByLabel("年度政策版本", { exact: true })
        .locator("option")
        .filter({ hasText: code }),
    ).toHaveCount(0);
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.subsidy_policy_fixture", "--code", code],
      { cwd: "../server", stdio: "pipe" },
    );
  }
});

test("rule settings form saves the current rules as the next version of the same policy", async ({
  page,
}) => {
  await login(page, "regulator");
  await navigateWorkspace(page, "补贴规则配置");
  const form = page.getByRole("region", { name: "补贴规则设置", exact: true });
  await expect(form).toBeVisible();
  const policies = (
    await (await page.request.get("/api/v1/subsidy/policies")).json()
  ).items as {
    code: string;
    version: number;
    device_rules: unknown;
    effective_from: string;
    effective_to: string;
    id: number;
  }[];
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
  }).format(new Date());
  const withRules = policies.filter((p) => p.device_rules);
  const current =
    withRules
      .filter((p) => p.effective_from <= today && today <= p.effective_to)
      .sort((a, b) => b.id - a.id)[0] ??
    withRules.sort((a, b) => b.id - a.id)[0] ??
    [...policies].sort((a, b) => b.id - a.id)[0];
  await expect(form).toContainText(`${current.code} V${current.version}`);
  await form.getByLabel("现行故障率门槛", { exact: true }).fill("abc");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("故障率门槛");
  for (const [label, value] of [
    ["现行故障率门槛", "8.5"],
    ["现行离线率门槛", "20"],
    ["现行充电补贴标准", "0.300000"],
    ["现行换电补贴标准", "0.200000"],
    ["现行无星系数", "1.0"],
    ["现行一星系数", "1.0"],
    ["现行二星系数", "1.0"],
    ["现行三星系数", "1.0"],
    ["现行四星系数", "1.1"],
    ["现行五星系数", "1.300000"],
  ])
    await form.getByLabel(label, { exact: true }).fill(value);
  await form.getByLabel("现行补贴生成周期", { exact: true }).selectOption("day");
  // The payload is checked without writing a shared global version.
  let body: Record<string, unknown> | undefined;
  await page.route("**/api/v1/subsidy/policies", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    body = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ ...current, ...body, id: 0, enabled: true, is_demo: true }),
    });
  });
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form.getByRole("status")).toContainText(
    `${current.code} V${current.version + 1}`,
  );
  const latest = Math.max(
    ...policies.filter((p) => p.code === current.code).map((p) => p.version),
  );
  // 补贴功能启停控制: stopping asks first; the request is checked without a global write.
  let availability: Record<string, unknown> | undefined;
  await page.route("**/api/v1/subsidy/policies/*/availability", async (route) => {
    availability = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...current, enabled: false, is_demo: true }),
    });
  });
  const power = form.getByRole("switch", { name: "补贴功能启用", exact: true });
  if ((await power.getAttribute("aria-checked")) === "true") {
    await power.click();
    const stop = page.getByRole("alertdialog", { name: "停用补贴功能", exact: true });
    await expect(stop).toContainText("已提交的申请不受影响");
    await stop.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(stop).toHaveCount(0);
    expect(availability).toEqual({ enabled: false });
  }
  expect(body).toMatchObject({
    code: current.code,
    version: latest + 1,
    rate: "0.300000",
    effective_from: today,
    device_rules: {
      generation_period: "day",
      fault_rate_below: "8.5",
      star_coefficients: { "5": "1.300000" },
    },
  });
});
