import { Page, navigateWorkspace } from "./fixtures";
export async function pickStation(
  page: Page,
  label: string,
  fixture: { station_id: number; name: string },
) {
  const views: Record<string, string> = {
    补贴场站: "政策与单站申报",
    评星场站: "新增星级申报",
    巡检场站: "单站快捷下发",
  };
  const field = page.getByLabel(label, { exact: true });
  // 场站名称「输入联想」(StationSearch): typing the exact name selects that station.
  if ((await field.getAttribute("list").catch(() => null)) !== null) {
    const lookup = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/v1/map/stations" &&
        new URL(r.url()).searchParams.get("q") === fixture.name,
    );
    await field.fill(fixture.name);
    await lookup;
    return;
  }
  const view = views[label];
  if (view && !(await page.getByLabel(label, { exact: true }).isVisible()))
    await navigateWorkspace(page, view);
  // Plain dropdown (StationSelect): every option is loaded, pick the fixture directly.
  if (
    (await field.evaluate((el) => el.tagName)) === "SELECT" &&
    !(await page.locator(".station-picker").filter({ has: field }).count())
  ) {
    await field.selectOption(String(fixture.station_id));
    await openAssessment(page);
    return;
  }
  const picker = page
    .locator(".station-picker")
    .filter({ has: page.getByLabel(label, { exact: true }) });
  await field.locator("option").nth(1).waitFor({ state: "attached" });
  if (await field.locator(`option[value="${fixture.station_id}"]`).count()) {
    await field.selectOption(String(fixture.station_id));
    await openAssessment(page);
    return;
  }
  const searchOptions = picker.locator("details.station-search-options");
  const summary = searchOptions.locator("summary");
  if (
    (await summary.isVisible()) &&
    (await searchOptions.getAttribute("open")) === null
  )
    await summary.click();
  await picker.getByRole("textbox").fill(fixture.name);
  await picker.getByRole("button", { name: "筛选", exact: true }).click();
  await page
    .getByLabel(label, { exact: true })
    .selectOption(String(fixture.station_id));
  await openAssessment(page);
}
async function openAssessment(page: Page) {
  const assessment = page.locator(".rating-self-assessment");
  if (
    (await assessment.isVisible()) &&
    (await assessment.getAttribute("open")) === null
  )
    await assessment.locator(":scope > summary").click();
}
/** 评价标准 is only offered when more than one usable standard is active. */
export async function chooseRatingStandard(
  page: Page,
  option: string | { label: string },
) {
  const select = page.getByLabel("评星标准", { exact: true });
  if (await select.count()) await select.selectOption(option);
}
