import { test, expect, type Page } from "./fixtures";
import { readFileSync } from "node:fs";
const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}
test("portal puts the applied query in the bulletin masthead and links directly to sign-in", async ({
  page,
}) => {
  const first = page.waitForResponse(
    (r) =>
      r.url().includes("/public/articles?") &&
      new URL(r.url()).searchParams.get("page_size") === "10",
  );
  await page.goto("/portal?page=999999");
  await expect(page.locator(".portal-demo")).toHaveCount(0);
  await expect(page.getByText("演示环境", { exact: false })).toHaveCount(0);
  await expect(page).toHaveURL(/\/portal$/);
  expect((await first).status()).toBe(200);
  const hero = page.getByRole("region", { name: "资讯公告查询", exact: true });
  await expect(
    hero.getByRole("search", { name: "公开资讯查询" }),
  ).toBeVisible();
  await expect(page.getByLabel("三端工作台入口", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByLabel("公开资讯每页条数")).toHaveValue("10");
  await hero.getByLabel("公开资讯关键词").fill("未应用的门户检索");
  const sized = page.waitForResponse(
    (r) =>
      r.url().includes("/public/articles?") &&
      new URL(r.url()).searchParams.get("page_size") === "20",
  );
  await page.getByLabel("公开资讯每页条数").selectOption("20");
  expect((await sized).status()).toBe(200);
  expect(new URL(page.url()).searchParams.has("q")).toBe(false);
  await expect(hero.getByLabel("公开资讯关键词")).toHaveValue(
    "未应用的门户检索",
  );
  await hero.getByRole("button", { name: "查询资讯", exact: true }).click();
  await expect(page).toHaveURL(/q=/);
  await expect(
    hero.getByRole("button", { name: "查询资讯", exact: true }),
  ).toBeEnabled();
  expect(new URL(page.url()).searchParams.get("page_size")).toBe("20");
  await page.screenshot({
    path: "../../.backups/portal-corrected-home-1440.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await noOverflow(page);
  await page.screenshot({
    path: "../../.backups/portal-corrected-home-390.png",
    fullPage: true,
  });
  await page
    .getByRole("link", { name: "站点公示 · 登录查看", exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText("站点公示需登录后查看");
  await expect(page.getByRole("heading", { name: "账号登录", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "选择您的业务入口" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "短信验证码登录", exact: true }))
    .toHaveAttribute("href", "/sms-login?service=publications");
  await expect(page.getByRole("link", { name: "忘记密码？", exact: true }))
    .toHaveAttribute("href", "/recover?service=publications");
  await noOverflow(page);
  await page.screenshot({
    path: "../../.backups/portal-corrected-entry-390.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({
    path: "../../.backups/portal-corrected-entry-1440.png",
    fullPage: true,
  });
});
test("old login links lead to one form and keep account application links", async ({ page }) => {
  for (const path of ["/portal/login", "/?entry=regulator", "/?entry=operator", "/?entry=association"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "福州市充电监管平台介绍", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "账号登录", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "申请注册运营商账号", exact: true }))
      .toHaveAttribute("href", "/register");
    await expect(page.getByRole("link", { name: "申请工作人员账号", exact: true }))
      .toHaveAttribute("href", "/staff-register");
    expect((await page.request.get("/api/v1/auth/me")).status()).toBe(401);
  }
  await page.getByRole("link", { name: "返回资讯门户", exact: true }).click();
  await expect(page.getByRole("heading", { name: "充电资讯与公告", exact: true })).toBeVisible();
  await page.goto("/portal?page_size=11");
  await expect(page.getByRole("heading", { name: "页面参数无效", exact: true })).toBeVisible();
});

async function signIn(page: Page, account: string) {
  await page.getByLabel("账号", { exact: true }).fill(account);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台", exact: true }).click();
}

for (const [account, publicationTitle] of [
  ["regulator", "公示查询查看"],
  ["association", "公示查询服务"],
  ["operator_a", "评价结果与公示"],
]) {
  test(`unified login resumes station publications for ${account}`, async ({ page }) => {
    await page.goto("/portal/login?service=publications");
    await expect(page.getByRole("heading", { name: "账号登录", exact: true })).toBeVisible();
    await signIn(page, account);
    await expect(page.getByRole("heading", { name: publicationTitle, level: 1, exact: true })).toBeVisible();
    await expect(page).toHaveURL(/view=publications$/);
  });
}

test("a legacy role hint and a restricted bookmark cannot change the signed-in workspace", async ({ page }) => {
  const query = new URLSearchParams({ entry: "regulator", module: "权限与账号", view: "accounts" });
  await page.goto(`/?${query}`);
  await signIn(page, "operator_a");
  await expect(page.getByRole("heading", { name: "接入汇总", level: 1, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "账号登录", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.setViewportSize({ width: 390, height: 900 });
  await noOverflow(page);
});
