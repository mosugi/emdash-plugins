// Checks Site_Stats, Page_Stats, the service account sign-in, the admin page, the dashboard widget and the editor panel against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

const mod = await import(new URL("../dist/index.js", import.meta.url).href);
const { createPlugin, clearTokenCache, dateList, dateRanges, duration, normalizePropertyId, parseServiceAccountKey, parseTarget, pathVariants, reportUrl } = mod;

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const keyJson = JSON.stringify({ type: "service_account", client_email: "reader@proj.iam.gserviceaccount.com", private_key: pem, token_uri: "https://oauth2.googleapis.com/token" });
const configured = { propertyId: "123456789", serviceAccountKey: keyJson };

// 2026-12-19 10:00 UTC = 19:00 in Tokyo.
const NOW = Date.parse("2026-12-19T10:00:00Z");
const deps = (env = {}) => ({ env, now: () => NOW });

const row = (dims, mets) => ({ dimensionValues: dims.map((value) => ({ value })), metricValues: mets.map((v) => ({ value: String(v) })) });
const meta = { metadata: { timeZone: "Asia/Tokyo", currencyCode: "JPY" } };

/** Answers a batchRunReports request by looking at each report's dimensions. */
function answer(requests, { thresholded = false } = {}) {
  return {
    reports: requests.map((r) => {
      const dims = (r.dimensions ?? []).map((d) => d.name).join(",");
      const metadata = { ...meta.metadata, ...(thresholded ? { subjectToThresholding: true } : {}) };
      switch (dims) {
        case "":
          if (r.dateRanges[0].endDate !== "yesterday") return r.metrics.length === 3 ? { rows: [row([], [60, 20, 600])], metadata } : { rows: [row([], [400, 100, 200, 0.5, 5000])], metadata };
          return r.metrics.length === 3 ? { rows: [row([], [120, 40, 2400])], metadata } : { rows: [row([], [500, 200, 260, 0.6123, 12000])], metadata };
        case "date":
          return { rows: [row(["20261218"], [30, 10]), row(["20261217"], [20, 8])], metadata };
        case "hostName,pagePath":
          return { rows: [row(["example.com", "/"], [200, 90, 1800]), row(["blog.example.com", "/posts/a"], [50, 20, 1300])], metadata };
        case "sessionSourceMedium":
          return { rows: [row(["google / organic"], [70]), row(["(direct) / (none)"], [30])], metadata };
        case "country":
          return { rows: [row(["Japan"], [100])], metadata };
        case "deviceCategory":
          return { rows: [row(["desktop"], [300])], metadata };
        case "browser":
          return { rows: [row(["Chrome"], [250])], metadata };
        default:
          return { metadata };
      }
    }),
  };
}

function makeCtx(input, { settings = {}, publicUrl = "https://example.com/posts/hello", ui, fail, thresholded, realtimeFails } = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const ctx = {
    input,
    ui,
    log: { info() {}, warn() {} },
    settings: { get: async (key) => settings[key] ?? null },
    http: {
      fetch: async (url, init) => {
        const call = { url, init };
        calls.push(call);
        if (url === "https://oauth2.googleapis.com/token") {
          call.form = new URLSearchParams(init.body);
          if (fail === "auth") return json({ error: "invalid_grant", error_description: "Invalid JWT Signature." }, 400);
          return json({ access_token: "ya29.test", expires_in: 3599, token_type: "Bearer" });
        }
        call.body = JSON.parse(init.body);
        if (url.endsWith(":runRealtimeReport")) {
          if (realtimeFails) return json({ error: { code: 500, message: "boom" } }, 500);
          return json({ rows: [row([], [3])] });
        }
        if (fail === "permission") return json({ error: { code: 403, message: "User does not have sufficient permissions for this property.", status: "PERMISSION_DENIED" } }, 403);
        if (fail === "disabled") return json({ error: { code: 403, message: "Google Analytics Data API has not been used in project 1 before or it is disabled.", status: "PERMISSION_DENIED" } }, 403);
        return json(answer(call.body.requests, { thresholded }));
      },
    },
    content: { getPublicUrl: async () => publicUrl },
  };
  return { ctx, calls, reports: () => calls.filter((c) => c.url.endsWith(":batchRunReports")) };
}

test("helpers parse targets, property IDs, keys and dates", () => {
  assert.deepEqual(parseTarget("https://Example.com/posts/a?x=1#y"), { host: "example.com", path: "/posts/a" });
  assert.deepEqual(parseTarget("/posts/a?x=1", "example.com"), { host: "example.com", path: "/posts/a" });
  assert.equal(parseTarget("posts/a"), null);
  assert.deepEqual(pathVariants("/posts/a/"), ["/posts/a", "/posts/a/"]);
  assert.equal(normalizePropertyId("properties/42"), "42");
  assert.equal(normalizePropertyId("p42"), "42");
  assert.equal(normalizePropertyId("G-ABC123"), null);
  assert.equal(parseServiceAccountKey("{").error, "NOT_CONFIGURED");
  assert.equal(parseServiceAccountKey('{"client_email":"a"}').error, "NOT_CONFIGURED");
  assert.equal(parseServiceAccountKey(keyJson).client_email, "reader@proj.iam.gserviceaccount.com");
  assert.deepEqual(dateList(3, "Asia/Tokyo", Date.parse("2026-12-19T16:00:00Z")), ["2026-12-17", "2026-12-18", "2026-12-19"]);
  assert.deepEqual(dateList(2, "UTC", Date.parse("2026-12-19T16:00:00Z")), ["2026-12-17", "2026-12-18"]);
  assert.deepEqual(dateRanges(7), { period: { startDate: "7daysAgo", endDate: "yesterday" }, previous: { startDate: "14daysAgo", endDate: "8daysAgo" } });
  assert.equal(duration(83), "1分23秒");
  assert.equal(duration(9), "9秒");
});

test("the service account signs a valid RS256 assertion and the token is reused", async () => {
  clearTokenCache();
  const plugin = createPlugin({}, deps());
  const a = makeCtx({ url: "/posts/hello" }, { settings: configured });
  const out = await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  const tokenCall = a.calls[0];
  assert.equal(tokenCall.url, "https://oauth2.googleapis.com/token");
  assert.equal(tokenCall.form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [h, c, s] = tokenCall.form.get("assertion").split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(c, "base64url"));
  assert.equal(claims.iss, "reader@proj.iam.gserviceaccount.com");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/analytics.readonly");
  assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), createPublicKey(privateKey), Buffer.from(s, "base64url")));
  assert.equal(a.reports()[0].init.headers.authorization, "Bearer ya29.test");

  const b = makeCtx({ url: "/posts/hello" }, { settings: configured });
  await plugin.routes["page-stats"].handler(b.ctx);
  assert.ok(!b.calls.some((call) => call.url.includes("oauth2")));
});

test("Page_Stats asks for one page and shapes the answer", async () => {
  clearTokenCache();
  const plugin = createPlugin({}, deps());
  const { ctx, reports } = makeCtx({ url: "https://example.com/posts/hello/", days: 7, top: 5 }, { settings: configured });
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.views, 120);
  assert.equal(out.activeUsers, 40);
  assert.equal(out.engagementSecondsPerUser, 60);
  assert.equal(out.host, "example.com");
  assert.equal(out.path, "/posts/hello/");
  assert.equal(out.timeZone, "Asia/Tokyo");
  assert.equal(out.from, "2026-12-12");
  assert.equal(out.to, "2026-12-18");
  assert.deepEqual(out.period, { start: "2026-12-12", end: "2026-12-18", days: 7, timeZone: "Asia/Tokyo" });
  assert.deepEqual(out.previousPeriod, { start: "2026-12-05", end: "2026-12-11", days: 7, timeZone: "Asia/Tokyo" });
  assert.equal(out.url, "https://example.com/posts/hello/");
  assert.deepEqual(out.metrics.map((m) => [m.name, m.unit, m.value, m.previous, m.change, m.changeRate]), [
    ["views", "count", 120, 60, 60, 1],
    ["activeUsers", "count", 40, 20, 20, 1],
    ["engagementSecondsPerUser", "seconds", 60, 30, 30, 1],
  ]);
  assert.deepEqual(out.links, [{ label: "GA4 で開く", url: out.reportUrl }]);
  assert.equal(out.cached, false);
  assert.equal(out.fetchedAt, new Date(NOW).toISOString());
  assert.equal(out.daily.length, 7);
  assert.deepEqual(out.daily.at(-1), { date: "2026-12-18", views: 30, activeUsers: 10 });
  assert.deepEqual(out.daily.at(-2), { date: "2026-12-17", views: 20, activeUsers: 8 });
  assert.equal(out.daily[0].views, 0);
  assert.deepEqual(out.sources, [{ source: "google / organic", views: 70 }, { source: "(direct) / (none)", views: 30 }]);
  assert.deepEqual(out.countries, [{ country: "Japan", views: 100 }]);
  assert.equal(out.thresholded, false);

  const call = reports()[0];
  assert.equal(call.url, "https://analyticsdata.googleapis.com/v1beta/properties/123456789:batchRunReports");
  const requests = call.body.requests;
  assert.equal(requests.length, 5);
  assert.deepEqual(requests[0].dateRanges, [{ startDate: "7daysAgo", endDate: "yesterday" }]);
  assert.deepEqual(requests[4].dateRanges, [{ startDate: "14daysAgo", endDate: "8daysAgo" }]);
  assert.deepEqual(requests[4].dimensionFilter, requests[0].dimensionFilter);
  const parts = requests[0].dimensionFilter.andGroup.expressions.map((e) => e.filter);
  assert.deepEqual(parts[0], { fieldName: "hostName", stringFilter: { matchType: "EXACT", value: "example.com", caseSensitive: false } });
  assert.deepEqual(parts[1].inListFilter.values, ["/posts/hello", "/posts/hello/"]);
  assert.equal(requests[2].limit, 5);
  assert.equal(requests[2].dimensions[0].name, "sessionSourceMedium");
});

test("a path uses the configured hostname, or every host without one", async () => {
  const plugin = createPlugin({ hostname: "Blog.example.com" }, deps());
  const a = makeCtx({ url: "/posts/a" }, { settings: configured });
  await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(a.reports()[0].body.requests[0].dimensionFilter.andGroup.expressions[0].filter.stringFilter.value, "blog.example.com");

  const bare = createPlugin({}, deps());
  const b = makeCtx({ url: "/posts/a" }, { settings: configured });
  const out = await bare.routes["page-stats"].handler(b.ctx);
  assert.equal(out.host, null);
  assert.equal(b.reports()[0].body.requests[0].dimensionFilter.filter.fieldName, "pagePath");
});

test("settings win over options, and the key can come from a Workers secret", async () => {
  clearTokenCache();
  const plugin = createPlugin({ propertyId: "111" }, deps({ GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY: keyJson }));
  const a = makeCtx({ url: "/" }, { settings: { propertyId: "properties/222" } });
  const out = await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.match(a.reports()[0].url, /properties\/222:/);

  const b = makeCtx({ url: "/" });
  b.ctx.settings.get = async (key) => {
    if (key === "serviceAccountKey") throw new Error("no key");
    return null;
  };
  assert.equal((await plugin.routes["page-stats"].handler(b.ctx)).ok, true);
  assert.match(b.reports()[0].url, /properties\/111:/);
});

test("missing configuration, a broken key and bad input fail without calling Google", async () => {
  const plugin = createPlugin({}, deps());
  const a = makeCtx({ url: "/" });
  const out = await plugin.routes["page-stats"].handler(a.ctx);
  assert.equal(out.error, "NOT_CONFIGURED");
  assert.match(out.message, /property ID .* and service account key/);
  assert.equal(a.calls.length, 0);

  const b = makeCtx({ url: "/" }, { settings: { propertyId: "1", serviceAccountKey: "not json" } });
  assert.equal((await plugin.routes["page-stats"].handler(b.ctx)).error, "NOT_CONFIGURED");
  assert.equal(b.calls.length, 0);

  const c = makeCtx({ days: 7 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(c.ctx)).error, "INVALID_INPUT");
  const d = makeCtx({ url: "/", days: 400 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(d.ctx)).error, "INVALID_INPUT");
});

test("an entry uses its public URL; unpublished entries have none", async () => {
  const plugin = createPlugin({}, deps());
  const a = makeCtx({ collection: "posts", id: "E1" }, { settings: configured, publicUrl: "https://example.com/posts/e1" });
  assert.equal((await plugin.routes["page-stats"].handler(a.ctx)).path, "/posts/e1");
  const b = makeCtx({ collection: "posts", id: "E2" }, { settings: configured, publicUrl: null });
  assert.equal((await plugin.routes["page-stats"].handler(b.ctx)).error, "NO_PUBLIC_URL");
});

test("Google errors are passed on with a hint", async () => {
  clearTokenCache();
  const plugin = createPlugin({}, deps());
  const denied = await plugin.routes["page-stats"].handler(makeCtx({ url: "/" }, { settings: configured, fail: "permission" }).ctx);
  assert.equal(denied.error, "AUTH_ERROR");
  assert.match(denied.message, /sufficient permissions/);
  assert.match(denied.message, /reader@proj\.iam\.gserviceaccount\.com .*Viewer/);

  const disabled = await plugin.routes["page-stats"].handler(makeCtx({ url: "/" }, { settings: configured, fail: "disabled" }).ctx);
  assert.match(disabled.message, /Enable the Google Analytics Data API/);

  clearTokenCache();
  const auth = await plugin.routes["page-stats"].handler(makeCtx({ url: "/" }, { settings: configured, fail: "auth" }).ctx);
  assert.equal(auth.error, "AUTH_ERROR");
  assert.match(auth.message, /Invalid JWT Signature/);
});

test("Site_Stats returns the site overview as JSON", async () => {
  clearTokenCache();
  const plugin = createPlugin({}, deps());
  assert.deepEqual(Object.keys(plugin.mcp.tools).sort(), ["Page_Stats", "Site_Stats"]);
  const { ctx, calls, reports } = makeCtx({ days: 7, top: 3 }, { settings: configured });
  const out = await plugin.routes["site-stats"].handler(ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(calls.filter((c) => c.url.includes("oauth2")).length, 1);
  assert.equal(reports().length, 2);
  assert.deepEqual(reports().map((r) => r.body.requests.length), [5, 3]);
  assert.deepEqual(reports()[1].body.requests[2].dateRanges, [{ startDate: "14daysAgo", endDate: "8daysAgo" }]);
  assert.ok(reports().every((r) => r.body.requests.every((q) => !q.dimensionFilter)));
  assert.equal(reports()[0].body.requests[2].limit, 3);
  assert.equal(out.views, 500);
  assert.equal(out.sessions, 260);
  assert.equal(out.engagementRate, 0.612);
  assert.equal(out.engagementSecondsPerUser, 60);
  assert.equal(out.realtimeActiveUsers, 3);
  assert.deepEqual(out.metrics.map((m) => [m.name, m.value, m.previous]), [
    ["views", 500, 400],
    ["activeUsers", 200, 100],
    ["sessions", 260, 200],
    ["engagementRate", 0.612, 0.5],
    ["engagementSecondsPerUser", 60, 50],
  ]);
  assert.deepEqual(out.pages[1], { host: "blog.example.com", path: "/posts/a", views: 50, activeUsers: 20, engagementSecondsPerUser: 65 });
  assert.deepEqual(out.devices, [{ device: "desktop", views: 300 }]);
  assert.deepEqual(out.browsers, [{ browser: "Chrome", views: 250 }]);
  assert.equal(out.reportUrl, "https://analytics.google.com/analytics/web/#/p123456789/reports/explorer?r=all-pages-and-screens");

  const defaults = makeCtx({}, { settings: configured });
  assert.equal((await plugin.routes["site-stats"].handler(defaults.ctx)).days, 28);
  const bad = makeCtx({ days: 400 }, { settings: configured });
  assert.equal((await plugin.routes["site-stats"].handler(bad.ctx)).error, "INVALID_INPUT");
  assert.equal(bad.calls.length, 0);
});

test("a failed realtime report leaves realtimeActiveUsers null and the rest intact", async () => {
  const plugin = createPlugin({ hostname: "example.com" }, deps());
  const { ctx, reports } = makeCtx({}, { settings: configured, realtimeFails: true, thresholded: true });
  const out = await plugin.routes["site-stats"].handler(ctx);
  assert.equal(out.ok, true);
  assert.equal(out.realtimeActiveUsers, null);
  assert.equal(out.thresholded, true);
  assert.equal(reports()[0].body.requests[0].dimensionFilter.filter.fieldName, "hostName");
});

test("admin page opens on the site overview for 28 days", async () => {
  const plugin = createPlugin({}, deps());
  const { ctx, reports } = makeCtx({ type: "page_load", page: "/" }, { settings: configured });
  const out = await plugin.routes.admin.handler(ctx);
  assert.deepEqual(reports()[0].body.requests[0].dateRanges, [{ startDate: "28daysAgo", endDate: "yesterday" }]);
  const stats = out.blocks.find((b) => b.type === "stats");
  assert.deepEqual(stats.items.map((i) => i.value), ["500", "200", "260", "61.2%", "1分0秒", "3"]);
  const pages = out.blocks.find((b) => b.page_action_id === "pages");
  assert.deepEqual(pages.rows.map((r) => r.page), ["example.com/", "blog.example.com/posts/a"]);
  assert.deepEqual(pages.rows[1].open.value, { target: "https://blog.example.com/posts/a", days: 28 });
  const tables = out.blocks.filter((b) => b.type === "columns").flatMap((b) => b.columns.flat()).map((t) => t.page_action_id);
  assert.deepEqual(tables, ["sources", "countries", "devices", "browsers"]);
  assert.ok(out.blocks.some((b) => b.type === "form"));
  const link = out.blocks.flatMap((b) => (b.type === "actions" ? b.elements : [])).find((e) => e.type === "link");
  assert.equal(link.label, "GA4 で開く");
});

test("period buttons and a drill-down to one page", async () => {
  const plugin = createPlugin({}, deps());
  const period = makeCtx({ type: "block_action", action_id: "site_period", value: 7 }, { settings: configured });
  const out = await plugin.routes.admin.handler(period.ctx);
  assert.equal(period.reports()[0].body.requests[0].dateRanges[0].startDate, "7daysAgo");
  assert.equal(out.blocks.find((b) => b.type === "actions").elements.find((e) => e.style === "primary").value, 7);

  const drill = makeCtx({ type: "block_action", action_id: "page", value: { target: "https://blog.example.com/posts/a", days: 90 } }, { settings: configured });
  const shown = await plugin.routes.admin.handler(drill.ctx);
  const filter = drill.reports()[0].body.requests[0].dimensionFilter.andGroup.expressions.map((e) => e.filter);
  assert.equal(filter[0].stringFilter.value, "blog.example.com");
  assert.ok(filter[1].inListFilter.values.includes("/posts/a"));
  assert.equal(drill.reports()[0].body.requests[0].dateRanges[0].startDate, "90daysAgo");
  assert.deepEqual(shown.blocks.find((b) => b.type === "stats").items.map((i) => i.value), ["120", "40", "1分0秒"]);
  assert.equal(shown.blocks.filter((b) => b.type === "table").length, 2);

  const typed = makeCtx({ type: "form_submit", action_id: "show", values: { target: "/posts/hello", days: "28" } }, { settings: configured });
  const typedOut = await plugin.routes.admin.handler(typed.ctx);
  const link = typedOut.blocks.flatMap((b) => (b.type === "actions" ? b.elements : [])).find((e) => e.type === "link");
  assert.equal(link.target.url, reportUrl("123456789", "/posts/hello"));
});

test("the GA4 report link searches for the page's last path segment", () => {
  assert.equal(
    reportUrl("42", "/posts/emdash-official-plugins/"),
    "https://analytics.google.com/analytics/web/#/p42/reports/explorer?params=_u..nav%3Dmaui%26_r.explorerCard..filterTerm%3Demdash-official-plugins&r=all-pages-and-screens",
  );
  assert.match(reportUrl("42", "/posts/日本語"), /filterTerm%3D%25E6%2597%25A5/);
  assert.equal(reportUrl("42", "/"), "https://analytics.google.com/analytics/web/#/p42/reports/explorer?r=all-pages-and-screens");
});

test("admin page and widget ask for settings when unconfigured", async () => {
  const plugin = createPlugin({}, deps());
  const { ctx, calls } = makeCtx({ type: "page_load", page: "/" });
  const out = await plugin.routes.admin.handler(ctx);
  assert.equal(calls.length, 0);
  assert.equal(out.blocks.find((b) => b.type === "banner").title, "設定が必要です");
  const widget = await plugin.routes.admin.handler(makeCtx({ type: "page_load", page: "widget:overview" }).ctx);
  assert.equal(widget.blocks[0].type, "banner");
});

test("dashboard widget shows the last 7 days and the top pages", async () => {
  const plugin = createPlugin({}, deps());
  assert.deepEqual(plugin.admin.widgets.map((w) => w.id), ["overview"]);
  const { ctx, reports } = makeCtx({ type: "page_load", page: "widget:overview" }, { settings: configured });
  const out = await plugin.routes.admin.handler(ctx);
  assert.equal(reports()[0].body.requests[0].dateRanges[0].startDate, "7daysAgo");
  assert.equal(reports()[0].body.requests[2].limit, 5);
  assert.deepEqual(out.blocks.map((b) => b.type), ["stats", "chart", "table", "actions"]);
  assert.deepEqual(out.blocks[2].columns.map((c) => c.key), ["page", "views"]);
  assert.deepEqual(out.blocks[3].elements[0].target, { kind: "plugin-page", path: "/" });
});

test("editor panel shows the entry's stats, and waits for a saved, published entry", async () => {
  const plugin = createPlugin({}, deps());
  const unsaved = await plugin.routes["editor-panel"].handler(makeCtx({}, { settings: configured }).ctx);
  assert.equal(unsaved.blocks[0].type, "context");

  const ui = { surface: "content-editor-panel", entry: { collection: "posts", id: "E1" } };
  const draft = await plugin.routes["editor-panel"].handler(makeCtx({}, { settings: configured, ui, publicUrl: null }).ctx);
  assert.match(draft.blocks[0].text, /公開/);

  const { ctx, reports } = makeCtx({ type: "block_action", action_id: "period", value: 7 }, { settings: configured, ui });
  const panel = await plugin.routes["editor-panel"].handler(ctx);
  assert.ok(panel.blocks.some((b) => b.type === "stats"));
  assert.equal(reports()[0].body.requests[0].dateRanges[0].startDate, "7daysAgo");
  assert.equal(panel.blocks.filter((b) => b.type === "table").length, 1);
});

test("answers are cached in memory for cacheMinutes; failures and other keys are not", async () => {
  clearTokenCache();
  let now = NOW;
  const plugin = createPlugin({}, { env: {}, now: () => now });
  const first = makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured });
  const a = await plugin.routes["page-stats"].handler(first.ctx);
  assert.equal(a.cached, false);
  assert.equal(first.reports().length, 1);

  now += 5 * 60_000;
  const second = makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured });
  const b = await plugin.routes["page-stats"].handler(second.ctx);
  assert.equal(b.cached, true);
  assert.equal(b.fetchedAt, a.fetchedAt);
  assert.equal(second.calls.length, 0);

  const other = makeCtx({ url: "/posts/hello", days: 28 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(other.ctx)).cached, false);
  assert.equal(other.reports().length, 1);

  now += 6 * 60_000;
  const expired = makeCtx({ url: "/posts/hello", days: 7 }, { settings: configured });
  assert.equal((await plugin.routes["page-stats"].handler(expired.ctx)).cached, false);

  const off = createPlugin({}, deps());
  const offSettings = { ...configured, cacheMinutes: 0 };
  await off.routes["page-stats"].handler(makeCtx({ url: "/" }, { settings: offSettings }).ctx);
  const again = makeCtx({ url: "/" }, { settings: offSettings });
  assert.equal((await off.routes["page-stats"].handler(again.ctx)).cached, false);
  assert.equal(again.reports().length, 1);

  clearTokenCache();
  const failing = createPlugin({}, deps());
  await failing.routes["page-stats"].handler(makeCtx({ url: "/" }, { settings: configured, fail: "permission" }).ctx);
  const retry = makeCtx({ url: "/" }, { settings: configured });
  const ok = await failing.routes["page-stats"].handler(retry.ctx);
  assert.equal(ok.ok, true);
  assert.equal(ok.cached, false);
});
