import { test, expect } from "@playwright/test";
test.use({
  baseURL: "http://127.0.0.1:3201",
  viewport: { width: 375, height: 812 },
});
test("multiple accounts and works; no tracking by default", async ({
  page,
}) => {
  let events = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/api/events")) events++;
  });
  await page.goto("/apply");
  await page.getByText("Add account", { exact: true }).click();
  await page.getByLabel("Platform", { exact: true }).last().fill("Second");
  await page.getByLabel("Account", { exact: true }).last().fill("Other");
  await page.getByLabel("Followers").last().fill("0");
  await page.getByText("Add portfolio link").click();
  await page
    .getByLabel("Portfolio (HTTPS)")
    .last()
    .fill("https://example.org/2");
  await page.getByRole("checkbox").check();
  const sent = page.waitForRequest("**/api/applications");
  await page.getByText("Submit test application").click();
  const data = (await sent).postDataJSON();
  expect(data.accounts[1]).toMatchObject({ account: "Other", followers: 0 });
  expect(data.works).toHaveLength(2);
  expect(data.analytics).toBeUndefined();
  await expect(page.getByRole("status")).toBeVisible();
  expect(events).toBe(0);
});
test("lazy playback, dismissal, channel and consent withdrawal", async ({
  page,
}) => {
  const events: string[] = [];
  const sources: unknown[] = [];
  let loaded = false;
  await page.route("**/api/videos?*", (route) =>
    route.fulfill({
      json: [
        {
          title: "Sample",
          author: "Demo",
          id: crypto.randomUUID(),
          media_path: "aaaa",
          cover_path: "bbbb",
        },
      ],
    }),
  );
  await page.route("**/media/aaaa", (route) => {
    loaded = true;
    return route.abort();
  });
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/events")) return;
    const body = req.postDataJSON();
    sources.push(body.source_code);
    for (const e of body.events) events.push(e.event_name);
  });
  await page.goto("/stories?utm_source=Instagram&email=a%40b.c");
  await page.getByText("Allow optional local analytics").click();
  const card = page.getByText("Play Sample", { exact: false });
  await expect(card).toBeVisible();
  expect(loaded).toBe(false);
  await card.click();
  await expect(page.getByText("Retry playback")).toBeVisible();
  expect(loaded).toBe(true);
  await page.keyboard.press("Escape");
  await expect(card).toBeFocused();
  await page.getByText("Join Us").click();
  await expect
    .poll(() => events)
    .toEqual(expect.arrayContaining(["page_view", "join_click", "form_open"]));
  expect(events).not.toContain("video_start");
  expect(new Set(sources)).toEqual(new Set(["instagram"]));
  expect(page.url()).toContain("/apply?utm_source=Instagram");
  await page.getByText("Stop local analytics").click();
  await page.getByRole("checkbox").check();
  const sent = page.waitForRequest("**/api/applications");
  await page.getByText("Submit test application").click();
  expect((await sent).postDataJSON().analytics).toBeUndefined();
  await expect(page.getByRole("status")).toBeVisible();
  await page.waitForTimeout(2500);
  expect(events).not.toContain("form_submit");
});
test("stories failure keeps Join Us available and can retry", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/videos?*", (route) =>
    ++calls === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: [] }),
  );
  await page.goto("/stories");
  await expect(page.getByRole("alert")).toContainText("You can still apply");
  await expect(page.getByText("Join Us")).toBeEnabled();
  await page.getByText("Retry stories").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Watch More")).toHaveCount(0);
});
test("signed links from the video list are preferred for playback", async ({
  page,
}) => {
  const requested: string[] = [];
  await page.route("**/api/videos?*", (route) =>
    route.fulfill({
      json: [
        {
          title: "Signed",
          author: "Demo",
          id: crypto.randomUUID(),
          media_path: "aaaa.mp4",
          cover_path: "bbbb.png",
          media_url: "https://media.example/aaaa.mp4?token=t",
          cover_url: "https://media.example/bbbb.png?token=t",
        },
      ],
    }),
  );
  await page.route("https://media.example/**", (route) => {
    requested.push(route.request().url());
    return route.abort();
  });
  await page.goto("/stories");
  const card = page.getByText("Play Signed", { exact: false });
  await expect(card).toBeVisible();
  await card.click();
  await expect
    .poll(() => requested)
    .toContain("https://media.example/aaaa.mp4?token=t");
  expect(requested).toContain("https://media.example/bbbb.png?token=t");
});
