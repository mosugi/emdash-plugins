// Checks Site_Stats, Page_Stats, the admin page, the dashboard widget and the editor panel against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { test } from "node:test";

const { createPlugin, dashboardUrl, parseTarget, pathVariants, buildFilter, likePattern, parseExcludePaths, samplingNote } = await import(new URL("../dist/index.js", import.meta.url).href);

const DAY = 86_400_000;
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY).toISOString().slice(0, 10);
/** Where a period of `days` complete UTC days ending yesterday starts. */
const startOf = (days) => new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY).toISOString();
const sample = {
  data: {
    viewer: {
      accounts: [
        {
          total: [{ count: 50, sum: { visits: 40 } }],
          previous: [{ count: 40, sum: { visits: 40 } }],
          daily: [{ count: 50, sum: { visits: 40 }, dimensions: { date: yesterday } }],
          referrers: [{ count: 40, dimensions: { refererHost: "" } }, { count: 10, dimensions: { refererHost: "www.google.com" } }],
          countries: [{ count: 30, dimensions: { countryName: "JP" } }],
        },
      ],
    },
  },
  errors: null,
};

function makeCtx(input, { settings = {}, response = sample, status = 200, publicUrl = "https://example.com/posts/hello", ui } = {}) {
  const calls = [];
  const ctx = {
    input,
    ui,
    log: { info() {}, warn() {} },
    settings: { get: async (key) => settings[key] ?? null },
    http: {
      fetch: async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return new Response(JSON.stringify(response), { status, headers: { "content-type": "application/json" } });
      },
    },
    content: { getPublicUrl: async () => publicUrl },
  };
  return { ctx, calls };
}

const configured = { accountId: "acc", siteTag: "tag", apiToken: "tok" };

const site = {
  data: {
    viewer: {
      accounts: [
        {
          ...sample.data.viewer.accounts[0],
          total: [{ count: 250, sum: { visits: 240 }, avg: { sampleInterval: 10 } }],
          pages: [
            { count: 50, sum: { visits: 50 }, dimensions: { requestHost: "example.com", requestPath: "/" } },
            { count: 10, sum: { visits: 10 }, dimensions: { requestHost: "blog.example.com", requestPath: "/posts/a" } },
          ],
          devices: [{ count: 160, dimensions: { deviceType: "desktop" } }],
          browsers: [{ count: 110, dimensions: { userAgentBrowser: "Chrome" } }],
          vitals: [
            {
              count: 60,
              quantiles: { largestContentfulPaintP75: 3244000, interactionToNextPaintP75: 64000, cumulativeLayoutShiftP75: 0.05 },
              sum: { lcpGood: 30, lcpNeedsImprovement: 20, lcpPoor: 10, inpGood: 10, inpNeedsImprovement: 0, inpPoor: 0, clsGood: 30, clsNeedsImprovement: 0, clsPoor: 0 },
            },
          ],
        },
      ],
    },
  },
  errors: null,
};

test("parseTarget splits URLs and paths", () => {
  assert.deepEqual(parseTarget("https://Example.com/posts/a?x=1#y"), { host: "example.com", path: "/posts/a" });
  assert.deepEqual(parseTarget("/posts/a?x=1", "example.com"), { host: "example.com", path: "/posts/a" });
  assert.deepEqual(parseTarget("/posts/a"), { host: null, path: "/posts/a" });
  assert.equal(parseTarget("posts/a"), null);
  assert.deepEqual(pathVariants("/posts/a/"), ["/posts/a", "/posts/a/"]);
  assert.deepEqual(pathVariants("/"), ["/"]);
});

test("Page_Stats queries one page and shapes the answer", async () => {
  const plugin = createPlugin({}, { env: {} });
  const { ctx, calls } = makeCtx({ url: "https://example.com/posts/hello/", days: 7, top: 5 }, { settings: configured });
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.pageviews, 50);
  assert.equal(out.visits, 40);
  assert.equal(out.host, "example.com");
  assert.deepEqual(out.referrers, [{ source: "(direct)", pageviews: 40 }, { source: "www.google.com", pageviews: 10 }]);
  assert.deepEqual(out.countries, [{ country: "JP", pageviews: 30 }]);
  assert.equal(out.daily.length, 7);
  assert.equal(out.daily.at(-1).date, yesterday);
  assert.equal(out.daily.at(-1).pageviews, 50);
  assert.ok(out.daily.slice(0, -1).every((d) => d.pageviews === 0));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.cloudflare.com/client/v4/graphql");
  assert.equal(calls[0].init.headers.authorization, "Bearer tok");
  const { variables } = calls[0].body;
  assert.equal(variables.accountTag, "acc");
  assert.equal(variables.top, 5);
  const and = variables.filter.AND;
  assert.deepEqual(and[0], { siteTag: "tag" });
  assert.ok(and.some((f) => f.bot === 0));
  assert.ok(and.some((f) => f.requestHost === "example.com"));
  assert.deepEqual(and.find((f) => f.requestPath_in).requestPath_in, ["/posts/hello", "/posts/hello/"]);
  assert.equal(and[1].datetime_geq, startOf(7));
  assert.equal(and[2].datetime_lt, `${today}T00:00:00.000Z`);

  // The previous period of the same length comes in the same request.
  const previous = variables.previousFilter.AND;
  assert.equal(previous[1].datetime_geq, startOf(14));
  assert.equal(previous[2].datetime_lt, startOf(7));
  assert.match(calls[0].body.query, /previous: rumPageloadEventsAdaptiveGroups\(filter: \$previousFilter/);

  // Fields shared by the analytics plugins.
  assert.deepEqual(out.period, { start: startOf(7).slice(0, 10), end: yesterday, days: 7, timeZone: "UTC" });
  assert.deepEqual(out.previousPeriod, { start: startOf(14).slice(0, 10), end: new Date(Date.parse(startOf(7)) - DAY).toISOString().slice(0, 10), days: 7, timeZone: "UTC" });
  assert.equal(out.path, "/posts/hello/");
  assert.equal(out.url, "https://example.com/posts/hello/");
  assert.deepEqual(out.metrics, [
    { name: "pageviews", label: "閲覧数", unit: "count", value: 50, previous: 40, change: 10, changeRate: 0.25 },
    { name: "visits", label: "訪問数", unit: "count", value: 40, previous: 40, change: 0, changeRate: 0 },
  ]);
  assert.equal(out.links[0].url, out.dashboardUrl);
  assert.equal(out.cached, false);
  assert.ok(Math.abs(Date.parse(out.fetchedAt) - Date.now()) < 60_000);
});

test("answers are kept in memory for cacheMinutes, and 0 keeps nothing", async () => {
  let clock = Date.parse("2026-12-20T03:00:00Z");
  const plugin = createPlugin({}, { env: {}, now: () => clock });
  const call = async (settings) => {
    const { ctx, calls } = makeCtx({ url: "/posts/hello", days: 7 }, { settings });
    return { out: await plugin.routes["page-stats"].handler(ctx), calls };
  };
  const first = await call(configured);
  assert.equal(first.calls.length, 1);
  assert.equal(first.out.cached, false);
  clock += 5 * 60_000;
  const second = await call(configured);
  assert.equal(second.calls.length, 0);
  assert.equal(second.out.cached, true);
  assert.equal(second.out.fetchedAt, first.out.fetchedAt);
  clock += 6 * 60_000;
  assert.equal((await call(configured)).calls.length, 1);

  // Another token is another key; a setting of 0 asks Cloudflare every time.
  assert.equal((await call({ ...configured, apiToken: "other" })).calls.length, 1);
  const none = createPlugin({}, { env: {}, now: () => clock });
  for (let i = 0; i < 2; i++) {
    const { ctx, calls } = makeCtx({ url: "/posts/hello", days: 7 }, { settings: { ...configured, cacheMinutes: 0 } });
    await none.routes["page-stats"].handler(ctx);
    assert.equal(calls.length, 1);
  }

  // Failures are never kept.
  const failing = createPlugin({}, { env: {}, now: () => clock });
  for (let i = 0; i < 2; i++) {
    const { ctx, calls } = makeCtx({ url: "/" }, { settings: configured, status: 500, response: { data: null, errors: [{ message: "boom" }] } });
    assert.equal((await failing.routes["page-stats"].handler(ctx)).error, "UPSTREAM_ERROR");
    assert.equal(calls.length, 1);
  }
});

test("a path uses the configured hostname, or every host without one", async () => {
  const plugin = createPlugin({ hostname: "blog.example.com" }, { env: {} });
  const a = makeCtx({ url: "/posts/a" }, { settings: configured });
  await plugin.routes["page-stats"].handler(a.ctx);
  assert.ok(a.calls[0].body.variables.filter.AND.some((f) => f.requestHost === "blog.example.com"));

  const bare = createPlugin({}, { env: {} });
  const b = makeCtx({ url: "/posts/a" }, { settings: configured });
  const out = await bare.routes["page-stats"].handler(b.ctx);
  assert.equal(out.host, null);
  assert.ok(!b.calls[0].body.variables.filter.AND.some((f) => "requestHost" in f));
});

test("settings win over options, and the token can come from a Workers secret", async () => {
  const plugin = createPlugin({ accountId: "opt-acc", siteTag: "opt-tag" }, { env: { CLOUDFLARE_WEB_ANALYTICS_API_TOKEN: "env-tok" } });
  const { ctx, calls } = makeCtx({ url: "/" }, { settings: { siteTag: "set-tag" } });
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.ok, true);
  assert.equal(calls[0].init.headers.authorization, "Bearer env-tok");
  assert.equal(calls[0].body.variables.accountTag, "opt-acc");
  assert.deepEqual(calls[0].body.variables.filter.AND[0], { siteTag: "set-tag" });
});

test("a secret that cannot be decrypted falls back to the Workers secret", async () => {
  const plugin = createPlugin({ accountId: "a", siteTag: "t" }, { env: { CLOUDFLARE_WEB_ANALYTICS_API_TOKEN: "env-tok" } });
  const { ctx, calls } = makeCtx({ url: "/" });
  ctx.settings.get = async (key) => { if (key === "apiToken") throw new Error("no key"); return null; };
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.ok, true);
  assert.equal(calls[0].init.headers.authorization, "Bearer env-tok");
});

test("missing configuration and bad input fail without calling Cloudflare", async () => {
  const plugin = createPlugin({}, { env: {} });
  const a = makeCtx({ url: "/" });
  const out = await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(out.error, "NOT_CONFIGURED");
  assert.match(out.message, /account ID, site tag, API token/);
  assert.equal(a.calls.length, 0);

  const b = makeCtx({ days: 7 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(b.ctx)).error, "INVALID_INPUT");
  const c = makeCtx({ url: "/", days: 400 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(c.ctx)).error, "INVALID_INPUT");
});

test("an entry uses its public URL; unpublished entries have none", async () => {
  const plugin = createPlugin({}, { env: {} });
  const a = makeCtx({ collection: "posts", id: "E1" }, { settings: configured, publicUrl: "https://example.com/posts/e1" });
  const out = await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(out.path, "/posts/e1");
  const b = makeCtx({ collection: "posts", id: "E2" }, { settings: configured, publicUrl: null });
  assert.equal((await plugin.routes["page-stats"].handler(b.ctx)).error, "NO_PUBLIC_URL");
});

test("Cloudflare errors map to the shared error codes, with a hint for permission problems", async () => {
  const plugin = createPlugin({}, { env: {} });
  const { ctx } = makeCtx({ url: "/" }, { settings: configured, status: 403, response: { data: null, errors: [{ message: "not authorized" }] } });
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.error, "AUTH_ERROR");
  assert.match(out.message, /not authorized/);
  assert.match(out.message, /Account Analytics/);

  const limited = makeCtx({ url: "/a" }, { settings: configured, status: 429, response: { data: null, errors: [{ message: "slow down" }] } });
  assert.equal((await plugin.routes["page-stats"].handler(limited.ctx)).error, "RATE_LIMITED");
  const noAccount = makeCtx({ url: "/b" }, { settings: configured, response: { data: { viewer: { accounts: [] } } } });
  assert.equal((await plugin.routes["page-stats"].handler(noAccount.ctx)).error, "AUTH_ERROR");
  const offline = makeCtx({ url: "/c" }, { settings: configured });
  offline.ctx.http.fetch = async () => { throw new Error("offline"); };
  assert.equal((await plugin.routes["page-stats"].handler(offline.ctx)).error, "UNREACHABLE");
  const bad = makeCtx({ url: "posts/a" }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(bad.ctx)).error, "INVALID_INPUT");
});

test("Site_Stats returns the site overview as JSON", async () => {
  const plugin = createPlugin({}, { env: {} });
  assert.deepEqual(Object.keys(plugin.mcp.tools).sort(), ["Page_Stats", "Site_Stats"]);
  const { ctx, calls } = makeCtx({ days: 7, top: 3 }, { settings: configured, response: site });
  const out = await plugin.routes["site-stats"].handler(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(calls[0].body.variables.top, 3);
  assert.equal(out.pageviews, 250);
  assert.equal(out.days, 7);
  assert.deepEqual(out.pages[1], { host: "blog.example.com", path: "/posts/a", pageviews: 10, visits: 10 });
  assert.deepEqual(out.devices, [{ device: "desktop", pageviews: 160 }]);
  assert.deepEqual(out.vitals.lcp, { p75: 3244, good: 30, needsImprovement: 20, poor: 10 });
  assert.equal(out.vitals.inp.p75, 64);
  assert.equal(out.vitals.cls.p75, 0.05);

  const defaults = makeCtx({}, { settings: configured, response: site });
  const d = await plugin.routes["site-stats"].handler(defaults.ctx);
  assert.equal(d.days, 28);
  assert.equal(defaults.calls[0].body.variables.top, 10);

  const bad = makeCtx({ days: 200 }, { settings: configured, response: site });
  assert.equal((await plugin.routes["site-stats"].handler(bad.ctx)).error, "INVALID_INPUT");
  assert.equal(bad.calls.length, 0);
});

test("admin page opens on the site overview for 28 days", async () => {
  const plugin = createPlugin({}, { env: {} });
  const { ctx, calls } = makeCtx({ type: "page_load", page: "/" }, { settings: configured, response: site });
  const out = await plugin.routes.admin.handler(ctx);
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.query, /rumWebVitalsEventsAdaptiveGroups/);
  const filter = calls[0].body.variables.filter.AND;
  assert.ok(!filter.some((f) => "requestPath_in" in f || "requestHost" in f));
  // EmDash's admin is left out by default; Core Web Vitals keep bots, as the dashboard does.
  assert.ok(filter.some((f) => f.requestPath_notlike === "%/_emdash%"));
  assert.ok(filter.some((f) => f.bot === 0));
  const vitalsFilter = calls[0].body.variables.vitalsFilter.AND;
  assert.ok(!vitalsFilter.some((f) => "bot" in f));
  assert.ok(vitalsFilter.some((f) => f.requestPath_notlike === "%/_emdash%"));
  assert.equal(filter[1].datetime_geq, startOf(28));
  assert.ok(calls[0].body.variables.previousFilter.AND.some((f) => f.requestPath_notlike === "%/_emdash%"));

  const stats = out.blocks.filter((b) => b.type === "stats");
  assert.deepEqual(stats[0].items.map((i) => i.value), ["250", "240"]);
  assert.equal(stats[0].items[0].description, "前期間 40（+525.0%）");
  assert.equal(stats[0].items[0].trend, "up");
  assert.deepEqual(stats[1].items.map((i) => i.value), ["3.24 秒", "64 ms", "0.05"]);
  assert.equal(stats[1].items[0].description, "良好 50%");
  const pages = out.blocks.find((b) => b.page_action_id === "pages");
  assert.deepEqual(pages.rows.map((r) => r.page), ["example.com/", "blog.example.com/posts/a"]);
  assert.deepEqual(pages.rows[1].open.value, { target: "https://blog.example.com/posts/a", days: 28 });
  const tables = out.blocks.filter((b) => b.type === "columns").flatMap((b) => b.columns.flat()).map((t) => t.page_action_id);
  assert.deepEqual(tables, ["referrers", "countries", "devices", "browsers"]);
  assert.ok(out.blocks.some((b) => b.type === "form"));
});

test("site overview counts only the configured hostname and follows the period buttons", async () => {
  const plugin = createPlugin({ hostname: "Example.com" }, { env: {} });
  const { ctx, calls } = makeCtx({ type: "block_action", action_id: "site_period", value: 7 }, { settings: configured, response: site });
  const out = await plugin.routes.admin.handler(ctx);
  assert.ok(calls[0].body.variables.filter.AND.some((f) => f.requestHost === "example.com"));
  assert.equal(calls[0].body.variables.filter.AND[1].datetime_geq, startOf(7));
  assert.equal(out.blocks.find((b) => b.page_action_id === "pages").rows[0].page, "/");
  assert.equal(out.blocks.find((b) => b.type === "actions").elements.find((e) => e.style === "primary").value, 7);
});

test("a top page or a typed URL drills down to that page", async () => {
  const plugin = createPlugin({}, { env: {} });
  const drill = makeCtx({ type: "block_action", action_id: "page", value: { target: "https://blog.example.com/posts/a", days: 7 } }, { settings: configured });
  const out = await plugin.routes.admin.handler(drill.ctx);
  const filter = drill.calls[0].body.variables.filter.AND;
  assert.ok(filter.some((f) => f.requestHost === "blog.example.com"));
  assert.ok(filter.some((f) => f.requestPath_in?.includes("/posts/a")));
  assert.equal(out.blocks.find((b) => b.type === "actions").elements[0].action_id, "site_period");

  const { ctx, calls } = makeCtx({ type: "form_submit", action_id: "show", values: { target: "/posts/hello", days: "90" } }, { settings: configured });
  const shown = await plugin.routes.admin.handler(ctx);
  assert.deepEqual(shown.blocks.find((b) => b.type === "stats").items.map((i) => i.value), ["50", "40"]);
  assert.equal(shown.blocks.filter((b) => b.type === "table").length, 2);
  assert.equal(calls[0].body.variables.filter.AND[1].datetime_geq, startOf(90));
});

test("admin page and widget ask for settings when unconfigured", async () => {
  const plugin = createPlugin({}, { env: {} });
  const { ctx, calls } = makeCtx({ type: "page_load", page: "/" });
  const out = await plugin.routes.admin.handler(ctx);
  assert.equal(calls.length, 0);
  assert.equal(out.blocks.find((b) => b.type === "banner").title, "設定が必要です");
  const widget = await plugin.routes.admin.handler(makeCtx({ type: "page_load", page: "widget:overview" }).ctx);
  assert.equal(widget.blocks[0].type, "banner");
});

test("dashboard widget shows the last 7 days and the top pages", async () => {
  const plugin = createPlugin({}, { env: {} });
  assert.deepEqual(plugin.admin.widgets.map((w) => w.id), ["overview"]);
  const { ctx, calls } = makeCtx({ type: "page_load", page: "widget:overview" }, { settings: configured, response: site });
  const out = await plugin.routes.admin.handler(ctx);
  assert.equal(calls[0].body.variables.top, 5);
  assert.equal(calls[0].body.variables.filter.AND[1].datetime_geq, startOf(7));
  // The sample data is sampled 1 in 10, so a note follows the table.
  assert.deepEqual(out.blocks.map((b) => b.type), ["stats", "chart", "table", "context", "actions"]);
  assert.deepEqual(out.blocks[2].columns.map((c) => c.key), ["page", "pageviews"]);
  assert.deepEqual(out.blocks[4].elements[0].target, { kind: "plugin-page", path: "/" });
});

test("editor panel shows the entry's stats, and waits for a saved, published entry", async () => {
  const plugin = createPlugin({}, { env: {} });
  const unsaved = await plugin.routes["editor-panel"].handler(makeCtx({}, { settings: configured }).ctx);
  assert.equal(unsaved.blocks[0].type, "context");

  const ui = { surface: "content-editor-panel", entry: { collection: "posts", id: "E1" } };
  const draft = await plugin.routes["editor-panel"].handler(makeCtx({}, { settings: configured, ui, publicUrl: null }).ctx);
  assert.match(draft.blocks[0].text, /公開/);

  const { ctx, calls } = makeCtx({ type: "block_action", action_id: "period", value: 7 }, { settings: configured, ui });
  const panel = await plugin.routes["editor-panel"].handler(ctx);
  assert.ok(panel.blocks.some((b) => b.type === "stats"));
  assert.ok(calls[0].body.variables.filter.AND.some((f) => f.requestHost === "example.com"));
  assert.equal(calls[0].body.variables.filter.AND[1].datetime_geq, startOf(7));
});

test("a Web Vitals percentile Cloudflare cannot give is null, not a score", async () => {
  const plugin = createPlugin({}, { env: {} });
  const partial = structuredClone(site);
  partial.data.viewer.accounts[0].vitals[0].quantiles = { largestContentfulPaintP75: 499000, interactionToNextPaintP75: -1, cumulativeLayoutShiftP75: -1 };
  const json = makeCtx({}, { settings: configured, response: partial });
  const out = await plugin.routes["site-stats"].handler(json.ctx);
  assert.equal(out.vitals.lcp.p75, 499);
  assert.equal(out.vitals.inp.p75, null);
  assert.equal(out.vitals.cls.p75, null);

  const page = makeCtx({ type: "page_load", page: "/" }, { settings: configured, response: partial });
  const blocks = (await plugin.routes.admin.handler(page.ctx)).blocks.filter((b) => b.type === "stats");
  assert.deepEqual(blocks[1].items.map((i) => i.value), ["499 ms", "データなし", "データなし"]);
});

test("stats link to the same numbers on the Cloudflare dashboard", async () => {
  const from = new Date("2026-12-09T10:00:00.123Z");
  const to = new Date("2026-12-19T10:00:00.456Z");
  assert.equal(
    dashboardUrl({ accountId: "acc", host: "example.com", path: "/posts/hello", days: 7, from, to }),
    "https://dash.cloudflare.com/acc/web-analytics/overview?host=example.com&path=%2Fposts%2Fhello&time=2026-12-09T10:00:00Z/2026-12-19T10:00:00Z",
  );
  assert.equal(
    dashboardUrl({ accountId: "acc", siteTag: "tag", host: "example.com", path: null, days: 30, from, to }),
    "https://dash.cloudflare.com/acc/web-analytics/overview?siteTag~in=tag&host=example.com&time=2026-12-09T10:00:00Z/2026-12-19T10:00:00Z",
  );
  assert.equal(
    dashboardUrl({ accountId: "acc", host: null, path: null, days: 10, from, to }),
    "https://dash.cloudflare.com/acc/web-analytics/overview?time=2026-12-09T10:00:00Z/2026-12-19T10:00:00Z",
  );
  assert.equal(dashboardUrl({ accountId: "acc", host: null, path: "/", days: 90, from, to }), "https://dash.cloudflare.com/acc/web-analytics/overview?path=%2F&time=30d");

  const plugin = createPlugin({}, { env: {} });
  const mcp = makeCtx({ url: "https://example.com/posts/hello/", days: 7, top: 5 }, { settings: configured });
  const out = await plugin.routes["page-stats"].handler(mcp.ctx);
  assert.equal(out.dashboardUrl, `https://dash.cloudflare.com/acc/web-analytics/overview?siteTag~in=tag&host=example.com&path=%2Fposts%2Fhello&time=${startOf(7).replace(".000", "")}/${today}T00:00:00Z`);

  const page = makeCtx({ type: "form_submit", action_id: "show", values: { target: "/posts/hello", days: "90" } }, { settings: configured });
  const shown = await plugin.routes.admin.handler(page.ctx);
  const link = shown.blocks.flatMap((b) => (b.type === "actions" ? b.elements : [])).find((e) => e.type === "link");
  assert.equal(link.label, "Cloudflare で開く（直近30日）");
  assert.deepEqual(link.target, { kind: "external", url: "https://dash.cloudflare.com/acc/web-analytics/overview?siteTag~in=tag&path=%2Fposts%2Fhello&time=30d" });

  const whole = makeCtx({ type: "page_load", page: "/" }, { settings: configured, response: site });
  const overview = await plugin.routes.admin.handler(whole.ctx);
  const siteLink = overview.blocks.flatMap((b) => (b.type === "actions" ? b.elements : [])).find((e) => e.type === "link");
  assert.equal(siteLink.label, "Cloudflare で開く");
  assert.equal(siteLink.target.url, `https://dash.cloudflare.com/acc/web-analytics/overview?siteTag~in=tag&time=${startOf(28).replace(".000", "")}/${today}T00:00:00Z`);
  const linkIndex = overview.blocks.findIndex((b) => b.type === "actions" && b.elements.includes(siteLink));
  assert.match(overview.blocks[linkIndex + 1].text, /\*\/_emdash/);
});

test("excluded paths: default, settings, options, and never for one page", async () => {
  assert.equal(likePattern("*/_emdash"), "%/_emdash%");
  assert.equal(likePattern("/drafts"), "/drafts%");
  assert.equal(likePattern("/a*"), "/a%");
  assert.deepEqual(parseExcludePaths(" /a, /b\n*/c "), ["/a", "/b", "*/c"]);
  assert.deepEqual(parseExcludePaths("-"), []);
  assert.equal(parseExcludePaths(null), null);
  const from = new Date(), to = new Date();
  const f = buildFilter({ siteTag: "t", host: null, path: null, from, to, bots: true, exclude: ["/a"] }).AND;
  assert.ok(!f.some((x) => "bot" in x));
  assert.deepEqual(f.at(-1), { requestPath_notlike: "/a%" });

  const notlike = (calls) => calls[0].body.variables.filter.AND.filter((x) => "requestPath_notlike" in x).map((x) => x.requestPath_notlike);
  const plugin = createPlugin({}, { env: {} });
  const a = makeCtx({}, { settings: { ...configured, excludePaths: "/x, */y" }, response: site });
  const out = await plugin.routes["site-stats"].handler(a.ctx);
  assert.deepEqual(notlike(a.calls), ["/x%", "%/y%"]);
  assert.deepEqual(out.excludedPaths, ["/x", "*/y"]);
  const none = makeCtx({}, { settings: { ...configured, excludePaths: "-" }, response: site });
  await plugin.routes["site-stats"].handler(none.ctx);
  assert.deepEqual(notlike(none.calls), []);
  const opt = createPlugin({ excludePaths: [] }, { env: {} });
  const o = makeCtx({ type: "page_load", page: "/" }, { settings: configured, response: site });
  const page = await opt.routes.admin.handler(o.ctx);
  assert.deepEqual(notlike(o.calls), []);
  assert.ok(!page.blocks.some((b) => b.type === "context" && /除いて数えています/.test(b.text)));

  const one = makeCtx({ url: "/_emdash/admin" }, { settings: configured });
  await plugin.routes["page-stats"].handler(one.ctx);
  assert.deepEqual(notlike(one.calls), []);
});

test("sampling is explained next to the top pages, and the page form follows the period", async () => {
  assert.equal(samplingNote(1), "");
  assert.match(samplingNote(10), /約10件に1件/);
  const plugin = createPlugin({}, { env: {} });
  const { ctx } = makeCtx({ type: "block_action", action_id: "site_period", value: 7 }, { settings: configured, response: site });
  const out = await plugin.routes.admin.handler(ctx);
  const banner = out.blocks.findIndex((b) => b.type === "banner");
  assert.match(out.blocks[banner].description, /約10件に1件/);
  assert.equal(out.blocks[banner + 1].page_action_id, "pages");
  const form = out.blocks.find((b) => b.type === "form");
  assert.equal(form.block_id, "query:7:");
  assert.equal(form.fields.find((f) => f.action_id === "days").initial_value, "7");

  const drill = makeCtx({ type: "block_action", action_id: "page", value: { target: "https://example.com/posts/a", days: 7 } }, { settings: configured });
  const detail = await plugin.routes.admin.handler(drill.ctx);
  assert.equal(detail.blocks.find((b) => b.type === "form").block_id, "query:7:https://example.com/posts/a");

  const widget = await plugin.routes.admin.handler(makeCtx({ type: "page_load", page: "widget:overview" }, { settings: configured, response: site }).ctx);
  assert.ok(widget.blocks.some((b) => b.type === "context" && /約10件に1件/.test(b.text)));
});
