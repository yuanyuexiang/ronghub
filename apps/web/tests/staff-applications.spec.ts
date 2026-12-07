import { navigateWorkspace, test, expect, type Page } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes, randomInt } from "node:crypto";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
function pageFixtures(id: number, name: string, create = false) {
  execFileSync(
    "uv",
    [
      "run",
      "python",
      "-c",
      `
import sys
from sqlalchemy import select
from app.config import settings
from app.db import SessionLocal, engine
from app.models import StaffApplication
assert settings.demo_mode and engine.url.host in {'localhost','127.0.0.1'}
with SessionLocal.begin() as db:
    row=db.get(StaffApplication,int(sys.argv[1]))
    assert row and row.is_demo and row.applicant_name==sys.argv[2] and row.applicant_name.startswith('浏览器工作人员-')
    others=list(db.scalars(select(StaffApplication).where(StaffApplication.applicant_name==row.applicant_name,StaffApplication.id!=row.id)))
    assert all(item.is_demo and item.user_id is None and item.status=='pending' for item in others)
    if sys.argv[3]=='create':
        assert not others
        for index in range(20):
            db.add(StaffApplication(requested_role=row.requested_role,applicant_name=row.applicant_name,contact_phone=f"138{(row.id*20+index)%100000000:08d}",is_demo=True))
    else:
        for item in others: db.delete(item)
`,
      String(id),
      name,
      create ? "create" : "clean",
    ],
    { cwd: "../server", stdio: "pipe" },
  );
}
async function login(page: Page, username: string, secret: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
}
test("staff applicant gains no account until explicit scoped approval and must replace temporary password", async ({
  browser,
}) => {
  const key = randomBytes(8).toString("hex"),
    name = "浏览器工作人员-" + key,
    profileName = "browser-staff-role-" + key;
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  let applicationId: number | undefined, profileId: number | undefined;
  try {
    const [applicant, reg] = await Promise.all(
      contexts.map((context) => context.newPage()),
    );
    await applicant.goto("/staff-register");
    await applicant
      .getByLabel("工作人员申请身份", { exact: true })
      .selectOption("association");
    await applicant.getByLabel("工作人员申请姓名", { exact: true }).fill(name);
    await applicant
      .getByLabel("工作人员申请联系电话", { exact: true })
      .fill("139" + String(randomInt(10000000, 99999999)));
    const created = applicant.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/auth/staff-enrollment") &&
        r.request().method() === "POST",
    );
    await applicant
      .getByRole("button", { name: "提交工作人员账号申请", exact: true })
      .click();
    const submitted = await created;
    expect(submitted.status()).toBe(201);
    applicationId = (await submitted.json()).id;
    pageFixtures(applicationId!, name, true);
    await expect(
      applicant.getByRole("heading", { name: "等待人工审核", exact: true }),
    ).toBeVisible();
    expect((await applicant.request.get("/api/v1/auth/me")).status()).toBe(401);
    await login(reg, "regulator", password);
    await expect(
      reg.getByRole("button", { name: "退出登录", exact: true }),
    ).toBeVisible();
    const me = await (await reg.request.get("/api/v1/auth/me")).json();
    const profile = await reg.request.post("/api/v1/roles", {
      headers: { "x-csrf-token": me.csrf_token },
      data: {
        name: profileName,
        base_role: "association",
        permissions: ["stations.read", "content.read"],
      },
    });
    expect(profile.status()).toBe(201);
    profileId = (await profile.json()).id;
    await navigateWorkspace(reg, "人员账号申请");
    await reg.getByLabel("人员申请关键词", { exact: true }).fill(name);
    await reg
      .getByRole("button", { name: "查询人员申请", exact: true })
      .click();
    await reg
      .getByRole("button", { name: "下一页人员申请", exact: true })
      .click();
    const row = reg.getByRole("row").filter({
      has: reg.getByRole("cell", {
        name: `STAFF-${applicationId}`,
        exact: true,
      }),
    });
    await row
      .getByRole("button", { name: "查看人员申请", exact: true })
      .click();
    await reg.getByLabel("申请审核查找角色", { exact: true }).fill(profileName);
    await reg
      .getByRole("button", { name: "筛选申请审核角色", exact: true })
      .click();
    await reg
      .getByRole("radio", { name: `分配申请角色：${profileName}`, exact: true })
      .check();
    const username = "staff-browser-" + key,
      temporary = "Temp-Staff-" + randomBytes(12).toString("hex");
    await reg.getByLabel("审核开通账号", { exact: true }).fill(username);
    await reg.getByLabel("审核临时密码", { exact: true }).fill(temporary);
    await reg
      .getByLabel("审核账号区域范围", { exact: true })
      .selectOption("districts");
    await reg.getByLabel("审核指定区域", { exact: true }).fill("鼓楼区");
    await reg
      .getByLabel("人员申请审核意见", { exact: true })
      .fill("已核验身份，初始凭据另行交付");
    pageFixtures(applicationId!, name);
    await reg.getByRole("button", { name: "刷新数据", exact: true }).click();
    await expect(reg.getByLabel("审核开通账号", { exact: true })).toHaveValue(
      username,
    );
    await expect(reg.getByLabel("审核临时密码", { exact: true })).toHaveValue(
      temporary,
    );
    await expect(reg.getByLabel("审核指定区域", { exact: true })).toHaveValue(
      "鼓楼区",
    );
    const decision = reg.waitForResponse(
      (r) =>
        r.url().endsWith(`/staff-applications/${applicationId}/review`) &&
        r.request().method() === "POST",
    );
    await reg
      .getByRole("button", { name: "审核通过并开通账号", exact: true })
      .click();
    const reviewed = await decision;
    expect(reviewed.status()).toBe(200);
    expect(await reviewed.text()).not.toContain(temporary);
    await expect(row).toContainText("已开通");
    await applicant
      .getByRole("button", { name: "刷新本人申请进度", exact: true })
      .click();
    await expect(applicant.getByText(username, { exact: true })).toBeVisible();
    expect(await applicant.locator("body").innerText()).not.toContain(
      temporary,
    );
    await row
      .getByRole("button", { name: "查看人员申请", exact: true })
      .click();
    await expect(
      reg.getByText("审核账号：regulator", { exact: true }),
    ).toBeVisible();
    await reg.screenshot({
      path: "test-results/staff-application-review.png",
      fullPage: true,
    });
    await login(applicant, username, temporary);
    await expect(
      applicant.getByRole("heading", {
        name: "首次登录请修改临时密码",
        exact: true,
      }),
    ).toBeVisible();
    expect((await applicant.request.get("/api/v1/stations")).status()).toBe(
      403,
    );
    const finalPassword = "Staff-Final-" + randomBytes(12).toString("hex");
    await applicant.getByLabel("本人当前密码", { exact: true }).fill(temporary);
    await applicant
      .getByLabel("本人新密码", { exact: true })
      .fill(finalPassword);
    await applicant
      .getByLabel("确认本人新密码", { exact: true })
      .fill(finalPassword);
    await applicant
      .getByRole("button", { name: "更新密码并重新登录", exact: true })
      .click();
    await expect(
      applicant.getByRole("heading", { name: "账号登录", exact: true }),
    ).toBeVisible();
    expect(
      (
        await applicant.request.get("/api/v1/auth/staff-enrollment/me")
      ).status(),
    ).toBe(401);
    await login(applicant, username, finalPassword);
    await expect(
      applicant.getByRole("button", { name: "退出登录", exact: true }),
    ).toBeVisible();
    const identity = await (
      await applicant.request.get("/api/v1/auth/me")
    ).json();
    expect(identity.role).toBe("association");
    expect(identity.allowed_districts).toEqual(["鼓楼区"]);
    expect(identity.permissions).toEqual(["content.read", "stations.read"]);
    expect(
      (await applicant.request.get("/api/v1/staff-applications")).status(),
    ).toBe(403);
    expect(
      (await (await applicant.request.get("/api/v1/auth/phone")).json())
        .verified,
    ).toBe(false);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    if (applicationId) pageFixtures(applicationId, name);
    if (applicationId || profileId)
      execFileSync(
        "uv",
        [
          "run",
          "python",
          "-m",
          "app.staff_application_fixture",
          ...(applicationId ? ["--application", String(applicationId)] : []),
          ...(profileId ? ["--profile", String(profileId)] : []),
        ],
        { cwd: "../server", stdio: "pipe" },
      );
  }
});

for (const decision of ["approve", "reject"] as const) {
  test(`account list can ${decision} a pending staff application in the prototype dialog`, async ({
    browser,
  }) => {
    const key = randomBytes(8).toString("hex"),
      name = "浏览器工作人员-" + key,
      chosenUsername = "staff-browser-" + key;
    const contexts = await Promise.all([
      browser.newContext(),
      browser.newContext(),
    ]);
    let applicationId: number | undefined, profileId: number | undefined;
    try {
      const [applicant, reg] = await Promise.all(
        contexts.map((context) => context.newPage()),
      );
      await applicant.goto("/staff-register");
      await applicant
        .getByLabel("工作人员申请身份", { exact: true })
        .selectOption("regulator");
      await applicant
        .getByLabel("工作人员申请姓名", { exact: true })
        .fill(name);
      await applicant
        .getByLabel("工作人员申请联系电话", { exact: true })
        .fill("139" + String(randomInt(10000000, 99999999)));
      const created = applicant.waitForResponse(
        (r) =>
          r.url().endsWith("/api/v1/auth/staff-enrollment") &&
          r.request().method() === "POST",
      );
      await applicant
        .getByRole("button", { name: "提交工作人员账号申请", exact: true })
        .click();
      applicationId = (await (await created).json()).id;
      await login(reg, "regulator", password);
      await expect(
        reg.getByRole("button", { name: "退出登录", exact: true }),
      ).toBeVisible();
      // Prototype OMp_fLzNF: pending accounts sit in the account table with 审核.
      await navigateWorkspace(reg, "账号管理");
      const row = reg.getByRole("row").filter({ hasText: name });
      await expect(row).toContainText("待审核");
      await row
        .getByRole("button", { name: `审核 ${name}`, exact: true })
        .click();
      const dialog = reg.getByRole("dialog", { name: "账号审核", exact: true });
      await reg.route("**/api/v1/staff-applications/role-options?*", (route) =>
        route.fulfill({
          json: { items: [], total: 0, page: 1, page_size: 20 },
        }),
      );
      await dialog.getByLabel("通过", { exact: true }).check();
      await expect(
        dialog.getByText(/当前申请身份暂无可分配的角色/),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "下一页审核角色" }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("textbox", { name: "登录账号", exact: true }),
      ).toHaveValue("");
      await expect(dialog.getByRole("combobox", { name: /区域/ })).toHaveCount(
        0,
      );
      await dialog.getByRole("button", { name: "确认", exact: true }).click();
      await expect(dialog.getByRole("alert")).toHaveText("请选择要绑定的角色");
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 600 },
      ]) {
        await reg.setViewportSize(viewport);
        const layout = await dialog.evaluate((element) => {
          const surface = element.getBoundingClientRect();
          const title = element.querySelector("h2")!.getBoundingClientRect();
          const footer = element
            .querySelector("footer")!
            .getBoundingClientRect();
          const body = element.querySelector(".account-review-body")!;
          const rolePicker = element.querySelector(".staff-role-picker")!;
          return {
            withinViewport: surface.top >= 0 && surface.bottom <= innerHeight,
            titleAndFooterFit:
              title.top >= surface.top && footer.bottom <= surface.bottom,
            bodyFits: body.scrollWidth <= body.clientWidth,
            rolesFit: rolePicker.scrollWidth <= rolePicker.clientWidth,
            modal: element.matches(":modal"),
          };
        });
        expect(layout).toEqual({
          withinViewport: true,
          titleAndFooterFit: true,
          bodyFits: true,
          rolesFit: true,
          modal: true,
        });
        await reg.screenshot({
          path: `test-results/account-review-${viewport.width}.png`,
        });
      }
      await reg.setViewportSize({ width: 1440, height: 900 });
      await reg.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await row
        .getByRole("button", { name: `审核 ${name}`, exact: true })
        .click();
      await dialog.getByRole("button", { name: "确认", exact: true }).click();
      await expect(dialog.getByRole("alert")).toHaveText("请选择审核结果");
      if (decision === "approve") {
        const me = await (await reg.request.get("/api/v1/auth/me")).json();
        const profileName = "browser-staff-role-" + key;
        const createdRole = await reg.request.post("/api/v1/roles", {
          headers: { "x-csrf-token": me.csrf_token },
          data: {
            name: profileName,
            base_role: "regulator",
            permissions: ["stations.read"],
          },
        });
        expect(createdRole.status()).toBe(201);
        const role = await createdRole.json();
        profileId = role.id;
        await reg.unroute("**/api/v1/staff-applications/role-options?*");
        await dialog.getByLabel("通过", { exact: true }).check();
        await dialog
          .getByRole("combobox", { name: "绑定角色" })
          .selectOption({ label: profileName });
        const loginName = dialog.getByRole("textbox", {
          name: "登录账号",
          exact: true,
        });
        const confirm = dialog.getByRole("button", {
          name: "确认",
          exact: true,
        });
        await confirm.click();
        await expect(dialog.getByRole("alert")).toHaveText("请输入登录账号");
        await loginName.fill("监管人员");
        await confirm.click();
        await expect(dialog.getByRole("alert")).toContainText("英文字母");
        await loginName.fill("regulator");
        await confirm.click();
        await expect(dialog.getByRole("alert")).toHaveText(
          "账号已存在，本次申请未开通",
        );
        await loginName.fill(chosenUsername);
      } else {
        await dialog.getByLabel("不通过", { exact: true }).check();
        await expect(dialog).toContainText("审核不通过时保留申请记录");
        await expect(
          dialog.getByRole("textbox", { name: "登录账号", exact: true }),
        ).toHaveCount(0);
      }
      const reviewed = reg.waitForResponse(
        (r) =>
          r.url().endsWith(`/staff-applications/${applicationId}/review`) &&
          r.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "确认", exact: true }).click();
      expect((await reviewed).status()).toBe(200);
      if (decision === "approve") {
        const result = reg.getByRole("dialog", {
          name: "账号已开通",
          exact: true,
        });
        await expect(result).toBeVisible();
        const [username, secret] = await result
          .locator("code")
          .allTextContents();
        expect(username).toBe(chosenUsername);
        expect(secret).toHaveLength(35);
        await result.getByRole("button", { name: "完成", exact: true }).click();
        await expect(reg.getByText(secret, { exact: true })).toHaveCount(0);
        const opened = reg.getByRole("row").filter({
          has: reg.getByRole("cell", { name: username, exact: true }),
        });
        await expect(opened).toContainText("无场站区域");
        await login(applicant, username, secret);
        await expect(
          applicant.getByRole("heading", { name: "首次登录请修改临时密码" }),
        ).toBeVisible();
      }
      await expect(reg.getByRole("dialog")).toHaveCount(0);
      await expect(
        row.getByRole("button", { name: `审核 ${name}`, exact: true }),
      ).toHaveCount(0);
      const detail = await (
        await reg.request.get(`/api/v1/staff-applications/${applicationId}`)
      ).json();
      if (decision === "approve") {
        expect(detail.status).toBe("approved");
        expect(detail.username).toBe(chosenUsername);
        expect(detail.grant_snapshot).toMatchObject({
          role_profile_id: profileId,
          allowed_districts: [],
        });
      } else {
        expect(detail.status).toBe("rejected");
        expect(detail.user_id).toBeNull();
      }
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
      if (applicationId) {
        const args = [
          "run",
          "python",
          "-m",
          "app.staff_application_fixture",
          "--application",
          String(applicationId),
        ];
        if (profileId) args.push("--profile", String(profileId));
        execFileSync("uv", args, { cwd: "../server", stdio: "pipe" });
      }
    }
  });
}
