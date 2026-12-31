// Checks Site_Stats, Page_Stats, Page_Links, the shared output fields, the memory cache, the admin page, the widget and the editor panel against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const { createPlugin, clearCache, metricKey, mergeRows, parseInsights, parseTarget, sameUrl, dashboardUrl, pageRegex, parseRecordings } = await import(
  new URL("../dist/index.js", import.meta.url).href
);

const friction = (name, url, pct, count) => ({
  metricName: name,
  information: [{ sessionsCount: "10", sessionsWithMetricPercentage: pct, sessionsWithoutMetricPercentage: 100 - pct, pagesViews: "12", subTotal: String(count), ...(url ? { Url: url } : {}) }],
});

// Without a dimension: one row per metric, plus a breakdown Clarity may add.
const totals = [
  { metricName: "Traffic", information: [{ totalSessionCount: "120", totalBotSessionCount: "20", distinctUserCount: "80", pagesPerSessionPercentage: 1.5 }] },
  { metricName: "ScrollDepth", information: [{ averageScrollDepth: 62.5 }] },
  { metricName: "EngagementTime", information: [{ totalTime: "95", activeTime: "40" }] },
  friction("RageClickCount", null, 2.5, 3),
  friction("DeadClickCount", null, 10, 14),
  { metricName: "Device", information: [{ name: "PC", sessionsCount: "70" }, { name: "Mobile", sessionsCount: "30" }] },
];

// dimension1=URL: one row per URL (query strings and trailing slashes vary).
const byUrl = [
  {
    metricName: "Traffic",
    information: [
      { totalSessionCount: "40", totalBotSessionCount: "10", distinctUserCount: "25", pagesPerSessionPercentage: 1, Url: "https://example.com/posts/hello" },
      { totalSessionCount: "10", totalBotSessionCount: "0", distinctUserCount: "8", pagesPerSessionPercentage: 2, Url: "https://example.com/posts/hello/?utm_source=x" },
      { totalSessionCount: "60", totalBotSessionCount: "5", distinctUserCount: "50", pagesPerSessionPercentage: 1.2, Url: "https://example.com/" },
      { totalSessionCount: "5", totalBotSessionCount: "0", distinctUserCount: "5", pagesPerSessionPercentage: 1, Url: "https://shop.example.com/" },
    ],
  },
  {
    metricName: "ScrollDepth",
    information: [
      { averageScrollDepth: 80, Url: "https://example.com/posts/hello" },
      { averageScrollDepth: 40, Url: "https://example.com/posts/hello/?utm_source=x" },
    ],
  },
  { metricName: "EngagementTime", information: [{ totalTime: "100", activeTime: "50", Url: "https://example.com/posts/hello" }] },
  friction("RageClickCount", "https://example.com/posts/hello", 5, 2),
];

function makeCtx(input, { settings = { apiToken: "tok" }, status = 200, publicUrl = "https://example.com/posts/hello", ui, recordings = () => [] } = {}) {
  const calls = [];
  const recordingCalls = [];
  const ctx = {
    input,
    ui,
    log: { info() {}, warn() {} },
    settings: { get: async (key) => settings[key] ?? null },
    http: {
      fetch: async (url, init) => {
        if (url === "https://clarity.microsoft.com/mcp/recordings/sample") {
          const sent = JSON.parse(init.body);
          recordingCalls.push({ sent, init });
          const answer = recordings(sent);
          return answer instanceof Response ? answer : Response.json(answer);
        }
        calls.push({ url: new URL(url), init });
        const body = new URL(url).searchParams.get("dimension1") === "URL" ? byUrl : totals;
        return new Response(status === 200 ? JSON.stringify(body) : "", { status, headers: { "content-type": "application/json" } });
      },
    },
    content: { getPublicUrl: async () => publicUrl },
  };
  return { ctx, calls, recordingCalls };
}

beforeEach(() => clearCache());

test("helpers", () => {
  assert.equal(metricKey("Rage Click Count"), "rageclickcount");
  assert.equal(metricKey("Country/Region"), "countryregion");
  assert.deepEqual(parseTarget("https://Example.com/posts/a?x=1#y"), { host: "example.com", path: "/posts/a" });
  assert.deepEqual(parseTarget("/posts/a", "example.com"), { host: "example.com", path: "/posts/a" });
  assert.equal(parseTarget("posts/a"), null);
  assert.ok(sameUrl("https://example.com/posts/a/?utm=1", { host: "example.com", path: "/posts/a" }));
  assert.ok(sameUrl("https://example.com/posts/a", { host: null, path: "/posts/a/" }));
  assert.ok(!sameUrl("https://shop.example.com/posts/a", { host: "example.com", path: "/posts/a" }));
  assert.ok(!sameUrl("https://example.com/posts/ab", { host: "example.com", path: "/posts/a" }));
  assert.equal(dashboardUrl(null), undefined);
  assert.equal(dashboardUrl("abc123"), "https://clarity.microsoft.com/projects/view/abc123/dashboard?date=Last%203%20days");
  assert.equal(
    dashboardUrl("abc123", "https://example.com/posts/a b"),
    "https://clarity.microsoft.com/projects/view/abc123/dashboard?date=Last%203%20days&URL=2%3B4%3Bhttps%3A%2F%2Fexample.com%2Fposts%2Fa%20b",
  );
  assert.match(dashboardUrl("abc123", "https://example.com/x", "heatmaps"), /\/abc123\/heatmaps\?/);
});

test("parseInsights accepts the docs' spellings too", () => {
  const parsed = parseInsights(
    [{ metricName: "Traffic", information: [{ totalSessionCount: "9554", totalBotSessionCount: "8369", distantUserCount: "189733", PagesPerSessionPercentage: 1.0931 }] }, { metricName: "Scroll Depth", information: [{ averageScrollDepth: 50 }] }],
    0,
  );
  const row = parsed.rows.get("");
  assert.equal(row.sessions, 1185);
  assert.equal(row.users, 189733);
  assert.equal(row.pagesPerSession, 1.0931);
  assert.equal(row.scrollDepth, 50);
  assert.equal(parseInsights({ message: "nope" }, 0).ok, false);
});

test("mergeRows adds counts and weighs averages by sessions", () => {
  const parsed = parseInsights(byUrl, 0);
  const merged = mergeRows([parsed.rows.get("https://example.com/posts/hello"), parsed.rows.get("https://example.com/posts/hello/?utm_source=x")]);
  assert.equal(merged.sessions, 40);
  assert.equal(merged.users, 33);
  // 80 over 40 sessions (bots included) and 40 over 10.
  assert.equal(merged.scrollDepth, 72);
  assert.equal(merged.frictions.rageClicks.count, 2);
  assert.equal(merged.frictions.rageClicks.sessionsPercentage, 5);
});

test("Site_Stats asks twice, shapes the answer and filters pages by host", async () => {
  const plugin = createPlugin({ hostname: "example.com", projectId: "proj" }, { env: {} });
  const { ctx, calls } = makeCtx({ days: 2 });
  const out = await plugin.routes["site-stats"].handler(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url.origin + call.url.pathname, "https://www.clarity.ms/export-data/api/v1/project-live-insights");
    assert.equal(call.url.searchParams.get("numOfDays"), "2");
    assert.equal(call.init.headers.authorization, "Bearer tok");
  }
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("dimension1")), [null, "URL"]);
  assert.equal(out.sessions, 100);
  assert.equal(out.botSessions, 20);
  assert.equal(out.users, 80);
  assert.equal(out.scrollDepth, 62.5);
  assert.equal(out.activeTime, 40);
  assert.equal(out.frictions.deadClicks.sessionsPercentage, 10);
  assert.equal(out.frictions.deadClicks.count, 14);
  assert.equal(out.frictions.quickbacks.sessionsPercentage, null);
  assert.deepEqual(out.breakdowns.Device, [{ name: "PC", count: 70 }, { name: "Mobile", count: 30 }]);
  assert.deepEqual(out.pages.map((p) => p.url), ["https://example.com/", "https://example.com/posts/hello", "https://example.com/posts/hello/?utm_source=x"]);
  assert.equal(out.dashboardUrl, "https://clarity.microsoft.com/projects/view/proj/dashboard?date=Last%203%20days");
  assert.equal(out.cached, false);
});

test("answers are reused from memory, and Page_Stats shares the page request", async () => {
  const plugin = createPlugin({}, { env: {} });
  const first = makeCtx({ days: 3 });
  await plugin.routes["site-stats"].handler(first.ctx);
  const again = makeCtx({ days: 3 });
  const out = await plugin.routes["site-stats"].handler(again.ctx);
  assert.equal(again.calls.length, 0);
  assert.equal(out.cached, true);

  const page = makeCtx({ url: "https://example.com/posts/hello/", days: 3 });
  const stats = await plugin.routes["page-stats"].handler(page.ctx);
  assert.equal(page.calls.length, 0);
  assert.equal(stats.ok, true);
  assert.equal(stats.sessions, 40);
  assert.deepEqual(stats.urls, ["https://example.com/posts/hello", "https://example.com/posts/hello/?utm_source=x"]);

  // Another period is another request.
  const other = makeCtx({ url: "/posts/hello", days: 1 });
  await plugin.routes["page-stats"].handler(other.ctx);
  assert.equal(other.calls.length, 1);
});

test("the cache expires, and cacheMinutes 0 turns it off", async () => {
  let now = 1_000_000;
  const plugin = createPlugin({ cacheMinutes: 30 }, { env: {}, now: () => now });
  await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello" }).ctx);
  now += 29 * 60_000;
  const fresh = makeCtx({ url: "/posts/hello" });
  await plugin.routes["page-stats"].handler(fresh.ctx);
  assert.equal(fresh.calls.length, 0);
  now += 2 * 60_000;
  const stale = makeCtx({ url: "/posts/hello" });
  await plugin.routes["page-stats"].handler(stale.ctx);
  assert.equal(stale.calls.length, 1);

  const off = createPlugin({ cacheMinutes: 0 }, { env: {} });
  await off.routes["page-stats"].handler(makeCtx({ url: "/posts/hello" }).ctx);
  const b = makeCtx({ url: "/posts/hello" });
  await off.routes["page-stats"].handler(b.ctx);
  assert.equal(b.calls.length, 1);
});

test("a page Clarity has no record of comes back empty", async () => {
  const plugin = createPlugin({}, { env: {} });
  const out = await plugin.routes["page-stats"].handler(makeCtx({ url: "https://example.com/posts/none" }).ctx);
  assert.equal(out.ok, true);
  assert.deepEqual(out.urls, []);
  assert.equal(out.sessions, 0);
});

test("the token comes from the settings page or a Workers secret", async () => {
  const plugin = createPlugin({ apiTokenEnv: "MY_TOKEN" }, { env: { MY_TOKEN: "env-tok" } });
  const { ctx, calls } = makeCtx({ url: "/" }, { settings: {} });
  ctx.settings.get = async (key) => {
    if (key === "apiToken") throw new Error("no encryption key");
    return null;
  };
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.ok, true);
  assert.equal(calls[0].init.headers.authorization, "Bearer env-tok");
});

test("missing configuration, bad input and Clarity errors", async () => {
  const plugin = createPlugin({}, { env: {} });
  const none = makeCtx({ url: "/" }, { settings: {} });
  assert.equal((await plugin.routes["page-stats"].handler(none.ctx)).error, "NOT_CONFIGURED");
  assert.equal(none.calls.length, 0);

  assert.equal((await plugin.routes["page-stats"].handler(makeCtx({ days: 3 }).ctx)).error, "INVALID_INPUT");
  assert.equal((await plugin.routes["site-stats"].handler(makeCtx({ days: 7 }).ctx)).error, "INVALID_INPUT");
  assert.equal((await plugin.routes["page-stats"].handler(makeCtx({ url: "posts/a" }).ctx)).error, "INVALID_INPUT");

  const limited = await plugin.routes["site-stats"].handler(makeCtx({}, { status: 429 }).ctx);
  assert.equal(limited.error, "RATE_LIMITED");
  const denied = await plugin.routes["site-stats"].handler(makeCtx({}, { status: 401 }).ctx);
  assert.equal(denied.error, "AUTH_ERROR");
  assert.match(denied.message, /401/);
  assert.equal((await plugin.routes["site-stats"].handler(makeCtx({}, { status: 500 }).ctx)).error, "UPSTREAM_ERROR");
  const down = makeCtx({});
  down.ctx.http.fetch = async () => {
    throw new Error("offline");
  };
  assert.equal((await plugin.routes["site-stats"].handler(down.ctx)).error, "UNREACHABLE");

  const unpublished = makeCtx({ collection: "posts", id: "1" }, { publicUrl: null });
  assert.equal((await plugin.routes["page-stats"].handler(unpublished.ctx)).error, "NO_PUBLIC_URL");
});

test("opening the admin page fetches nothing; a button does", async () => {
  const plugin = createPlugin({}, { env: {} });
  const open = makeCtx({ type: "page_load", page: "/" });
  const page = await plugin.routes.admin.handler(open.ctx);
  assert.equal(open.calls.length, 0);
  const button = page.blocks.flatMap((b) => b.elements ?? []).find((e) => e.label?.includes("取得"));
  assert.ok(button, JSON.stringify(page.blocks));
  assert.equal(button.action_id, "site_period");

  const press = makeCtx({ type: "block_action", action_id: "site_period", value: 3 });
  const shown = await plugin.routes.admin.handler(press.ctx);
  assert.equal(press.calls.length, 2);
  const json = JSON.stringify(shown.blocks);
  assert.match(json, /セッション/);
  assert.match(json, /レイジクリック/);
  assert.match(json, /1日10回/);
  assert.ok(shown.blocks.some((b) => b.type === "table" && b.page_action_id === "pages"));

  // Reopening now shows the kept answer without asking Clarity.
  const reopen = makeCtx({ type: "page_load", page: "/" });
  const kept = await plugin.routes.admin.handler(reopen.ctx);
  assert.equal(reopen.calls.length, 0);
  assert.ok(kept.blocks.some((b) => b.type === "table" && b.page_action_id === "pages"));

  // Drill-down to a page from the table uses the kept page request.
  const drill = makeCtx({ type: "block_action", action_id: "page", value: { target: "https://example.com/posts/hello", days: 3 } });
  const one = await plugin.routes.admin.handler(drill.ctx);
  assert.equal(drill.calls.length, 0);
  assert.match(JSON.stringify(one.blocks), /example\.com\/posts\/hello/);
});

test("the widget and the editor panel wait for a press", async () => {
  const plugin = createPlugin({}, { env: {} });
  const w = makeCtx({ type: "page_load", page: "widget:overview" });
  const before = await plugin.routes.admin.handler(w.ctx);
  assert.equal(w.calls.length, 0);
  assert.match(JSON.stringify(before.blocks), /widget_fetch/);
  const wp = makeCtx({ type: "block_action", action_id: "widget_fetch", value: 3 });
  const after = await plugin.routes.admin.handler(wp.ctx);
  assert.equal(wp.calls.length, 2);
  assert.ok(after.blocks.some((b) => b.type === "accordion" && b.label.startsWith("数字を見る")));

  clearCache();
  const ui = { entry: { collection: "posts", id: "1" } };
  const e = makeCtx({ type: "page_load" }, { ui });
  const panel = await plugin.routes["editor-panel"].handler(e.ctx);
  assert.equal(e.calls.length, 0);
  assert.match(JSON.stringify(panel.blocks), /"fetch"/);
  const ep = makeCtx({ type: "block_action", action_id: "fetch", value: 2 }, { ui });
  const shown = await plugin.routes["editor-panel"].handler(ep.ctx);
  assert.equal(ep.calls.length, 1);
  assert.equal(ep.calls[0].url.searchParams.get("dimension1"), "URL");
  assert.match(JSON.stringify(shown.blocks), /セッション/);

  const unpublished = makeCtx({ type: "page_load" }, { ui, publicUrl: null });
  assert.match(JSON.stringify((await plugin.routes["editor-panel"].handler(unpublished.ctx)).blocks), /公開すると/);
});

test("requests that arrive while one is on its way share it", async () => {
  for (const cacheMinutes of [60, 0]) {
    clearCache();
    const plugin = createPlugin({ cacheMinutes }, { env: {} });
    const a = makeCtx({ days: 3 });
    const b = makeCtx({ days: 3 });
    const c = makeCtx({ url: "/posts/hello", days: 3 });
    // With nothing kept (cacheMinutes 0), only requests that overlap in time can share, so Page_Stats joins only when answers are kept.
    const outs = await Promise.all([
      plugin.routes["site-stats"].handler(a.ctx),
      plugin.routes["site-stats"].handler(b.ctx),
      ...(cacheMinutes ? [plugin.routes["page-stats"].handler(c.ctx)] : []),
    ]);
    assert.ok(outs.every((o) => o.ok), JSON.stringify(outs));
    assert.equal(a.calls.length + b.calls.length + c.calls.length, 2, `cacheMinutes ${cacheMinutes}`);
    assert.equal(outs[0].sessions, outs[1].sessions);
  }
  // Once the request is done, a new one goes out when nothing is kept.
  const off = createPlugin({ cacheMinutes: 0 }, { env: {} });
  const later = makeCtx({ days: 3 });
  await off.routes["site-stats"].handler(later.ctx);
  assert.equal(later.calls.length, 2);
});

test("labels say what the numbers cover", async () => {
  const plugin = createPlugin({ hostname: "example.com" }, { env: {} });
  const site = await plugin.routes["site-stats"].handler(makeCtx({ days: 3 }).ctx);
  assert.match(site.note, /whole Clarity project/);
  const shown = await plugin.routes.admin.handler(makeCtx({ type: "block_action", action_id: "site_period", value: 3 }).ctx);
  assert.match(JSON.stringify(shown.blocks), /合計は Clarity プロジェクト全体、ページ一覧は example\.com/);

  const merged = await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello", days: 3 }).ctx);
  assert.equal(merged.urls.length, 2);
  assert.match(merged.note, /upper|higher than the real/);
  const single = await plugin.routes["page-stats"].handler(makeCtx({ url: "https://example.com/", days: 3 }).ctx);
  assert.equal(single.urls.length, 1);
  assert.doesNotMatch(single.note, /several URLs/);

  const ui = { entry: { collection: "posts", id: "1" } };
  const panel = await plugin.routes["editor-panel"].handler(makeCtx({ type: "page_load" }, { ui }).ctx);
  assert.match(JSON.stringify(panel.blocks), /2 通りの URL/);
});

test("page links open Clarity filtered to the page", async () => {
  const plugin = createPlugin({ projectId: "proj", hostname: "example.com" }, { env: {} });
  const enc = (u) => encodeURIComponent(`2;4;${u}`);
  // One recorded URL: that exact URL.
  const one = await plugin.routes["page-stats"].handler(makeCtx({ url: "/", days: 3 }).ctx);
  assert.deepEqual(one.urls, ["https://example.com/"]);
  assert.equal(one.dashboardUrl, `https://clarity.microsoft.com/projects/view/proj/dashboard?date=Last%203%20days&URL=${enc("https://example.com/")}`);
  assert.equal(one.recordingsUrl, `https://clarity.microsoft.com/projects/view/proj/impressions?date=Last%203%20days&URL=${enc("https://example.com/")}`);
  assert.equal(one.heatmapsUrl, `https://clarity.microsoft.com/projects/view/proj/heatmaps?date=Last%203%20days&URL=${enc("https://example.com/")}`);
  // Several variants: the recorded one without a query string.
  const many = await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello/", days: 3 }).ctx);
  assert.equal(many.urls.length, 2);
  assert.match(many.dashboardUrl, new RegExp(`URL=${enc("https://example.com/posts/hello")}$`));
  // None recorded: the page's own URL.
  const none = await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/none", days: 3 }).ctx);
  assert.match(none.heatmapsUrl, new RegExp(`URL=${enc("https://example.com/posts/none")}$`));
  // A bare path with no hostname set and no record: no page to filter by, so the plain dashboard.
  const bare = createPlugin({ projectId: "proj" }, { env: {} });
  const unknown = await bare.routes["page-stats"].handler(makeCtx({ url: "/posts/none", days: 3 }).ctx);
  assert.equal(unknown.dashboardUrl, "https://clarity.microsoft.com/projects/view/proj/dashboard?date=Last%203%20days");
  assert.equal(unknown.recordingsUrl, undefined);
  // The editor panel shows the three links.
  const ui = { entry: { collection: "posts", id: "1" } };
  const panel = await plugin.routes["editor-panel"].handler(makeCtx({ type: "page_load" }, { ui }).ctx);
  const labels = panel.blocks.flatMap((b) => b.elements ?? []).filter((e) => e.type === "link").map((e) => e.label);
  assert.deepEqual(labels, ["Clarity で開く", "録画", "ヒートマップ"]);
  // Without a project ID there are no links.
  const noId = await createPlugin({}, { env: {} }).routes["page-stats"].handler(makeCtx({ url: "https://example.com/", days: 3 }).ctx);
  assert.equal(noId.dashboardUrl, undefined);
});

test("the MCP tools are declared", () => {
  const plugin = createPlugin();
  assert.deepEqual(Object.keys(plugin.mcp.tools).sort(), ["Page_Links", "Page_Stats", "Site_Stats"]);
  assert.equal(plugin.mcp.tools.Page_Links.route, "page-links");
  assert.equal(plugin.admin.settingsSchema.cacheMinutes.default, 60);
  assert.equal(plugin.admin.settingsSchema.cacheMinutes.max, 60);
  assert.equal(plugin.mcp.tools.Site_Stats.route, "site-stats");
  assert.equal(plugin.mcp.tools.Page_Stats.destructive, false);
  assert.deepEqual(plugin.allowedHosts, ["www.clarity.ms", "clarity.microsoft.com"]);
});

test("answers carry the shared fields, without a previous period", async () => {
  const now = Date.parse("2026-12-20T03:00:00Z");
  const plugin = createPlugin({ hostname: "example.com", projectId: "proj" }, { env: {}, now: () => now });
  const site = await plugin.routes["site-stats"].handler(makeCtx({ days: 2 }).ctx);
  assert.deepEqual(site.period, { start: "2026-12-18", end: "2026-12-20", days: 2, timeZone: "UTC" });
  assert.equal(site.previousPeriod, null);
  assert.equal(site.path, null);
  assert.equal(site.url, null);
  assert.equal(site.fetchedAt, "2026-12-20T03:00:00.000Z");
  const byName = Object.fromEntries(site.metrics.map((m) => [m.name, m]));
  assert.deepEqual(byName.sessions, { name: "sessions", label: "セッション", unit: "count", value: 100, previous: null, change: null, changeRate: null });
  // Ratios are 0-1 in metrics; the older fields keep Clarity's 0-100.
  assert.equal(byName.scrollDepth.value, 0.625);
  assert.equal(site.scrollDepth, 62.5);
  assert.equal(byName.deadClicks.value, 0.1);
  assert.equal(byName.quickbacks.value, null);
  assert.ok(site.metrics.every((m) => m.previous === null));
  assert.deepEqual(site.links, [{ label: "Clarity で開く", url: "https://clarity.microsoft.com/projects/view/proj/dashboard?date=Last%203%20days" }]);
  assert.match(site.note, /previousPeriod and every metric's previous value are null/);

  const page = await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello/", days: 2 }).ctx);
  assert.equal(page.path, "/posts/hello/");
  assert.equal(page.url, "https://example.com/posts/hello/");
  assert.deepEqual(page.links.map((l) => l.label), ["Clarity で開く", "録画", "ヒートマップ"]);
  assert.equal(page.links[2].url, page.heatmapsUrl);
  assert.equal(page.cached, true);
});

test("Page_Links asks Clarity nothing", async () => {
  const enc = (u) => encodeURIComponent(`2;4;${u}`);
  const plugin = createPlugin({ projectId: "proj", hostname: "example.com" }, { env: {} });
  // No token needed, and the page's own URL is the filter when nothing is kept.
  const fresh = makeCtx({ url: "/posts/hello/" }, { settings: {} });
  const out = await plugin.routes["page-links"].handler(fresh.ctx);
  assert.equal(fresh.calls.length, 0);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.path, "/posts/hello/");
  assert.equal(out.url, "https://example.com/posts/hello/");
  assert.deepEqual(out.links.map((l) => l.label), ["Clarity で開く", "録画", "ヒートマップ"]);
  assert.match(out.links[1].url, new RegExp(`/impressions\\?date=Last%203%20days&URL=${enc("https://example.com/posts/hello/")}$`));

  // With a page request kept in memory, the URL Clarity recorded is used.
  await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello", days: 1 }).ctx);
  const kept = makeCtx({ collection: "posts", id: "1" });
  const again = await plugin.routes["page-links"].handler(kept.ctx);
  assert.equal(kept.calls.length, 0);
  assert.match(again.links[0].url, new RegExp(`URL=${enc("https://example.com/posts/hello")}$`));

  // Without a host, only the plain dashboard; without a project ID, nothing.
  const bare = await createPlugin({ projectId: "proj" }, { env: {} }).routes["page-links"].handler(makeCtx({ url: "/posts/x" }, { settings: {} }).ctx);
  assert.deepEqual(bare.links.map((l) => l.label), ["Clarity で開く"]);
  assert.equal(bare.url, null);
  const noId = await createPlugin({}, { env: {} }).routes["page-links"].handler(makeCtx({ url: "/posts/x" }).ctx);
  assert.equal(noId.error, "NOT_CONFIGURED");
  assert.equal((await plugin.routes["page-links"].handler(makeCtx({}).ctx)).error, "INVALID_INPUT");
});

test("the editor panel shows the links before anything is fetched", async () => {
  const plugin = createPlugin({ projectId: "proj" }, { env: {} });
  const ui = { entry: { collection: "posts", id: "1" } };
  const e = makeCtx({ type: "page_load" }, { ui });
  const panel = await plugin.routes["editor-panel"].handler(e.ctx);
  assert.equal(e.calls.length, 0);
  const labels = panel.blocks.flatMap((b) => b.elements ?? []).filter((x) => x.type === "link").map((x) => x.label);
  assert.deepEqual(labels, ["Clarity で開く", "録画", "ヒートマップ"]);
  // Without a token the links still show, under the settings banner.
  const none = await plugin.routes["editor-panel"].handler(makeCtx({ type: "block_action", action_id: "fetch", value: 3 }, { ui, settings: {} }).ctx);
  const json = JSON.stringify(none.blocks);
  assert.match(json, /設定が必要です/);
  assert.match(json, /ヒートマップ/);
});

test("cacheMinutes from the settings page wins over the option", async () => {
  let now = 1_000_000;
  const plugin = createPlugin({ cacheMinutes: 60 }, { env: {}, now: () => now });
  const settings = { apiToken: "tok", cacheMinutes: 5 };
  await plugin.routes["page-stats"].handler(makeCtx({ url: "/posts/hello" }, { settings }).ctx);
  now += 6 * 60_000;
  const stale = makeCtx({ url: "/posts/hello" }, { settings });
  await plugin.routes["page-stats"].handler(stale.ctx);
  assert.equal(stale.calls.length, 1);
});

const player = (id) => `https://clarity.microsoft.com/player/proj/${id}`;
const sections = (blocks) => blocks.filter((b) => b.type === "section").map((b) => [b.text, (b.accessory ?? blocks[blocks.indexOf(b) + 1].elements[0]).target.url]);

test("recordings: sessions with events first, then the longest, reused from memory", async () => {
  const plugin = createPlugin({ projectId: "proj", hostname: "example.com" }, { env: {}, now: () => Date.parse("2026-12-20T03:00:00Z") });
  const recordings = ({ filters }) => {
    if (filters.rageClickPresent) return { sessions: [{ link: player("both") }] };
    if (filters.deadClickPresent) return { sessions: [{ link: player("dead") }, { link: player("both") }] };
    return { sessions: [{ link: player("long"), startTime: "2026-12-19T12:00:00Z", duration: "00:01:20", device: "Mobile" }, { link: player("dead") }] };
  };
  const press = makeCtx({ type: "block_action", action_id: "site_period", value: 3 }, { recordings });
  const shown = await plugin.routes.admin.handler(press.ctx);
  // Only the two events that happened, plus the longest sessions.
  assert.equal(press.recordingCalls.length, 3);
  const { sent, init } = press.recordingCalls[0];
  assert.equal(init.method, "POST");
  assert.equal(init.headers.authorization, "Bearer tok");
  assert.equal(sent.start, "2026-12-17T03:00:00.000Z");
  assert.equal(sent.end, "2026-12-20T03:00:00.000Z");
  assert.deepEqual(sections(shown.blocks), [
    ["レイジクリック、デッドクリック", player("both")],
    ["デッドクリック、滞在が長い", player("dead")],
    ["滞在が長い（12-19 21:00・1分20秒・Mobile）", player("long")],
  ]);
  const reopen = makeCtx({ type: "page_load", page: "/" }, { recordings });
  const kept = await plugin.routes.admin.handler(reopen.ctx);
  assert.equal(reopen.recordingCalls.length, 0);
  assert.equal(sections(kept.blocks).length, 3);

  // One page: filtered to its URLs.
  const drill = makeCtx({ type: "block_action", action_id: "page", value: { target: "/posts/hello", days: 3 } }, { recordings });
  await plugin.routes.admin.handler(drill.ctx);
  assert.equal(drill.recordingCalls.length, 2);
  assert.deepEqual(drill.recordingCalls[0].sent.filters.visitedUrls, [{ url: pageRegex({ host: "example.com", path: "/posts/hello" }), operator: "matchesRegex" }]);
});

test("recordings that can't be fetched or read leave the numbers and a link to the list", async () => {
  for (const recordings of [() => new Response("", { status: 429 }), () => new Response("", { status: 401 }), () => ({ sessions: [{ id: "x" }] })]) {
    clearCache();
    const plugin = createPlugin({ projectId: "proj" }, { env: {} });
    const shown = await plugin.routes.admin.handler(makeCtx({ type: "block_action", action_id: "site_period", value: 3 }, { recordings }).ctx);
    assert.ok(shown.blocks.some((b) => b.type === "accordion" && b.label.startsWith("数字を見る")));
    assert.equal(sections(shown.blocks).length, 0);
    const json = JSON.stringify(shown.blocks);
    assert.match(json, /録画を選べませんでした/);
    assert.match(json, /proj\/impressions\?/);
  }
});

test("parseRecordings and pageRegex", () => {
  assert.deepEqual(parseRecordings([]), []);
  assert.deepEqual(parseRecordings({ sessions: [] }), []);
  assert.equal(parseRecordings({ message: "x" }), null);
  // Only https links to Clarity, and no guess at a duration without a unit.
  assert.equal(parseRecordings([{ link: "https://evil.example/player/a" }]), null);
  assert.deepEqual(parseRecordings([{ link: player("a"), duration: 90 }]), [{ url: player("a"), startedAt: null, durationSeconds: null, device: null }]);
  assert.equal(parseRecordings([{ link: player("a"), durationMs: 90000 }])[0].durationSeconds, 90);

  const re = new RegExp(pageRegex({ host: "example.com", path: "/posts/a" }));
  for (const url of ["https://example.com/posts/a", "https://example.com/posts/a/", "https://example.com/posts/a?x=1"]) assert.match(url, re);
  for (const url of ["https://example.com/posts/ab", "https://example.com/posts/a/b", "https://exampleXcom/posts/a"]) assert.doesNotMatch(url, re);
  const root = new RegExp(pageRegex({ host: null, path: "/" }));
  assert.match("https://example.com/?x=1", root);
  assert.doesNotMatch("https://example.com/posts/a", root);
});
