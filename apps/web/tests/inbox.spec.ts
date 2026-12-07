import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, expect, type Page } from "./fixtures";

const password = JSON.parse(
  readFileSync("../server/.demo-credentials.json", "utf8"),
).password;
const bell = (page: Page) => page.getByRole("button", { name: /^通知中心/ });

async function login(page: Page, name: string) {
  await page.goto("/");
  await page.getByLabel("账号", { exact: true }).fill(name);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录平台" }).click();
  await expect(bell(page)).toBeVisible();
}

test("the inbox opens a targeted notice and remembers the account's read status", async ({
  browser,
}) => {
  const admin = await browser.newPage();
  const operator = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  const association = await browser.newPage();
  const { noticeId, applicationId } = JSON.parse(
    execFileSync(
      "uv",
      [
        "run",
        "python",
        "-c",
        `
from app.db import SessionLocal
import json
from app.models import Article, Station, StationApplication, User, now
from sqlalchemy import select
with SessionLocal.begin() as db:
    publisher = db.scalar(select(User).where(User.username == "regulator"))
    owner = db.scalar(select(User).where(User.username == "operator_a"))
    notice = Article(kind="notice", title="浏览器测试 · 定向通知", body="请查看场站材料",
                     audience="operator", operator_id=owner.operator_id, created_by=publisher.id,
                     status="published", published_at=now())
    station_id = db.scalar(select(Station.id).where(Station.operator_id == owner.operator_id).limit(1))
    application = StationApplication(station_id=station_id, operator_id=owner.operator_id,
                                     applicant_id=owner.id, kind="commission", status="submitted")
    db.add_all([notice, application])
    db.flush()
    print(json.dumps({"noticeId": notice.id, "applicationId": application.id}))
`,
      ],
      { cwd: "../server", encoding: "utf8" },
    ).trim(),
  );
  try {
    await login(admin, "regulator");
    await bell(admin).click();
    const adminInbox = admin.getByRole("region", { name: "通知中心" });
    await expect(adminInbox).toBeVisible();
    await adminInbox
      .getByRole("button", { name: /投运申请待审核/ })
      .first()
      .click();
    await expect(
      admin.getByRole("region", { name: "申请详情工作区" }),
    ).toContainText(`APP-${applicationId}`);
    await expect(
      admin.getByRole("heading", { name: "投运与核销管理" }),
    ).toBeVisible();

    await login(association, "association");
    await bell(association).click();
    const associationMessages = association.waitForResponse(
      (response) =>
        response.url().includes("/api/v1/inbox?kind=messages") &&
        response.status() === 200,
    );
    await association.getByRole("button", { name: /^消息/ }).click();
    await associationMessages;
    await expect(
      association.getByText("浏览器测试 · 定向通知", { exact: true }),
    ).toHaveCount(0);

    await login(operator, "operator_a");
    await bell(operator).click();
    const inbox = operator.getByRole("region", { name: "通知中心" });
    const bounds = await inbox.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
    await inbox.getByRole("button", { name: /^消息/ }).click();
    const item = inbox.getByRole("button", { name: /浏览器测试 · 定向通知/ });
    await expect(item).toBeVisible();
    const read = operator.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/inbox/read") &&
        response.request().method() === "POST",
    );
    await item.click();
    await expect(
      operator.getByText("请查看场站材料", { exact: true }),
    ).toBeVisible();
    expect((await (await read).json()).marked).toBe(1);

    await bell(operator).click();
    await inbox.getByRole("button", { name: /^消息/ }).click();
    await expect(item).toBeVisible();
    await expect(item.locator(".inbox-unread")).toHaveCount(0);
  } finally {
    if (
      Number.isSafeInteger(noticeId) &&
      noticeId > 0 &&
      Number.isSafeInteger(applicationId) &&
      applicationId > 0
    ) {
      execFileSync(
        "uv",
        [
          "run",
          "python",
          "-c",
          `
from app.db import SessionLocal
from app.models import Article, InboxRead, StationApplication
from sqlalchemy import delete
with SessionLocal.begin() as db:
    db.execute(delete(InboxRead).where(InboxRead.message_key == f"notice:{${noticeId}}"))
    db.execute(delete(Article).where(Article.id == ${noticeId}, Article.title == "浏览器测试 · 定向通知"))
    db.execute(delete(StationApplication).where(StationApplication.id == ${applicationId}))
`,
        ],
        { cwd: "../server", stdio: "pipe" },
      );
    }
  }
});
