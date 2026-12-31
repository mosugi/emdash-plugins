/**
 * clarity: show Microsoft Clarity's main numbers inside EmDash, for the whole site
 * and for one page, from Clarity's Data Export API
 * (GET https://www.clarity.ms/export-data/api/v1/project-live-insights).
 *
 * The API only covers the last 1, 2 or 3 days (24/48/72 hours before the call) and
 * allows 10 requests per project per day. So:
 * - nothing is fetched when a screen opens: the admin page, the dashboard widget and
 *   the entry editor panel show what was fetched recently, or a button that fetches;
 * - an answer is kept in the Worker's memory for a while (60 minutes by default) and
 *   shared by every screen and MCP tool, so pressing around doesn't spend requests.
 *   It is never written to the database or KV, and is gone when the isolate ends.
 *
 * One request with dimension1=URL returns every page at once, so per-page numbers for
 * any number of pages cost one request per period. The site totals are a second
 * request without a dimension (sessions span pages, so page rows can't be summed).
 *
 * - Admin page "Clarity": sessions, users, pages per session, scroll depth,
 *   engagement time, the share of sessions with rage clicks, dead clicks, quick backs,
 *   excessive scrolling, script errors and error clicks, and the pages, with a
 *   drill-down to one page.
 * - Recordings worth watching, at the top of every screen: up to five sessions
 *   with rage clicks, errors and so on, then the longest ones, each with a link to the
 *   recording. They come from the endpoint Microsoft's own MCP server uses
 *   (POST https://clarity.microsoft.com/mcp/recordings/sample), with the same token.
 * - Dashboard widget: the site totals.
 * - Entry editor panel: links that open Clarity's dashboard, recordings and heatmaps
 *   filtered to the entry (right away, without asking Clarity), and its numbers once
 *   fetched.
 * - MCP tools `clarity__Site_Stats`, `clarity__Page_Stats` and `clarity__Page_Links`
 *   (links only, no request to Clarity).
 *
 * Every success carries the fields shared by the analytics plugins (period, path, url,
 * metrics, links, cached, fetchedAt). previousPeriod and each metric's previous value
 * are always null: the API can't be asked for the days before the last three.
 *
 * Every route needs EmDash's content:read_drafts permission (contributors and up).
 *
 * Configuration: the Data Export API token, from the settings page (a secret field,
 * which needs EMDASH_ENCRYPTION_KEY) or a Workers secret (CLARITY_API_TOKEN by
 * default); optionally the project ID (for "open in Clarity" links), the host and how
 * long answers are kept in memory (cacheMinutes, 0-60, default 60).
 */
import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginDescriptor, RouteContext } from "emdash";
import {
	type CommonFields,
	type Failure,
	type Link,
	type Metric,
	type Period,
	ShortCache,
	commonOutputShape,
	fail,
	hashKey,
	isRecord,
	linksBlocks,
	metric,
	parseCacheMinutes,
	parseTarget,
	targetUrl,
	text,
} from "@mosugi/emdash-analytics-shared";
import pkg from "../package.json" with { type: "json" };

export { parseTarget };

const PLUGIN_ID = "clarity";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

const API_URL = "https://www.clarity.ms/export-data/api/v1/project-live-insights";
const RECORDINGS_URL = "https://clarity.microsoft.com/mcp/recordings/sample";
const DEFAULT_TOKEN_ENV = "CLARITY_API_TOKEN";
const DEFAULT_CACHE_MINUTES = 60;
const MAX_DAYS = 3;
const DEFAULT_DAYS = 3;
const DEFAULT_TOP = 10;
const PERIODS = [1, 2, 3];
const WIDGET_ID = "overview";

export interface ClarityOptions {
	/** Clarity project ID, only for the "open in Clarity" links. The settings page value wins when set. */
	projectId?: string;
	/** Host to count (e.g. "example.com"): the page list shows only it, and a path given without a host counts on it. Without it, every host Clarity recorded is shown. */
	hostname?: string;
	/** Workers secret (env var) holding the API token, used when the settings page has none. Default CLARITY_API_TOKEN. */
	apiTokenEnv?: string;
	/** Minutes an answer is kept in the Worker's memory and reused, 0-60. Default 60; 0 asks Clarity every time. The settings page value wins when set. */
	cacheMinutes?: number;
	/** Collections that get the entry editor panel. Default: all. */
	collections?: string[];
}

export function clarityPlugin(options: ClarityOptions = {}): PluginDescriptor<ClarityOptions> {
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

/** Clarity's "smart events". The API calls them DeadClickCount and so on. */
export const FRICTIONS = [
	{ key: "rageClicks", metric: "rageclickcount", label: "レイジクリック" },
	{ key: "deadClicks", metric: "deadclickcount", label: "デッドクリック" },
	{ key: "quickbacks", metric: "quickbackclick", label: "クイックバック" },
	{ key: "excessiveScroll", metric: "excessivescroll", label: "過剰なスクロール" },
	{ key: "scriptErrors", metric: "scripterrorcount", label: "スクリプトエラー" },
	{ key: "errorClicks", metric: "errorclickcount", label: "エラークリック" },
] as const;

export type FrictionKey = (typeof FRICTIONS)[number]["key"];

export interface Friction {
	/** Share of sessions with the event, 0-100. */
	sessionsPercentage: number | null;
	/** How many times it happened. */
	count: number;
}

export interface Metrics {
	/** Sessions without bot sessions. */
	sessions: number;
	botSessions: number;
	/** Distinct users. */
	users: number;
	pagesPerSession: number | null;
	/** Average scroll depth, 0-100. */
	scrollDepth: number | null;
	/** Engagement time in seconds, as Clarity returns it. */
	totalTime: number | null;
	activeTime: number | null;
	frictions: Record<FrictionKey, Friction>;
}

export interface PageRow extends Metrics {
	url: string;
}

export interface Breakdown {
	name: string;
	count: number;
}

export interface SiteStats extends Metrics, CommonFields {
	ok: true;
	days: number;
	host: string | null;
	pages: PageRow[];
	/** Other breakdowns Clarity returned without a dimension (devices, browsers…), when it did. */
	breakdowns: Record<string, Breakdown[]>;
	dashboardUrl?: string;
	note: string;
}

export interface PageStats extends Metrics, CommonFields {
	ok: true;
	days: number;
	host: string | null;
	path: string;
	/** Clarity's URLs that were counted for this page (query strings and trailing slashes vary). */
	urls: string[];
	/** The Clarity dashboard, recordings and heatmaps filtered to this page (when a project ID is set and the page's URL is known). */
	dashboardUrl?: string;
	recordingsUrl?: string;
	heatmapsUrl?: string;
	note: string;
}

/** Page_Links: links to Clarity's screens for one page, without asking Clarity. */
export interface PageLinks {
	ok: true;
	path: string;
	url: string | null;
	links: Link[];
	note: string;
}

/** Clarity's answer for one period and dimension, as parsed. */
interface Insights {
	fetchedAt: number;
	/** Metrics by row key: "" without a dimension, the URL with dimension1=URL. */
	rows: Map<string, Metrics>;
	breakdowns: Record<string, Breakdown[]>;
}

interface Config {
	token: string;
	projectId: string | null;
	hostname: string | null;
	cacheMs: number;
}

/** What the links need: no token, since they don't ask Clarity. */
interface LinkConfig {
	projectId: string | null;
	hostname: string | null;
}

interface Deps {
	/** Stands in for the Workers env (tests). */
	env?: Record<string, unknown>;
	/** Stands in for the clock (tests). */
	now?: () => number;
}

const NOTE =
	"Microsoft Clarity Data Export API: the last `days` × 24 hours before fetchedAt, at most 3 days; period gives the UTC dates that window touches. previousPeriod and every metric's previous value are null, because the API can't be asked for the days before (it covers only the last 1-3 days and allows 10 requests per project per day). Answers are reused from memory for a while. sessions excludes bots. In metrics, ratios are 0-1; the older top-level fields keep Clarity's 0-100 for percentages and scrollDepth. Engagement times are seconds as Clarity returns them.";

const LINKS_NOTE =
	"Links to Clarity's dashboard, recordings and heatmaps filtered to sessions that visited this page; Clarity is not asked. They use the parameters Clarity's own screens put in the address (undocumented), cover the last 3 days, and need a Clarity login. Without a project ID there are no links; without a known host only the plain dashboard is linked.";

const SITE_NOTE = `${NOTE} The totals cover the whole Clarity project, whatever hostname is set; hostname only filters pages.`;

const MERGED_NOTE =
	" Clarity recorded this page under several URLs (see urls), so their rows are added up: a session that saw more than one of them counts once per URL, so sessions and users can be higher than the real figure, and the averages lean toward such sessions.";

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** "Rage Click Count", "RageClickCount" → "rageclickcount". The docs and the API spell them differently. */
export function metricKey(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** A field by name, ignoring case (the API has sent both PagesPerSessionPercentage and pagesPerSessionPercentage). */
function field(info: Record<string, unknown>, ...names: string[]): unknown {
	for (const name of names) {
		const lower = name.toLowerCase();
		for (const [key, value] of Object.entries(info)) if (key.toLowerCase() === lower) return value;
	}
	return undefined;
}

/** Counts come as strings ("9554"), percentages as numbers. */
function toNumber(value: unknown): number | null {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
	return Number.isFinite(n) ? n : null;
}

function emptyMetrics(): Metrics {
	const frictions = {} as Record<FrictionKey, Friction>;
	for (const f of FRICTIONS) frictions[f.key] = { sessionsPercentage: null, count: 0 };
	return { sessions: 0, botSessions: 0, users: 0, pagesPerSession: null, scrollDepth: null, totalTime: null, activeTime: null, frictions };
}

const TRAFFIC = "traffic";
const SCROLL = "scrolldepth";
const ENGAGEMENT = "engagementtime";
const KNOWN = new Set<string>([TRAFFIC, SCROLL, ENGAGEMENT, ...FRICTIONS.map((f) => f.metric)]);

function rowKey(info: Record<string, unknown>): string {
	return text(field(info, "Url", "URL")) ?? "";
}

/**
 * A breakdown row of a metric we don't know the shape of (Device, Browser, Popular Pages…):
 * the first non-numeric string is the name, the first count-like field the count.
 */
function breakdownRow(info: Record<string, unknown>): Breakdown | null {
	let name: string | null = null;
	let count: number | null = null;
	for (const [key, value] of Object.entries(info)) {
		if (name === null && typeof value === "string" && value.trim() && toNumber(value) === null) name = value.trim();
		else if (count === null && /count|session|visit|view/i.test(key)) count = toNumber(value);
	}
	return name !== null && count !== null ? { name, count } : null;
}

/** Turn the API's JSON array into rows of metrics. */
export function parseInsights(body: unknown, fetchedAt: number): Insights | Failure {
	if (!Array.isArray(body)) return fail("UPSTREAM_ERROR", "Clarity returned an unexpected answer (not a list of metrics).");
	const rows = new Map<string, Metrics>();
	const breakdowns: Record<string, Breakdown[]> = {};
	const row = (key: string) => {
		let m = rows.get(key);
		if (!m) rows.set(key, (m = emptyMetrics()));
		return m;
	};
	for (const metric of body) {
		if (!isRecord(metric) || typeof metric.metricName !== "string" || !Array.isArray(metric.information)) continue;
		const name = metricKey(metric.metricName);
		const infos = metric.information.filter(isRecord);
		if (!KNOWN.has(name)) {
			const list = infos.map(breakdownRow).filter((b): b is Breakdown => b !== null);
			if (list.length) breakdowns[metric.metricName] = list.sort((a, b) => b.count - a.count);
			continue;
		}
		for (const info of infos) {
			const m = row(rowKey(info));
			if (name === TRAFFIC) {
				const total = toNumber(field(info, "totalSessionCount")) ?? 0;
				const bots = toNumber(field(info, "totalBotSessionCount")) ?? 0;
				m.botSessions = bots;
				// Clarity counts bot sessions inside totalSessionCount.
				m.sessions = Math.max(total - bots, 0);
				m.users = toNumber(field(info, "distinctUserCount", "distantUserCount")) ?? 0;
				m.pagesPerSession = toNumber(field(info, "pagesPerSessionPercentage"));
			} else if (name === SCROLL) {
				m.scrollDepth = toNumber(field(info, "averageScrollDepth"));
			} else if (name === ENGAGEMENT) {
				m.totalTime = toNumber(field(info, "totalTime"));
				m.activeTime = toNumber(field(info, "activeTime"));
			} else {
				const f = FRICTIONS.find((x) => x.metric === name);
				if (f) {
					m.frictions[f.key] = {
						sessionsPercentage: toNumber(field(info, "sessionsWithMetricPercentage")),
						count: toNumber(field(info, "subTotal")) ?? 0,
					};
				}
			}
		}
	}
	return { fetchedAt, rows, breakdowns };
}

function bare(path: string): string {
	return path === "/" ? "/" : path.replace(/\/+$/, "") || "/";
}

/** Whether one of Clarity's URLs is the page: same host (when given) and path, ignoring query, fragment and a trailing slash. */
export function sameUrl(clarityUrl: string, target: { host: string | null; path: string }): boolean {
	const parsed = parseTarget(clarityUrl);
	if (!parsed) return false;
	if (target.host && parsed.host !== target.host) return false;
	return bare(parsed.path) === bare(target.path);
}

/** Weighted mean of the values that exist. */
function mean(items: Array<{ value: number | null; weight: number }>): number | null {
	const known = items.filter((i) => i.value !== null);
	if (!known.length) return null;
	const weight = known.reduce((s, i) => s + i.weight, 0);
	if (weight <= 0) return known.reduce((s, i) => s + (i.value ?? 0), 0) / known.length;
	return known.reduce((s, i) => s + (i.value ?? 0) * i.weight, 0) / weight;
}

/**
 * Several rows of one page (query strings, trailing slashes) as one: counts add up, averages weigh by sessions.
 * Clarity gives no session IDs, so a session that reached two of the URLs is counted in both rows: the sums are
 * an upper bound, and callers say so when more than one row was merged.
 */
export function mergeRows(rows: Metrics[]): Metrics {
	if (rows.length === 1 && rows[0]) return rows[0];
	const merged = emptyMetrics();
	const weighted = (pick: (m: Metrics) => number | null) => mean(rows.map((m) => ({ value: pick(m), weight: m.sessions + m.botSessions })));
	merged.sessions = rows.reduce((s, m) => s + m.sessions, 0);
	merged.botSessions = rows.reduce((s, m) => s + m.botSessions, 0);
	merged.users = rows.reduce((s, m) => s + m.users, 0);
	merged.pagesPerSession = weighted((m) => m.pagesPerSession);
	merged.scrollDepth = weighted((m) => m.scrollDepth);
	merged.totalTime = weighted((m) => m.totalTime);
	merged.activeTime = weighted((m) => m.activeTime);
	for (const f of FRICTIONS) {
		merged.frictions[f.key] = {
			sessionsPercentage: weighted((m) => m.frictions[f.key].sessionsPercentage),
			count: rows.reduce((s, m) => s + m.frictions[f.key].count, 0),
		};
	}
	return merged;
}

/** Pages from a dimension1=URL answer: one row per URL, most sessions first, only the host when one is set. */
export function pageRows(insights: Insights, host: string | null): PageRow[] {
	const pages: PageRow[] = [];
	for (const [url, m] of insights.rows) {
		if (!url) continue;
		if (host && parseTarget(url)?.host !== host) continue;
		pages.push({ url, ...m });
	}
	return pages.sort((a, b) => b.sessions - a.sessions || b.users - a.users);
}

/** The project's dashboard on clarity.microsoft.com (it can't be opened filtered to a URL from a link). */
export type ClarityView = "dashboard" | "impressions" | "heatmaps";

/**
 * A Clarity screen of the project: the dashboard, recordings (impressions) or heatmaps, over the last 3 days.
 * With pageUrl, filtered to sessions that visited exactly that URL ("URL=2;4;<url>": 2 = Visited URL, 4 = is exactly).
 * Clarity doesn't document these parameters; they are the ones its own screens put in the address.
 */
export function dashboardUrl(projectId: string | null, pageUrl?: string | null, view: ClarityView = "dashboard"): string | undefined {
	if (!projectId) return undefined;
	const query = new URLSearchParams({ date: "Last 3 days" });
	if (pageUrl) query.set("URL", `2;4;${pageUrl}`);
	return `https://clarity.microsoft.com/projects/view/${encodeURIComponent(projectId)}/${view}?${query.toString().replace(/\+/g, "%20")}`;
}

/**
 * The URL to filter Clarity's screens by ("is exactly" matches one URL): a recorded one without a query string, else
 * the only recorded one, else the page's own URL. Other recorded variants (with a query) are left out of the filter.
 */
function filterUrl(urls: string[], target: { host: string | null; path: string }): string | null {
	const plain = urls.find((url) => !url.includes("?"));
	if (plain) return plain;
	if (urls.length === 1) return urls[0] ?? null;
	return target.host ? `https://${target.host}${target.path}` : null;
}

/** Links to the project's screens, filtered to a page when its URL is known. */
export function clarityLinks(projectId: string | null, page: string | null): Link[] {
	const dashboard = dashboardUrl(projectId, page);
	if (!dashboard) return [];
	const links: Link[] = [{ label: "Clarity で開く", url: dashboard }];
	if (page) {
		links.push({ label: "録画", url: dashboardUrl(projectId, page, "impressions") ?? dashboard });
		links.push({ label: "ヒートマップ", url: dashboardUrl(projectId, page, "heatmaps") ?? dashboard });
	}
	return links;
}

/** The UTC dates touched by the `days` × 24 hours before fetchedAt. Clarity counts hours, not calendar days. */
export function clarityPeriod(fetchedAt: number, days: number): Period {
	const date = (time: number) => new Date(time).toISOString().slice(0, 10);
	return { start: date(fetchedAt - days * 86_400_000), end: date(fetchedAt), days, timeZone: "UTC" };
}

function ratio(percent: number | null): number | null {
	return percent === null ? null : Math.round(percent * 100) / 10_000;
}

/** The numbers in the shared shape. Ratios become 0-1. No previous values: see NOTE. */
export function metricList(m: Metrics): Metric[] {
	return [
		metric("sessions", "セッション", "count", m.sessions),
		metric("users", "ユーザー", "count", m.users),
		metric("pagesPerSession", "ページ/セッション", "count", m.pagesPerSession),
		metric("scrollDepth", "スクロール深度", "ratio", ratio(m.scrollDepth)),
		metric("activeTime", "エンゲージメント時間（アクティブ）", "seconds", m.activeTime),
		metric("totalTime", "エンゲージメント時間（全体）", "seconds", m.totalTime),
		...FRICTIONS.map((f) => metric(f.key, `${f.label}のあったセッション`, "ratio", ratio(m.frictions[f.key].sessionsPercentage))),
	];
}

function commonFields(fetchedAt: number, days: number, cached: boolean, path: string | null, url: string | null, m: Metrics, links: Link[]): CommonFields {
	return {
		period: clarityPeriod(fetchedAt, days),
		previousPeriod: null,
		path,
		url,
		metrics: metricList(m),
		links,
		cached,
		fetchedAt: new Date(fetchedAt).toISOString(),
	};
}

// ---------------------------------------------------------------------------
// Configuration, cache and fetching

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

async function loadConfig(ctx: RouteContext, options: ClarityOptions, deps: Deps): Promise<Config | Failure> {
	const token = (await setting(ctx, "apiToken")) ?? text((await workersEnv(deps))[options.apiTokenEnv ?? DEFAULT_TOKEN_ENV]);
	if (!token) {
		return fail("NOT_CONFIGURED", `Set the Data Export API token on the plugin's settings page (or the ${options.apiTokenEnv ?? DEFAULT_TOKEN_ENV} Workers secret).`);
	}
	const minutes = parseCacheMinutes(await rawSetting(ctx, "cacheMinutes"), parseCacheMinutes(options.cacheMinutes, DEFAULT_CACHE_MINUTES));
	return { token, ...(await loadLinkConfig(ctx, options)), cacheMs: minutes * 60_000 };
}

async function loadLinkConfig(ctx: RouteContext, options: ClarityOptions): Promise<LinkConfig> {
	const projectId = (await setting(ctx, "projectId")) ?? text(options.projectId);
	const hostname = ((await setting(ctx, "hostname")) ?? text(options.hostname))?.toLowerCase() ?? null;
	return { projectId, hostname };
}

/**
 * Answers kept in this isolate's memory only: never written to the database or KV, and gone when the
 * isolate ends. Keyed by a hash of the token, so two sites or tokens never share one.
 */
const cache = new Map<string, Insights>();

/** Forget every kept answer (tests). */
export function clearCache(): void {
	recordingsCache.clear();
	cache.clear();
	inflight.clear();
}

type Dimension = "" | "URL";

function cacheKey(config: Config, days: number, dimension: Dimension): string {
	return hashKey([config.token, String(days), dimension]);
}

function cached(config: Config, days: number, dimension: Dimension, now: number): Insights | null {
	const hit = cache.get(cacheKey(config, days, dimension));
	return hit && config.cacheMs > 0 && now - hit.fetchedAt < config.cacheMs ? hit : null;
}

function errorFor(status: number): Failure {
	if (status === 429) return fail("RATE_LIMITED", "Clarity's daily limit (10 requests per project) is used up. Try again tomorrow (UTC).");
	if (status === 401) return fail("AUTH_ERROR", "Clarity: the API token is missing, invalid or expired (HTTP 401). Generate a new one under Settings → Data Export.");
	if (status === 403) return fail("AUTH_ERROR", "Clarity: the token isn't allowed for this project (HTTP 403).");
	if (status === 400) return fail("UPSTREAM_ERROR", "Clarity rejected the request (HTTP 400).");
	return fail("UPSTREAM_ERROR", `Clarity: HTTP ${status}.`);
}

type Fetched = { insights: Insights; cached: boolean } | Failure;

/** Requests to Clarity still on their way, by cache key, so callers that arrive meanwhile share one request of the daily 10. */
const inflight = new Map<string, Promise<Fetched>>();

/** One period and dimension: from memory when fresh enough, from Clarity unless cacheOnly. Null: nothing kept and not fetched. */
async function insights(
	ctx: RouteContext,
	config: Config,
	deps: Deps,
	days: number,
	dimension: Dimension,
	cacheOnly: boolean,
): Promise<Fetched | null> {
	const now = deps.now?.() ?? Date.now();
	const hit = cached(config, days, dimension, now);
	if (hit) return { insights: hit, cached: true };
	if (cacheOnly) return null;
	const key = cacheKey(config, days, dimension);
	const pending = inflight.get(key);
	if (pending) return pending;
	const request = fetchInsights(ctx, config, days, dimension, now).finally(() => inflight.delete(key));
	inflight.set(key, request);
	return request;
}

async function fetchInsights(ctx: RouteContext, config: Config, days: number, dimension: Dimension, now: number): Promise<Fetched> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	const query = new URLSearchParams({ numOfDays: String(days) });
	if (dimension) query.set("dimension1", dimension);
	let response: Response;
	try {
		response = await ctx.http.fetch(`${API_URL}?${query}`, {
			method: "GET",
			headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Clarity: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!response.ok) return errorFor(response.status);
	const body: unknown = await response.json().catch(() => null);
	const parsed = parseInsights(body, now);
	if ("ok" in parsed) return parsed;
	if (config.cacheMs > 0) cache.set(cacheKey(config, days, dimension), parsed);
	return { insights: parsed, cached: false };
}

const NOT_FETCHED = "NOT_FETCHED" as const;

// ---------------------------------------------------------------------------
// Recordings worth watching

/**
 * The filter that finds sessions with each event, most telling first. Names and values are those of
 * the list-session-recordings tool in @microsoft/clarity-mcp-server.
 */
const SIGNALS: Array<{ key: FrictionKey; filter: Record<string, unknown> }> = [
	{ key: "rageClicks", filter: { rageClickPresent: true } },
	{ key: "errorClicks", filter: { clickErrors: [""] } },
	{ key: "scriptErrors", filter: { javascriptErrors: [""] } },
	{ key: "deadClicks", filter: { deadClickPresent: true } },
	{ key: "quickbacks", filter: { quickbackClickPresent: true } },
	{ key: "excessiveScroll", filter: { excessiveScrollPresent: true } },
];
/** Events asked about at once, so one press sends at most this many requests plus one (the longest sessions). */
const MAX_SIGNALS = 3;
const MAX_RECORDINGS = 5;
/** SessionDuration_DESC in the MCP server's SortOptionsEnum; the endpoint takes the number. */
const SORT_LONGEST = 3;
const LONGEST = "滞在が長い";

export interface Recording {
	/** Opens the recording in Clarity (needs a Clarity login). */
	url: string;
	/** Why it is worth watching (Japanese labels). */
	reasons: string[];
	/** When the session started (ISO 8601), its length and device, when Clarity's answer has them in a form that can be read. */
	startedAt: string | null;
	durationSeconds: number | null;
	device: string | null;
}

interface Recordings {
	ok: true;
	recordings: Recording[];
}

const recordingsCache = new ShortCache();

/** A link to clarity.microsoft.com anywhere in the record, preferring the player. */
function recordingUrl(record: Record<string, unknown>): string | null {
	const links: string[] = [];
	for (const value of Object.values(record)) {
		if (typeof value !== "string") continue;
		try {
			const url = new URL(value);
			if (url.protocol === "https:" && url.hostname === "clarity.microsoft.com") links.push(url.href);
		} catch {
			// Not a URL.
		}
	}
	return links.find((link) => link.includes("/player/")) ?? links[0] ?? null;
}

/** Seconds from "1:23", "00:01:23.4", or a number whose field name says the unit. Anything else is left out, not guessed. */
function durationSeconds(record: Record<string, unknown>): number | null {
	for (const [key, value] of Object.entries(record)) {
		if (!/duration/i.test(key)) continue;
		if (typeof value === "string" && /^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(value)) {
			return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
		}
		const n = toNumber(value);
		if (n === null) continue;
		if (/(ms|millis|milliseconds)$/i.test(key)) return n / 1000;
		if (/(sec|secs|seconds)$/i.test(key)) return n;
		if (/(min|mins|minutes)$/i.test(key)) return n * 60;
	}
	return null;
}

function startedAt(record: Record<string, unknown>): string | null {
	for (const [key, value] of Object.entries(record)) {
		if (!/start|date|timestamp/i.test(key) || typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(value)) continue;
		const time = Date.parse(value);
		if (Number.isFinite(time)) return new Date(time).toISOString();
	}
	return null;
}

/**
 * The sessions in an answer of the recordings endpoint. Microsoft doesn't document its fields, so the list
 * is found by shape (records that hold a clarity.microsoft.com link) and the rest is read only when it is
 * unambiguous. Null: there are records, but none with a link, so the format isn't one we can read.
 */
export function parseRecordings(body: unknown): Array<Omit<Recording, "reasons">> | null {
	const lists = Array.isArray(body) ? [body] : isRecord(body) ? Object.values(body).filter(Array.isArray) : [];
	if (!lists.length) return null;
	const records = lists.flat().filter(isRecord);
	const found = records.flatMap((record) => {
		const url = recordingUrl(record);
		if (!url) return [];
		return [{ url, startedAt: startedAt(record), durationSeconds: durationSeconds(record), device: text(field(record, "device", "deviceType")) }];
	});
	return found.length || !lists.flat().length ? found : null;
}

/** Every URL of the page: any query string or fragment, with or without a trailing slash. */
export function pageRegex(target: { host: string | null; path: string }): string {
	const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const path = bare(target.path);
	return `^https?://${target.host ? escape(target.host) : "[^/]+"}${path === "/" ? "" : escape(path)}/?([?#].*)?$`;
}

async function askRecordings(ctx: RouteContext, token: string, body: Record<string, unknown>): Promise<Array<Omit<Recording, "reasons">> | Failure> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	let response: Response;
	try {
		response = await ctx.http.fetch(RECORDINGS_URL, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Clarity: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!response.ok) return fail(response.status === 429 ? "RATE_LIMITED" : response.status === 401 || response.status === 403 ? "AUTH_ERROR" : "UPSTREAM_ERROR", `Clarity recordings: HTTP ${response.status}.`);
	return parseRecordings(await response.json().catch(() => null)) ?? fail("UPSTREAM_ERROR", "Clarity recordings: the answer has an unknown format.");
}

/**
 * The recordings to watch first: sessions with the events the numbers say happened (a session with several
 * comes first), then the longest ones. Asked after the numbers, so it can't use up their requests first.
 * Null: nothing kept and not fetched.
 */
async function topRecordings(
	ctx: RouteContext,
	options: ClarityOptions,
	deps: Deps,
	stats: SiteStats | PageStats,
	cacheOnly: boolean,
): Promise<Recordings | Failure | null> {
	if (stats.sessions === 0) return { ok: true, recordings: [] };
	const config = await loadConfig(ctx, options, deps);
	if ("ok" in config) return config;
	const now = deps.now ?? Date.now;
	const page = stats.path === null ? null : pageRegex({ host: stats.host, path: stats.path });
	const key = hashKey([config.token, String(stats.days), page ?? "", stats.fetchedAt]);
	const minutes = config.cacheMs / 60_000;
	if (cacheOnly) return recordingsCache.peek<Recordings>(key, now(), minutes)?.value ?? null;
	const load = async (): Promise<Recordings | Failure> => {
		const end = now();
		const date = { start: new Date(end - stats.days * 86_400_000).toISOString(), end: new Date(end).toISOString() };
		const base = { date, ...(page ? { visitedUrls: [{ url: page, operator: "matchesRegex" }] } : {}) };
		const signals = SIGNALS.filter((s) => stats.frictions[s.key].count > 0 || (stats.frictions[s.key].sessionsPercentage ?? 0) > 0).slice(0, MAX_SIGNALS);
		const asks = [
			...signals.map((s) => ({ reason: FRICTIONS.find((f) => f.key === s.key)?.label ?? s.key, filter: s.filter })),
			{ reason: LONGEST, filter: {} },
		];
		const answers = await Promise.all(
			asks.map((ask) => askRecordings(ctx, config.token, { sortBy: SORT_LONGEST, ...date, filters: { ...base, ...ask.filter }, count: MAX_RECORDINGS })),
		);
		const byUrl = new Map<string, Recording>();
		for (const [i, answer] of answers.entries()) {
			if (!Array.isArray(answer)) return answer;
			for (const found of answer) {
				const reason = asks[i]?.reason ?? "";
				const known = byUrl.get(found.url);
				if (!known) byUrl.set(found.url, { ...found, reasons: [reason] });
				else if (!known.reasons.includes(reason)) known.reasons.push(reason);
			}
		}
		// Array.prototype.sort is stable: ties keep the order of SIGNALS, then the longest session first.
		const events = (r: Recording) => r.reasons.filter((reason) => reason !== LONGEST).length;
		return { ok: true, recordings: [...byUrl.values()].sort((a, b) => events(b) - events(a)).slice(0, MAX_RECORDINGS) };
	};
	return (await recordingsCache.get<Recordings | Failure>(key, minutes, now, load)).value;
}

async function siteStats(
	ctx: RouteContext,
	options: ClarityOptions,
	deps: Deps,
	input: { days: number; top: number; cacheOnly?: boolean },
): Promise<SiteStats | Failure> {
	const config = await loadConfig(ctx, options, deps);
	if ("ok" in config) return config;
	const cacheOnly = input.cacheOnly ?? false;
	const totals = await insights(ctx, config, deps, input.days, "", cacheOnly);
	if (totals === null) return fail(NOT_FETCHED, "Not fetched yet.");
	if ("ok" in totals) return totals;
	let pages: PageRow[] = [];
	let fromCache = totals.cached;
	if (input.top > 0) {
		const byUrl = await insights(ctx, config, deps, input.days, "URL", cacheOnly);
		if (byUrl && "ok" in byUrl) return byUrl;
		if (byUrl) {
			pages = pageRows(byUrl.insights, config.hostname).slice(0, input.top);
			fromCache &&= byUrl.cached;
		}
	}
	const metrics = totals.insights.rows.get("") ?? emptyMetrics();
	return {
		ok: true,
		days: input.days,
		host: config.hostname,
		...metrics,
		...commonFields(totals.insights.fetchedAt, input.days, fromCache, null, null, metrics, clarityLinks(config.projectId, null)),
		pages,
		breakdowns: totals.insights.breakdowns,
		...(config.projectId ? { dashboardUrl: dashboardUrl(config.projectId) } : {}),
		note: SITE_NOTE,
	};
}

/** Resolve a URL, a path, or an entry to host and path. */
async function resolveTarget(
	ctx: RouteContext,
	config: LinkConfig,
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
	options: ClarityOptions,
	deps: Deps,
	input: { url?: string; collection?: string; id?: string; days: number; cacheOnly?: boolean },
): Promise<PageStats | Failure> {
	const config = await loadConfig(ctx, options, deps);
	if ("ok" in config) return config;
	const target = await resolveTarget(ctx, config, input);
	if ("ok" in target) return target;
	const byUrl = await insights(ctx, config, deps, input.days, "URL", input.cacheOnly ?? false);
	if (byUrl === null) return fail(NOT_FETCHED, "Not fetched yet.");
	if ("ok" in byUrl) return byUrl;
	const matches = [...byUrl.insights.rows].filter(([url]) => url && sameUrl(url, target));
	const urls = matches.map(([url]) => url);
	const page = filterUrl(urls, target);
	const links = config.projectId
		? {
				dashboardUrl: dashboardUrl(config.projectId, page),
				...(page
					? { recordingsUrl: dashboardUrl(config.projectId, page, "impressions"), heatmapsUrl: dashboardUrl(config.projectId, page, "heatmaps") }
					: {}),
			}
		: {};
	const metrics = matches.length ? mergeRows(matches.map(([, m]) => m)) : emptyMetrics();
	return {
		ok: true,
		days: input.days,
		host: target.host,
		urls,
		...metrics,
		...commonFields(byUrl.insights.fetchedAt, input.days, byUrl.cached, target.path, targetUrl(target), metrics, clarityLinks(config.projectId, page)),
		path: target.path,
		...links,
		note: matches.length > 1 ? NOTE + MERGED_NOTE : NOTE,
	};
}

/**
 * Links to Clarity's screens for one page, without spending a request. When a page request of any
 * period is kept in memory, the URL Clarity recorded is used for the filter, else the page's own URL.
 */
async function pageLinks(
	ctx: RouteContext,
	options: ClarityOptions,
	deps: Deps,
	input: { url?: string; collection?: string; id?: string },
): Promise<PageLinks | Failure> {
	const linkConfig = await loadLinkConfig(ctx, options);
	if (!linkConfig.projectId) return fail("NOT_CONFIGURED", "Set the Clarity project ID on the plugin's settings page to get links.");
	const target = await resolveTarget(ctx, linkConfig, input);
	if ("ok" in target) return target;
	let urls: string[] = [];
	const config = await loadConfig(ctx, options, deps);
	if (!("ok" in config)) {
		for (const days of [...PERIODS].reverse()) {
			const kept = await insights(ctx, config, deps, days, "URL", true);
			if (kept && !("ok" in kept)) {
				urls = [...kept.insights.rows.keys()].filter((url) => url && sameUrl(url, target));
				break;
			}
		}
	}
	return {
		ok: true,
		path: target.path,
		url: targetUrl(target),
		links: clarityLinks(linkConfig.projectId, filterUrl(urls, target)),
		note: LINKS_NOTE,
	};
}

// ---------------------------------------------------------------------------
// Block Kit (admin page, widget and editor panel)

type Blocks = Array<Record<string, unknown>>;

const LIMIT_NOTE = "Clarity の Data Export API で取れるのは直近1〜3日分だけで、1日10回までです。取得した結果はしばらくメモリーで使い回し、データベースには保存しません。";

function failureBlocks(failure: Failure): Blocks {
	const settings = failure.error === "NOT_CONFIGURED";
	const title = settings ? "設定が必要です" : failure.error === "RATE_LIMITED" ? "今日の取得回数を使い切りました" : "取得できませんでした";
	return [
		{ type: "banner", variant: "error", title, description: failure.message },
		...(settings ? [{ type: "actions", elements: [{ type: "link", label: "設定を開く", target: { kind: "plugin-settings" } }] }] : []),
	];
}

function fetchButton(actionId: string, days: number, requests: number, label = `直近${days}日の見るべき録画と数字を取得`): Record<string, unknown> {
	return {
		type: "actions",
		elements: [{ type: "button", action_id: actionId, label: `${label}（${requests}回分）`, value: days, style: "primary" }],
	};
}

function percent(value: number | null): string {
	return value === null ? "—" : `${Math.round(value * 10) / 10}%`;
}

function seconds(value: number | null): string {
	if (value === null) return "—";
	const s = Math.round(value);
	return s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`;
}

function decimal(value: number | null): string {
	return value === null ? "—" : String(Math.round(value * 100) / 100);
}

/** A two-column grid: a stats block puts every card on one row, which is unreadable on a phone. */
function totalsBlock(m: Metrics, compact: boolean): Record<string, unknown> {
	return {
		type: "fields",
		fields: [
			{ label: "セッション（ボット除く）", value: m.sessions.toLocaleString("ja-JP") },
			{ label: "ユーザー", value: m.users.toLocaleString("ja-JP") },
			{ label: "平均スクロール深度", value: percent(m.scrollDepth) },
			{ label: "操作していた時間", value: seconds(m.activeTime) },
			...(compact
				? []
				: [
						{ label: "開いていた時間", value: seconds(m.totalTime) },
						{ label: "ページ/セッション", value: decimal(m.pagesPerSession) },
					]),
		],
	};
}

function occurred(m: Metrics) {
	return FRICTIONS.filter((f) => m.frictions[f.key].count > 0 || (m.frictions[f.key].sessionsPercentage ?? 0) > 0);
}

/** Only the events that happened; six zeros say no more than one line does. */
function frictionBlock(m: Metrics): Record<string, unknown> {
	const found = occurred(m);
	if (!found.length) return { type: "context", text: "レイジクリックやエラーなど、気になる操作は記録されていません。" };
	return {
		type: "fields",
		fields: found.map((f) => ({ label: f.label, value: `${percent(m.frictions[f.key].sessionsPercentage)}（${m.frictions[f.key].count}回）` })),
	};
}

function jst(iso: string): string {
	return new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(5, 16).replace("T", " ");
}

function recordingBlocks(result: Recordings | Failure | null, allUrl: string | undefined, limit = MAX_RECORDINGS): Blocks {
	if (!result) return [];
	const header = { type: "header", text: "見るべき録画" };
	if (!result.ok) {
		return [
			header,
			{ type: "context", text: `録画を選べませんでした（${result.message}）${allUrl ? "。Clarity の一覧から確認してください。" : ""}` },
			...(allUrl ? linksBlocks([{ label: "録画の一覧", url: allUrl }]) : []),
		];
	}
	if (!result.recordings.length) return [header, { type: "context", text: "この期間の録画はありません。" }];
	const describe = (r: Recording) => {
		const details = [r.startedAt ? jst(r.startedAt) : null, r.durationSeconds === null ? null : seconds(r.durationSeconds), r.device].filter(Boolean).join("・");
		return r.reasons.join("、") + (details ? `（${details}）` : "");
	};
	const link = (r: Recording, label: string, appearance: string) => ({ type: "link", label, target: { kind: "external", url: r.url }, appearance });
	const [first, ...rest] = result.recordings.slice(0, limit);
	if (!first) return [];
	return [
		header,
		{ type: "section", text: describe(first) },
		{ type: "actions", elements: [link(first, "一番見るべき録画を開く", "primary")] },
		...rest.map((r) => ({ type: "section", text: describe(r), accessory: link(r, "見る", "secondary") })),
	];
}

/** The numbers, folded: the recordings are what these screens are for. */
function numbersBlock(m: Metrics, compact: boolean): Record<string, unknown> {
	return { type: "accordion", label: `数字を見る（${m.sessions.toLocaleString("ja-JP")}セッション）`, blocks: [totalsBlock(m, compact)] };
}

function fetchedNote(stats: { fetchedAt: string; days: number }, where: string): Blocks {
	return [
		{ type: "context", text: `${where}。直近${stats.days * 24}時間、${jst(stats.fetchedAt)}（日本時間）に取得。` },
		{
			type: "accordion",
			label: "この数字について",
			blocks: [{ type: "context", text: `前の期間との比較は、API が直前の期間を返さないため出していません。${LIMIT_NOTE}録画は、気になる操作があったセッションを優先し、残りを滞在の長い順に選んでいます。` }],
		},
	];
}

function pageLabel(url: string, host: string | null): string {
	const parsed = parseTarget(url);
	if (!parsed) return url;
	return host ? parsed.path : `${parsed.host}${parsed.path}`;
}

function pagesTable(stats: SiteStats, compact: boolean): Record<string, unknown> {
	return {
		type: "table",
		page_action_id: "pages",
		columns: [
			{ key: "page", label: "ページ" },
			{ key: "sessions", label: "セッション", format: "number" },
			...(compact
				? []
				: [
						{ key: "events", label: "気になる操作" },
						{ key: "open", label: "", format: "element" },
					]),
		],
		rows: stats.pages.map((p) => ({
			page: pageLabel(p.url, stats.host),
			sessions: p.sessions,
			...(compact
				? {}
				: {
						events: occurred(p).map((f) => f.label).join("、") || "—",
						open: { type: "button", action_id: "page", label: "詳しく", value: { target: p.url, days: stats.days } },
					}),
		})),
		empty_text: "データがありません",
	};
}

function breakdownBlocks(breakdowns: Record<string, Breakdown[]>): Blocks {
	const tables = Object.entries(breakdowns).map(([name, rows]) => ({
		type: "table",
		page_action_id: `breakdown-${metricKey(name)}`,
		columns: [
			{ key: "name", label: name },
			{ key: "count", label: "件数", format: "number" },
		],
		rows: rows.slice(0, 10),
		empty_text: "データがありません",
	}));
	return tables.length ? [{ type: "accordion", label: "端末・ブラウザなどの内訳", blocks: tables }] : [];
}

export function siteBlocks(stats: SiteStats | Failure, compact = false, recordings: Recordings | Failure | null = null): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	// The totals come from the call without a dimension, so they cover the whole Clarity project; hostname only filters the page list.
	const where = stats.host ? `合計は Clarity プロジェクト全体、ページ一覧は ${stats.host} のもの` : "Clarity プロジェクト全体";
	const allRecordings = stats.dashboardUrl?.replace("/dashboard?", "/impressions?");
	if (compact) {
		return [
			...recordingBlocks(recordings, allRecordings, 3),
			numbersBlock(stats, true),
			...(stats.pages.length ? [pagesTable({ ...stats, pages: stats.pages.slice(0, 5) }, true)] : []),
			...fetchedNote(stats, where),
			{ type: "actions", elements: [{ type: "link", label: "Clarity の画面を開く", target: { kind: "plugin-page", path: "/" } }] },
		];
	}
	return [
		...recordingBlocks(recordings, allRecordings),
		{ type: "header", text: "気になる操作" },
		frictionBlock(stats),
		numbersBlock(stats, false),
		{ type: "header", text: "ページ" },
		pagesTable(stats, false),
		...breakdownBlocks(stats.breakdowns),
		...fetchedNote(stats, where),
		...linksBlocks(stats.links),
	];
}

export function pageBlocks(stats: PageStats | Failure, compact = false, recordings: Recordings | Failure | null = null): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const where = `${stats.host ?? "（全ホスト）"}${stats.path}`;
	const none = stats.urls.length === 0 ? [{ type: "context", text: "この期間、Clarity にこのページの記録はありません。" }] : [];
	const merged =
		stats.urls.length > 1
			? [
					{
						type: "context",
						text: `Clarity はこのページを ${stats.urls.length} 通りの URL（クエリ付きや末尾のスラッシュ違い）で記録しているため、数字を足し合わせています。複数の URL を開いたセッションは重複して数えるので、セッション数と利用者数は実際より多めに出ることがあります。`,
					},
				]
			: [];
	return [
		...(none.length ? none : [...recordingBlocks(recordings, stats.recordingsUrl), frictionBlock(stats), numbersBlock(stats, compact)]),
		...merged,
		...fetchedNote(stats, where),
		...linksBlocks(stats.links),
	];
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
		block_id: "query",
		fields: [
			{ type: "text_input", action_id: "target", label: "ページごとに見る（URL またはパス）", placeholder: "https://example.com/posts/hello または /posts/hello", initial_value: target },
			{ type: "select", action_id: "days", label: "期間", options: PERIODS.map((d) => ({ label: `直近${d}日`, value: String(d) })), initial_value: String(days) },
		],
		submit: { label: "表示", action_id: "show" },
	};
}

function clampDays(value: unknown): number {
	const days = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(days) ? Math.min(Math.max(Math.trunc(days), 1), MAX_DAYS) : DEFAULT_DAYS;
}

const HEADER = { type: "header", text: "Clarity" };

async function sitePage(ctx: RouteContext, options: ClarityOptions, deps: Deps, days: number, fetch: boolean): Promise<{ blocks: Blocks }> {
	const stats = await siteStats(ctx, options, deps, { days, top: 20, cacheOnly: !fetch });
	if (!stats.ok && stats.error === "NOT_CONFIGURED") return { blocks: [HEADER, ...failureBlocks(stats)] };
	if (!stats.ok && stats.error === NOT_FETCHED) {
		return {
			blocks: [HEADER, periodButtons("site_period", days), { type: "context", text: `まだ取得していません。${LIMIT_NOTE}` }, fetchButton("site_period", days, 2), { type: "divider" }, pageForm("", days)],
		};
	}
	const recordings = stats.ok ? await topRecordings(ctx, options, deps, stats, !fetch) : null;
	return { blocks: [HEADER, periodButtons("site_period", days), ...siteBlocks(stats, false, recordings), { type: "divider" }, pageForm("", days)] };
}

async function onePage(ctx: RouteContext, options: ClarityOptions, deps: Deps, target: string, days: number): Promise<{ blocks: Blocks }> {
	const stats = await pageStats(ctx, options, deps, { url: target, days });
	const recordings = stats.ok ? await topRecordings(ctx, options, deps, stats, false) : null;
	return {
		blocks: [
			HEADER,
			{ type: "actions", elements: [{ type: "button", action_id: "site_cached", label: "サイト全体に戻る", value: days }] },
			pageForm(target, days),
			{ type: "divider" },
			...pageBlocks(stats, false, recordings),
		],
	};
}

async function widget(ctx: RouteContext, options: ClarityOptions, deps: Deps, fetch: boolean): Promise<{ blocks: Blocks }> {
	const stats = await siteStats(ctx, options, deps, { days: DEFAULT_DAYS, top: 5, cacheOnly: !fetch });
	if (!stats.ok && stats.error === NOT_FETCHED) {
		return { blocks: [{ type: "context", text: "Clarity の数字はまだ取得していません（1日10回まで）。" }, fetchButton("widget_fetch", DEFAULT_DAYS, 2)] };
	}
	const recordings = stats.ok ? await topRecordings(ctx, options, deps, stats, !fetch) : null;
	return { blocks: siteBlocks(stats, true, recordings) };
}

async function adminPage(ctx: RouteContext, options: ClarityOptions, deps: Deps): Promise<{ blocks: Blocks }> {
	const input = isRecord(ctx.input) ? ctx.input : {};
	if (input.type === "page_load" && input.page === `widget:${WIDGET_ID}`) return widget(ctx, options, deps, false);
	if (input.type === "block_action" && input.action_id === "widget_fetch") return widget(ctx, options, deps, true);
	if (input.type === "form_submit" && input.action_id === "show" && isRecord(input.values)) {
		const target = typeof input.values.target === "string" ? input.values.target : "";
		return onePage(ctx, options, deps, target, clampDays(input.values.days));
	}
	if (input.type === "block_action" && input.action_id === "page" && isRecord(input.value) && typeof input.value.target === "string") {
		return onePage(ctx, options, deps, input.value.target, clampDays(input.value.days));
	}
	if (input.type === "block_action" && input.action_id === "site_period") return sitePage(ctx, options, deps, clampDays(input.value), true);
	if (input.type === "block_action" && input.action_id === "site_cached") return sitePage(ctx, options, deps, clampDays(input.value), false);
	// Opening the page fetches nothing: it shows what is kept, or a button.
	return sitePage(ctx, options, deps, DEFAULT_DAYS, false);
}

async function editorPanel(ctx: RouteContext, options: ClarityOptions, deps: Deps): Promise<{ blocks: Blocks }> {
	const entry = ctx.ui && "entry" in ctx.ui ? ctx.ui.entry : undefined;
	if (!entry) return { blocks: [{ type: "context", text: "記事を保存すると表示されます。" }] };
	const input = isRecord(ctx.input) ? ctx.input : {};
	const pressed = input.type === "block_action" && (input.action_id === "period" || input.action_id === "fetch");
	const days = pressed ? clampDays(input.value) : DEFAULT_DAYS;
	const url = await ctx.content?.getPublicUrl?.(entry.collection, entry.id);
	if (!url) return { blocks: [{ type: "context", text: "公開すると Clarity の数字を表示します。" }] };
	const stats = await pageStats(ctx, options, deps, { url, days, cacheOnly: !pressed });
	if (stats.ok) {
		const recordings = await topRecordings(ctx, options, deps, stats, !pressed);
		return { blocks: [periodButtons("period", days), ...pageBlocks(stats, true, recordings)] };
	}
	// The links cost no request, so they show before anything is fetched (and when fetching fails).
	const links = await pageLinks(ctx, options, deps, { url });
	const linkBlocks = links.ok ? linksBlocks(links.links) : [];
	if (stats.error === NOT_FETCHED) {
		return {
			blocks: [
				periodButtons("period", days),
				{ type: "context", text: "まだ取得していません（1日10回まで。全ページ分を1回で取ります）。" },
				fetchButton("fetch", days, 1),
				...linkBlocks,
			],
		};
	}
	return { blocks: [periodButtons("period", days), ...failureBlocks(stats), ...linkBlocks] };
}

// ---------------------------------------------------------------------------
// MCP schemas

const daysInput = z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe("1, 2 or 3: the last 24, 48 or 72 hours. Clarity offers no more.");

const pageStatsInput = z
	.object({
		url: z.string().min(1).optional().describe("Full URL (https://example.com/posts/hello) or site path (/posts/hello)."),
		collection: z.string().min(1).optional().describe("With id: an entry; its public URL is used."),
		id: z.string().min(1).optional(),
		days: daysInput,
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const pageLinksInput = z
	.object({
		url: z.string().min(1).optional().describe("Full URL (https://example.com/posts/hello) or site path (/posts/hello)."),
		collection: z.string().min(1).optional().describe("With id: an entry; its public URL is used."),
		id: z.string().min(1).optional(),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const siteStatsInput = z.object({
	days: daysInput,
	top: z.number().int().min(0).max(100).default(DEFAULT_TOP).describe("How many pages to return, most sessions first. 0 skips the page list and saves one request."),
});

const friction = z.object({ sessionsPercentage: z.number().nullable(), count: z.number() });
const metricsShape = {
	sessions: z.number().optional(),
	botSessions: z.number().optional(),
	users: z.number().optional(),
	pagesPerSession: z.number().nullable().optional(),
	scrollDepth: z.number().nullable().optional(),
	totalTime: z.number().nullable().optional(),
	activeTime: z.number().nullable().optional(),
	frictions: z.object(Object.fromEntries(FRICTIONS.map((f) => [f.key, friction]))).optional(),
};
const common = {
	...commonOutputShape,
	days: z.number().optional(),
	host: z.string().nullable().optional(),
	dashboardUrl: z.string().optional(),
	note: z.string().optional(),
	...metricsShape,
};

const siteStatsOutput = z.object({
	...common,
	pages: z.array(z.object({ url: z.string(), ...metricsShape })).optional(),
	breakdowns: z.record(z.string(), z.array(z.object({ name: z.string(), count: z.number() }))).optional(),
});

const pageLinksOutput = z.object({
	ok: commonOutputShape.ok,
	error: commonOutputShape.error,
	message: commonOutputShape.message,
	path: commonOutputShape.path,
	url: commonOutputShape.url,
	links: commonOutputShape.links,
	note: z.string().optional(),
});

const pageStatsOutput = z.object({
	...common,
	urls: z.array(z.string()).optional(),
	recordingsUrl: z.string().optional(),
	heatmapsUrl: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Plugin

export function createPlugin(options: ClarityOptions = {}, deps: Deps = {}) {
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["network:request", "content:read"],
		allowedHosts: ["www.clarity.ms", "clarity.microsoft.com"],
		admin: {
			settingsSchema: {
				apiToken: {
					type: "secret",
					label: "API トークン",
					description: "Clarity のプロジェクトの Settings → Data Export で作るトークン（作れるのはプロジェクトの管理者）。EMDASH_ENCRYPTION_KEY が必要。Workers シークレットで渡す場合は空のまま",
				},
				projectId: {
					type: "string",
					label: "プロジェクト ID（任意）",
					description: "「Clarity で開く」リンク用。Clarity でプロジェクトを開いたときのアドレスの /projects/view/ の後ろの値",
				},
				hostname: { type: "string", label: "ホスト名（任意）", description: "ページ一覧に出すホスト（例: example.com）。パスだけを渡したときにも使う。空なら全ホスト。合計の数字は常に Clarity プロジェクト全体" },
				cacheMinutes: {
					type: "number",
					label: "キャッシュする時間（分）",
					description: "1日10回の制限対策に、取得した数値をメモリ上に置いておく時間。0〜60 分。0 で毎回取得する。データベースなどには保存しない",
					default: DEFAULT_CACHE_MINUTES,
					min: 0,
					max: 60,
				},
			},
			pages: [{ path: "/", label: "Clarity", icon: "chart-line" }],
			widgets: [{ id: WIDGET_ID, title: "Clarity（直近3日）", size: "half" }],
			editorPanels: [{ id: "clarity", title: "Clarity", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) }],
		},
		routes: {
			admin: {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => adminPage(ctx, options, deps),
			},
			"editor-panel": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => editorPanel(ctx, options, deps),
			},
			"site-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<SiteStats | Failure> => {
					const parsed = siteStatsInput.safeParse(ctx.input ?? {});
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return siteStats(ctx, options, deps, parsed.data);
				},
			},
			"page-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<PageStats | Failure> => {
					const parsed = pageStatsInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageStats(ctx, options, deps, parsed.data);
				},
			},
			"page-links": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<PageLinks | Failure> => {
					const parsed = pageLinksInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageLinks(ctx, options, deps, parsed.data);
				},
			},
		},
		mcp: {
			tools: {
				Site_Stats: {
					description:
						"Microsoft Clarity for the whole site over the last 1-3 days (Clarity's Data Export API offers no more): sessions (bots excluded), bot sessions, distinct users, pages per session, average scroll depth (0-100), engagement time (totalTime and activeTime in seconds, as Clarity returns them), the share of sessions (0-100) and count of rage clicks, dead clicks, quick backs, excessive scrolling, script errors and error clicks, and the top pages by sessions with the same numbers each. The totals cover the whole Clarity project; the hostname setting only filters the page list. Clarity allows 10 requests per project per day; this tool uses 2 (1 with top 0), and answers are reused from memory for a while (cached: true, fetchedAt says when Clarity was asked). Nothing is stored. Use Page_Stats for one page; it shares the page request. dashboardUrl opens the project's Clarity dashboard (heatmaps and recordings are there; it needs a Clarity login). Also returns the fields shared by the analytics plugins: period (the UTC dates the window touches), path, url, metrics (name, label, unit, value; ratios 0-1), links, cached and fetchedAt; previousPeriod and every previous value are null because Clarity can't be asked for the days before.",
					route: "site-stats",
					input: siteStatsInput,
					output: siteStatsOutput,
					destructive: false,
				},
				Page_Stats: {
					description:
						"Microsoft Clarity for one page of this site over the last 1-3 days: sessions (bots excluded), users, pages per session, average scroll depth (0-100), engagement time in seconds, and the share of sessions (0-100) and count of rage clicks, dead clicks, quick backs, excessive scrolling, script errors and error clicks. Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used). Clarity's URLs for the page are matched ignoring query strings and a trailing slash, and added up; urls lists them (empty when Clarity has no record). When there is more than one, a session that saw several of them counts once per URL, so sessions and users are an upper bound. One request returns every page, so this costs at most 1 of Clarity's 10 daily requests per period, and answers are reused from memory for a while. Nothing is stored. dashboardUrl, recordingsUrl and heatmapsUrl open Clarity's dashboard, recordings and heatmaps filtered to sessions that visited this page (they need a Clarity login). Also returns the fields shared by the analytics plugins: period (the UTC dates the window touches), path, url, metrics (name, label, unit, value; ratios 0-1), links, cached and fetchedAt; previousPeriod and every previous value are null because Clarity can't be asked for the days before. Use Page_Links for the links alone, without a request.",
					route: "page-stats",
					input: pageStatsInput,
					output: pageStatsOutput,
					destructive: false,
				},
				Page_Links: {
					description:
						"Links that open Microsoft Clarity's dashboard, recordings and heatmaps filtered to sessions that visited one page of this site, without asking Clarity (none of the 10 daily requests is used, nothing is stored). Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used). Clarity's own data (heatmaps, recordings) is not fetched; open the links in a browser signed in to Clarity. Needs the project ID setting. The links use parameters Clarity's own screens put in the address, which Clarity doesn't document, and cover the last 3 days.",
					route: "page-links",
					input: pageLinksInput,
					output: pageLinksOutput,
					destructive: false,
				},
			},
		},
	});
}

export default createPlugin;
