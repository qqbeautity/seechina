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

type Video = {
  id: string;
  title: string;
  author: string;
  author_url: string | null;
  media_path: string | null;
  cover_path: string | null;
  subtitle_path: string | null;
  sort_order: number;
  version: number;
  status: string;
};

// The fixed acceptance sample on the first day of the range; ranges starting
// in 2020 have no data.
function sampleReport(from_at: string, until_at: string) {
  const days: string[] = [];
  for (
    let d = new Date(from_at.slice(0, 10) + "T00:00:00Z");
    d.toISOString().slice(0, 10) < until_at.slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1)
  )
    days.push(d.toISOString().slice(0, 10));
  const empty = from_at.startsWith("2020");
  const n = (value: number) => (empty ? 0 : value);
  return {
    applications: n(2),
    pv: n(2),
    uv: n(1),
    impressions: n(3),
    starts: n(2),
    completed: n(1),
    seconds: n(95),
    clicks: n(1),
    nav: 0,
    hero: n(1),
    footer: 0,
    opens: n(1),
    submits: n(1),
    successes: n(1),
    days: days.map((day, i) => ({
      day,
      pv: i ? 0 : n(2),
      uv: i ? 0 : n(1),
      starts: i ? 0 : n(2),
      clicks: i ? 0 : n(1),
      submits: i ? 0 : n(1),
      applications: i ? 0 : n(2),
    })),
  };
}

async function gateway(page: Page, roles: string[], tokenValid = true) {
  const rows = structuredClone(applications);
  const videos: Video[] = [];
  const objects = new Map<string, string>();
  const audit: Audit[] = [];
  const record = (
    target_id: string,
    actor_id: string,
    status: string,
    kind = "application",
  ) =>
    audit.unshift({
      target_id,
      actor_id,
      action: `${kind}.${status}`,
      occurred_at: new Date().toISOString(),
    });
  const editVideo = (v: Video, changes: Partial<Video>, actor: string) => {
    const action =
      changes.status && changes.status !== v.status
        ? changes.status
        : Object.keys(changes).some((k) => k.endsWith("_path"))
          ? "files"
          : "edited";
    Object.assign(v, changes, { version: v.version + 1 });
    record(v.id, actor, action, "video");
  };
  // Simulates another operator editing a video behind this page's back.
  const editVideoElsewhere = (changes: Partial<Video>) =>
    editVideo(videos[0], changes, "999888777");
  // Simulates another operator changing a row behind this page's back.
  const changeElsewhere = (id: string, status: string) => {
    rows.find((r) => r.id === id)!.status = status;
    record(id, "999888777", status);
  };
  const reports: { from_at: string; until_at: string }[] = [];
  const calls: string[] = [];
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).host));
  await page.route(/tcloudbasegateway\.com/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const cors = {
      "access-control-allow-origin": origin,
      "access-control-allow-headers":
        "authorization,content-type,accept,prefer,x-device-id,x-upsert",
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
    if (url.pathname === "/v1/rdb/rest/videos") {
      if (!roles.includes("videos.manage")) return json(200, []);
      const q = url.searchParams;
      if (req.method() === "POST") {
        const v: Video = {
          id: crypto.randomUUID(),
          media_path: null,
          cover_path: null,
          subtitle_path: null,
          version: 1,
          status: "draft",
          ...req.postDataJSON(),
        };
        videos.push(v);
        record(v.id, "100200300", "created", "video");
        return json(201, [v]);
      }
      const matched = videos.filter(
        (v) =>
          v.status !== "deleted" &&
          (!q.get("id") || q.get("id") === `eq.${v.id}`) &&
          (!q.get("version") || q.get("version") === `eq.${v.version}`),
      );
      if (req.method() === "PATCH") {
        const changes = req.postDataJSON() as Partial<Video>;
        for (const [k, path] of Object.entries(changes))
          if (k.endsWith("_path") && !objects.has(String(path)))
            return json(403, { code: "DATABASE_42501" });
        for (const v of matched) editVideo(v, changes, "100200300");
      }
      return json(200, matched);
    }
    const object = /^\/v1\/storages\/object\/(sign\/)?media\/([^/]+)$/.exec(
      url.pathname,
    );
    if (object && req.method() === "POST") {
      const name = decodeURIComponent(object[2]);
      if (object[1])
        return objects.has(name)
          ? json(200, { signedURL: `/object/sign/media/${name}?token=t` })
          : json(404, { code: "STORAGE_OBJECT_NOT_FOUND" });
      if (!roles.includes("videos.manage") || objects.has(name))
        return json(400, { code: "STORAGE_UPLOAD_REJECTED" });
      objects.set(name, req.headers()["x-upsert"]);
      return json(200, { Key: `media/${name}` });
    }
    if (url.pathname === "/v1/rdb/rest/rpc/analytics_report") {
      if (!roles.includes("analytics.read"))
        return json(403, { code: "DATABASE_42501" });
      const asked = req.postDataJSON();
      reports.push(asked);
      return json(200, sampleReport(asked.from_at, asked.until_at));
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
  return {
    calls,
    hosts,
    changeElsewhere,
    editVideoElsewhere,
    objects,
    reports,
  };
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

const mp4 = {
  name: "trip.mp4",
  mimeType: "video/mp4",
  buffer: Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypisom"),
    Buffer.alloc(8),
  ]),
};
const png = {
  name: "cover.png",
  mimeType: "image/png",
  buffer: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
};

test("video managers create, upload, publish and delete without overwriting others", async ({
  page,
}) => {
  const { calls, editVideoElsewhere, objects } = await gateway(page, [
    "videos.manage",
  ]);
  await page.goto(origin + "/admin/videos");
  await signIn(page);
  await expect(page.getByRole("heading", { name: "视频管理" })).toBeVisible();
  await expect(page.getByText("还没有视频")).toBeVisible();

  await page.getByLabel("标题").fill("Fiction Trip");
  await page.getByLabel("作者", { exact: true }).fill("Ada");
  await page.getByRole("button", { name: "新建草稿" }).click();
  await expect(page).toHaveURL(/\/admin\/videos\/[0-9a-f-]{36}$/);
  await expect(page.getByText("已新建草稿", { exact: false })).toBeVisible();
  await expect(page.getByText("状态：草稿 · 第 1 版")).toBeVisible();
  await expect(page.getByRole("button", { name: "上架" })).toBeDisabled();

  const video = page.getByLabel("上传视频文件", { exact: false });
  await video.setInputFiles(png);
  await expect(page.getByText("文件格式不对", { exact: false })).toBeVisible();
  expect(calls.some((c) => c.startsWith("POST /v1/storages/"))).toBe(false);

  await video.setInputFiles(mp4);
  await expect(page.getByText("已上传视频文件")).toBeVisible();
  await expect(page.getByLabel("视频预览")).toHaveAttribute(
    "src",
    /^https:\/\/env-e2e\.api\.tcloudbasegateway\.com\/v1\/storages\/object\/sign\/media\/[0-9a-f-]{36}\.mp4\?token=t$/,
  );
  await page.getByLabel("上传封面", { exact: false }).setInputFiles(png);
  await expect(page.getByText("已上传封面")).toBeVisible();
  expect([...objects.values()]).toEqual(["false", "false"]);

  await page.getByRole("button", { name: "上架" }).click();
  await expect(
    page.getByText("已上架，新访客 1 分钟内可以在首页看到。"),
  ).toBeVisible();
  await expect(page.getByText("状态：已上架 · 第 4 版")).toBeVisible();
  await expect(page.getByText("我 上架了视频")).toBeVisible();

  editVideoElsewhere({ title: "Renamed Elsewhere" });
  await page.getByRole("button", { name: "下架" }).click();
  await expect(
    page.getByText("这个视频刚被其他人修改过", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Renamed Elsewhere" }),
  ).toBeVisible();
  await expect(page.getByText("用户 999888777 修改了基本信息")).toBeVisible();
  await expect(page.getByText("状态：已上架 · 第 5 版")).toBeVisible();

  await page.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page).toHaveURL(/\/admin\/videos$/);
  await expect(page.getByText("已删除「Renamed Elsewhere」")).toBeVisible();
  await expect(page.getByText("还没有视频")).toBeVisible();
});

test("staff without the video role are told so", async ({ page }) => {
  await gateway(page, ["applications.read"]);
  await page.goto(origin + "/admin/applications");
  await signIn(page);
  await page.getByRole("link", { name: "视频", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "这个账号还没有管理视频的权限，请联系管理员开通。",
  );
  await expect(page.getByRole("button", { name: "新建草稿" })).toHaveCount(0);
});

const shanghaiToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    new Date(),
  );
const shiftDay = (date: string, days: number) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

test("analysts see the last 7 days, totals apart from the consenting sample", async ({
  page,
}) => {
  const { reports } = await gateway(page, ["analytics.read"]);
  await page.goto(origin + "/admin/analytics");
  await signIn(page);
  await expect(page.getByRole("heading", { name: "数据看板" })).toBeVisible();
  const today = shanghaiToday();
  await expect(page.getByLabel("开始日期")).toHaveValue(shiftDay(today, -6));
  await expect(page.getByLabel("结束日期")).toHaveValue(today);
  await expect
    .poll(() => reports[0])
    .toEqual({
      from_at: shiftDay(today, -6) + "T00:00:00+08:00",
      until_at: shiftDay(today, 1) + "T00:00:00+08:00",
    });
  const tile = (name: string) => page.getByRole("group", { name });
  await expect(tile("报名数")).toContainText("2");
  await expect(tile("访问次数")).toContainText("2");
  await expect(tile("访客数")).toContainText("1");
  await expect(tile("完播率")).toContainText("50%");
  await expect(tile("观看时长")).toContainText("1 分 35 秒");
  await expect(tile("Join Us 点击")).toContainText("首屏 1");
  await expect(tile("提交成功率")).toContainText("100%");
  await expect(page.getByRole("row")).toHaveCount(8);

  await page.getByLabel("开始日期").fill("2020-01-01");
  await page.getByLabel("结束日期").fill("2020-01-02");
  await page.getByRole("button", { name: "查询" }).click();
  await expect(page.getByText("这段时间还没有数据")).toBeVisible();
  await expect(page).toHaveURL(/from=2020-01-01&to=2020-01-02/);
  expect(reports.at(-1)).toEqual({
    from_at: "2020-01-01T00:00:00+08:00",
    until_at: "2020-01-03T00:00:00+08:00",
  });

  const before = reports.length;
  await page.getByLabel("开始日期").fill("2020-01-05");
  await page.getByRole("button", { name: "查询" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "日期范围不正确：结束日期不能早于开始日期，最长可查 366 天。",
  );
  expect(reports).toHaveLength(before);

  await page.getByRole("button", { name: "近 30 天" }).click();
  await expect(page.getByLabel("开始日期")).toHaveValue(shiftDay(today, -29));
  await expect(page.getByRole("row")).toHaveCount(31);
});

test("staff without the analytics role are told so", async ({ page }) => {
  const { reports } = await gateway(page, ["applications.read"]);
  await page.goto(origin + "/admin/applications");
  await signIn(page);
  await page.getByRole("link", { name: "数据", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "这个账号还没有查看数据的权限，请联系管理员开通。",
  );
  expect(reports).toEqual([]);
});
