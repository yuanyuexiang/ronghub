import {
  disburseSubsidy,
  openPolicyHistory,
  returnToBusinessList,
  reviewSubsidy,
} from "./business-workspace";
import { navigateWorkspace, test, expect, type Page } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { pickStation } from "./station";
import { subsidyZip } from "./subsidy-fixture";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
function fixture(module: string, args: string[]) {
  return execFileSync("uv", ["run", "python", "-m", module, ...args], {
    cwd: "../server",
    encoding: "utf8",
  });
}
async function login(page: Page, name: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(name);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
}
test("device claim freezes historical evidence through materials review and disbursement registration", async ({
  browser,
}) => {
  const station = JSON.parse(
    fixture("app.browser_fixture", ["create", "--operating"]),
  );
  const code = "browser-policy-" + randomBytes(8).toString("hex");
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    fixture("app.device_execution_fixture", [
      "--station",
      String(station.station_id),
    ]);
    const reg = await contexts[0].newPage(),
      owner = await contexts[1].newPage();
    await login(reg, "regulator");
    await navigateWorkspace(reg, "补贴申请记录");
    await navigateWorkspace(reg, "补贴规则配置");
    await openPolicyHistory(reg);
    await reg
      .getByRole("button", { name: "新增政策版本", exact: true })
      .click();
    await reg
      .getByLabel("补贴规则口径", { exact: true })
      .selectOption("execute");
    for (const [label, value] of [
      ["政策代码", code],
      ["政策名称", code],
      ["版本号", "1"],
      ["充电补贴标准（元/度）", "0.100001"],
      ["换电补贴标准（元/度）", "0.200001"],
      ["生效日期", "2026-01-01"],
      ["结束日期", "2026-12-31"],
      ["故障率门槛（%）", "10"],
      ["离线率门槛（%）", "20"],
    ])
      await reg.getByLabel(label, { exact: true }).fill(value);
    for (let i = 0; i <= 5; i++)
      await reg
        .getByLabel(i === 0 ? "无星系数" : `${i}星系数`, { exact: true })
        .fill("1.200001");
    await reg.getByLabel("确认设备日演示核算口径", { exact: true }).check();
    const saving = reg.waitForResponse(
      (r) =>
        r.url().endsWith("/subsidy/policies") &&
        r.request().method() === "POST",
    );
    await reg
      .getByRole("button", { name: "保存不可变政策版本", exact: true })
      .click();
    const saved = await saving;
    expect(saved.status(), await saved.text()).toBe(201);
    const policy = await saved.json();
    expect(policy.claim_supported).toBe(true);
    await login(owner, "operator_a");
    await navigateWorkspace(owner, "补贴申报");
    await pickStation(owner, "补贴场站", station);
    await owner
      .getByLabel("补贴政策", { exact: true })
      .selectOption(String(policy.id));
    await owner.getByLabel("补贴开始日期").fill("2026-11-01");
    await owner.getByLabel("补贴结束日期").fill("2026-11-02");
    await owner
      .getByLabel("补贴申请说明", { exact: true })
      .fill("设备日演示核算及合成历史依据验证");
    const created = owner.waitForResponse(
      (r) =>
        r.url().endsWith("/subsidy/claims") && r.request().method() === "POST",
    );
    await owner
      .getByRole("button", { name: "核算并创建草稿", exact: true })
      .click();
    const response = await created;
    expect(response.status(), await response.text()).toBe(201);
    const claim = await response.json();
    const original = await (
      await owner.request.get(`/api/v1/subsidy/claims/${claim.id}`)
    ).json();
    expect(claim.base_amount).toBe("4.21");
    expect(claim.adjusted_amount).toBe("5.05");
    const evidence = owner.getByRole("region", {
      name: "冻结设备核算依据",
      exact: true,
    });
    await expect(evidence).toContainText("2026-11-02");
    await expect(evidence).toContainText("42.125");
    await expect(evidence.getByRole("row")).toHaveCount(3);
    await owner.getByLabel("上传补贴ZIP材料", { exact: true }).setInputFiles({
      name: "设备材料.zip",
      mimeType: "application/zip",
      buffer: subsidyZip,
    });
    await expect(
      owner.getByRole("button", { name: "提交补贴审核", exact: true }),
    ).toBeEnabled();
    const submitted = owner.waitForResponse((r) =>
      r.url().endsWith(`/claims/${claim.id}/actions`),
    );
    await owner
      .getByRole("button", { name: "提交补贴审核", exact: true })
      .click();
    expect((await submitted).status()).toBe(200);
    await navigateWorkspace(reg, "补贴申请记录");
    await returnToBusinessList(reg, "补贴");
    await reg.getByLabel("补贴检索编号").fill(String(claim.id));
    await reg
      .getByRole("button", { name: "查询补贴记录", exact: true })
      .click();
    await reg
      .getByRole("row")
      .filter({
        has: reg.getByRole("cell", { name: `SUB-${claim.id}`, exact: true }),
      })
      .getByRole("button", { name: "详情", exact: true })
      .click();
    // Prototype agcD3RUmq 设备运行明细: one row per device with the star coefficient applied.
    const devices = reg.getByRole("region", { name: "设备运行明细", exact: true });
    await expect(devices).toContainText("42.125");
    await expect(
      reg.getByRole("region", { name: "补贴信息", exact: true }),
    ).toContainText("5.05 元");
    // Prototype *实际补贴金额: the reviewer types a device's actual amount on the page.
    const actualInput = devices.getByRole("textbox", { name: /^实际补贴金额 / });
    await expect(actualInput).toHaveCount(0);
    await reg.getByRole("button", { name: "进入审核", exact: true }).click();
    await expect(actualInput).toHaveValue("5.05");
    await actualInput.fill("5.15");
    for (const step of [reviewSubsidy, disburseSubsidy]) {
      const changed = reg.waitForResponse((r) =>
        r.url().endsWith(`/claims/${claim.id}/actions`),
      );
      await step(reg, "核对冻结设备及历史公示依据，仅登记状态");
      expect((await changed).status()).toBe(200);
    }
    await reg.getByText(/^办理记录（\d+）$/).click();
    const final = await (
      await reg.request.get(`/api/v1/subsidy/claims/${claim.id}`)
    ).json();
    const reviewed = reg.getByRole("region", {
      name: "冻结设备核算依据",
      exact: true,
    });
    await reviewed
      .getByLabel("设备编码", { exact: true })
      .fill("no-such-device");
    await reviewed
      .getByRole("button", { name: "查询设备结果", exact: true })
      .click();
    await expect(reviewed).toContainText("当前条件没有设备核算结果");
    await reviewed
      .getByRole("button", { name: "重置设备筛选", exact: true })
      .click();
    await expect(reviewed.getByRole("row")).toHaveCount(3);
    const exported = reg.waitForEvent("download");
    await reviewed
      .getByRole("button", { name: "导出设备审核明细", exact: true })
      .click();
    expect((await exported).suggestedFilename()).toBe(
      `SUB-${claim.id}-设备审核明细.csv`,
    );
    expect(final.status).toBe("disbursed");
    expect(final.adjusted_amount).toBe("5.15");
    expect(final.history.map((item: { action: string }) => item.action)).toContain("adjust");
    expect(final.snapshot.device_calculation).toEqual(
      original.snapshot.device_calculation,
    );
    await returnToBusinessList(reg, "补贴");
    // Prototype 394U07opk 运营商统计 → bOtGdDlAu 场站统计 → CjzkIq2xP 补贴明细.
    const company = (
      await (await reg.request.get("/api/v1/subsidy/statistics/operators")).json()
    ).items.find((item: { id: number }) => item.id === claim.operator_id);
    await navigateWorkspace(reg, "运营商统计");
    const statistics = reg.getByRole("region", { name: "运营商统计", exact: true });
    await expect(statistics.getByLabel("补贴统计周期", { exact: true })).toHaveValue(
      "month",
    );
    await statistics.getByLabel("补贴统计时间", { exact: true }).fill("2026-11");
    await statistics
      .getByRole("button", { name: "查询运营商统计", exact: true })
      .click();
    await expect(
      statistics.getByRole("columnheader", {
        name: "统一社会信用代码",
        exact: true,
      }),
    ).toBeVisible();
    await statistics
      .getByRole("button", { name: `场站统计 ${company.name}`, exact: true })
      .click();
    const stations = reg.getByRole("region", { name: "场站统计", exact: true });
    await expect(stations.getByLabel("场站统计开始日期", { exact: true })).toHaveValue(
      "2026-11-01",
    );
    const own = stations.getByRole("row").filter({ hasText: station.name });
    await expect(own).toContainText("5.15");
    await stations.getByLabel("场站统计维度", { exact: true }).selectOption("equipment");
    await stations
      .getByRole("button", { name: "查询场站统计", exact: true })
      .click();
    await expect(
      stations.getByRole("table", { name: "电桩补贴统计", exact: true }),
    ).toContainText("4.21");
    expect(
      await stations.getByRole("link", { name: "导出", exact: true }).getAttribute("href"),
    ).toContain("dimension=equipment");
    await stations
      .getByRole("button", { name: "返回运营商统计", exact: true })
      .click();
    await expect(statistics).toBeVisible();
    await navigateWorkspace(reg, "补贴明细");
    const detail = reg.getByRole("region", { name: "补贴明细", exact: true });
    await detail
      .getByLabel("补贴明细运营商", { exact: true })
      .selectOption(String(claim.operator_id));
    await detail.getByLabel("补贴明细开始日期", { exact: true }).fill("2026-11-01");
    await detail.getByLabel("补贴明细结束日期", { exact: true }).fill("2026-11-02");
    await detail.getByRole("button", { name: "查询补贴明细", exact: true }).click();
    const cross = detail.getByRole("table", { name: "场站补贴明细", exact: true });
    await expect(
      cross.getByRole("columnheader", { name: station.name, exact: true }),
    ).toBeVisible();
    const firstDay = cross.getByRole("row").filter({ hasText: "2026-11-01" });
    await expect(firstDay).toContainText("42.125000 度");
    await expect(firstDay).toContainText("4.21 元");
    await detail.screenshot({
      path: "../../.backups/subsidy-statistics-browser.png",
    });
    await reg.screenshot({
      path: "../../.backups/device-execution-browser.png",
      fullPage: true,
    });
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
    fixture("app.browser_fixture", [
      "clean",
      "--station",
      String(station.station_id),
    ]);
    fixture("app.subsidy_policy_fixture", ["--code", code]);
  }
});
