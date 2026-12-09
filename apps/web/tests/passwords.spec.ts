import { navigateWorkspace, test, expect, Page } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function login(page: Page, name: string, value: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(name);
  await page.getByLabel("密码", { exact: true }).fill(value);
  const done = page.waitForResponse(
    (r) => r.url().endsWith("/auth/login") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "登录平台" }).click();
  expect((await done).status()).toBe(200);
}
test("admin reset revokes sessions and user must change temporary password before returning", async ({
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
  const temporary = randomBytes(24).toString("base64url"),
    permanent = randomBytes(24).toString("base64url");
  try {
    const [reg, owner] = await Promise.all(contexts.map((c) => c.newPage()));
    await login(reg, "regulator", password);
    await login(owner, fixture.username, password);
    await expect(
      owner.getByRole("heading", {
        name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/,
      }),
    ).toBeVisible();
    await navigateWorkspace(reg, "账号管理");
    await reg.getByLabel("搜索账号").fill(fixture.username);
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    const row = reg.getByRole("row").filter({
      has: reg.getByRole("cell", { name: fixture.username, exact: true }),
    });
    await row.getByRole("button", { name: "配置账号权限" }).click();
    await expect(
      reg.getByRole("heading", { name: fixture.username, exact: true }),
    ).toBeVisible();
    await expect(reg.getByLabel("重置验证管理员密码")).toHaveCount(0);
    const changePasswordHint = reg.getByText("该账号下次登录时须修改临时密码。", {
      exact: true,
    });
    await expect(changePasswordHint).toHaveCount(0);
    await reg.getByRole("button", { name: "返回账号列表" }).click();
    await row.getByRole("button", { name: "重置密码", exact: true }).click();
    const dialog = reg.getByRole("dialog", { name: "重置密码" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("input")).toHaveCount(2);
    await expect(dialog.getByText(/当前登录密码|身份核验与重置依据/)).toHaveCount(0);
    await reg.getByLabel("账号临时密码", { exact: true }).fill(temporary);
    await reg.getByLabel("确认账号临时密码", { exact: true }).fill(permanent);
    await reg.getByRole("button", { name: "重置并要求首次改密" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("两次临时密码不一致");
    expect((await owner.request.get("/api/v1/auth/me")).status()).toBe(200);
    await reg.getByLabel("确认账号临时密码", { exact: true }).fill(temporary);
    const reset = reg.waitForResponse(
      (r) =>
        r.url().endsWith("/password-reset") && r.request().method() === "POST",
    );
    await reg.getByRole("button", { name: "重置并要求首次改密" }).click();
    const response = await reset;
    expect(response.status()).toBe(200);
    expect(Object.keys(response.request().postDataJSON()).sort()).toEqual([
      "temporary_password",
      "version",
    ]);
    expect((await owner.request.get("/api/v1/auth/me")).status()).toBe(401);
    await expect(reg.getByRole("status").filter({ hasText: "密码已重置" })).toBeVisible();
    await row.getByRole("button", { name: "配置账号权限" }).click();
    await expect(changePasswordHint).toBeVisible();
    await expect(reg.getByText("密码已重置", { exact: true })).toHaveCount(0);
    await reg.getByRole("button", { name: "返回账号列表" }).click();
    await login(owner, fixture.username, temporary);
    await expect(
      owner.getByRole("heading", { name: "首次登录请修改临时密码" }),
    ).toBeVisible();
    await expect(
      owner.getByRole("button", {
        name: /^(场站台账|场站信息查询|场站数据同步与场站信息查询)$/,
        exact: true,
      }),
    ).toHaveCount(0);
    expect((await owner.request.get("/api/v1/stations")).status()).toBe(403);
    await owner.getByLabel("本人当前密码").fill(temporary);
    await owner.getByLabel("本人新密码", { exact: true }).fill(permanent);
    await owner.getByLabel("确认本人新密码", { exact: true }).fill(permanent);
    await owner.getByRole("button", { name: "更新密码并重新登录" }).click();
    await expect(
      owner.getByRole("heading", { name: "账号登录" }),
    ).toBeVisible();
    await expect(owner.getByRole("status")).toContainText("密码已更新");
    await reg.getByRole("button", { name: "查询账号", exact: true }).click();
    await expect(row.getByText("待首次改密", { exact: true })).toHaveCount(0);
    await row.getByRole("button", { name: "配置账号权限" }).click();
    await expect(changePasswordHint).toHaveCount(0);
    await login(owner, fixture.username, permanent);
    await expect(
      owner.getByRole("heading", {
        name: /^(可视化一张图|运营总览|接入汇总|多维度数据筛选)$/,
      }),
    ).toBeVisible();
    await navigateWorkspace(owner, "账号安全");
    await expect(
      owner.getByRole("heading", { name: "修改本人密码" }),
    ).toBeVisible();
    await owner.screenshot({
      path: "test-results/password-management.png",
      fullPage: true,
    });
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
