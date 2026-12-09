import { navigateWorkspace, test, expect, type Page } from "./fixtures";
import { execFileSync } from "node:child_process";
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
    page.getByRole("button", { name: "退出登录", exact: true }),
  ).toBeVisible();
  return {
    "x-csrf-token": (await (await page.request.get("/api/v1/auth/me")).json())
      .csrf_token,
  };
}
test("rejected replacement retains the first submitted file and immutable contact while resubmitting a new version", async ({
  browser,
}, testInfo) => {
  const fixture = JSON.parse(
    execFileSync(
      "uv",
      ["run", "python", "-m", "app.browser_fixture", "create", "--facilities"],
      { cwd: "../server", encoding: "utf8" },
    ),
  );
  const owner = await browser.newContext(),
    reviewer = await browser.newContext();
  try {
    const op = await owner.newPage(),
      reg = await reviewer.newPage();
    const headers = await login(op, "operator_a"),
      regHeaders = await login(reg, "regulator");
    const created = await op.request.post("/api/v1/applications", {
      headers,
      data: {
        kind: "access",
        station_id: fixture.station_id,
        payload: {
          note: "first submitted statement",
          contact: { name: "first applicant", phone: "13800000001" },
        },
      },
    });
    expect(created.status()).toBe(201);
    const application = await created.json(),
      path = `/api/v1/applications/${application.id}`;
    const uploaded = await op.request.post(path + "/attachments", {
      headers,
      multipart: {
        file: {
          name: "first-proof.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\nfirst immutable file"),
        },
      },
    });
    expect(uploaded.status()).toBe(201);
    const file = await uploaded.json();
    const context = await (
      await op.request.get(path + "/review-context")
    ).json();
    expect(
      (
        await op.request.post(path + "/actions", {
          headers,
          data: {
            action: "submit",
            version: 1,
            review_token: context.review_token,
          },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await reg.request.post(path + "/actions", {
          headers: regHeaders,
          data: {
            action: "reject",
            version: 2,
            comment: "replace supporting document",
          },
        })
      ).status(),
    ).toBe(200);
    await navigateWorkspace(op, "接入场站管理", false);
    await expect(op.getByRole("heading", { name: "接入场站管理", level: 1, exact: true }))
      .toBeVisible();
    await expect(op.getByRole("heading", { name: "我的场站申请", exact: true }))
      .toHaveCSS("position", "absolute");
    await op
      .getByLabel("检索申请编号", { exact: true })
      .fill(String(application.id));
    await op.getByRole("button", { name: "查询申请", exact: true }).click();
    await op
      .getByRole("row")
      .filter({ hasText: `APP-${application.id}` })
      .getByRole("button", { name: "详情", exact: true })
      .click();
    const evidence = op.getByRole("region", {
      name: "申请送审资料",
      exact: true,
    });
    await expect(evidence).toContainText(fixture.name);
    await op
      .getByLabel("申请联系人", { exact: true })
      .fill("replacement applicant");
    await op.getByRole("button", { name: "保存申请信息", exact: true }).click();
    await expect(
      op.getByRole("button", { name: "提交审核", exact: true }),
    ).toBeEnabled();
    await op.getByRole("button", { name: "删除", exact: true }).click();
    await expect(op.getByText("尚未上传材料", { exact: true })).toBeVisible();
    expect(
      (
        await op.request.get(`/api/v1/attachments/${file.id}/download`)
      ).status(),
    ).toBe(404);
    await op.getByLabel("上传申请材料", { exact: true }).setInputFiles({
      name: "replacement-proof.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nreplacement file"),
    });
    const attachment = op.getByRole("link", { name: "replacement-proof.pdf", exact: true });
    const submit = op.getByRole("button", { name: "提交审核", exact: true });
    await expect(attachment).toBeVisible();
    await expect(submit).toBeEnabled();
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 744 },
    ]) {
      await op.setViewportSize(viewport);
      await op.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
      await expect(submit).toBeInViewport({ ratio: 1 });
      await op.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(submit).toBeInViewport({ ratio: 1 });
      const actions = await op.getByRole("region", { name: "当前操作", exact: true }).boundingBox();
      const fileBox = await attachment.boundingBox();
      expect(fileBox!.y + fileBox!.height).toBeLessThan(actions!.y);
      await op.screenshot({
        path: testInfo.outputPath(`application-actions-${viewport.width}.png`),
      });
    }
    const newAttachment = await op.request.post(path + "/attachments", {
      headers,
      multipart: {
        file: {
          name: "concurrent-proof.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\nmaterial added in another session"),
        },
      },
    });
    expect(newAttachment.status()).toBe(201);
    await submit.click();
    const validation = op.getByRole("alert").filter({ hasText: "请重新核对送审资料" });
    await expect(validation).toBeInViewport();
    await validation.getByRole("link", { name: "查看送审资料" }).click();
    await expect(op.getByRole("heading", { name: "场站与送审资料" })).toBeFocused();
    await expect(submit).toBeEnabled();
    await op.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await submit.click();
    await expect(
      op.getByRole("region", { name: "申请详情工作区", exact: true }),
    ).toContainText("审核中");
    await expect(submit).toHaveCount(0);
    await expect(op.getByRole("button", { name: "撤回申请" })).toBeInViewport();
    await op.setViewportSize({ width: 1440, height: 1000 });
    await evidence
      .getByRole("button", { name: "历次送审版本", exact: true })
      .click();
    await expect(
      evidence.getByRole("button", { name: /^记录版本 / }),
    ).toHaveCount(2);
    await evidence.getByRole("button", { name: /^记录版本 2 ·/ }).click();
    const frozen = evidence.getByRole("article", {
      name: "冻结送审内容",
      exact: true,
    });
    await expect(frozen).toContainText("first applicant");
    await expect(frozen).not.toContainText("replacement applicant");
    const link = frozen.getByRole("link", {
      name: "first-proof.pdf",
      exact: true,
    });
    await expect(link).toBeVisible();
    const evidenceBox = await evidence.boundingBox();
    const workspace = await op
      .getByRole("region", { name: "申请详情工作区", exact: true })
      .boundingBox();
    const history = await op
      .getByRole("heading", { name: "处理记录", exact: true })
      .boundingBox();
    expect(evidenceBox!.width).toBeGreaterThan(workspace!.width * 0.5);
    expect(evidenceBox!.x + evidenceBox!.width).toBeLessThanOrEqual(history!.x);
    await evidence.screenshot({
      path: "test-results/application-evidence-desktop.png",
    });
    await op.setViewportSize({ width: 390, height: 844 });
    await expect(
      evidence.getByRole("article", { name: "冻结送审内容", exact: true }),
    ).toBeVisible();
    expect(
      await op.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await evidence.screenshot({
      path: "test-results/application-evidence-mobile.png",
    });
    const href = await link.getAttribute("href");
    expect(href).toBeTruthy();
    const historical = await op.request.get(href!);
    expect(historical.status()).toBe(200);
    expect((await historical.body()).toString()).toBe(
      "%PDF-1.4\nfirst immutable file",
    );
    await op.getByRole("region", { name: "当前操作", exact: true })
      .getByRole("button", { name: "撤回申请", exact: true }).click();
    await expect(op.getByRole("region", { name: "申请详情工作区", exact: true }))
      .toContainText("已撤回");
    await expect(op.getByRole("region", { name: "当前操作", exact: true })).toHaveCount(0);
  } finally {
    await owner.close();
    await reviewer.close();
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
