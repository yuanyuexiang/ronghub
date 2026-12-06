import { navigateWorkspace, test, expect, Page } from "./fixtures";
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
  await expect(
    page.getByRole("heading", { name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/ }),
  ).toBeVisible();
}
test("three roles use scoped map, clustering, filters and unlocated station details", async ({
  browser,
}) => {
  const located = JSON.parse(
    execFileSync(
      "uv",
      [
        "run",
        "python",
        "-m",
        "app.browser_fixture",
        "create",
        "--located",
        "--facilities",
        "--count",
        "2",
      ],
      { cwd: "../server", encoding: "utf8" },
    ),
  ).items;
  const missing = JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "create"],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    const [op, other, assoc, reg] = await Promise.all(
      contexts.map((c) => c.newPage()),
    );
    await login(op, "operator_a");
    await login(other, "operator_b");
    await login(assoc, "association");
    await login(reg, "regulator");
    await navigateWorkspace(op, "场站地图");
    await expect(
      op.getByRole("region", { name: "场站交互地图" }),
    ).toBeVisible();
    await expect(
      op.getByRole("button", { name: /聚合\d+个场站，点击放大/ }).first(),
    ).toBeVisible();
    await op
      .getByRole("button", { name: /聚合\d+个场站，点击放大/ })
      .first()
      .click();
    await op.getByLabel("地图场站名称").fill(located[0].name);
    await op.getByRole("button", { name: "筛选地图", exact: true }).click();
    const station = op.getByRole("button", {
      name: `查看地图场站：${located[0].name}`,
      exact: true,
    });
    await expect(station).toBeVisible();
    await station.click();
    await expect(
      op.getByRole("heading", {
        name: `${located[0].name} · 场站摘要`,
        exact: true,
      }),
    ).toBeVisible();
    // Device cards follow prototype UJedq2lyf: 设备名称 / 总功率 in the card head.
    const mapDevice = op.getByRole("article", { name: /^设备 / }).first();
    await expect(mapDevice).toContainText("地图演示设备");
    await expect(mapDevice).toContainText("60.00 kW");
    await expect(op.getByText(/已观察 1 \/ 台账 1 个接口/)).toBeVisible();
    await op.getByLabel("地图运行快照").selectOption("available");
    await op
      .getByText("更多筛选（用途、场所、功率、星级）", { exact: true })
      .click();
    await op.getByLabel("地图用途").selectOption("public");
    await op.getByLabel("地图建设场所").selectOption("building_parking");
    await op.getByLabel("地图站点运营状态").selectOption("normal");
    await op.getByLabel("地图来源同步状态").selectOption("active");
    await op.getByRole("button", { name: "筛选地图", exact: true }).click();
    await expect(station).toBeVisible();
    await op.getByLabel("地图最大功率").fill("10");
    await op.getByRole("button", { name: "筛选地图", exact: true }).click();
    await expect(station).toHaveCount(0);
    await op.getByRole("button", { name: "重置筛选", exact: true }).click();
    await op.getByLabel("地图场站名称").fill(missing.name);
    await op.getByRole("button", { name: "筛选地图", exact: true }).click();
    await op
      .getByRole("button", { name: "待定位 / 待适配 1", exact: true })
      .click();
    const unknown = op.getByRole("button", {
      name: `查看地图场站：${missing.name}`,
      exact: true,
    });
    await expect(unknown).toContainText("来源未提供坐标");
    await unknown.click();
    await expect(
      op.getByText("尚无设备快照，不能据此推断设备离线。", { exact: true }),
    ).toBeVisible();
    await op.screenshot({
      path: "test-results/station-map.png",
      fullPage: true,
    });
    await navigateWorkspace(other, "场站地图");
    await other.getByLabel("地图场站名称").fill(located[0].name);
    await other.getByRole("button", { name: "筛选地图", exact: true }).click();
    await expect(
      other.getByRole("button", {
        name: `查看地图场站：${located[0].name}`,
        exact: true,
      }),
    ).toHaveCount(0);
    await navigateWorkspace(assoc, "场站地图");
    const mapOverview = assoc.getByRole("region", { name: "场站与运营商概况" });
    for (const filter of [
      "归属地区",
      "归属运营商",
      "站点类型",
      "建设场所",
      "运营状态",
    ]) {
      await expect(
        assoc.getByRole("combobox", { name: filter, exact: true }),
      ).toBeVisible();
    }
    await expect(
      assoc.getByRole("spinbutton", { name: "最小场站功率" }),
    ).toBeVisible();
    await expect(
      mapOverview.getByRole("heading", { name: "充电站（个）" }),
    ).toBeVisible();
    await expect(
      mapOverview.getByRole("heading", { name: "换电站（个）" }),
    ).toBeVisible();
    const operatorOverview = mapOverview.getByRole("article", {
      name: "运营商统计",
    });
    await expect(
      operatorOverview.getByRole("heading", { name: "运营商（个）" }),
    ).toBeVisible();
    await expect(operatorOverview.getByRole("term")).toHaveText([
      "待审核",
      "运营中",
      "审核驳回",
    ]);
    await expect(operatorOverview.getByRole("definition")).toHaveText([
      /^\d+$/,
      /^\d+$/,
      /^\d+$/,
    ]);
    await expect(
      mapOverview.getByRole("heading", { name: "充电枪状态" }),
    ).toBeVisible();
    // Prototype multi-select: review states stay unavailable without application access.
    await assoc.getByRole("combobox", { name: "运营状态", exact: true }).click();
    const states = assoc.getByRole("listbox", { name: "运营状态", exact: true });
    await expect(
      states.getByRole("option", { name: "审核驳回", exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
    await states.getByRole("option", { name: "运营中", exact: true }).click();
    await states.getByRole("option", { name: "建设中", exact: true }).click();
    await expect(
      assoc.getByRole("combobox", { name: "运营状态", exact: true }),
    ).toContainText("运营中、建设中");
    await assoc.keyboard.press("Escape");
    await expect(states).toBeHidden();
    await assoc.getByRole("combobox", { name: "运营状态", exact: true }).click();
    await states.getByRole("button", { name: "清空已选", exact: true }).click();
    await assoc.keyboard.press("Escape");
    await assoc.getByRole("button", { name: "收起筛选" }).click();
    await expect(
      assoc.getByRole("combobox", { name: "归属地区", exact: true }),
    ).toBeHidden();
    await assoc.getByRole("button", { name: "展开筛选" }).click();
    await assoc
      .getByRole("combobox", { name: "归属地区", exact: true })
      .selectOption("仓山区");
    await assoc.getByLabel("归属运营商").fill("不存在的运营商");
    await expect(
      assoc.getByRole("button", { name: "查询", exact: true }),
    ).toBeDisabled();
    await assoc.getByLabel("归属运营商").fill("");
    await assoc
      .getByRole("combobox", { name: "归属地区", exact: true })
      .selectOption("");
    await assoc.getByLabel("地图场站名称").fill(located[0].name);
    await assoc.getByRole("button", { name: "查询", exact: true }).click();
    await expect(
      assoc.getByRole("button", {
        name: `查看地图场站：${located[0].name}`,
        exact: true,
      }),
    ).toBeVisible();
    await assoc
      .getByRole("region", { name: "场站交互地图" })
      .getByRole("button", { name: `场站：${located[0].name}`, exact: true })
      .click();
    const detail = assoc.getByRole("region", { name: "场站详情", exact: true });
    await expect(
      detail.getByRole("heading", { name: located[0].name, exact: true }),
    ).toBeVisible();
    await expect(
      detail.getByText("DEMO-NOT-OFFICIAL", { exact: true }),
    ).toBeVisible();
    await expect(
      detail.getByText("终端数量（根）", { exact: true }),
    ).toBeVisible();
    await expect(
      detail.getByText("当前账号无查看权限", { exact: true }),
    ).toHaveCount(2);
    await expect(
      detail.getByText("演示场站联系人", { exact: true }),
    ).toHaveCount(0);
    await assoc.getByRole("button", { name: "返回场站列表" }).click();
    await expect(detail).toBeHidden();
    await navigateWorkspace(reg, "可视化一张图");
    await reg.getByLabel("地图场站名称").fill(located[0].name);
    await expect(
      reg.getByRole("article", { name: "运营商统计" }),
    ).toBeVisible();
    await reg.getByRole("button", { name: "查询", exact: true }).click();
    await expect(
      reg.getByRole("button", {
        name: `查看地图场站：${located[0].name}`,
        exact: true,
      }),
    ).toBeVisible();
    await reg.setViewportSize({ width: 800, height: 1000 });
    await expect(
      reg.getByRole("region", { name: "场站交互地图" }),
    ).toBeVisible();
    expect(
      await reg.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await reg.screenshot({
      path: "test-results/regulator-map-tablet.png",
      fullPage: true,
    });
    await assoc.setViewportSize({ width: 390, height: 900 });
    expect(
      await assoc.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await assoc.screenshot({
      path: "test-results/association-map.png",
      fullPage: true,
    });
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
    for (const fixture of [...located, missing])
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
