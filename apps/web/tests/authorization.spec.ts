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
test("configured read-only role hides writes and revokes the prior session", async ({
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
  try {
    const [reg, op] = await Promise.all(contexts.map((c) => c.newPage()));
    await login(reg, "regulator");
    await login(op, fixture.username);
    await navigateWorkspace(reg, "账号管理");
    await navigateWorkspace(reg, "角色管理");
    await reg
      .getByRole("button", { name: "新建权限角色", exact: true })
      .click();
    const profileName = fixture.name + "只读";
    await reg.getByLabel("权限角色名称").fill(profileName);
    await reg
      .getByRole("radiogroup", { name: "权限基础身份" })
      .getByLabel("运营商角色", { exact: true })
      .check();
    const tree = reg.getByRole("region", { name: "功能选择" });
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
    await row.getByRole("button", { name: "配置账号权限" }).click();
    await reg.getByLabel("账号权限角色").selectOption(String(profileId));
    await reg.getByLabel("账号权限变更依据").fill("演示只读岗位分工");
    await reg.getByRole("button", { name: "保存账号授权" }).click();
    await expect(row).toContainText(profileName);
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
      op.getByRole("heading", { name: "我的场站申请" }),
    ).toBeVisible();
    await expect(
      op.getByRole("button", { name: "新增接入申请", exact: true }),
    ).toHaveCount(0);
    await navigateWorkspace(op, "企业资料");
    await op.getByRole("button", { name: "详情", exact: true }).click();
    await expect(op.getByRole("button", { name: "维护企业资料" })).toHaveCount(
      0,
    );
    await expect(op.getByRole("link", { name: "导出企业CSV" })).toHaveCount(0);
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
    await expect(
      root.getByText(
        "至少12个字符。新账号首次登录必须修改临时密码，改密后重新登录。",
        { exact: true },
      ),
    ).toBeVisible();
    await root.getByLabel("新建账号名称", { exact: true }).fill(username);
    await root.getByLabel("新建账号密码", { exact: true }).fill(temporary);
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


test("menu tree keeps existing grants on rename and reserves exports for separate grants", async ({ page }) => {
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
    const extra = page.locator(".role-individual-permissions");
    await expect(extra).not.toHaveAttribute("open", "");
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
    expect(profile.permissions).toEqual([...original].sort());

    await row.getByRole("button", { name: "修改", exact: true }).click();
    await extra.locator("summary").click();
    const exportGrant = extra.getByLabel("场站申请清单导出", { exact: true });
    await expect(exportGrant).toBeChecked();
    await exportGrant.uncheck();
    await expect(extra.getByRole("checkbox", { name: "场站申请提交", exact: true })).toBeChecked();
    const all = tree.getByRole("checkbox", { name: "全选侧边栏", exact: true });
    await all.check();
    await expect(tree.getByRole("checkbox", { name: "星级站申报", exact: true })).toBeChecked();
    await expect(exportGrant).not.toBeChecked();
    await all.uncheck();
    await expect(tree.getByRole("checkbox", { name: "接入汇总", exact: true })).toBeChecked();
    await expect(extra.getByRole("checkbox", { name: "场站申请提交", exact: true })).not.toBeChecked();
    await access.check();
    for (const name of [
      "场站申请建草稿",
      "场站申请编辑",
      "场站申请材料维护",
      "场站申请提交",
      "场站申请撤回",
    ]) {
      await extra.getByRole("checkbox", { name, exact: true }).check();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const fits = await page.locator(".role-form-body").evaluate(
      (editor) => editor.scrollWidth <= editor.clientWidth,
    );
    expect(fits).toBe(true);
    await saveRole();
    expect(profile.permissions).toEqual([
      "applications.create",
      "applications.edit",
      "applications.materials",
      "applications.read",
      "applications.submit",
      "applications.withdraw",
      "stations.read",
    ]);
  } finally {
    const deleted = await page.request.delete(`/api/v1/roles/${profile.id}?version=${profile.version}`, { headers });
    expect(deleted.ok()).toBe(true);
  }
});
