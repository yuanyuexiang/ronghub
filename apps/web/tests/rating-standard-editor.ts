import { expect, type Page } from "./fixtures";

export async function openFirstStandardEditor(page: Page) {
  // Exercise the empty catalogue path without changing the shared demo catalogue.
  const catalogue = (url: URL) =>
    url.pathname === "/api/v1/ratings/standards" && !url.search;
  await page.route(catalogue, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { items: [] } })
      : route.continue(),
  );
  try {
    await page.getByRole("button", { name: "刷新数据", exact: true }).click();
    await expect(
      page.getByText("暂无可展示的评价标准", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "新增指标", exact: true }).click();
  } finally {
    await page.unroute(catalogue);
  }
}
