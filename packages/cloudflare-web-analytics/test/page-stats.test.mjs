// Checks Page_Stats, the admin page and the editor panel against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { test } from "node:test";

const { createPlugin, parseTarget, pathVariants } = await import(new URL("../dist/index.js", import.meta.url).href);

const today = new Date().toISOString().slice(0, 10);
const sample = {
  data: {
    viewer: {
      accounts: [
        {
          total: [{ count: 50, sum: { visits: 40 } }],
          daily: [{ count: 50, sum: { visits: 40 }, dimensions: { date: today } }],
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
  assert.ok(out.daily.length >= 7 && out.daily.length <= 8);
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

test("Cloudflare errors are passed on with a hint for permission problems", async () => {
  const plugin = createPlugin({}, { env: {} });
  const { ctx } = makeCtx({ url: "/" }, { settings: configured, status: 403, response: { data: null, errors: [{ message: "not authorized" }] } });
  const out = await plugin.routes["page-stats"].handler(ctx);
  assert.equal(out.error, "CLOUDFLARE_ERROR");
  assert.match(out.message, /not authorized/);
  assert.match(out.message, /Account Analytics/);
});

test("admin page shows a form, then stats for the submitted URL", async () => {
  const plugin = createPlugin({}, { env: {} });
  const load = await plugin.routes.admin.handler(makeCtx({ type: "page_load", page: "/" }, { settings: configured }).ctx);
  assert.ok(load.blocks.some((b) => b.type === "form"));
  assert.ok(!load.blocks.some((b) => b.type === "stats"));

  const unconfigured = await plugin.routes.admin.handler(makeCtx({ type: "page_load", page: "/" }).ctx);
  assert.ok(unconfigured.blocks.some((b) => b.type === "banner"));

  const { ctx, calls } = makeCtx({ type: "form_submit", action_id: "show", values: { target: "/posts/hello", days: "90" } }, { settings: configured });
  const shown = await plugin.routes.admin.handler(ctx);
  assert.deepEqual(shown.blocks.find((b) => b.type === "stats").items.map((i) => i.value), [50, 40]);
  assert.equal(shown.blocks.filter((b) => b.type === "table").length, 2);
  const from = Date.parse(calls[0].body.variables.filter.AND[1].datetime_geq);
  assert.ok(Math.abs(Date.now() - from - 90 * 86_400_000) < 60_000);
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
  const from = Date.parse(calls[0].body.variables.filter.AND[1].datetime_geq);
  assert.ok(Math.abs(Date.now() - from - 7 * 86_400_000) < 60_000);
});
