// Checks Site_Stats, Page_Stats, the admin page, the dashboard widget, the editor panel and the service account sign-in against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { test } from "node:test";

const { compareQueries, createPlugin, dataDate, dateRange, hasPreviousData, historyStart, hostRegex, metricList, previousRange, pageRegex, parseTarget, propertyHost, queryBody, searchConsoleUrl, signAssertion } = await import(
  new URL("../dist/index.js", import.meta.url).href
);

// A throwaway RSA key, as in a service account's JSON key file.
const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
const keyJson = JSON.stringify({ type: "service_account", client_email: "reader@project.iam.gserviceaccount.com", private_key: pem });

const NOW = Date.parse("2026-12-19T21:00:00Z"); // 13:00 on 2026-12-19 in Los Angeles
const today = "2026-12-19";
const yesterday = "2026-12-18";

function row(keys, clicks, impressions, ctr, position) {
  return { ...(keys ? { keys } : {}), clicks, impressions, ctr, position };
}

const answers = {
  "": { rows: [row(null, 12, 340, 0.0352941, 8.4567)] },
  date: { rows: [row([yesterday], 3, 40, 0.075, 6.2)] },
  query: { rows: [row(["emdash plugin"], 5, 60, 0.0833, 3.1), row(["emdash"], 1, 90, 0.0111, 12.4)] },
  page: { rows: [row(["https://example.com/posts/a"], 7, 100, 0.07, 4.4), row(["https://dojo.example.com/posts/b"], 1, 20, 0.05, 9)] },
  country: { rows: [row(["jpn"], 10, 300, 0.033, 8)] },
  device: { rows: [row(["MOBILE"], 8, 200, 0.04, 7)] },
};

// The previous period's answers (any request that ends before yesterday).
const previousAnswers = {
  "": { rows: [row(null, 6, 200, 0.03, 10.2)] },
  query: { rows: [row(["emdash plugin"], 2, 30, 0.0667, 5), row(["old query"], 1, 10, 0.1, 9)] },
};

function makeCtx(input, { settings = {}, publicUrl = "https://example.com/posts/hello", ui, tokenStatus = 200, apiStatus = 200, apiBody } = {}) {
  const calls = [];
  const ctx = {
    input,
    ui,
    log: { info() {}, warn() {} },
    settings: { get: async (key) => settings[key] ?? null },
    http: {
      fetch: async (url, init) => {
        if (url === "https://oauth2.googleapis.com/token") {
          calls.push({ url, init, form: new URLSearchParams(init.body) });
          const body = tokenStatus === 200 ? { access_token: "ya29.test", expires_in: 3599, token_type: "Bearer" } : { error: "invalid_grant", error_description: "Invalid JWT Signature." };
          return new Response(JSON.stringify(body), { status: tokenStatus, headers: { "content-type": "application/json" } });
        }
        const body = JSON.parse(init.body);
        calls.push({ url, init, body });
        const dimension = (body.dimensions ?? []).join(",");
        const table = body.endDate < yesterday ? previousAnswers : answers;
        const out = apiBody ?? (apiStatus === 200 ? (table[dimension] ?? { rows: [] }) : { error: { code: apiStatus, message: "User does not have sufficient permission for site 'sc-domain:example.com'." } });
        return new Response(JSON.stringify(out), { status: apiStatus, headers: { "content-type": "application/json" } });
      },
    },
    content: { getPublicUrl: async () => publicUrl },
  };
  return { ctx, calls };
}

const configured = { siteUrl: "sc-domain:example.com", serviceAccountKey: keyJson };
const deps = { env: {}, now: () => NOW };

function route(plugin, name) {
  return plugin.routes[name].handler;
}

test("helpers", () => {
  assert.deepEqual(parseTarget("https://Example.com/posts/a?x=1#y"), { host: "example.com", path: "/posts/a" });
  assert.deepEqual(parseTarget("/posts/a", "example.com"), { host: "example.com", path: "/posts/a" });
  assert.equal(parseTarget("posts/a"), null);
  assert.equal(propertyHost("sc-domain:Example.com"), "example.com");
  assert.equal(propertyHost("https://www.example.com/blog/"), "www.example.com");
  assert.equal(pageRegex("example.com", "/posts/a.b/"), "^https?://example\\.com/posts/a\\.b/?$");
  assert.equal(pageRegex(null, "/"), "^https?://[^/]+/?$");
  assert.equal(hostRegex("example.com"), "^https?://example\\.com(/|$)");
  assert.equal(dataDate(NOW), today);
  assert.equal(dataDate(Date.parse("2026-12-20T05:00:00Z")), today, "still the 19th in Los Angeles");
  assert.deepEqual(dateRange(7, NOW), { from: "2026-12-12", to: yesterday });
  assert.deepEqual(previousRange(7, NOW), { from: "2026-12-05", to: "2026-12-11" });
  const list = metricList({ clicks: 12, impressions: 340, ctr: 0.0353, position: 8.5 }, { clicks: 6, impressions: 0, ctr: 0, position: 0 });
  assert.deepEqual(list.map((m) => [m.name, m.unit, m.value, m.previous, m.changeRate]), [
    ["clicks", "count", 12, 6, 1],
    ["impressions", "count", 340, 0, null],
    ["ctr", "ratio", 0.0353, 0, null],
    ["position", "position", 8.5, null, null],
  ]);
  const compared = compareQueries(answers.query, previousAnswers.query, "impressions", 5);
  assert.deepEqual(compared.map((q) => [q.query, q.impressions, q.previous?.impressions ?? null]), [["emdash", 90, null], ["emdash plugin", 60, 30]]);
  assert.deepEqual(compareQueries(answers.query, previousAnswers.query, "clicks", 1).map((q) => q.query), ["emdash plugin"]);
  assert.deepEqual(queryBody({ from: "a", to: "b", dimensions: [], regex: null, rowLimit: 1 }), { startDate: "a", endDate: "b", type: "web", dataState: "all", rowLimit: 1 });
  assert.equal(
    searchConsoleUrl({ siteUrl: "sc-domain:example.com", page: { host: "example.com", path: "/posts/a" } }),
    "https://search.google.com/search-console/performance/search-analytics?resource_id=sc-domain%3Aexample.com&page=!https%3A%2F%2Fexample.com%2Fposts%2Fa",
  );
  assert.equal(
    searchConsoleUrl({ siteUrl: "sc-domain:example.com", page: { host: null, path: "/posts/a" }, days: 28, linkPeriod: true }),
    "https://search.google.com/search-console/performance/search-analytics?resource_id=sc-domain%3Aexample.com&page=*%2Fposts%2Fa&num_of_days=28",
  );
});

test("the assertion is a JWT signed with the service account key", async () => {
  const jwt = await signAssertion({ clientEmail: "reader@project.iam.gserviceaccount.com", privateKey: pem }, NOW);
  const [header, claims, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
  const c = JSON.parse(Buffer.from(claims, "base64url"));
  assert.equal(c.iss, "reader@project.iam.gserviceaccount.com");
  assert.equal(c.scope, "https://www.googleapis.com/auth/webmasters.readonly");
  assert.equal(c.aud, "https://oauth2.googleapis.com/token");
  assert.equal(c.exp - c.iat, 3600);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${header}.${claims}`));
  assert.ok(ok);
});

test("Page_Stats signs in, filters one page and shapes the answer", async () => {
  const plugin = createPlugin({}, deps);
  const { ctx, calls } = makeCtx({ url: "/posts/hello/", days: 7, top: 5 }, { settings: configured });
  const stats = await route(plugin, "page-stats")(ctx);
  assert.equal(stats.ok, true, JSON.stringify(stats));
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/token");
  assert.equal(calls[0].form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const api = calls.slice(1);
  assert.equal(api.length, 5);
  assert.equal(api[0].url, "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
  assert.equal(api[0].init.headers.authorization, "Bearer ya29.test");
  assert.deepEqual(api.map((c) => [c.body.startDate, c.body.endDate]), [
    ["2026-12-12", yesterday],
    ["2026-12-12", yesterday],
    ["2026-12-05", "2026-12-11"],
    ["2026-12-12", yesterday],
    ["2026-12-12", yesterday],
  ]);
  for (const call of api) {
    assert.equal(call.body.dataState, "all");
    assert.deepEqual(call.body.dimensionFilterGroups, [{ filters: [{ dimension: "page", operator: "includingRegex", expression: "^https?://example\\.com/posts/hello/?$" }] }]);
  }
  assert.equal(stats.host, "example.com", "a bare path uses the domain property's domain");
  assert.equal(stats.clicks, 12);
  assert.equal(stats.impressions, 340);
  assert.equal(stats.ctr, 0.0353);
  assert.equal(stats.position, 8.5);
  assert.equal(stats.daily.length, 7);
  assert.deepEqual(stats.daily.at(-1), { date: yesterday, clicks: 3, impressions: 40, ctr: 0.075, position: 6.2 });
  assert.deepEqual(stats.daily[0], { date: "2026-12-12", clicks: 0, impressions: 0, ctr: 0, position: 0 });
  assert.deepEqual(stats.queries[0], { query: "emdash plugin", clicks: 5, impressions: 60, ctr: 0.0833, position: 3.1 });
  assert.deepEqual(stats.period, { start: "2026-12-12", end: yesterday, days: 7, timeZone: "America/Los_Angeles" });
  assert.deepEqual(stats.previousPeriod, { start: "2026-12-05", end: "2026-12-11", days: 7, timeZone: "America/Los_Angeles" });
  assert.equal(stats.path, "/posts/hello/");
  assert.equal(stats.url, "https://example.com/posts/hello/");
  assert.deepEqual(stats.metrics.map((m) => [m.name, m.value, m.previous, m.change]), [
    ["clicks", 12, 6, 6],
    ["impressions", 340, 200, 140],
    ["ctr", 0.0353, 0.03, 0.0053],
    ["position", 8.5, 10.2, -1.7],
  ]);
  assert.deepEqual(stats.links, [{ label: "Search Console で開く", url: stats.searchConsoleUrl }]);
  assert.equal(stats.cached, false);
  assert.equal(stats.fetchedAt, new Date(NOW).toISOString());
  assert.equal(stats.countries[0].country, "JPN");
  assert.match(stats.searchConsoleUrl, /page=!https%3A%2F%2Fexample\.com%2Fposts%2Fhello%2F$/);
});

test("Page_Stats resolves an entry and reuses the access token", async () => {
  const plugin = createPlugin({ siteUrl: "sc-domain:example.com" }, { env: { GOOGLE_SERVICE_ACCOUNT_KEY: keyJson }, now: () => NOW });
  const first = makeCtx({ collection: "posts", id: "1" });
  assert.equal((await route(plugin, "page-stats")(first.ctx)).ok, true);
  const second = makeCtx({ collection: "posts", id: "1", top: 0 });
  const stats = await route(plugin, "page-stats")(second.ctx);
  assert.equal(stats.ok, true);
  assert.deepEqual(stats.queries, []);
  assert.equal(second.calls.filter((c) => c.url.includes("oauth2")).length, 0, "token is cached in memory");
});

test("Site_Stats counts the whole property, or one host", async () => {
  const plugin = createPlugin({}, deps);
  const whole = makeCtx({ days: 28 }, { settings: configured });
  const stats = await route(plugin, "site-stats")(whole.ctx);
  assert.equal(stats.ok, true, JSON.stringify(stats));
  assert.equal(stats.host, null);
  assert.equal(stats.daily.length, 28);
  assert.equal(stats.pages.length, 2);
  assert.equal(stats.devices[0].device, "mobile");
  assert.equal(whole.calls.filter((c) => c.body).length, 7);
  assert.equal(stats.period.start, "2026-11-21");
  assert.equal(stats.previousPeriod.end, "2026-11-20");
  assert.equal(stats.metrics[0].previous, 6);
  assert.ok(whole.calls.filter((c) => c.body).every((c) => !c.body.dimensionFilterGroups));
  assert.equal(stats.searchConsoleUrl, "https://search.google.com/search-console/performance/search-analytics?resource_id=sc-domain%3Aexample.com");

  const one = makeCtx({}, { settings: { ...configured, hostname: "Example.com" } });
  const hosted = await route(plugin, "site-stats")(one.ctx);
  assert.equal(hosted.host, "example.com");
  assert.ok(one.calls.filter((c) => c.body).every((c) => c.body.dimensionFilterGroups[0].filters[0].expression === "^https?://example\\.com(/|$)"));
});

test("failures come back as ok: false", async () => {
  const plugin = createPlugin({}, deps);
  const missing = await route(plugin, "site-stats")(makeCtx({}).ctx);
  assert.equal(missing.error, "NOT_CONFIGURED");
  assert.match(missing.message, /GOOGLE_SERVICE_ACCOUNT_KEY/);

  const bad = await route(plugin, "site-stats")(makeCtx({}, { settings: { ...configured, serviceAccountKey: "not json" } }).ctx);
  assert.equal(bad.error, "NOT_CONFIGURED");

  const refused = await route(createPlugin({}, deps), "site-stats")(makeCtx({}, { settings: configured, tokenStatus: 400 }).ctx);
  assert.equal(refused.error, "AUTH_ERROR");
  assert.match(refused.message, /Invalid JWT Signature/);

  const forbidden = await route(createPlugin({}, deps), "page-stats")(makeCtx({ url: "/posts/a" }, { settings: configured, apiStatus: 403 }).ctx);
  assert.equal(forbidden.error, "AUTH_ERROR");
  assert.match(forbidden.message, /reader@project\.iam\.gserviceaccount\.com as a user/);

  const limited = await route(createPlugin({}, deps), "page-stats")(makeCtx({ url: "/posts/a" }, { settings: configured, apiStatus: 429 }).ctx);
  assert.equal(limited.error, "RATE_LIMITED");
  const broken = await route(createPlugin({}, deps), "page-stats")(makeCtx({ url: "/posts/a" }, { settings: configured, apiStatus: 500 }).ctx);
  assert.equal(broken.error, "UPSTREAM_ERROR");
  const typo = await route(plugin, "page-stats")(makeCtx({ url: "posts/a" }, { settings: configured }).ctx);
  assert.equal(typo.error, "INVALID_INPUT");

  const invalid = await route(plugin, "page-stats")(makeCtx({ days: 7 }, { settings: configured }).ctx);
  assert.equal(invalid.error, "INVALID_INPUT");

  const noUrl = await route(plugin, "page-stats")(makeCtx({ collection: "posts", id: "1" }, { settings: configured, publicUrl: null }).ctx);
  assert.equal(noUrl.error, "NO_PUBLIC_URL");
});

test("admin page, drill-down, widget and editor panel", async () => {
  const plugin = createPlugin({}, deps);
  const admin = route(plugin, "admin");

  const page = await admin(makeCtx({ type: "page_load", page: "/" }, { settings: configured }).ctx);
  assert.equal(page.blocks[0].text, "Search Console");
  const stats = page.blocks.find((b) => b.type === "stats");
  assert.deepEqual(stats.items.map((i) => i.label), ["クリック数", "表示回数", "クリック率", "平均掲載順位"]);
  assert.deepEqual(stats.items.map((i) => i.value), ["12", "340", "3.5%", "8.5"]);
  assert.equal(stats.items[0].description, "前期間 6（+100.0%）");
  assert.equal(stats.items[3].trend, "up", "a smaller position is better");
  const pages = page.blocks.find((b) => b.page_action_id === "pages");
  assert.equal(pages.rows[0].name, "/posts/a");
  assert.equal(pages.rows[1].name, "dojo.example.com/posts/b");
  assert.deepEqual(pages.rows[0].open.value, { target: "https://example.com/posts/a", days: 28 });
  assert.ok(page.blocks.some((b) => b.type === "form"));

  const drill = await admin(makeCtx({ type: "block_action", action_id: "page", value: { target: "https://example.com/posts/a", days: 90 } }, { settings: configured }).ctx);
  assert.ok(drill.blocks.some((b) => b.page_action_id === "queries"));
  const link = drill.blocks.at(-1).elements[0];
  assert.equal(link.label, "Search Console で開く");
  assert.match(link.target.url, /page=!https%3A%2F%2Fexample\.com%2Fposts%2Fa$/);

  const widget = await admin(makeCtx({ type: "page_load", page: "widget:overview" }, { settings: configured }).ctx);
  assert.equal(widget.blocks[0].items.length, 2);
  assert.equal(widget.blocks.at(-1).elements[0].target.kind, "plugin-page");

  const notSet = await admin(makeCtx({ type: "page_load", page: "/" }).ctx);
  assert.equal(notSet.blocks[1].type, "banner");

  const panel = await route(plugin, "editor-panel")(makeCtx({ type: "page_load" }, { settings: configured, ui: { entry: { collection: "posts", id: "1" } } }).ctx);
  assert.equal(panel.blocks[0].type, "actions");
  assert.equal(panel.blocks.find((b) => b.type === "stats").items.length, 4);
  const queries = panel.blocks.find((b) => b.page_action_id === "page_queries");
  assert.deepEqual(queries.columns.map((c) => c.key), ["query", "impressions", "impressionsChange", "clicks", "position", "positionChange"]);
  assert.deepEqual(queries.rows, [
    { query: "emdash", impressions: 90, impressionsChange: "新規", clicks: 1, position: "12.4", positionChange: "-" },
    { query: "emdash plugin", impressions: 60, impressionsChange: "+30", clicks: 5, position: "3.1", positionChange: "↑1.9" },
  ]);

  const unpublished = await route(plugin, "editor-panel")(makeCtx({ type: "page_load" }, { settings: configured, publicUrl: null, ui: { entry: { collection: "posts", id: "1" } } }).ctx);
  assert.match(unpublished.blocks[0].text, /公開すると/);
});

test("plugin descriptor", () => {
  const plugin = createPlugin();
  assert.deepEqual(plugin.allowedHosts, ["oauth2.googleapis.com", "searchconsole.googleapis.com"]);
  assert.deepEqual(Object.keys(plugin.mcp.tools), ["Site_Stats", "Page_Stats", "Page_Queries"]);
  assert.deepEqual(plugin.admin.settingsSchema.cacheMinutes, { type: "number", label: "キャッシュする時間（分）", description: plugin.admin.settingsSchema.cacheMinutes.description, default: 10, min: 0, max: 60 });
  for (const r of Object.values(plugin.routes)) assert.equal(r.permission, "content:read_drafts");
});

test("Page_Queries compares each query with the previous period", async () => {
  const plugin = createPlugin({}, deps);
  const { ctx, calls } = makeCtx({ url: "https://example.com/posts/hello", days: 7, limit: 5 }, { settings: configured });
  const out = await route(plugin, "page-queries")(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  const api = calls.filter((c) => c.body);
  assert.deepEqual(api.map((c) => [c.body.dimensions ?? [], c.body.rowLimit, c.body.endDate]), [
    [[], 1, yesterday],
    [[], 1, "2026-12-11"],
    [["query"], 250, yesterday],
    [["query"], 250, "2026-12-11"],
  ]);
  assert.equal(out.sort, "impressions");
  assert.deepEqual(out.queries, [
    { query: "emdash", clicks: 1, impressions: 90, ctr: 0.0111, position: 12.4, previous: null },
    { query: "emdash plugin", clicks: 5, impressions: 60, ctr: 0.0833, position: 3.1, previous: { clicks: 2, impressions: 30, ctr: 0.0667, position: 5 } },
  ]);
  assert.equal(out.metrics[1].previous, 200);
  assert.equal(out.path, "/posts/hello");

  const byClicks = makeCtx({ url: "/posts/hello", limit: 1, sort: "clicks" }, { settings: configured });
  const clicks = await route(plugin, "page-queries")(byClicks.ctx);
  assert.deepEqual(clicks.queries.map((q) => q.query), ["emdash plugin"]);
  assert.equal(byClicks.calls.filter((c) => c.body)[2].body.rowLimit, 1);

  const tooMany = await route(plugin, "page-queries")(makeCtx({ url: "/posts/hello", limit: 101 }, { settings: configured }).ctx);
  assert.equal(tooMany.error, "INVALID_INPUT");
});

test("answers are cached in memory for cacheMinutes; failures and other keys are not", async () => {
  let now = NOW;
  const plugin = createPlugin({}, { env: {}, now: () => now });
  const first = makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured });
  assert.equal((await route(plugin, "page-stats")(first.ctx)).cached, false);

  now += 5 * 60_000;
  const second = makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured });
  const hit = await route(plugin, "page-stats")(second.ctx);
  assert.equal(hit.cached, true);
  assert.equal(hit.fetchedAt, new Date(NOW).toISOString());
  assert.equal(second.calls.length, 0);

  const other = makeCtx({ url: "/posts/hello", days: 28 }, { settings: configured });
  assert.equal((await route(plugin, "page-stats")(other.ctx)).cached, false);

  now += 6 * 60_000;
  assert.equal((await route(plugin, "page-stats")(makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured }).ctx)).cached, false);

  const off = createPlugin({ cacheMinutes: 0 }, deps);
  await route(off, "page-stats")(makeCtx({ url: "/" }, { settings: configured }).ctx);
  const again = makeCtx({ url: "/" }, { settings: configured });
  assert.equal((await route(off, "page-stats")(again.ctx)).cached, false);
  assert.ok(again.calls.some((c) => c.body));

  const failing = createPlugin({}, deps);
  assert.equal((await route(failing, "page-stats")(makeCtx({ url: "/" }, { settings: configured, apiStatus: 500 }).ctx)).ok, false);
  const retry = await route(failing, "page-stats")(makeCtx({ url: "/" }, { settings: configured }).ctx);
  assert.equal(retry.ok, true);
  assert.equal(retry.cached, false);
});

test("No comparison when the previous period reaches past 16 months of data", async () => {
  assert.equal(historyStart(NOW), "2025-08-19");
  assert.equal(hasPreviousData(240, NOW), true);
  assert.equal(hasPreviousData(245, NOW), false);

  const plugin = createPlugin({}, deps);
  const long = makeCtx({ days: 300 }, { settings: configured });
  const stats = await route(plugin, "site-stats")(long.ctx);
  assert.equal(stats.ok, true, JSON.stringify(stats));
  assert.equal(long.calls.filter((c) => c.body).length, 6, "the previous period is not asked for");
  assert.equal(stats.previousPeriod, null);
  assert.ok(stats.metrics.every((m) => m.previous === null && m.change === null));
});
