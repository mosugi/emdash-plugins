/**
 * cloudflare-web-analytics: read Cloudflare Web Analytics for one page of the site,
 * on demand. Nothing is stored: every call asks Cloudflare's GraphQL Analytics API
 * (dataset `rumPageloadEventsAdaptiveGroups`) and returns what it says.
 *
 * - Admin page "Web Analytics": the whole site over 7, 28 or 90 days (pageviews,
 *   visits, a daily chart, top pages, referrers, countries, devices, browsers and
 *   Core Web Vitals), with a drill-down from a top page, or a typed URL or path, to
 *   that page's numbers.
 * - Dashboard widget: the last 7 days and the top pages.
 * - Entry editor panel: the entry being edited (once published).
 * - MCP tool `cloudflare-web-analytics__Site_Stats`: the site overview as JSON.
 * - MCP tool `cloudflare-web-analytics__Page_Stats`: pageviews, visits, a daily
 *   series, top referrers and countries for a URL, a path, or an entry.
 *
 * Every route needs EmDash's content:read_drafts permission (contributors and up),
 * so the site's writers can see the numbers, in the admin or through MCP, without
 * a Cloudflare account. Subscribers can't.
 *
 * Every answer also carries the fields shared by the analytics plugins of this
 * repository: the period (complete UTC days ending yesterday), the previous period of
 * the same length, the path and URL, metrics with their previous value and change, and
 * links. Answers are kept in this isolate's memory for a few minutes (cacheMinutes) to
 * spare the API; that cache is never written anywhere.
 *
 * Configuration: account ID, site tag, an optional hostname and paths to leave out
 * of the site overview (EmDash's admin by default), from the plugin's
 * settings page or the descriptor options; an API token with Account Analytics Read,
 * from the settings page (a secret field, which needs EMDASH_ENCRYPTION_KEY) or a
 * Workers secret (CLOUDFLARE_WEB_ANALYTICS_API_TOKEN by default).
 */
import {
	type CommonFields,
	type Failure,
	type Link,
	type Metric,
	type Period,
	ShortCache,
	addDays,
	commonOutputShape,
	fail,
	hashKey,
	isRecord,
	metric,
	metricsBlock,
	parseCacheMinutes,
	parseTarget,
	pathVariants,
	periodText,
	periods,
	targetUrl,
	text,
} from "@mosugi/emdash-analytics-shared";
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
const DEFAULT_DAYS = 28;
const DEFAULT_TOP = 5;
const PERIODS = [7, 28, 90];
const DEFAULT_CACHE_MINUTES = 10;
const WIDGET_ID = "overview";
const WIDGET_DAYS = 7;
const DEFAULT_EXCLUDE = ["*/_emdash"];

export interface WebAnalyticsOptions {
	/** Cloudflare account ID. The settings page value wins when set. */
	accountId?: string;
	/** Web Analytics site tag. The settings page value wins when set. */
	siteTag?: string;
	/** Host to count (e.g. "example.com"): the site overview counts only it, and a path given without a host counts on it. Without it, every host of the site tag is counted. */
	hostname?: string;
	/** Paths the site overview leaves out: each is a path prefix, and `*` matches any characters. Default: EmDash's admin, i.e. any path containing "/_emdash". Give [] to count every path. The settings page value wins when set; "-" there counts every path. A page asked for by URL or path is always counted. A pattern of only `*` is ignored, since it would leave nothing to count. */
	excludePaths?: string[];
	/** Workers secret (env var) holding the API token, used when the settings page has none. Default CLOUDFLARE_WEB_ANALYTICS_API_TOKEN. */
	apiTokenEnv?: string;
	/** Minutes an answer is kept in memory (0-60, 0 keeps nothing). The settings page value wins when set. Default 10. */
	cacheMinutes?: number;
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

export { parseTarget, pathVariants };
export type { Failure };

export interface PageStats extends CommonFields {
	ok: true;
	/** Host counted, or null when every host of the site tag was counted. */
	host: string | null;
	path: string;
	days: number;
	/** Start and end of the period as moments (ISO 8601, UTC). */
	from: string;
	to: string;
	pageviews: number;
	visits: number;
	/** One row per UTC day in the range, days without data as 0. */
	daily: Array<{ date: string; pageviews: number; visits: number }>;
	/** Referrer hosts by pageviews; "(direct)" is no referrer. */
	referrers: Array<{ source: string; pageviews: number }>;
	countries: Array<{ country: string; pageviews: number }>;
	/** Cloudflare records about one in this many page views and multiplies the counts by it (1 when nothing is sampled). */
	sampleInterval: number;
	/** The same page and range on the Cloudflare dashboard (at most its last 30 days). */
	dashboardUrl?: string;
	note: string;
}

export interface VitalStat {
	/** 75th percentile: milliseconds for LCP and INP, a unitless score for CLS. Null when Cloudflare has no value (it returns a negative number, e.g. CLS and INP outside Chromium). */
	p75: number | null;
	good: number;
	needsImprovement: number;
	poor: number;
}

export interface SiteStats extends CommonFields {
	ok: true;
	/** Host counted, or null when every host of the site tag was counted. */
	host: string | null;
	days: number;
	from: string;
	to: string;
	pageviews: number;
	visits: number;
	daily: Array<{ date: string; pageviews: number; visits: number }>;
	pages: Array<{ host: string; path: string; pageviews: number; visits: number }>;
	referrers: Array<{ source: string; pageviews: number }>;
	countries: Array<{ country: string; pageviews: number }>;
	devices: Array<{ device: string; pageviews: number }>;
	browsers: Array<{ browser: string; pageviews: number }>;
	/** Cloudflare records about one in this many page views and multiplies the counts by it (1 when nothing is sampled). */
	sampleInterval: number;
	/** Path patterns left out of every number here (see the excludePaths option). */
	excludedPaths: string[];
	/** Core Web Vitals (bots included, as on the Cloudflare dashboard), or null when Cloudflare has no samples for the range. */
	vitals: { samples: number; lcp: VitalStat; inp: VitalStat; cls: VitalStat } | null;
	/** The same host and range on the Cloudflare dashboard (at most its last 30 days). */
	dashboardUrl?: string;
	note: string;
}

interface Config {
	accountId: string;
	siteTag: string;
	hostname: string | null;
	excludePaths: string[];
	token: string;
	cacheMinutes: number;
}

interface Deps {
	/** Stands in for the Workers env (tests). */
	env?: Record<string, unknown>;
	/** Stands in for the clock (tests), in milliseconds. */
	now?: () => number;
}

/** What one plugin instance shares between requests: the short-lived cache. */
interface Runtime {
	options: WebAnalyticsOptions;
	deps: Deps;
	cache: ShortCache;
}

const NOTE =
	"Cloudflare Web Analytics (browser beacon). Pageviews and visits exclude bots; Core Web Vitals include them, as the Cloudflare dashboard does. Counts are sampled estimates (see sampleInterval), so small pages can show 0. The period is complete UTC days ending yesterday.";

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** A path pattern ("*" for any characters, matched as a prefix) as a GraphQL `like` pattern. */
export function likePattern(pattern: string): string {
	return `${pattern.replace(/\*/g, "%").replace(/%+$/, "")}%`;
}

/** Path patterns from a setting: one per line or comma separated; "-" means none. A lone `*` is dropped: it would exclude every path and show only zeros. */
export function parseExcludePaths(value: string | null): string[] | null {
	if (value === null) return null;
	if (value.trim() === "-") return [];
	return value
		.split(/[\n,]/)
		.map((p) => p.trim())
		.filter((p) => p.length > 0 && p !== "*" && p !== "%");
}

/**
 * Filter for one page, or for the whole site when path is null. Bots are left out unless
 * `bots` is set (the dashboard counts them in Core Web Vitals); `exclude` drops matching paths.
 */
export function buildFilter(args: {
	siteTag: string;
	host: string | null;
	path: string | null;
	from: Date;
	to: Date;
	bots?: boolean;
	exclude?: string[];
}): Record<string, unknown> {
	return {
		AND: [
			{ siteTag: args.siteTag },
			{ datetime_geq: args.from.toISOString() },
			{ datetime_lt: args.to.toISOString() },
			...(args.bots ? [] : [{ bot: 0 }]),
			...(args.host ? [{ requestHost: args.host }] : []),
			...(args.path ? [{ requestPath_in: pathVariants(args.path) }] : []),
			...(args.exclude ?? []).map((p) => ({ requestPath_notlike: likePattern(p) })),
		],
	};
}

export const QUERY = `query PageStats($accountTag: string!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $previousFilter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $top: uint64!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      total: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 1) { count sum { visits } avg { sampleInterval } }
      previous: rumPageloadEventsAdaptiveGroups(filter: $previousFilter, limit: 1) { count sum { visits } }
      daily: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 100, orderBy: [date_ASC]) { count sum { visits } dimensions { date } }
      referrers: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { refererHost } }
      countries: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { countryName } }
    }
  }
}`;

export const SITE_QUERY = `query SiteStats($accountTag: string!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $previousFilter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!, $vitalsFilter: AccountRumWebVitalsEventsAdaptiveGroupsFilter_InputObject!, $top: uint64!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      total: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 1) { count sum { visits } avg { sampleInterval } }
      previous: rumPageloadEventsAdaptiveGroups(filter: $previousFilter, limit: 1) { count sum { visits } }
      daily: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: 100, orderBy: [date_ASC]) { count sum { visits } dimensions { date } }
      pages: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count sum { visits } dimensions { requestHost requestPath } }
      referrers: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { refererHost } }
      countries: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { countryName } }
      devices: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { deviceType } }
      browsers: rumPageloadEventsAdaptiveGroups(filter: $filter, limit: $top, orderBy: [count_DESC]) { count dimensions { userAgentBrowser } }
      vitals: rumWebVitalsEventsAdaptiveGroups(filter: $vitalsFilter, limit: 1) {
        count
        quantiles { largestContentfulPaintP75 interactionToNextPaintP75 cumulativeLayoutShiftP75 }
        sum { lcpGood lcpNeedsImprovement lcpPoor inpGood inpNeedsImprovement inpPoor clsGood clsNeedsImprovement clsPoor }
      }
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

function firstAccount(data: unknown): Record<string, unknown> | null {
	const accounts = isRecord(data) && isRecord(data.viewer) ? data.viewer.accounts : undefined;
	return Array.isArray(accounts) && isRecord(accounts[0]) ? accounts[0] : null;
}

/** The period's days as moments: from the first day's 00:00 UTC up to (not including) the day after the last. */
export function periodRange(period: Period): { from: Date; to: Date } {
	return { from: new Date(`${period.start}T00:00:00Z`), to: new Date(`${addDays(period.end, 1)}T00:00:00Z`) };
}

/** Pageviews and visits of the period, compared with the previous one. */
function totalMetrics(account: Record<string, unknown>): Metric[] {
	const total = groups(account, "total")[0];
	const previous = groups(account, "previous")[0];
	return [
		metric("pageviews", "閲覧数", "count", num(total?.count), num(previous?.count)),
		metric("visits", "訪問数", "count", visitsOf(total), visitsOf(previous)),
	];
}

interface ShapeArgs {
	host: string | null;
	days: number;
	period: Period;
	previousPeriod: Period;
	fetchedAt: string;
}

function common(account: Record<string, unknown>, args: ShapeArgs, path: string | null): CommonFields {
	return {
		period: args.period,
		previousPeriod: args.previousPeriod,
		path,
		url: path ? targetUrl({ host: args.host, path }) : null,
		metrics: totalMetrics(account),
		links: [],
		cached: false,
		fetchedAt: args.fetchedAt,
	};
}

const NO_ACCOUNT = "Cloudflare returned no data for this account ID. Check the account ID and that the token covers that account.";

function visitsOf(group: Record<string, unknown> | undefined): number {
	return num(isRecord(group?.sum) ? group.sum.visits : 0);
}

function sampleIntervalOf(group: Record<string, unknown> | undefined): number {
	const value = num(isRecord(group?.avg) ? group.avg.sampleInterval : 0);
	return value > 1 ? Math.round(value * 10) / 10 : 1;
}

/** One row per UTC day from `from` up to `to`, days without data as 0. */
function dailyRows(account: Record<string, unknown>, from: Date, to: Date): PageStats["daily"] {
	const byDate = new Map(groups(account, "daily").map((g) => [dim(g, "date"), g]));
	const daily: PageStats["daily"] = [];
	for (let t = Date.parse(`${utcDate(from.getTime())}T00:00:00Z`); t < to.getTime(); t += DAY_MS) {
		const date = utcDate(t);
		const g = byDate.get(date);
		daily.push({ date, pageviews: num(g?.count), visits: visitsOf(g) });
	}
	return daily;
}

function counted<K extends string>(account: Record<string, unknown>, key: string, dimension: string, field: K, empty: string) {
	return groups(account, key).map((g) => ({ [field]: dim(g, dimension) || empty, pageviews: num(g.count) }) as Record<K, string> & { pageviews: number });
}

/** Turn the GraphQL `data` into PageStats. */
export function shapeStats(data: unknown, args: ShapeArgs & { path: string }): PageStats | Failure {
	const account = firstAccount(data);
	if (!account) return fail("AUTH_ERROR", NO_ACCOUNT);
	const total = groups(account, "total")[0];
	const { from, to } = periodRange(args.period);
	return {
		ok: true,
		...common(account, args, args.path),
		host: args.host,
		path: args.path,
		days: args.days,
		from: from.toISOString(),
		to: to.toISOString(),
		pageviews: num(total?.count),
		visits: visitsOf(total),
		daily: dailyRows(account, from, to),
		referrers: counted(account, "referrers", "refererHost", "source", "(direct)"),
		countries: counted(account, "countries", "countryName", "country", "(unknown)"),
		sampleInterval: sampleIntervalOf(total),
		note: NOTE,
	};
}

function vital(group: Record<string, unknown>, quantile: string, prefix: string, scale: number): VitalStat {
	const quantiles = isRecord(group.quantiles) ? group.quantiles : {};
	const sum = isRecord(group.sum) ? group.sum : {};
	const raw = num(quantiles[quantile]);
	return {
		p75: raw < 0 ? null : Math.round((raw / scale) * 1000) / 1000,
		good: num(sum[`${prefix}Good`]),
		needsImprovement: num(sum[`${prefix}NeedsImprovement`]),
		poor: num(sum[`${prefix}Poor`]),
	};
}

/** Turn the GraphQL `data` of SITE_QUERY into SiteStats. LCP and INP come in microseconds. */
export function shapeSite(data: unknown, args: ShapeArgs & { excludedPaths?: string[] }): SiteStats | Failure {
	const account = firstAccount(data);
	if (!account) return fail("AUTH_ERROR", NO_ACCOUNT);
	const total = groups(account, "total")[0];
	const vitalsGroup = groups(account, "vitals")[0];
	const samples = num(vitalsGroup?.count);
	const { from, to } = periodRange(args.period);
	return {
		ok: true,
		...common(account, args, null),
		host: args.host,
		days: args.days,
		from: from.toISOString(),
		to: to.toISOString(),
		pageviews: num(total?.count),
		visits: visitsOf(total),
		daily: dailyRows(account, from, to),
		pages: groups(account, "pages").map((g) => ({ host: dim(g, "requestHost"), path: dim(g, "requestPath") || "/", pageviews: num(g.count), visits: visitsOf(g) })),
		referrers: counted(account, "referrers", "refererHost", "source", "(direct)"),
		countries: counted(account, "countries", "countryName", "country", "(unknown)"),
		devices: counted(account, "devices", "deviceType", "device", "(unknown)"),
		browsers: counted(account, "browsers", "userAgentBrowser", "browser", "(unknown)"),
		sampleInterval: sampleIntervalOf(total),
		excludedPaths: args.excludedPaths ?? [],
		vitals:
			vitalsGroup && samples > 0
				? {
						samples,
						lcp: vital(vitalsGroup, "largestContentfulPaintP75", "lcp", 1000),
						inp: vital(vitalsGroup, "interactionToNextPaintP75", "inp", 1000),
						cls: vital(vitalsGroup, "cumulativeLayoutShiftP75", "cls", 1),
					}
				: null,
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

async function rawSetting(ctx: RouteContext, key: string): Promise<unknown> {
	try {
		return await ctx.settings?.get<unknown>(key);
	} catch {
		return undefined;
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

async function loadConfig(ctx: RouteContext, rt: Runtime): Promise<Config | Failure> {
	const { options, deps } = rt;
	const accountId = (await setting(ctx, "accountId")) ?? text(options.accountId);
	const siteTag = (await setting(ctx, "siteTag")) ?? text(options.siteTag);
	const hostname = ((await setting(ctx, "hostname")) ?? text(options.hostname))?.toLowerCase() ?? null;
	const excludePaths = parseExcludePaths(await setting(ctx, "excludePaths")) ?? options.excludePaths ?? DEFAULT_EXCLUDE;
	const token = (await setting(ctx, "apiToken")) ?? text((await workersEnv(deps))[options.apiTokenEnv ?? DEFAULT_TOKEN_ENV]);
	const missing = [!accountId && "account ID", !siteTag && "site tag", !token && "API token"].filter(Boolean);
	if (!accountId || !siteTag || !token) {
		return fail("NOT_CONFIGURED", `Set the ${missing.join(", ")} on the plugin's settings page (or the ${options.apiTokenEnv ?? DEFAULT_TOKEN_ENV} Workers secret for the token).`);
	}
	const cacheMinutes = parseCacheMinutes(await rawSetting(ctx, "cacheMinutes"), parseCacheMinutes(options.cacheMinutes, DEFAULT_CACHE_MINUTES));
	return { accountId, siteTag, hostname, excludePaths, token, cacheMinutes };
}

/** POST a query to Cloudflare's GraphQL API; the `data` object, or a Failure. */
async function graphql(ctx: RouteContext, config: Config, query: string, variables: Record<string, unknown>): Promise<{ data: unknown } | Failure> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	let response: Response;
	try {
		response = await ctx.http.fetch(GRAPHQL_URL, {
			method: "POST",
			headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
			body: JSON.stringify({ query, variables: { accountTag: config.accountId, ...variables } }),
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Cloudflare: ${error instanceof Error ? error.message : String(error)}`);
	}
	const body: unknown = await response.json().catch(() => null);
	const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
	if (!response.ok || errors.length) {
		const first = errors.find(isRecord);
		const message = first && typeof first.message === "string" ? first.message : `HTTP ${response.status}`;
		const auth = response.status === 401 || response.status === 403 || /not authori[sz]ed|permission|authentication/i.test(message);
		if (auth) return fail("AUTH_ERROR", `Cloudflare: ${message}. The token needs Account > Account Analytics > Read for this account.`);
		if (response.status === 429 || /rate limit|too many requests/i.test(message)) return fail("RATE_LIMITED", `Cloudflare: ${message}. Try again in a few minutes.`);
		return fail("UPSTREAM_ERROR", `Cloudflare: ${message}.`);
	}
	return { data: isRecord(body) ? body.data : null };
}

/** The dashboard shows at most the last 30 days. */
const DASHBOARD_MAX_DAYS = 30;

/** Days the dashboard link covers: the range itself, or its last 30 days. */
export function dashboardDays(days: number): number {
	return Math.min(days, DASHBOARD_MAX_DAYS);
}

/**
 * Cloudflare dashboard's Web Analytics, filtered to the site, host and path and to the same
 * range (from and to as moments), so the numbers can be checked there. Longer ranges open
 * its last 30 days. Without
 * the site tag the dashboard titles the page "all sites", though the host filter still applies.
 */
export function dashboardUrl(args: { accountId: string; siteTag?: string | null; host: string | null; path: string | null; days: number; from: Date; to: Date }): string {
	const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
	const days = dashboardDays(args.days);
	const time = days === args.days ? `${iso(args.from)}/${iso(args.to)}` : `${DASHBOARD_MAX_DAYS}d`;
	// The dashboard filters one exact path; the stats count it with and without a trailing slash.
	const path = args.path && args.path.length > 1 ? args.path.replace(/\/+$/, "") || "/" : args.path;
	const query = [
		args.siteTag ? `siteTag~in=${encodeURIComponent(args.siteTag)}` : "",
		args.host ? `host=${encodeURIComponent(args.host)}` : "",
		path ? `path=${encodeURIComponent(path)}` : "",
		`time=${time}`,
	].filter(Boolean);
	return `https://dash.cloudflare.com/${encodeURIComponent(args.accountId)}/web-analytics/overview?${query.join("&")}`;
}

function now(rt: Runtime): number {
	return (rt.deps.now ?? Date.now)();
}

/** The answer from the short-lived cache, or a fresh one; cached and fetchedAt are set here. */
async function cached<T extends { ok: true; cached: boolean; fetchedAt: string }>(
	rt: Runtime,
	config: Config,
	parts: string[],
	load: (fetchedAt: string) => Promise<T | Failure>,
): Promise<T | Failure> {
	const key = hashKey([config.token, config.accountId, config.siteTag, ...parts]);
	const result = await rt.cache.get(key, config.cacheMinutes, () => now(rt), () => load(new Date(now(rt)).toISOString()));
	if (!result.value.ok) return result.value;
	return { ...result.value, cached: result.cached, fetchedAt: new Date(result.fetchedAt).toISOString() };
}

function dashboardLinks(url: string, days: number): Link[] {
	const shown = dashboardDays(days);
	return [{ label: shown === days ? "Cloudflare で開く" : `Cloudflare で開く（直近${shown}日）`, url }];
}

async function fetchStats(rt: Runtime, ctx: RouteContext, config: Config, target: { host: string | null; path: string }, days: number, top: number): Promise<PageStats | Failure> {
	const { period, previousPeriod } = periods(days, now(rt), "UTC");
	return cached<PageStats>(rt, config, ["page", target.host ?? "", target.path, String(days), String(top), period.start], async (fetchedAt) => {
		const { from, to } = periodRange(period);
		const previous = periodRange(previousPeriod);
		const filter = buildFilter({ siteTag: config.siteTag, host: target.host, path: target.path, from, to });
		const previousFilter = buildFilter({ siteTag: config.siteTag, host: target.host, path: target.path, ...previous });
		const result = await graphql(ctx, config, QUERY, { filter, previousFilter, top: Math.max(top, 1) });
		if ("ok" in result) return result;
		const shaped = shapeStats(result.data, { host: target.host, path: target.path, days, period, previousPeriod, fetchedAt });
		if (!shaped.ok) return shaped;
		const url = dashboardUrl({ accountId: config.accountId, siteTag: config.siteTag, host: target.host, path: target.path, days, from, to });
		const stats: PageStats = { ...shaped, dashboardUrl: url, links: dashboardLinks(url, days) };
		return top === 0 ? { ...stats, referrers: [], countries: [] } : stats;
	});
}

async function siteStats(ctx: RouteContext, rt: Runtime, days: number, top: number): Promise<SiteStats | Failure> {
	const config = await loadConfig(ctx, rt);
	if ("ok" in config) return config;
	const { period, previousPeriod } = periods(days, now(rt), "UTC");
	return cached<SiteStats>(rt, config, ["site", config.hostname ?? "", config.excludePaths.join("\n"), String(days), String(top), period.start], async (fetchedAt) => {
		const { from, to } = periodRange(period);
		const scope = { siteTag: config.siteTag, host: config.hostname, path: null, from, to, exclude: config.excludePaths };
		const filter = buildFilter(scope);
		const previousFilter = buildFilter({ ...scope, ...periodRange(previousPeriod) });
		// The dashboard's Core Web Vitals count bots too; leave them in so the numbers match.
		const vitalsFilter = buildFilter({ ...scope, bots: true });
		const result = await graphql(ctx, config, SITE_QUERY, { filter, previousFilter, vitalsFilter, top });
		if ("ok" in result) return result;
		const stats = shapeSite(result.data, { host: config.hostname, days, period, previousPeriod, fetchedAt, excludedPaths: config.excludePaths });
		if (!stats.ok) return stats;
		const url = dashboardUrl({ accountId: config.accountId, siteTag: config.siteTag, host: config.hostname, path: null, days, from, to });
		return { ...stats, dashboardUrl: url, links: dashboardLinks(url, days) };
	});
}

/** Resolve a URL, a path, or an entry to host and path. */
async function resolveTarget(
	ctx: RouteContext,
	config: Config,
	input: { url?: string; collection?: string; id?: string },
): Promise<{ host: string | null; path: string } | Failure> {
	if (input.url) {
		return parseTarget(input.url, config.hostname) ?? fail("INVALID_INPUT", "Give a full URL (https://…) or a path starting with /.");
	}
	if (input.collection && input.id) {
		const url = await ctx.content?.getPublicUrl?.(input.collection, input.id);
		if (!url) return fail("NO_PUBLIC_URL", "This entry has no public URL (not published, or its collection has no public route).");
		return parseTarget(url, config.hostname) ?? fail("INVALID_INPUT", `Unexpected public URL: ${url}`);
	}
	return fail("INVALID_INPUT", "Give url (a URL or a path), or collection and id.");
}

async function pageStats(
	ctx: RouteContext,
	rt: Runtime,
	input: { url?: string; collection?: string; id?: string; days: number; top: number },
): Promise<PageStats | Failure> {
	const config = await loadConfig(ctx, rt);
	if ("ok" in config) return config;
	const target = await resolveTarget(ctx, config, input);
	if ("ok" in target) return target;
	return fetchStats(rt, ctx, config, target, input.days, input.top);
}

// ---------------------------------------------------------------------------
// Block Kit (admin page and editor panel)

type Blocks = Array<Record<string, unknown>>;

function label(stats: PageStats): string {
	return `${stats.host ?? "（全ホスト）"}${stats.path}`;
}

const CONTEXT_NOTE = "Cloudflare Web Analytics の推定値（閲覧数・訪問数はボット除外、日付は UTC で昨日まで）。増減は同じ長さの直前の期間との比較。";

/** What sampling does to the counts, or "" when nothing is sampled. */
export function samplingNote(interval: number): string {
	if (interval <= 1) return "";
	const n = Number.isInteger(interval) ? String(interval) : interval.toFixed(1);
	return `この期間は Cloudflare が約${n}件に1件だけ記録し、${n}倍して数えています。少ないページは 0 や ${n} 単位の数になり、記録されなかったページは表に出ません。`;
}

function samplingBlocks(interval: number): Blocks {
	const note = samplingNote(interval);
	return note ? [{ type: "banner", variant: "default", title: "数はサンプリングした推定値です", description: note }] : [];
}

function failureBlocks(failure: Failure): Blocks {
	const settings = failure.error === "NOT_CONFIGURED";
	return [
		{ type: "banner", variant: "error", title: settings ? "設定が必要です" : "取得できませんでした", description: failure.message },
		...(settings ? [{ type: "actions", elements: [{ type: "link", label: "設定を開く", target: { kind: "plugin-settings" } }] }] : []),
	];
}

/** A link to the same numbers on the Cloudflare dashboard. */
function dashboardLink(stats: { links: Link[]; excludedPaths?: string[] }): Blocks {
	if (!stats.links.length) return [];
	const excluded = stats.excludedPaths ?? [];
	return [
		{ type: "actions", elements: stats.links.map((l) => ({ type: "link", label: l.label, target: { kind: "external", url: l.url } })) },
		...(excluded.length
			? [{ type: "context", text: `ここでは ${excluded.join("、")} に当たるパスを除いて数えています。Cloudflare の画面はこれらも数えるため、その分だけ多く表示されます。` }]
			: []),
	];
}

function dailyChart(daily: PageStats["daily"], height: number): Record<string, unknown> {
	return {
		type: "chart",
		config: {
			chart_type: "timeseries",
			style: "bar",
			height,
			series: [{ name: "閲覧数", data: daily.map((d) => [Date.parse(`${d.date}T00:00:00Z`), d.pageviews]) }],
		},
	};
}

function countTable(id: string, heading: string, field: string, rows: Array<Record<string, unknown>>): Record<string, unknown> {
	return {
		type: "table",
		page_action_id: id,
		columns: [
			{ key: field, label: heading },
			{ key: "pageviews", label: "閲覧数", format: "number" },
		],
		rows,
		empty_text: "データがありません",
	};
}

export function statsBlocks(stats: PageStats | Failure, compact = false): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const blocks: Blocks = [metricsBlock(stats.metrics), dailyChart(stats.daily, compact ? 160 : 260), countTable("referrers", "参照元", "source", stats.referrers)];
	if (!compact) blocks.push(countTable("countries", "国", "country", stats.countries));
	const sampling = samplingNote(stats.sampleInterval);
	blocks.push({ type: "context", text: `${label(stats)}。${periodText(stats.period)}。${CONTEXT_NOTE}${sampling}` }, ...dashboardLink(stats));
	return blocks;
}

function pageUrl(page: { host: string; path: string }): string {
	return page.host ? `https://${page.host}${page.path}` : page.path;
}

function share(stat: VitalStat): string {
	const all = stat.good + stat.needsImprovement + stat.poor;
	return all > 0 ? `良好 ${Math.round((stat.good / all) * 100)}%` : "";
}

function vitalsBlock(vitals: NonNullable<SiteStats["vitals"]>): Record<string, unknown> {
	const show = (value: number | null, format: (v: number) => string) => (value === null ? "データなし" : format(value));
	const lcp = show(vitals.lcp.p75, (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} 秒` : `${Math.round(v)} ms`));
	return {
		type: "stats",
		items: [
			{ label: "LCP（p75）", value: lcp, description: share(vitals.lcp) },
			{ label: "INP（p75）", value: show(vitals.inp.p75, (v) => `${Math.round(v)} ms`), description: share(vitals.inp) },
			{ label: "CLS（p75）", value: show(vitals.cls.p75, (v) => v.toFixed(2)), description: share(vitals.cls) },
		],
	};
}

/** The site overview. Compact (the dashboard widget) shows totals, the chart and top pages. */
export function siteBlocks(stats: SiteStats | Failure, compact = false): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const pageLabel = (p: { host: string; path: string }) => (stats.host ? p.path : `${p.host}${p.path}`);
	const pages = {
		type: "table",
		page_action_id: "pages",
		columns: [
			{ key: "page", label: "ページ" },
			{ key: "pageviews", label: "閲覧数", format: "number" },
			...(compact
				? []
				: [
						{ key: "visits", label: "訪問数", format: "number" },
						{ key: "open", label: "", format: "element" },
					]),
		],
		rows: stats.pages.map((p) => ({
			page: pageLabel(p),
			pageviews: p.pageviews,
			...(compact ? {} : { visits: p.visits, open: { type: "button", action_id: "page", label: "詳しく", value: { target: pageUrl(p), days: stats.days } } }),
		})),
		empty_text: "データがありません",
	};
	if (compact) {
		const sampling = samplingNote(stats.sampleInterval);
		return [
			metricsBlock(stats.metrics),
			dailyChart(stats.daily, 120),
			pages,
			...(sampling ? [{ type: "context", text: sampling }] : []),
			{ type: "actions", elements: [{ type: "link", label: "Web Analytics を開く", target: { kind: "plugin-page", path: "/" } }] },
		];
	}
	return [
		metricsBlock(stats.metrics),
		dailyChart(stats.daily, 260),
		{ type: "header", text: "人気ページ" },
		...samplingBlocks(stats.sampleInterval),
		pages,
		{
			type: "columns",
			columns: [[countTable("referrers", "参照元", "source", stats.referrers)], [countTable("countries", "国", "country", stats.countries)]],
		},
		{
			type: "columns",
			columns: [[countTable("devices", "端末", "device", stats.devices)], [countTable("browsers", "ブラウザ", "browser", stats.browsers)]],
		},
		{ type: "header", text: "Core Web Vitals" },
		...(stats.vitals
			? [vitalsBlock(stats.vitals), { type: "context", text: "Core Web Vitals は Cloudflare の画面と同じく、ボットも含めて数えています。" }]
			: [{ type: "context", text: "この期間の Core Web Vitals のデータがありません。" }]),
		{ type: "context", text: `${stats.host ?? "全ホスト"}。${periodText(stats.period)}。${CONTEXT_NOTE}` },
		...dashboardLink(stats),
	];
}

function periodOptions() {
	return PERIODS.map((d) => ({ label: `昨日までの${d}日`, value: String(d) }));
}

function periodButtons(actionId: string, days: number): Record<string, unknown> {
	return {
		type: "actions",
		elements: PERIODS.map((d) => ({ type: "button", action_id: actionId, label: `${d}日`, value: d, ...(d === days ? { style: "primary" } : {}) })),
	};
}

function pageForm(target = "", days = DEFAULT_DAYS): Record<string, unknown> {
	return {
		type: "form",
		// EmDash keeps a form's values while its block_id stays the same, so a new period or
		// page gets a new id and the fields show what is on screen.
		block_id: `query:${days}:${target}`,
		fields: [
			{ type: "text_input", action_id: "target", label: "ページごとに見る（URL またはパス）", placeholder: "https://example.com/posts/hello または /posts/hello", initial_value: target },
			{ type: "select", action_id: "days", label: "期間", options: periodOptions(), initial_value: String(days) },
		],
		submit: { label: "表示", action_id: "show" },
	};
}

function clampDays(value: unknown): number {
	const days = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(days) ? Math.min(Math.max(Math.trunc(days), 1), MAX_DAYS) : DEFAULT_DAYS;
}

async function sitePage(ctx: RouteContext, rt: Runtime, days: number): Promise<{ blocks: Blocks }> {
	const stats = await siteStats(ctx, rt, days, 10);
	const header = { type: "header", text: "Web Analytics" };
	if (!stats.ok && stats.error === "NOT_CONFIGURED") return { blocks: [header, ...failureBlocks(stats)] };
	return { blocks: [header, periodButtons("site_period", days), ...siteBlocks(stats), { type: "divider" }, pageForm("", days)] };
}

async function onePage(ctx: RouteContext, rt: Runtime, target: string, days: number): Promise<{ blocks: Blocks }> {
	const stats = await pageStats(ctx, rt, { url: target, days, top: 10 });
	return {
		blocks: [
			{ type: "header", text: "Web Analytics" },
			{ type: "actions", elements: [{ type: "button", action_id: "site_period", label: "サイト全体に戻る", value: days }] },
			pageForm(target, days),
			{ type: "divider" },
			...statsBlocks(stats),
		],
	};
}

async function adminPage(ctx: RouteContext, rt: Runtime): Promise<{ blocks: Blocks }> {
	const input = isRecord(ctx.input) ? ctx.input : {};
	if (input.type === "page_load" && input.page === `widget:${WIDGET_ID}`) {
		return { blocks: siteBlocks(await siteStats(ctx, rt, WIDGET_DAYS, 5), true) };
	}
	if (input.type === "form_submit" && input.action_id === "show" && isRecord(input.values)) {
		const target = typeof input.values.target === "string" ? input.values.target : "";
		return onePage(ctx, rt, target, clampDays(input.values.days));
	}
	if (input.type === "block_action" && input.action_id === "page" && isRecord(input.value) && typeof input.value.target === "string") {
		return onePage(ctx, rt, input.value.target, clampDays(input.value.days));
	}
	const days = input.type === "block_action" && input.action_id === "site_period" ? clampDays(input.value) : DEFAULT_DAYS;
	return sitePage(ctx, rt, days);
}

async function editorPanel(ctx: RouteContext, rt: Runtime): Promise<{ blocks: Blocks }> {
	const entry = ctx.ui && "entry" in ctx.ui ? ctx.ui.entry : undefined;
	if (!entry) return { blocks: [{ type: "context", text: "記事を保存すると表示されます。" }] };
	const input = ctx.input;
	const days = isRecord(input) && input.type === "block_action" && input.action_id === "period" ? clampDays(input.value) : DEFAULT_DAYS;
	const url = await ctx.content?.getPublicUrl?.(entry.collection, entry.id);
	if (!url) return { blocks: [{ type: "context", text: "公開すると閲覧数を表示します。" }] };
	const stats = await pageStats(ctx, rt, { url, days, top: DEFAULT_TOP });
	return { blocks: [periodButtons("period", days), ...statsBlocks(stats, true)] };
}

// ---------------------------------------------------------------------------
// MCP schemas

const pageStatsInput = z
	.object({
		url: z.string().min(1).optional().describe("Full URL (https://example.com/posts/hello) or site path (/posts/hello)."),
		collection: z.string().min(1).optional().describe("With id: an entry; its public URL is used."),
		id: z.string().min(1).optional(),
		days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete UTC days ending yesterday, 1-${MAX_DAYS}. The previous period has the same length.`),
		top: z.number().int().min(0).max(20).default(DEFAULT_TOP).describe("How many referrers and countries to return (0 for none)."),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const siteStatsInput = z.object({
	days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete UTC days ending yesterday, 1-${MAX_DAYS}. The previous period has the same length.`),
	top: z.number().int().min(1).max(20).default(10).describe("How many rows to return for pages, referrers, countries, devices and browsers."),
});

const countRows = (field: string) => z.array(z.object({ [field]: z.string(), pageviews: z.number() }));
const vitalStat = z.object({ p75: z.number().nullable(), good: z.number(), needsImprovement: z.number(), poor: z.number() });

const siteStatsOutput = z.object({
	...commonOutputShape,
	host: z.string().nullable().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	pageviews: z.number().optional(),
	visits: z.number().optional(),
	daily: z.array(z.object({ date: z.string(), pageviews: z.number(), visits: z.number() })).optional(),
	pages: z.array(z.object({ host: z.string(), path: z.string(), pageviews: z.number(), visits: z.number() })).optional(),
	referrers: countRows("source").optional(),
	countries: countRows("country").optional(),
	devices: countRows("device").optional(),
	browsers: countRows("browser").optional(),
	sampleInterval: z.number().optional(),
	excludedPaths: z.array(z.string()).optional(),
	vitals: z.object({ samples: z.number(), lcp: vitalStat, inp: vitalStat, cls: vitalStat }).nullable().optional(),
	dashboardUrl: z.string().optional(),
	note: z.string().optional(),
});

const pageStatsOutput = z.object({
	...commonOutputShape,
	host: z.string().nullable().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	pageviews: z.number().optional(),
	visits: z.number().optional(),
	daily: z.array(z.object({ date: z.string(), pageviews: z.number(), visits: z.number() })).optional(),
	referrers: z.array(z.object({ source: z.string(), pageviews: z.number() })).optional(),
	countries: z.array(z.object({ country: z.string(), pageviews: z.number() })).optional(),
	sampleInterval: z.number().optional(),
	dashboardUrl: z.string().optional(),
	note: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Plugin

export function createPlugin(options: WebAnalyticsOptions = {}, deps: Deps = {}) {
	const rt: Runtime = { options, deps, cache: new ShortCache() };
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["network:request", "content:read"],
		allowedHosts: ["api.cloudflare.com"],
		admin: {
			settingsSchema: {
				accountId: { type: "string", label: "Account ID", description: "Cloudflare のアカウント ID（ダッシュボードのアカウントホームに表示）" },
				siteTag: { type: "string", label: "Site tag", description: "Web Analytics でサイトを開いたときのアドレスにある siteTag~in= の後ろの値（JS スニペットの token とは別の値）" },
				hostname: { type: "string", label: "ホスト名（任意）", description: "数えるホスト（例: example.com）。サイト全体の集計と、パスだけを渡したときに使う。空なら site tag の全ホスト" },
				excludePaths: {
					type: "string",
					label: "サイト全体の集計から外すパス（任意）",
					description: "前方一致で、* は任意の文字列。カンマか改行で区切る。空なら */_emdash（EmDash の管理画面）。「-」なら何も外さない。* だけの指定は全件を外して 0 になるため無視する。URL やパスを指定したページ別の表示は対象外",
				},
				cacheMinutes: {
					type: "number",
					label: "キャッシュする時間（分）",
					description: "同じ問い合わせの答えを Worker のメモリに置いておく時間。0〜60。0 なら毎回 Cloudflare に問い合わせる。データベースなどには保存しない",
					default: DEFAULT_CACHE_MINUTES,
					min: 0,
					max: 60,
				},
				apiToken: { type: "secret", label: "API トークン", description: "Account Analytics: Read の権限。EMDASH_ENCRYPTION_KEY が必要。Workers シークレットで渡す場合は空のまま" },
			},
			pages: [{ path: "/", label: "Web Analytics", icon: "chart-line" }],
			widgets: [{ id: WIDGET_ID, title: "Web Analytics（直近7日）", size: "half" }],
			editorPanels: [
				{ id: "analytics", title: "閲覧数", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) },
			],
		},
		routes: {
			admin: {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => adminPage(ctx, rt),
			},
			"editor-panel": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => editorPanel(ctx, rt),
			},
			"site-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<SiteStats | Failure> => {
					const parsed = siteStatsInput.safeParse(ctx.input ?? {});
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return siteStats(ctx, rt, parsed.data.days, parsed.data.top);
				},
			},
			"page-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<PageStats | Failure> => {
					const parsed = pageStatsInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageStats(ctx, rt, parsed.data);
				},
			},
		},
		mcp: {
			tools: {
				Site_Stats: {
					description:
						"Cloudflare Web Analytics for the whole site, read live (nothing is stored): pageviews and visits (also in metrics, with the previous period of the same length and the change), a daily series over the last `days` complete UTC days ending yesterday, the top pages (host and path), referrer hosts, countries, device types and browsers, and Core Web Vitals at the 75th percentile (LCP and INP in milliseconds, CLS as a score) with good / needs-improvement / poor sample counts (vitals is null without samples; a p75 is null when Cloudflare has no value for it, as for CLS and INP outside Chromium). Counts only the configured hostname when one is set, otherwise every host of the site tag, and leaves out the paths in excludedPaths (EmDash's admin by default). Use Page_Stats for one page. dashboardUrl opens the same numbers on the Cloudflare dashboard (its last 30 days at most; it needs a Cloudflare login; it also counts the excluded paths). Counts are sampled estimates: Cloudflare records about one page view in sampleInterval and multiplies by it, so counts move in steps of sampleInterval. Pageviews and visits exclude bots; Core Web Vitals include them, as the dashboard does. Answers can come from a short in-memory cache (cached, fetchedAt).",
					route: "site-stats",
					input: siteStatsInput,
					output: siteStatsOutput,
					destructive: false,
				},
				Page_Stats: {
					description:
						"Cloudflare Web Analytics for one page of this site, read live (nothing is stored): pageviews and visits (also in metrics, with the previous period of the same length and the change), a daily series, top referrer hosts and countries over the last `days` complete UTC days ending yesterday. Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used; unpublished entries have none). A path without a host counts on the configured hostname, or on every host of the site tag when none is set. Counts are sampled estimates (Cloudflare records about one page view in sampleInterval and multiplies by it), bots excluded; small pages can show 0. dashboardUrl (also in links) opens the same page on the Cloudflare dashboard (its last 30 days at most; it needs a Cloudflare login). Answers can come from a short in-memory cache (cached, fetchedAt).",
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
