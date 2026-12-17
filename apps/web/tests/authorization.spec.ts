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
  await page.getByRole("button", { name: "登录平台" }).click();
  await expect(
    page.getByRole("heading", { name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/ }),
  ).toBeVisible();
}

test("account deletion keeps actions aligned and focuses cancel", async ({ page }, testInfo) => {
  await login(page, "regulator");
  await navigateWorkspace(page, "账号管理");
  await page.getByLabel("搜索账号", { exact: true }).fill("operator_a");
  await page.getByRole("button", { name: "查询账号", exact: true }).click();
  const row = page.getByRole("row").filter({
    has: page.getByRole("cell", { name: "operator_a", exact: true }),
  });
  const remove = row.getByRole("button", { name: "删除", exact: true });
  const dialog = page.getByRole("alertdialog", { name: "删除账号", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  const confirm = dialog.getByRole("button", { name: "确认删除", exact: true });

  let deleteRequests = 0;
  await page.route(/\/api\/v1\/accounts\/\d+\?version=/, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    deleteRequests += 1;
    await route.fulfill({ status: 409, json: { detail: "账号状态已更新" } });
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await remove.click();
    await expect(cancel).toBeFocused();
    await expect(dialog).toHaveAccessibleDescription(/operator_a.*无法登录/);
    const [left, right] = await Promise.all([cancel.boundingBox(), confirm.boundingBox()]);
    expect(left!.height).toBe(right!.height);
    expect(left!.y).toBe(right!.y);
    expect(right!.width).toBeLessThan(left!.width * 2);
    await dialog.screenshot({ path: testInfo.outputPath(`account-delete-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(remove).toBeFocused();
  }
  expect(deleteRequests).toBe(0);
  await remove.click();
  await confirm.click();
  await expect(dialog.getByRole("alert")).toHaveText("账号状态已更新");
  expect(deleteRequests).toBe(1);
  await cancel.click();
  await expect(row).toBeVisible();
});

test("configured menu role includes page actions and revokes the prior session", async ({
  browser,
}, testInfo) => {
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
  let profileId: number | undefined;
  try {
    const [reg, op] = await Promise.all(contexts.map((c) => c.newPage()));
    await login(reg, "regulator");
    await login(op, fixture.username);
    await navigateWorkspace(reg, "账号管理");
    await navigateWorkspace(reg, "角色管理");
    await reg
      .getByRole("button", { name: "新建权限角色", exact: true })
      .click();
    const profileName = fixture.name + "接入岗";
    await reg.getByLabel("权限角色名称").fill(profileName);
    await reg
      .getByRole("radiogroup", { name: "权限基础身份" })
      .getByLabel("运营商角色", { exact: true })
      .check();
    const tree = reg.getByRole("region", { name: "功能选择" });
    await expect(tree.getByText("办理、导出等权限", { exact: true })).toHaveCount(0);
    await tree.getByRole("button", { name: "展开接入申请", exact: true }).click();
    await tree.getByRole("checkbox", { name: "接入场站管理", exact: true }).check();
    await expect(tree.getByRole("checkbox", { name: "接口配置", exact: true })).toBeChecked();
    await tree.getByRole("button", { name: "展开更多功能", exact: true }).click();
    await tree.getByRole("checkbox", { name: "企业资料", exact: true }).check();
    const created = reg.waitForResponse(
      (r) => r.url().endsWith("/roles") && r.request().method() === "POST",
    );
    await reg.getByRole("button", { name: "保存权限角色" }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    profileId = (await response.json()).id;
    await navigateWorkspace(reg, "账号管理");
    await reg.getByLabel("搜索账号").fill(fixture.username);
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    const row = reg.getByRole("row").filter({
      has: reg.getByRole("cell", { name: fixture.username, exact: true }),
    });
    const edit = row.getByRole("button", { name: "配置账号权限" });
    const role = reg.getByLabel("账号权限角色");
    const reason = reg.getByLabel("账号权限变更依据");
    const save = reg.getByRole("button", { name: "保存账号授权" });
    const back = reg.getByRole("button", { name: "返回账号列表" });
    let updates = 0;
    reg.on("request", (req) => {
      if (req.method() === "PATCH" && /\/accounts\/\d+$/.test(req.url())) updates++;
    });
    await edit.click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(role).toBeFocused();
    await expect(role).toHaveAccessibleDescription("请选择关联角色");
    await role.selectOption(String(profileId));
    for (const value of ["", "   "]) {
      await reason.fill(value);
      await save.click();
      await expect(reason).toBeFocused();
      await expect(reason).toHaveAccessibleDescription("请填写变更依据");
      await expect(role).toHaveValue(String(profileId));
    }
    expect(updates).toBe(0);
    await reason.fill("演示接入岗位分工");
    await expect(reg.getByText("请填写变更依据", { exact: true })).toBeHidden();
    for (const width of [390, 1470]) {
      await reg.setViewportSize({ width, height: 844 });
      const [left, right] = await Promise.all([back.boundingBox(), save.boundingBox()]);
      expect(left!.y).toBe(right!.y);
      expect(left!.height).toBe(right!.height);
      expect(await reg.locator(".account-settings-panel").evaluate(
        (panel) => panel.clientWidth >= panel.parentElement!.clientWidth - 2 &&
          panel.scrollWidth <= panel.clientWidth,
      )).toBe(true);
      await reg.screenshot({ path: testInfo.outputPath(`account-authorization-${width}.png`) });
    }
    const saved = reg.waitForResponse(
      (r) => r.request().method() === "PATCH" && /\/accounts\/\d+$/.test(r.url()),
    );
    await save.click();
    expect((await saved).status()).toBe(200);
    expect(updates).toBe(1);
    await expect(reg.getByRole("status").filter({ hasText: "账号授权已保存" })).toBeVisible();
    await expect(row).toContainText(profileName);
    await edit.click();
    await expect(role).toHaveValue(String(profileId));
    await expect(reason).toHaveValue("");
    await back.click();
    await navigateWorkspace(reg, "角色管理");
    await reg.getByLabel("角色名称", { exact: true }).fill(profileName);
    await reg.getByLabel("角色类型", { exact: true }).selectOption("operator");
    await reg.getByRole("button", { name: "查询角色", exact: true }).click();
    const roleRow = reg.getByRole("row").filter({
      has: reg.getByRole("cell", { name: profileName, exact: true }),
    });
    await expect(roleRow).toBeVisible();
    // Prototype nvGX7ms6t: 关联账号 lists the role's accounts in a dialog.
    await roleRow
      .getByRole("button", { name: "关联账号", exact: true })
      .click();
    const linked = reg.getByRole("dialog", { name: "关联账号", exact: true });
    await expect(
      linked.getByRole("cell", { name: fixture.username, exact: true }),
    ).toBeVisible();
    await linked.getByRole("button", { name: "前往账号管理", exact: true }).click();
    await expect(reg.getByLabel("关联角色", { exact: true })).toHaveValue(String(profileId));
    await expect(row).toBeVisible();
    await navigateWorkspace(reg, "角色管理");
    // A role still linked to an account cannot be deleted.
    await roleRow
      .getByRole("button", { name: `删除角色 ${profileName}`, exact: true })
      .click();
    await reg
      .getByRole("alertdialog", { name: "删除角色", exact: true })
      .getByRole("button", { name: "确认删除", exact: true })
      .click();
    await expect(reg.getByRole("alert").first()).toContainText("仍关联账号");
    await roleRow.getByRole("button", { name: "详情", exact: true }).click();
    await expect(
      reg.getByRole("heading", { name: "角色详情", exact: true }),
    ).toBeVisible();
    await expect(reg.getByLabel("权限角色名称")).toBeDisabled();
    await expect(tree.getByText("办理、导出等权限", { exact: true })).toHaveCount(0);
    await reg.getByRole("button", { name: "返回角色列表", exact: true }).click();
    await navigateWorkspace(reg, "账号管理");
    await reg
      .getByLabel("关联角色", { exact: true })
      .selectOption(String(profileId));
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    await expect(row).toBeVisible();
    await reg
      .getByLabel("账号类型", { exact: true })
      .selectOption("association");
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    await expect(row).toBeHidden();
    await reg.getByLabel("账号类型", { exact: true }).selectOption("operator");
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    await expect(row).toBeVisible();
    await reg.screenshot({
      path: "../../.backups/20261201-parity-accounts-1440.png",
    });
    await reg.setViewportSize({ width: 390, height: 844 });
    const fieldWidths = await reg
      .locator(".query-bar:visible :is(input, select)")
      .evaluateAll((fields) =>
        fields.map((field) => field.getBoundingClientRect().width),
      );
    expect(fieldWidths).toHaveLength(8);
    expect(Math.max(...fieldWidths) - Math.min(...fieldWidths)).toBeLessThan(1);
    await reg.screenshot({
      path: "../../.backups/20261201-parity-accounts-390.png",
    });
    expect((await op.request.get("/api/v1/auth/me")).status()).toBe(401);
    await op.reload();
    await expect(op.getByRole("heading", { name: "账号登录" })).toBeVisible();
    await login(op, fixture.username);
    await expect(
      op.getByRole("button", { name: "补贴申报", exact: true }),
    ).toHaveCount(0);
    await expect(op.getByText("已审定补贴", { exact: true })).toHaveCount(0);
    await expect(op.getByText("undefined", { exact: true })).toHaveCount(0);
    await navigateWorkspace(op, /^(场站申请|接入管理)$/);
    await expect(
      op.getByRole("heading", { name: "接入场站管理", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(op.getByRole("heading", { name: "我的场站申请", exact: true }))
      .toHaveCSS("position", "absolute");
    await expect(
      op.getByRole("button", { name: "新增接入申请", exact: true }),
    ).toBeEnabled();
    await expect(op.getByRole("button", { name: "接口配置", exact: true })).toBeVisible();
    await expect(op.getByRole("link", { name: "导出申请清单" })).toBeVisible();
    expect((await op.request.get("/api/v1/applications/export")).status()).toBe(200);
    await expect(op.getByRole("button", { name: "同步电站" })).toBeDisabled();
    await expect(op.getByText(/主动拉取尚未启用/)).toBeVisible();
    await op.screenshot({ path: testInfo.outputPath("operator-menu-actions.png") });
    await navigateWorkspace(op, "企业资料");
    await expect(op.getByRole("heading", { name: "本企业资料", exact: true }))
      .toHaveCSS("position", "absolute");
    await expect(op.getByRole("link", { name: "导出企业CSV" })).toBeVisible();
    await op.getByRole("button", { name: "详情", exact: true }).click();
    await expect(op.getByRole("button", { name: "维护企业资料" })).toBeEnabled();
    expect((await op.request.get("/api/v1/subsidy/claims")).status()).toBe(403);
    await op.screenshot({
      path: "test-results/limited-company-role.png",
      fullPage: true,
    });
  } finally {
    await Promise.allSettled(contexts.map((c) => c.close()));
    const args = [
      "run",
      "python",
      "-m",
      "app.company_fixture",
      "clean",
      "--company",
      String(fixture.id),
    ];
    if (profileId) args.push("--profile", String(profileId));
    execFileSync("uv", args, { cwd: "../server", stdio: "pipe" });
  }
});

test("administrator-created account rotates its temporary password before any business access", async ({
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
  let profileId: number | undefined;
  const temporary = password + "-temporary",
    personal = password + "-personal";
  const username = fixture.username + "-managed";
  try {
    const root = await contexts[0].newPage(),
      member = await contexts[1].newPage();
    await login(root, "regulator");
    const csrf = (await (await root.request.get("/api/v1/auth/me")).json())
      .csrf_token;
    const profile = await root.request.post("/api/v1/roles", {
      headers: { "x-csrf-token": csrf },
      data: {
        name: fixture.name + "初始只读",
        base_role: "operator",
        permissions: ["stations.read"],
      },
    });
    expect(profile.status()).toBe(201);
    profileId = (await profile.json()).id;
    await navigateWorkspace(root, "账号管理");
    await root.getByRole("button", { name: "新建账号", exact: true }).click();
    const usernameField = root.getByLabel("新建账号名称", { exact: true });
    const passwordField = root.getByLabel("新建账号密码", { exact: true });
    const scopeSummary = root.locator(".account-create-scope > summary");
    const allRegions = root.getByRole("checkbox", { name: "新建账号全部区域" });
    await expect(scopeSummary).toContainText("全部区域");
    await expect(allRegions).toBeHidden();
    await scopeSummary.focus();
    await scopeSummary.press("Enter");
    await expect(allRegions).toBeChecked();
    const regionsField = root.getByLabel("新建账号区域清单");
    await allRegions.uncheck();
    await regionsField.fill("鼓楼区，仓山区");
    await scopeSummary.click();
    await expect(scopeSummary).toContainText("鼓楼区、仓山区");
    await expect(regionsField).toBeHidden();
    await scopeSummary.click();
    await expect(regionsField).toHaveValue("鼓楼区，仓山区");
    await allRegions.check();
    await scopeSummary.click();

    const usernameBox = (await usernameField.boundingBox())!;
    const passwordBox = (await passwordField.boundingBox())!;
    expect(Math.abs(usernameBox.y - passwordBox.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(usernameBox.width - passwordBox.width)).toBeLessThanOrEqual(1);
    const desktopViewport = root.viewportSize()!;
    await root.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => {
      const username = (await usernameField.boundingBox())!;
      const password = (await passwordField.boundingBox())!;
      return username.x === password.x && username.y + username.height < password.y;
    }).toBe(true);
    await root.setViewportSize(desktopViewport);
    await expect(
      root.getByText(
        "至少12个字符。新账号首次登录必须修改临时密码，改密后重新登录。",
        { exact: true },
      ),
    ).toBeVisible();
    await usernameField.fill(username);
    await passwordField.fill(temporary);
    await root
      .getByLabel("新建账号角色", { exact: true })
      .selectOption(String(profileId));
    await root
      .getByLabel("新建账号企业", { exact: true })
      .selectOption(String(fixture.id));
    const created = root.waitForResponse(
      (response) =>
        response.url().endsWith("/accounts") &&
        response.request().method() === "POST",
    );
    await root.getByRole("button", { name: "创建账号", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    expect((await response.json()).must_change_password).toBe(true);
    await root.getByLabel("搜索账号", { exact: true }).fill(username);
    await root.getByRole("button", { name: "查询账号", exact: true }).click();
    await expect(
      root.getByRole("row").filter({
        has: root.getByRole("cell", { name: username, exact: true }),
      }),
    ).toContainText("待首次改密");
    await member.goto("/");
    await member.getByLabel("账号", { exact: true }).fill(username);
    await member.getByLabel("密码", { exact: true }).fill(temporary);
    await member.getByRole("button", { name: "登录平台", exact: true }).click();
    await expect(
      member.getByRole("heading", {
        name: "首次登录请修改临时密码",
        exact: true,
      }),
    ).toBeVisible();
    expect((await member.request.get("/api/v1/stations")).status()).toBe(403);
    expect((await member.request.get("/api/v1/accounts")).status()).toBe(403);
    await member.getByLabel("本人当前密码", { exact: true }).fill(temporary);
    await member.getByLabel("本人新密码", { exact: true }).fill(personal);
    await member.getByLabel("确认本人新密码", { exact: true }).fill(personal);
    await member
      .getByRole("button", { name: "更新密码并重新登录", exact: true })
      .click();
    await expect(
      member.getByRole("heading", { name: "账号登录", exact: true }),
    ).toBeVisible();
    await member.getByLabel("账号", { exact: true }).fill(username);
    await member.getByLabel("密码", { exact: true }).fill(personal);
    await member.getByRole("button", { name: "登录平台", exact: true }).click();
    await expect(
      member.getByRole("heading", {
        name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/,
        exact: true,
      }),
    ).toBeVisible();
    expect((await member.request.get("/api/v1/auth/me")).status()).toBe(200);
    expect((await member.request.get("/api/v1/stations")).status()).toBe(200);
    expect((await member.request.get("/api/v1/accounts")).status()).toBe(403);
    await root.getByRole("button", { name: "刷新数据", exact: true }).click();
    await expect(
      root.getByRole("row").filter({
        has: root.getByRole("cell", { name: username, exact: true }),
      }),
    ).not.toContainText("待首次改密");
    await root.screenshot({
      path: "test-results/initial-password-account.png",
      fullPage: true,
    });
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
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
        ...(profileId ? ["--profile", String(profileId)] : []),
      ],
      { cwd: "../server", stdio: "pipe" },
    );
  }
});


test("menu tree fills existing grants and revokes operations when their menu is removed", async ({ page }) => {
  await login(page, "regulator");
  const { csrf_token: csrf } = await (await page.request.get("/api/v1/auth/me")).json();
  const headers = { "x-csrf-token": csrf };
  const name = "browser-custom-role-" + Date.now();
  const original = ["stations.read", "applications.read", "applications.submit", "applications.export"];
  const created = await page.request.post("/api/v1/roles", {
    headers,
    data: { name, base_role: "operator", permissions: original },
  });
  expect(created.status()).toBe(201);
  let profile = await created.json();
  try {
    await navigateWorkspace(page, "角色管理");
    const row = page.getByRole("row").filter({ hasText: name });
    await row.getByRole("button", { name: "修改", exact: true }).click();
    const tree = page.getByRole("region", { name: "功能选择" });
    const search = tree.getByRole("searchbox", { name: "搜索菜单" });
    await search.fill("场站接入进展");
    await expect(tree.getByRole("checkbox", { name: "场站接入进展查看" })).toBeChecked();
    await expect(tree.getByRole("checkbox", { name: "星级站申报", exact: true })).toHaveCount(0);
    await search.clear();
    await tree.getByRole("button", { name: "展开接入申请", exact: true }).click();
    const access = tree.getByRole("checkbox", { name: "接入申请", exact: true });
    await expect(access).toBeChecked();
    const ledger = tree.getByRole("checkbox", { name: "信息推送", exact: true });
    await expect(ledger).toBeEnabled();
    await expect(ledger).toBeChecked();
    await expect(tree.getByText("办理、导出等权限", { exact: true })).toHaveCount(0);
    await page.getByLabel("权限角色名称").fill(name + "-renamed");
    const saveRole = async () => {
      const saved = page.waitForResponse(
        (response) => response.url().endsWith(`/roles/${profile.id}`) &&
          response.request().method() === "PATCH",
      );
      await page.getByRole("button", { name: "保存权限角色" }).click();
      const response = await saved;
      expect(response.status()).toBe(200);
      profile = await response.json();
    };
    await saveRole();
    const accessGrants = [
      "applications.create", "applications.edit", "applications.export",
      "applications.materials", "applications.read", "applications.submit",
      "applications.withdraw", "stations.export", "stations.read",
    ];
    expect(profile.permissions).toEqual(accessGrants);

    await row.getByRole("button", { name: "修改", exact: true }).click();
    const all = tree.getByRole("checkbox", { name: "全选侧边栏", exact: true });
    await all.check();
    await expect(tree.getByRole("checkbox", { name: "星级站申报", exact: true })).toBeChecked();
    await all.uncheck();
    await tree.getByRole("button", { name: "展开接入申请", exact: true }).click();
    await expect(ledger).not.toBeChecked();
    await expect(tree.getByRole("checkbox", { name: "接入汇总", exact: true })).toBeChecked();
    await saveRole();
    expect(profile.permissions).toEqual(["stations.export", "stations.read"]);
    await row.getByRole("button", { name: "修改", exact: true }).click();
    await access.check();

    await page.setViewportSize({ width: 390, height: 844 });
    const fits = await page.locator(".role-form-body").evaluate(
      (editor) => editor.scrollWidth <= editor.clientWidth,
    );
    expect(fits).toBe(true);
    await saveRole();
    expect(profile.permissions).toEqual(accessGrants);
  } finally {
    const deleted = await page.request.delete(`/api/v1/roles/${profile.id}?version=${profile.version}`, { headers });
    expect(deleted.ok()).toBe(true);
  }
});
