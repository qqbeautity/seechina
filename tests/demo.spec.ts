import { test, expect } from "@playwright/test";
test("demo never submits", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") calls.push(r.url());
  });
  await page.goto("/apply");
  await page.getByRole("button").click();
  await expect(page.getByRole("status")).toHaveText("校验通过，未提交");
  await page.getByText("虚构报名").click();
  await expect(page.getByText("***@example.org")).toBeVisible();
  expect(calls).toEqual([]);
});
