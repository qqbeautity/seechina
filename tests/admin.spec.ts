import { test, expect, type Page } from "@playwright/test";

const origin = "http://127.0.0.1:3301";
const gatewayHost = "env-e2e.api.tcloudbasegateway.com";
const applications = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    status: "pending",
    submitted_at: "2026-12-16T09:00:00+00:00",
    form: {
      name: "Ada Fiction",
      email: "ada@example.org",
      country: "Kenya",
      category: "Travel",
      accounts: [{ platform: "YouTube", account: "@ada", followers: 12000 }],
      works: ["https://example.org/ada"],
      consent: true,
    },
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    status: "contacted",
    submitted_at: "2026-12-15T09:00:00+00:00",
    form: {
      name: "Ben Sample",
      email: "ben@example.net",
      country: "Brazil",
      category: "Food",
      accounts: [{ platform: "TikTok", account: "@ben", followers: 3400 }],
      works: ["https://example.net/ben"],
      consent: true,
    },
  },
];

type Audit = {
  target_id: string;
  actor_id: string;
  action: string;
  occurred_at: string;
};

async function gateway(page: Page, roles: string[], tokenValid = true) {
  const rows = structuredClone(applications);
  const audit: Audit[] = [];
  const record = (target_id: string, actor_id: string, status: string) =>
    audit.unshift({
      target_id,
      actor_id,
      action: `application.${status}`,
      occurred_at: new Date().toISOString(),
    });
  // Simulates another operator changing a row behind this page's back.
  const changeElsewhere = (id: string, status: string) => {
    rows.find((r) => r.id === id)!.status = status;
    record(id, "999888777", status);
  };
  const calls: string[] = [];
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).host));
  await page.route(/tcloudbasegateway\.com/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const cors = {
      "access-control-allow-origin": origin,
      "access-control-allow-headers":
        "authorization,content-type,accept,prefer,x-device-id",
      "access-control-allow-methods": "GET,POST,PATCH",
    };
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    if (url.host !== gatewayHost) return route.abort();
    calls.push(`${req.method()} ${url.pathname}${url.search}`);
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: { ...cors, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    if (url.pathname === "/auth/v1/signin")
      return req.postDataJSON().password === "right-pass"
        ? json(200, {
            token_type: "Bearer",
            access_token: "e2e-access",
            refresh_token: "e2e-refresh",
            expires_in: 7200,
            sub: "100200300",
          })
        : json(400, { error: "invalid_username_or_password" });
    if (url.pathname === "/auth/v1/user/signout") return json(200, {});
    if (!tokenValid || req.headers().authorization !== "Bearer e2e-access")
      return json(401, { code: "PGRST301" });
    if (url.pathname === "/v1/rdb/rest/staff_roles")
      return json(
        200,
        roles.map((role) => ({ role })),
      );
    if (url.pathname === "/v1/rdb/rest/applications") {
      const id = url.searchParams.get("id");
      const status = url.searchParams.get("status");
      const matched = rows.filter(
        (a) =>
          (!id || id === `eq.${a.id}`) &&
          (!status || status === `eq.${a.status}`),
      );
      if (req.method() !== "PATCH") return json(200, matched);
      if (!roles.includes("applications.manage")) return json(200, []);
      const next = req.postDataJSON().status;
      for (const a of matched) {
        a.status = next;
        record(a.id, "100200300", next);
      }
      return json(
        200,
        matched.map((a) => ({ id: a.id })),
      );
    }
    if (url.pathname === "/v1/rdb/rest/audit_logs")
      return json(
        200,
        audit.filter(
          (a) => url.searchParams.get("target_id") === `eq.${a.target_id}`,
        ),
      );
    return json(404, {});
  });
  return { calls, hosts, changeElsewhere };
}

async function signIn(page: Page, password = "right-pass") {
  await page.getByLabel("用户名").fill("test-operator");
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
}

test("operators sign in, filter, open details and sign out", async ({
  page,
}) => {
  const { calls, hosts } = await gateway(page, ["applications.read"]);
  await page.goto(origin + "/admin/applications");
  await signIn(page, "wrong-pass");
  await expect(page.getByRole("alert")).toHaveText("用户名或密码不正确");

  await signIn(page);
  await expect(page.getByRole("heading", { name: "报名列表" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ada Fiction" })).toBeVisible();
  await expect(page.getByText("***@example.org")).toBeVisible();
  await expect(page.getByText("ada@example.org")).toHaveCount(0);

  await page.getByLabel("状态").selectOption("contacted");
  const filtered = page.waitForResponse((r) =>
    r.url().includes("status=eq.contacted"),
  );
  await page.getByRole("button", { name: "筛选" }).click();
  await filtered;
  await expect(page).toHaveURL(/status=contacted/);
  await expect(page.getByRole("link", { name: "Ben Sample" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ada Fiction" })).toHaveCount(0);

  await page.getByRole("link", { name: "Ben Sample" }).click();
  await expect(page.getByText("ben@example.net")).toBeVisible();
  await expect(page.getByText("TikTok · @ben")).toBeVisible();
  await expect(page.getByText("还没有跟进记录")).toBeVisible();
  await expect(page.getByLabel("修改状态")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "https://example.net/ben" }),
  ).toHaveAttribute("rel", "noopener noreferrer");
  await page.getByRole("link", { name: "← 返回报名列表" }).click();
  await expect(page).toHaveURL(/status=contacted/);

  await page.reload();
  await expect(page.getByRole("link", { name: "Ben Sample" })).toBeVisible();

  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByRole("status")).toHaveText("已退出登录");
  await expect
    .poll(() => calls.includes("POST /auth/v1/user/signout"))
    .toBe(true);
  expect(
    await page.evaluate(() => sessionStorage.getItem("seechina.admin.session")),
  ).toBeNull();
  expect([...hosts].sort()).toEqual(["127.0.0.1:3301", gatewayHost]);
});

test("staff without the read role are told so", async ({ page }) => {
  const { calls } = await gateway(page, []);
  await page.goto(origin + "/admin/applications");
  await signIn(page);
  await expect(page.getByRole("alert")).toHaveText(
    "这个账号还没有查看报名的权限，请联系管理员开通。",
  );
  expect(calls.some((c) => c.includes("/applications"))).toBe(false);
});

test("a rejected token sends the operator back to sign in", async ({
  page,
}) => {
  await gateway(page, ["applications.read"], false);
  await page.goto(origin + "/admin/applications");
  await signIn(page);
  await expect(page.getByRole("status")).toHaveText("登录已过期，请重新登录");
  await expect(page.getByLabel("密码")).toBeVisible();
});

test("managers change status, see who did it and never overwrite others", async ({
  page,
}) => {
  const { calls, changeElsewhere } = await gateway(page, [
    "applications.read",
    "applications.manage",
  ]);
  const ada = applications[0].id;
  await page.goto(origin + "/admin/applications/" + ada);
  await signIn(page);
  await expect(page.getByText("ada@example.org")).toBeVisible();
  await expect(page.getByText("还没有跟进记录")).toBeVisible();
  const save = page.getByRole("button", { name: "保存" });
  await expect(save).toBeDisabled();

  await page.getByLabel("修改状态").selectOption("contacted");
  await save.click();
  await expect(page.getByText("已把状态改为「已联系」")).toBeVisible();
  await expect(page.getByText("我 把状态改为「已联系」")).toBeVisible();
  expect(
    calls.some(
      (c) => c.startsWith("PATCH ") && c.includes("status=eq.pending"),
    ),
  ).toBe(true);

  changeElsewhere(ada, "archived");
  await page.getByLabel("修改状态").selectOption("pending");
  await save.click();
  await expect(
    page.getByText("这条报名刚被其他人改成了「已归档」", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText("用户 999888777 把状态改为「已归档」"),
  ).toBeVisible();
  await expect(page.getByLabel("修改状态")).toHaveValue("archived");

  await page.reload();
  await expect(page.getByText("我 把状态改为「已联系」")).toBeVisible();
});
