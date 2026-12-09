import { expect, navigateWorkspace, type Page } from "./fixtures";
import type { ApiSchemas } from "../src/lib/typed-api";

export async function saveRatingAssessment(
  page: Page,
  applicationId: number,
  scores: Record<string, string>,
  note: string,
): Promise<ApiSchemas["RatingApplicationResponse"]> {
  const edit = page.getByRole("region", { name: "申报修改", exact: true });
  for (const [code, value] of Object.entries(scores)) {
    await edit.getByLabel(`修改自评-${code}`, { exact: true }).fill(value);
  }
  await edit.getByLabel("修改评星依据", { exact: true }).fill(note);
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/ratings/applications/${applicationId}`) &&
      response.request().method() === "PATCH",
  );
  await edit.getByRole("button", { name: "保存申报修改", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  return response.json();
}

/** Follow the explicit return path introduced by prototype correction. */
export async function returnToBusinessList(page: Page, module: string) {
  const close: Record<string, string> = {
    补贴: "关闭补贴详情",
    星级: "关闭评价详情",
    巡检: "关闭任务详情",
    告警: "关闭告警详情",
    督办: "返回督办列表",
  };
  const button = page.getByRole("button", { name: close[module], exact: true });
  if (await button.isVisible()) await button.click();
  await expect(button).not.toBeVisible();
  if (module === "巡检") {
    const list = page.getByRole("heading", {
      name: /^(巡检任务管理|巡检任务)$/,
      level: 2,
    });
    if (!(await list.isVisible())) {
      const back = page.getByRole("button", {
        name: "返回任务列表",
        exact: true,
      });
      if (await back.isVisible()) await back.click();
      else await navigateWorkspace(page, /^(巡检任务管理|巡检任务)$/);
    }
    await expect(list).toBeVisible();
    return;
  }
  const formReturn =
    module === "补贴"
      ? "返回补贴申请管理"
      : module === "星级"
        ? "返回评定进度"
        : "";
  if (formReturn) {
    const back = page.getByRole("button", { name: formReturn, exact: true });
    if (await back.isVisible()) {
      await back.click();
      return;
    }
  }
  const views: Record<string, [string, string]> = {
    补贴: ["补贴业务视图", "补贴申请记录"],
    星级: ["星级评价业务视图", "企业申报查看"],
  };
  if (views[module]) {
    const [label, name] = views[module];
    const nav = page.getByRole("navigation", { name: label, exact: true });
    if (!(await nav.isVisible())) {
      await navigateWorkspace(page, name);
      await expect(button).not.toBeVisible();
      return;
    }
    await expect(nav).toBeVisible();
    const item = nav.getByRole("button", { name: name, exact: true });
    if (await item.isVisible()) await item.click();
    else if (module === "星级")
      await nav
        .getByRole("button", { name: "企业申报管理", exact: true })
        .click();
  }
  await expect(button).not.toBeVisible();
}

/** Prototype agcD3RUmq: 审核 opens a dialog with 审核结果, 实际补贴金额 and 备注. */
export async function reviewSubsidy(page: Page, note: string, result = "通过") {
  const detail = page.getByRole("region", { name: "补贴申请详情", exact: true });
  await expect(detail).toBeVisible();
  const enterReview = detail.getByRole("button", { name: "进入审核", exact: true });
  if (await enterReview.isVisible()) await enterReview.click();
  await detail.getByRole("button", { name: "审核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "补贴审核", exact: true });
  await dialog.getByLabel(result, { exact: true }).check();
  await dialog.getByLabel("补贴审核备注", { exact: true }).fill(note);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** 确认发放 records the disbursement state only; no payment is made. */
export async function disburseSubsidy(page: Page, note: string) {
  await page
    .getByRole("region", { name: "补贴申请详情", exact: true })
    .getByRole("button", { name: "确认发放", exact: true })
    .click();
  const confirm = page.getByRole("alertdialog", { name: "确认发放", exact: true });
  await confirm.getByLabel("发放凭证说明", { exact: true }).fill(note);
  await confirm.getByRole("button", { name: "确认", exact: true }).click();
  await expect(confirm).toHaveCount(0);
}

/** Prototype S7th1L3LL keeps other policy versions in the folded 历史版本. */
export async function openPolicyHistory(page: Page) {
  const fold = page.locator("details.rule-history");
  if ((await fold.getAttribute("open")) === null)
    await fold.locator(":scope > summary").click();
}
