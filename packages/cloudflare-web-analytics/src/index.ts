/**
 * cloudflare-web-analytics: read Cloudflare Web Analytics for one page of the site,
 * on demand. Nothing is stored: every call asks Cloudflare's GraphQL Analytics API
 * (dataset `rumPageloadEventsAdaptiveGroups`) and returns what it says.
 *
 * - MCP tool `cloudflare-web-analytics__Page_Stats`: pageviews, visits, a daily
 *   series, top referrers and countries for a URL, a path, or an entry.
 * - Admin page "Web Analytics": the same, for a URL or path typed into a form.
 * - Entry editor panel: the same, for the entry being edited (once published).
 *
 * Configuration: account ID, site tag and an optional hostname, from the plugin's
 * settings page or the descriptor options; an API token with Account Analytics Read,
 * from the settings page (a secret field, which needs EMDASH_ENCRYPTION_KEY) or a
 * Workers secret (CLOUDFLARE_WEB_ANALYTICS_API_TOKEN by default).
 */
import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginDescriptor, RouteContext } from "emdash";
import pkg from "../package.json" with { type: "json" };

const PLUGIN_ID = "cloudflare-web-analytics";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const DEFAULT_TOKEN_ENV = "CLOUDFLARE_WEB_ANALYTICS_API_TOKEN";
const DAY_MS = 86_400_000;
/** Cloudflare answers at most ~93 days per query for this dataset. */
const MAX_DAYS = 90;
const DEFAULT_DAYS = 30;
const DEFAULT_TOP = 5;
const PERIODS = [7, 30, 90];

export interface WebAnalyticsOptions {
	/** Cloudflare account ID. The settings page value wins when set. */
	accountId?: string;
	/** Web Analytics site tag. The settings page value wins when set. */
	siteTag?: string;
	/** Host to count when a path is given without one (e.g. "example.com"). Without it, a path counts on every host of the site tag. */
	hostname?: string;
	/** Workers secret (env var) holding the API token, used when the settings page has none. Default CLOUDFLARE_WEB_ANALYTICS_API_TOKEN. */
	apiTokenEnv?: string;
	/** Collections that get the entry editor panel. Default: all. */
	collections?: string[];
}

export function cloudflareWebAnalyticsPlugin(options: WebAnalyticsOptions = {}): PluginDescriptor<WebAnalyticsOptions> {
	return {
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		format: "native",
		entrypoint: ENTRYPOINT,
		options,
	};
}

// ---------------------------------------------------------------------------
// Shapes

interface Failure {
	ok: false;
	error: string;
	message: string;
}

export interface PageStats {
	ok: true;
	/** Host counted, or null when every host of the site tag was counted. */
	host: string | null;
	path: string;
	days: number;
	from: string;
	to: string;
	pageviews: number;
	visits: number;
	/** One row per UTC day in the range, days without data as 0. */
	daily: Array<{ date: string; pageviews: number; visits: number }>;
	/** Referrer hosts by pageviews; "(direct)" is no referrer. */
	referrers: Array<{ source: string; pageviews: number }>;
	countries: Array<{ country: string; pageviews: number }>;
	note: string;
}

interface Config {
	accountId: string;
	siteTag: string;
	hostname: string | null;
	token: string;
}

interface Deps {
	/** Stands in for the Workers env (tests). */
	env?: Record<string, unknown>;
}

const NOTE =
	"Cloudflare Web Analytics (browser beacon, bots excluded). Counts are sampled estimates, often multiples of 10, so small pages can show 0. Days are UTC.";

function fail(error: string, message: string): Failure {
	return { ok: false, error, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** Split a URL or a site path into host and path. Query and fragment are dropped. */
export function parseTarget(target: string, defaultHost: string | null = null): { host: string | null; path: string } | null {
	const value = target.trim();
	if (/^https?:\/\//i.test(value)) {
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			return null;
		}
		return { host: url.hostname.toLowerCase(), path: url.pathname || "/" };
	}
	if (value.startsWith("/")) {
		const path = value.replace(/[?#].*$/, "") || "/";
		return { host: defaultHost ? defaultHost.toLowerCase() : null, path };
	}
	return null;
}

/** The path with and without a trailing slash, as Cloudflare records either. */
export function pathVariants(path: string): string[] {
	if (path === "/") return ["/"];
	const bare = path.replace(/\/+$/, "") || "/";
	return [bare, `${bare}/`];
}

export function buildFilter(args: { siteTag: string; host: string | null; path: string; from: Date; to: Date }): Record<string, unknown> {
	return {
		AND: [
			{ siteTag: args.siteTag },
			{ datetime_geq: args.from.toISOString() },
			{ datetime_lt: args.to.toISOString() },
			{ bot: 0 },
			...(args.host ? [{ requestHost: args.host }] : []),
			{ requestPath_in: pathVariants(args.path) },
		],
	};
}

export const QUERY = `query PageStats($accountTag: string!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $top: uint64!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      total: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 1) { count sum { visits } }
      daily: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 100, orderBy: [date_ASC]) { count sum { visits } dimensions { date } }
      referrers: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { refererHost } }
      countries: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { countryName } }
    }
  }
}`;

function utcDate(time: number): string {
	return new Date(time).toISOString().slice(0, 10);
}

function groups(account: Record<string, unknown>, key: string): Record<string, unknown>[] {
	const value = account[key];
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function dim(group: Record<string, unknown>, key: string): string {
	const dimensions = group.dimensions;
	return isRecord(dimensions) && typeof dimensions[key] === "string" ? dimensions[key] : "";
}

/** Turn the GraphQL `data` into PageStats. */
export function shapeStats(data: unknown, args: { host: string | null; path: string; days: number; from: Date; to: Date }): PageStats | Failure {
	const accounts = isRecord(data) && isRecord(data.viewer) ? data.viewer.accounts : undefined;
	const account = Array.isArray(accounts) && isRecord(accounts[0]) ? accounts[0] : null;
	if (!account) return fail("NO_ACCOUNT", "Cloudflare returned no data for this account ID. Check the account ID and that the token covers that account.");
	const total = groups(account, "total")[0];
	const byDate = new Map(groups(account, "daily").map((g) => [dim(g, "date"), g]));
	const daily: PageStats["daily"] = [];
	for (let t = Date.parse(`${utcDate(args.from.getTime())}T00:00:00Z`); t < args.to.getTime(); t += DAY_MS) {
		const date = utcDate(t);
		const g = byDate.get(date);
		daily.push({ date, pageviews: num(g?.count), visits: num(isRecord(g?.sum) ? g.sum.visits : 0) });
	}
	return {
		ok: true,
		host: args.host,
		path: args.path,
		days: args.days,
		from: args.from.toISOString(),
		to: args.to.toISOString(),
		pageviews: num(total?.count),
		visits: num(isRecord(total?.sum) ? total.sum.visits : 0),
		daily,
		referrers: groups(account, "referrers").map((g) => ({ source: dim(g, "refererHost") || "(direct)", pageviews: num(g.count) })),
		countries: groups(account, "countries").map((g) => ({ country: dim(g, "countryName") || "(unknown)", pageviews: num(g.count) })),
		note: NOTE,
	};
}

// ---------------------------------------------------------------------------
// Configuration and fetching

async function setting(ctx: RouteContext, key: string): Promise<string | null> {
	try {
		return text(await ctx.settings?.get<string>(key));
	} catch {
		// A secret without EMDASH_ENCRYPTION_KEY (or with the wrong key) fails closed.
		return null;
	}
}

async function workersEnv(deps: Deps): Promise<Record<string, unknown>> {
	if (deps.env) return deps.env;
	try {
		const workers = await import("cloudflare:workers");
		return workers.env ?? {};
	} catch {
		return {};
	}
}

async function loadConfig(ctx: RouteContext, options: WebAnalyticsOptions, deps: Deps): Promise<Config | Failure> {
	const accountId = (await setting(ctx, "accountId")) ?? text(options.accountId);
	const siteTag = (await setting(ctx, "siteTag")) ?? text(options.siteTag);
	const hostname = (await setting(ctx, "hostname")) ?? text(options.hostname);
	const token = (await setting(ctx, "apiToken")) ?? text((await workersEnv(deps))[options.apiTokenEnv ?? DEFAULT_TOKEN_ENV]);
	const missing = [!accountId && "account ID", !siteTag && "site tag", !token && "API token"].filter(Boolean);
	if (!accountId || !siteTag || !token) {
		return fail("NOT_CONFIGURED", `Set the ${missing.join(", ")} on the plugin's settings page (or the ${options.apiTokenEnv ?? DEFAULT_TOKEN_ENV} Workers secret for the token).`);
	}
	return { accountId, siteTag, hostname, token };
}

async function fetchStats(
	ctx: RouteContext,
	config: Config,
	target: { host: string | null; path: string },
	days: number,
	top: number,
): Promise<PageStats | Failure> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	const to = new Date();
	const from = new Date(to.getTime() - days * DAY_MS);
	const filter = buildFilter({ siteTag: config.siteTag, host: target.host, path: target.path, from, to });
	let response: Response;
	try {
		response = await ctx.http.fetch(GRAPHQL_URL, {
			method: "POST",
			headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
			body: JSON.stringify({ query: QUERY, variables: { accountTag: config.accountId, filter, top: Math.max(top, 1) } }),
		});
	} catch (error) {
		return fail("CLOUDFLARE_UNREACHABLE", `Could not reach Cloudflare: ${error instanceof Error ? error.message : String(error)}`);
	}
	const body: unknown = await response.json().catch(() => null);
	const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
	if (!response.ok || errors.length) {
		const first = errors.find(isRecord);
		const message = first && typeof first.message === "string" ? first.message : `HTTP ${response.status}`;
		const hint = response.status === 401 || response.status === 403 ? " The token needs Account > Account Analytics > Read for this account." : "";
		return fail("CLOUDFLARE_ERROR", `Cloudflare: ${message}.${hint}`);
	}
	const stats = shapeStats(isRecord(body) ? body.data : null, { host: target.host, path: target.path, days, from, to });
	if (stats.ok && top === 0) return { ...stats, referrers: [], countries: [] };
	return stats;
}

/** Resolve a URL, a path, or an entry to host and path. */
async function resolveTarget(
	ctx: RouteContext,
	config: Config,
	input: { url?: string; collection?: string; id?: string },
): Promise<{ host: string | null; path: string } | Failure> {
	if (input.url) {
		return parseTarget(input.url, config.hostname) ?? fail("INVALID_URL", "Give a full URL (https://…) or a path starting with /.");
	}
	if (input.collection && input.id) {
		const url = await ctx.content?.getPublicUrl?.(input.collection, input.id);
		if (!url) return fail("NO_PUBLIC_URL", "This entry has no public URL (not published, or its collection has no public route).");
		return parseTarget(url, config.hostname) ?? fail("INVALID_URL", `Unexpected public URL: ${url}`);
	}
	return fail("INVALID_INPUT", "Give url (a URL or a path), or collection and id.");
}

async function pageStats(
	ctx: RouteContext,
	options: WebAnalyticsOptions,
	deps: Deps,
	input: { url?: string; collection?: string; id?: string; days: number; top: number },
): Promise<PageStats | Failure> {
	const config = await loadConfig(ctx, options, deps);
	if ("ok" in config) return config;
	const target = await resolveTarget(ctx, config, input);
	if ("ok" in target) return target;
	return fetchStats(ctx, config, target, input.days, input.top);
}

// ---------------------------------------------------------------------------
// Block Kit (admin page and editor panel)

type Blocks = Array<Record<string, unknown>>;

function label(stats: PageStats): string {
	return `${stats.host ?? "（全ホスト）"}${stats.path}`;
}

export function statsBlocks(stats: PageStats | Failure, compact = false): Blocks {
	if (!stats.ok) {
		const settings = stats.error === "NOT_CONFIGURED";
		return [
			{ type: "banner", variant: "error", title: settings ? "設定が必要です" : "取得できませんでした", description: stats.message },
			...(settings ? [{ type: "actions", elements: [{ type: "link", label: "設定を開く", target: { kind: "plugin-settings" } }] }] : []),
		];
	}
	const blocks: Blocks = [
		{
			type: "stats",
			items: [
				{ label: "閲覧数", value: stats.pageviews, description: `直近${stats.days}日` },
				{ label: "訪問数", value: stats.visits, description: `直近${stats.days}日` },
			],
		},
		{
			type: "chart",
			config: {
				chart_type: "timeseries",
				style: "bar",
				height: compact ? 160 : 260,
				series: [{ name: "閲覧数", data: stats.daily.map((d) => [Date.parse(`${d.date}T00:00:00Z`), d.pageviews]) }],
			},
		},
		{
			type: "table",
			page_action_id: "referrers",
			columns: [
				{ key: "source", label: "参照元" },
				{ key: "pageviews", label: "閲覧数", format: "number" },
			],
			rows: stats.referrers,
			empty_text: "データがありません",
		},
	];
	if (!compact) {
		blocks.push({
			type: "table",
			page_action_id: "countries",
			columns: [
				{ key: "country", label: "国" },
				{ key: "pageviews", label: "閲覧数", format: "number" },
			],
			rows: stats.countries,
			empty_text: "データがありません",
		});
	}
	blocks.push({ type: "context", text: `${label(stats)}。Cloudflare Web Analytics の推定値（サンプリング、ボット除外、日付は UTC）。` });
	return blocks;
}

function periodOptions() {
	return PERIODS.map((d) => ({ label: `直近${d}日`, value: String(d) }));
}

function pageForm(target = "", days = DEFAULT_DAYS): Blocks {
	return [
		{ type: "header", text: "Web Analytics" },
		{
			type: "form",
			block_id: "query",
			fields: [
				{ type: "text_input", action_id: "target", label: "URL またはパス", placeholder: "https://example.com/posts/hello または /posts/hello", initial_value: target },
				{ type: "select", action_id: "days", label: "期間", options: periodOptions(), initial_value: String(days) },
			],
			submit: { label: "表示", action_id: "show" },
		},
	];
}

function clampDays(value: unknown): number {
	const days = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(days) ? Math.min(Math.max(Math.trunc(days), 1), MAX_DAYS) : DEFAULT_DAYS;
}

async function adminPage(ctx: RouteContext, options: WebAnalyticsOptions, deps: Deps): Promise<{ blocks: Blocks }> {
	const input = ctx.input;
	if (isRecord(input) && input.type === "form_submit" && input.action_id === "show" && isRecord(input.values)) {
		const target = typeof input.values.target === "string" ? input.values.target : "";
		const days = clampDays(input.values.days);
		const stats = await pageStats(ctx, options, deps, { url: target, days, top: 10 });
		return { blocks: [...pageForm(target, days), { type: "divider" }, ...statsBlocks(stats)] };
	}
	const config = await loadConfig(ctx, options, deps);
	return { blocks: [...pageForm(), ...("ok" in config ? statsBlocks(config) : [])] };
}

async function editorPanel(ctx: RouteContext, options: WebAnalyticsOptions, deps: Deps): Promise<{ blocks: Blocks }> {
	const entry = ctx.ui && "entry" in ctx.ui ? ctx.ui.entry : undefined;
	if (!entry) return { blocks: [{ type: "context", text: "記事を保存すると表示されます。" }] };
	const input = ctx.input;
	const days = isRecord(input) && input.type === "block_action" && input.action_id === "period" ? clampDays(input.value) : DEFAULT_DAYS;
	const url = await ctx.content?.getPublicUrl?.(entry.collection, entry.id);
	if (!url) return { blocks: [{ type: "context", text: "公開すると閲覧数を表示します。" }] };
	const stats = await pageStats(ctx, options, deps, { url, days, top: DEFAULT_TOP });
	return {
		blocks: [
			{
				type: "actions",
				elements: PERIODS.map((d) => ({ type: "button", action_id: "period", label: `${d}日`, value: d, ...(d === days ? { style: "primary" } : {}) })),
			},
			...statsBlocks(stats, true),
		],
	};
}

// ---------------------------------------------------------------------------
// MCP schemas

const pageStatsInput = z
	.object({
		url: z.string().min(1).optional().describe("Full URL (https://example.com/posts/hello) or site path (/posts/hello)."),
		collection: z.string().min(1).optional().describe("With id: an entry; its public URL is used."),
		id: z.string().min(1).optional(),
		days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Days back from now, 1-${MAX_DAYS}.`),
		top: z.number().int().min(0).max(20).default(DEFAULT_TOP).describe("How many referrers and countries to return (0 for none)."),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const pageStatsOutput = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
	message: z.string().optional(),
	host: z.string().nullable().optional(),
	path: z.string().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	pageviews: z.number().optional(),
	visits: z.number().optional(),
	daily: z.array(z.object({ date: z.string(), pageviews: z.number(), visits: z.number() })).optional(),
	referrers: z.array(z.object({ source: z.string(), pageviews: z.number() })).optional(),
	countries: z.array(z.object({ country: z.string(), pageviews: z.number() })).optional(),
	note: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Plugin

export function createPlugin(options: WebAnalyticsOptions = {}, deps: Deps = {}) {
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["network:request", "content:read"],
		allowedHosts: ["api.cloudflare.com"],
		admin: {
			settingsSchema: {
				accountId: { type: "string", label: "Account ID", description: "Cloudflare のアカウント ID（ダッシュボードのアカウントホームに表示）" },
				siteTag: { type: "string", label: "Site tag", description: "Web Analytics でサイトを開いたときのアドレスにある siteTag~in= の後ろの値（JS スニペットの token とは別の値）" },
				hostname: { type: "string", label: "ホスト名（任意）", description: "パスだけを渡したときに数えるホスト（例: example.com）。空なら site tag の全ホスト" },
				apiToken: { type: "secret", label: "API トークン", description: "Account Analytics: Read の権限。EMDASH_ENCRYPTION_KEY が必要。Workers シークレットで渡す場合は空のまま" },
			},
			pages: [{ path: "/", label: "Web Analytics", icon: "chart-line" }],
			editorPanels: [
				{ id: "analytics", title: "閲覧数", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) },
			],
		},
		routes: {
			admin: {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx) => adminPage(ctx, options, deps),
			},
			"editor-panel": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx) => editorPanel(ctx, options, deps),
			},
			"page-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx): Promise<PageStats | Failure> => {
					const parsed = pageStatsInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageStats(ctx, options, deps, parsed.data);
				},
			},
		},
		mcp: {
			tools: {
				Page_Stats: {
					description:
						"Cloudflare Web Analytics for one page of this site, read live (nothing is stored): pageviews, visits, a daily series, top referrer hosts and countries over the last `days` days. Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used; unpublished entries have none). A path without a host counts on the configured hostname, or on every host of the site tag when none is set. Counts are sampled estimates (often multiples of 10), bots excluded, days in UTC; small pages can show 0.",
					route: "page-stats",
					input: pageStatsInput,
					output: pageStatsOutput,
					destructive: false,
				},
			},
		},
	});
}

export default createPlugin;
