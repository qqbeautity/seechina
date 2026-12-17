import { test, expect } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:3201",
  viewport: { width: 375, height: 812 },
});
test("lost receipt retries the saved request and preserves fields", async ({
  page,
}) => {
  const ids: string[] = [];
  const codes: number[] = [];
  await page.route("**/api/applications", async (route) => {
    ids.push(route.request().postDataJSON().request_id);
    const response = await route.fetch();
    codes.push(response.status());
    if (ids.length === 1) return route.abort();
    await route.fulfill({ response });
  });
  await page.goto("/apply");
  const submit = page.getByRole("button", { name: "Submit test application" });
  const followers = page.getByLabel("Followers");
  await followers.fill("-1");
  await submit.click();
  await expect(followers).toBeFocused();
  await expect(page.getByRole("alert")).toContainText(
    "Account 1: enter followers",
  );
  await followers.fill("27");
  await submit.click();
  await expect(page.getByRole("checkbox")).toBeFocused();
  expect(ids).toHaveLength(0);
  await page.getByRole("checkbox").check();
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("retry");
  await expect(followers).toHaveValue("27");
  await submit.click();
  await expect(page.getByRole("status")).toContainText("Saved locally");
  expect(ids[0]).toBe(ids[1]);
  expect(codes).toEqual([201, 200]);
});
test("changed input after failure uses a new request", async ({ page }) => {
  const ids: string[] = [];
  await page.route("**/api/applications", async (route) => {
    ids.push(route.request().postDataJSON().request_id);
    if (ids.length === 1) return route.fulfill({ status: 503 });
    await route.continue();
  });
  await page.goto("/apply");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Submit test application" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Name").fill("Another example");
  await page.getByRole("button", { name: "Submit test application" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  expect(ids[1]).not.toBe(ids[0]);
});
test("offline submission keeps answers and the request id", async ({
  page,
  context,
}) => {
  const ids: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/applications"))
      ids.push(req.postDataJSON().request_id);
  });
  await page.goto("/apply");
  await page.getByLabel("Name").fill("Offline example");
  await page.getByRole("checkbox").check();
  await context.setOffline(true);
  const submit = page.getByRole("button", { name: "Submit test application" });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("offline");
  await expect(page.getByLabel("Name")).toHaveValue("Offline example");
  await context.setOffline(false);
  await submit.click();
  await expect(page.getByRole("status")).toContainText("Saved locally");
  expect(new Set(ids).size).toBe(1);
});
