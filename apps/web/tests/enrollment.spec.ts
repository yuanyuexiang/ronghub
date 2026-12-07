import { navigateWorkspace, test, expect, Page } from "./fixtures";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
function fixture(...args: string[]) {
  return execFileSync(
    "uv",
    ["run", "python", "-m", "app.registration_fixture", ...args],
    { cwd: "../server", encoding: "utf8" },
  );
}
async function login(page: Page, username: string, secret: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "登录平台" }).click();
}

// Prototype HfCrDIMuhD (registration), fPUpVY2BW (directory), yjngJl3g- (review).
test("operator registers once, regulator approves from the company directory, first login rotates the password", async ({
  browser,
}) => {
  const data = JSON.parse(fixture("prepare"));
  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
  ]);
  try {
    const [portal, reg, owner] = await Promise.all(
      contexts.map((c) => c.newPage()),
    );
    await portal.goto("/?entry=operator");
    await portal
      .getByRole("link", { name: "申请注册运营商账号", exact: true })
      .click();
    await expect(
      portal.getByRole("heading", { name: "企业注册申请", exact: true }),
    ).toBeVisible();
    await portal.getByLabel("企业名称", { exact: true }).fill(data.company_name);
    await portal
      .getByLabel("统一社会信用代码", { exact: true })
      .fill(data.credit_code);
    await portal.getByLabel("所属区域", { exact: true }).selectOption("鼓楼区");
    await portal
      .getByLabel("企业注册地址", { exact: true })
      .fill("福州市鼓楼区演示路1号");
    await portal.getByLabel("联系人姓名", { exact: true }).fill("演示联系人");
    await portal.getByLabel("联系人手机", { exact: true }).fill(data.phone);
    await portal.getByLabel("上传营业执照", { exact: true }).setInputFiles({
      name: "营业执照.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nEnrollment licence"),
    });
    await expect(portal.getByText("营业执照.pdf", { exact: true })).toBeVisible();
    await portal.getByRole("button", { name: "提交注册申请" }).click();
    await expect(
      portal.getByRole("heading", { name: "注册申请已提交，等待监管审核" }),
    ).toBeVisible();

    await login(reg, "regulator", password);
    await navigateWorkspace(reg, "场站运营商管理");
    await reg.getByRole("combobox", { name: "企业状态", exact: true }).click();
    await reg
      .getByRole("listbox", { name: "企业状态", exact: true })
      .getByRole("option", { name: "待审核", exact: true })
      .click();
    await reg.keyboard.press("Escape");
    await reg.getByRole("button", { name: "查询企业", exact: true }).click();
    const row = reg.getByRole("row").filter({
      has: reg.getByRole("cell", { name: data.company_name, exact: true }),
    });
    await expect(row.getByText("待审核", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "详情", exact: true }).click();
    const review = reg.getByRole("region", { name: "运营商审核" });
    await expect(review.getByText(data.credit_code, { exact: true })).toBeVisible();
    await expect(review.getByText("营业执照.pdf", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "审核", exact: true }).click();
    const dialog = reg.getByRole("dialog", { name: "运营商审核" });
    await dialog.getByLabel("通过", { exact: true }).check();
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    const role = dialog.getByLabel("分配权限角色", { exact: true });
    await role.selectOption({ label: "运营商申报员" });
    const roleId = Number(await role.inputValue());
    await save.click();
    await expect(review.getByText("审核通过，已开通企业账号")).toBeVisible();
    const initial = (await review.locator(".registration-result code").textContent())!;

    await login(owner, data.phone, initial);
    await expect(
      owner.getByRole("heading", { name: "首次登录请修改临时密码" }),
    ).toBeVisible();
    const me = await (await owner.request.get("/api/v1/auth/me")).json();
    expect(me.role_profile_id).toBe(roleId);
  } finally {
    fixture("clean", "--credit-code", data.credit_code);
    await Promise.all(contexts.map((c) => c.close()));
  }
});

test("a credit code already under review is refused before submission", async ({
  page,
}) => {
  const data = JSON.parse(fixture("prepare"));
  try {
    await page.goto("/register");
    await page.getByLabel("企业名称", { exact: true }).fill(data.company_name);
    await page.getByLabel("统一社会信用代码", { exact: true }).fill(data.credit_code);
    await page.getByLabel("所属区域", { exact: true }).selectOption("台江区");
    await page.getByLabel("企业注册地址", { exact: true }).fill("演示地址");
    await page.getByLabel("联系人姓名", { exact: true }).fill("演示联系人");
    await page.getByLabel("联系人手机", { exact: true }).fill(data.phone);
    // The business flow requires the business licence (营业执照).
    await page.getByLabel("上传营业执照", { exact: true }).setInputFiles({
      name: "营业执照.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nLicence"),
    });
    await page.getByRole("button", { name: "提交注册申请" }).click();
    await expect(
      page.getByRole("heading", { name: "注册申请已提交，等待监管审核" }),
    ).toBeVisible();
    await page.goto("/register");
    await page.getByLabel("统一社会信用代码", { exact: true }).fill(data.credit_code);
    await page.getByLabel("企业名称", { exact: true }).focus();
    await expect(page.getByText("当前已有申请，等待审核")).toBeVisible();
    await expect(page.getByRole("button", { name: "提交注册申请" })).toBeDisabled();
  } finally {
    fixture("clean", "--credit-code", data.credit_code);
  }
});
