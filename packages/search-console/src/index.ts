/**
 * search-console: read Google Search Console (search analytics) for the site and for
 * one page, on demand. Nothing is stored: every call asks the Search Console API
 * (searchAnalytics.query) and returns what it says. Only the short-lived access token
 * is kept in memory, per isolate.
 *
 * - Admin page "Search Console": the whole property over the last 7, 28 or 90 complete
 *   days, compared with the previous period of the same length (clicks,
 *   impressions, CTR, average position, a daily chart, top queries, top pages,
 *   countries and devices), with a drill-down from a top page, or a typed URL or path,
 *   to that page's numbers and queries.
 * - Dashboard widget: the last 7 days and the top pages.
 * - Entry editor panel: the entry being edited (once published).
 * - MCP tool `search-console__Site_Stats`: the site overview as JSON.
 * - MCP tool `search-console__Page_Stats`: one URL, path or entry, with its queries.
 * - MCP tool `search-console__Page_Queries`: the queries one page was shown for, with
 *   the previous period's numbers for each query.
 *
 * Answers share the fields of the analytics plugins (period, previousPeriod, path, url,
 * metrics, links, cached, fetchedAt). A successful answer can be kept in memory for a few
 * minutes (cacheMinutes) to spare the API quota; that cache is never written anywhere.
 *
 * Every route needs EmDash's content:read_drafts permission (contributors and up),
 * so the site's writers can see the numbers without a Google account on the property.
 *
 * Configuration: the property (`sc-domain:example.com` or `https://example.com/`) and
 * an optional hostname, from the settings page or the descriptor options; a Google
 * Cloud service account key (JSON) that is a user of the property, from the settings
 * page (a secret field, which needs EMDASH_ENCRYPTION_KEY) or a Workers secret
 * (GOOGLE_SERVICE_ACCOUNT_KEY by default, which other Google plugins can share).
 */
import {
	type CommonFields,
	type Failure,
	type Metric,
	ShortCache,
	commonOutputShape,
	fail,
	hashKey,
	isRecord,
	localDate,
	metric,
	metricsBlock,
	parseCacheMinutes,
	parseTarget,
	periodText,
	periods,
	targetUrl,
	text,
} from "@mosugi/emdash-analytics-shared";
import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginDescriptor, RouteContext } from "emdash";
import pkg from "../package.json" with { type: "json" };

const PLUGIN_ID = "search-console";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_BASE = "https://searchconsole.googleapis.com/webmasters/v3/sites/";
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const DEFAULT_KEY_ENV = "GOOGLE_SERVICE_ACCOUNT_KEY";
const DAY_MS = 86_400_000;
/** Search Console keeps 16 months of data. */
const MAX_DAYS = 480;
const HISTORY_MONTHS = 16;
const DEFAULT_DAYS = 28;
const DEFAULT_TOP = 10;
const DEFAULT_CACHE_MINUTES = 10;
const DEFAULT_QUERY_LIMIT = 20;
const MAX_QUERY_LIMIT = 100;
/** Most query rows read to sort by impressions and to find each query's previous numbers. */
const MAX_QUERY_ROWS = 1000;
const PERIODS = [7, 28, 90];
const WIDGET_ID = "overview";
const WIDGET_DAYS = 7;
/** Search Console's days follow Pacific time. */
const DATA_TIME_ZONE = "America/Los_Angeles";

export interface SearchConsoleOptions {
	/** Search Console property: "sc-domain:example.com" (domain property) or "https://example.com/" (URL-prefix property). The settings page value wins when set. */
	siteUrl?: string;
	/** Host to count (e.g. "example.com"): the site overview counts only its pages. A path given without a host is looked up on it (default: the property's own domain or host). */
	hostname?: string;
	/** Workers secret (env var) holding the service account key JSON, used when the settings page has none. Default GOOGLE_SERVICE_ACCOUNT_KEY. */
	serviceAccountKeyEnv?: string;
	/** Add the period (num_of_days) to the "Search Console で開く" links. Off by default: the parameter is not documented by Google. */
	linkPeriod?: boolean;
	/** Collections that get the entry editor panel. Default: all. */
	collections?: string[];
	/** Minutes to keep an answer in memory (0-60, default 10). The settings page value wins when set. */
	cacheMinutes?: number;
}

export { parseTarget };

export function searchConsolePlugin(options: SearchConsoleOptions = {}): PluginDescriptor<SearchConsoleOptions> {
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

export interface Metrics {
	clicks: number;
	impressions: number;
	/** Click-through rate, 0 to 1. */
	ctr: number;
	/** Average position, 1 is the top. 0 when there are no impressions. */
	position: number;
}

export type DailyRow = Metrics & { date: string };
export type QueryRow = Metrics & { query: string };
export type PageRow = Metrics & { page: string };
export type CountryRow = Metrics & { country: string };
export type DeviceRow = Metrics & { device: string };

export interface PageStats extends Metrics, CommonFields {
	ok: true;
	/** The page URL as asked for (host and path). Null host: every host of the property. */
	host: string | null;
	path: string;
	days: number;
	/** First and last day (YYYY-MM-DD, Pacific time) of the range. */
	from: string;
	to: string;
	daily: DailyRow[];
	queries: QueryRow[];
	countries: CountryRow[];
	/** The same page on Search Console's performance report. */
	searchConsoleUrl: string;
	note: string;
}

export interface SiteStats extends Metrics, CommonFields {
	ok: true;
	siteUrl: string;
	/** Host counted, or null when the whole property was counted. */
	host: string | null;
	days: number;
	from: string;
	to: string;
	daily: DailyRow[];
	queries: QueryRow[];
	pages: PageRow[];
	countries: CountryRow[];
	devices: DeviceRow[];
	searchConsoleUrl: string;
	note: string;
}

/** A query with its numbers in the previous period (null when it had no impressions there, or fell outside the rows read). */
export type QueryCompareRow = QueryRow & { previous: Metrics | null };

export interface QueryStats extends CommonFields {
	ok: true;
	host: string | null;
	path: string;
	days: number;
	from: string;
	to: string;
	sort: "impressions" | "clicks";
	queries: QueryCompareRow[];
	searchConsoleUrl: string;
	note: string;
}

interface ServiceAccount {
	clientEmail: string;
	privateKey: string;
}

interface Config {
	siteUrl: string;
	/** Explicit hostname: filters the site overview. */
	hostname: string | null;
	/** Host a bare path is looked up on. */
	defaultHost: string | null;
	account: ServiceAccount;
	linkPeriod: boolean;
	cacheMinutes: number;
}

interface TokenCache {
	key?: string;
	token?: string;
	expires?: number;
}

interface Deps {
	/** Stands in for the Workers env (tests). */
	env?: Record<string, unknown>;
	/** Clock (tests). */
	now?: () => number;
}

interface State {
	deps: Deps;
	tokens: TokenCache;
	cache: ShortCache;
}

const NOTE =
	"Google Search Console, web search. The period is complete days ending yesterday in Pacific time; the last two or three days are preliminary and fill in later. Position is the average position (1 is the top). Queries leave out rare, anonymized ones, so query rows add up to less than the totals.";

function num(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** The domain of a domain property, or the host of a URL-prefix property. */
export function propertyHost(siteUrl: string): string | null {
	if (siteUrl.startsWith("sc-domain:")) return text(siteUrl.slice("sc-domain:".length))?.toLowerCase() ?? null;
	try {
		return new URL(siteUrl).hostname.toLowerCase();
	} catch {
		return null;
	}
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** RE2 pattern for one page, with and without a trailing slash, on one host or any host. */
export function pageRegex(host: string | null, path: string): string {
	const bare = path.replace(/\/+$/, "");
	const origin = host ? `^https?://${escapeRegex(host)}` : "^https?://[^/]+";
	return `${origin}${escapeRegex(bare)}/?$`;
}

/** RE2 pattern for every page of one host. */
export function hostRegex(host: string): string {
	return `^https?://${escapeRegex(host)}(/|$)`;
}

/** YYYY-MM-DD of a time in Pacific time, as Search Console counts days. */
export function dataDate(time: number): string {
	return localDate(time, DATA_TIME_ZONE);
}

/** The last `days` complete days, ending yesterday (Pacific time). */
export function dateRange(days: number, now: number): { from: string; to: string } {
	const { period } = periods(days, now, DATA_TIME_ZONE);
	return { from: period.start, to: period.end };
}

/** The `days` days right before dateRange. */
export function previousRange(days: number, now: number): { from: string; to: string } {
	const { previousPeriod } = periods(days, now, DATA_TIME_ZONE);
	return { from: previousPeriod.start, to: previousPeriod.end };
}

/** First day (Pacific time) still inside Search Console's 16 months of data. */
export function historyStart(now: number): string {
	const [y, m, d] = dataDate(now).split("-").map(Number);
	return new Date(Date.UTC(y, m - 1 - HISTORY_MONTHS, d)).toISOString().slice(0, 10);
}

/**
 * True when the whole previous period is inside Search Console's data history. Past it,
 * missing days would read as zeros, so there is no comparison.
 */
export function hasPreviousData(days: number, now: number): boolean {
	return previousRange(days, now).from >= historyStart(now);
}

/** The four numbers as shared metrics, with the previous period's when known. Position is null without impressions. */
export function metricList(current: Metrics, previous: Metrics | null): Metric[] {
	const position = (m: Metrics) => (m.impressions > 0 ? m.position : null);
	return [
		metric("clicks", "クリック数", "count", current.clicks, previous ? previous.clicks : null),
		metric("impressions", "表示回数", "count", current.impressions, previous ? previous.impressions : null),
		metric("ctr", "クリック率", "ratio", current.ctr, previous ? previous.ctr : null),
		metric("position", "平均掲載順位", "position", position(current), previous ? position(previous) : null),
	];
}

/**
 * Queries of one page with their previous numbers. Rows are sorted by `sort` (Search
 * Console returns them by clicks), and the first `limit` are kept.
 */
export function compareQueries(current: unknown, previous: unknown, sort: "impressions" | "clicks", limit: number): QueryCompareRow[] {
	const before = new Map(rows(previous).map((r) => [key(r), metrics(r)]));
	const other = sort === "impressions" ? "clicks" : "impressions";
	return keyed(current, "query")
		.sort((a, b) => b[sort] - a[sort] || b[other] - a[other] || a.query.localeCompare(b.query))
		.slice(0, limit)
		.map((r) => ({ ...r, previous: before.get(r.query) ?? null }));
}

/** Body of one searchAnalytics.query request. */
export function queryBody(args: { from: string; to: string; dimensions: string[]; regex: string | null; rowLimit: number }): Record<string, unknown> {
	return {
		startDate: args.from,
		endDate: args.to,
		type: "web",
		dataState: "all",
		...(args.dimensions.length ? { dimensions: args.dimensions } : {}),
		rowLimit: args.rowLimit,
		...(args.regex ? { dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "includingRegex", expression: args.regex }] }] } : {}),
	};
}

function metrics(row: Record<string, unknown> | undefined): Metrics {
	return {
		clicks: num(row?.clicks),
		impressions: num(row?.impressions),
		ctr: Math.round(num(row?.ctr) * 10000) / 10000,
		position: Math.round(num(row?.position) * 10) / 10,
	};
}

function rows(body: unknown): Record<string, unknown>[] {
	return isRecord(body) && Array.isArray(body.rows) ? body.rows.filter(isRecord) : [];
}

function key(row: Record<string, unknown>): string {
	return Array.isArray(row.keys) && typeof row.keys[0] === "string" ? row.keys[0] : "";
}

/** One row per day from `from` to `to`, days without data as 0. */
export function dailyRows(body: unknown, from: string, to: string): DailyRow[] {
	const byDate = new Map(rows(body).map((r) => [key(r), r]));
	const out: DailyRow[] = [];
	for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
		const date = new Date(t).toISOString().slice(0, 10);
		out.push({ date, ...metrics(byDate.get(date)) });
	}
	return out;
}

function keyed<K extends string>(body: unknown, field: K, map: (value: string) => string = (v) => v): Array<Metrics & Record<K, string>> {
	return rows(body).map((r) => ({ [field]: map(key(r)), ...metrics(r) }) as Metrics & Record<K, string>);
}

const upper = (value: string) => (value ? value.toUpperCase() : "(unknown)");

/**
 * Search Console's performance report, on the property and optionally one page.
 * A page with a host is an exact match (`!`), a bare path a partial match (`*`).
 */
export function searchConsoleUrl(args: { siteUrl: string; page?: { host: string | null; path: string } | null; days?: number; linkPeriod?: boolean }): string {
	const params = [`resource_id=${encodeURIComponent(args.siteUrl)}`];
	if (args.page) {
		params.push(args.page.host ? `page=!${encodeURIComponent(`https://${args.page.host}${args.page.path}`)}` : `page=*${encodeURIComponent(args.page.path)}`);
	}
	if (args.linkPeriod && args.days) params.push(`num_of_days=${args.days}`);
	return `https://search.google.com/search-console/performance/search-analytics?${params.join("&")}`;
}

/** Read a service account key JSON. */
export function parseServiceAccount(raw: string): ServiceAccount | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(value)) return null;
	const clientEmail = text(value.client_email);
	const privateKey = text(value.private_key);
	return clientEmail && privateKey ? { clientEmail, privateKey } : null;
}

// ---------------------------------------------------------------------------
// Google OAuth (service account, JWT bearer)

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
	const body = pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
	const binary = atob(body);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** A signed JWT asking for the read-only Search Console scope. */
export async function signAssertion(account: ServiceAccount, now: number): Promise<string> {
	const encoder = new TextEncoder();
	const iat = Math.floor(now / 1000);
	const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
	const claims = base64url(encoder.encode(JSON.stringify({ iss: account.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })));
	const key = await crypto.subtle.importKey("pkcs8", pemToDer(account.privateKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(`${header}.${claims}`)));
	return `${header}.${claims}.${base64url(signature)}`;
}

async function accessToken(ctx: RouteContext, config: Config, state: State): Promise<{ token: string } | Failure> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	const now = state.deps.now?.() ?? Date.now();
	const cacheKey = `${config.account.clientEmail}\n${config.account.privateKey.length}`;
	const cached = state.tokens;
	if (cached.key === cacheKey && cached.token && (cached.expires ?? 0) > now + 60_000) return { token: cached.token };
	let assertion: string;
	try {
		assertion = await signAssertion(config.account, now);
	} catch {
		return fail("NOT_CONFIGURED", "The service account key's private_key could not be read. Paste the whole JSON key file.");
	}
	let response: Response;
	try {
		response = await ctx.http.fetch(TOKEN_URL, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`,
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Google: ${error instanceof Error ? error.message : String(error)}`);
	}
	const body: unknown = await response.json().catch(() => null);
	const token = isRecord(body) ? text(body.access_token) : null;
	if (!response.ok || !token) {
		const detail = isRecord(body) ? (text(body.error_description) ?? text(body.error)) : null;
		return fail("AUTH_ERROR", `Google refused the service account key: ${detail ?? `HTTP ${response.status}`}.`);
	}
	state.tokens = { key: cacheKey, token, expires: now + num(isRecord(body) ? body.expires_in : 0) * 1000 };
	return { token };
}

// ---------------------------------------------------------------------------
// Configuration and fetching

async function rawSetting(ctx: RouteContext, name: string): Promise<unknown> {
	try {
		return await ctx.settings?.get<unknown>(name);
	} catch {
		return undefined;
	}
}

async function setting(ctx: RouteContext, name: string): Promise<string | null> {
	try {
		return text(await ctx.settings?.get<string>(name));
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

async function loadConfig(ctx: RouteContext, options: SearchConsoleOptions, deps: Deps): Promise<Config | Failure> {
	const envName = options.serviceAccountKeyEnv ?? DEFAULT_KEY_ENV;
	const siteUrl = (await setting(ctx, "siteUrl")) ?? text(options.siteUrl);
	const hostname = ((await setting(ctx, "hostname")) ?? text(options.hostname))?.toLowerCase() ?? null;
	const rawKey = (await setting(ctx, "serviceAccountKey")) ?? text((await workersEnv(deps))[envName]);
	const missing = [!siteUrl && "property", !rawKey && "service account key"].filter(Boolean);
	if (!siteUrl || !rawKey) {
		return fail("NOT_CONFIGURED", `Set the ${missing.join(" and ")} on the plugin's settings page (or the ${envName} Workers secret for the key).`);
	}
	const account = parseServiceAccount(rawKey);
	if (!account) return fail("NOT_CONFIGURED", "The service account key is not a JSON key file with client_email and private_key.");
	const cacheMinutes = parseCacheMinutes(await rawSetting(ctx, "cacheMinutes"), parseCacheMinutes(options.cacheMinutes, DEFAULT_CACHE_MINUTES));
	return { siteUrl, hostname, defaultHost: hostname ?? propertyHost(siteUrl), account, linkPeriod: options.linkPeriod === true, cacheMinutes };
}

/** One searchAnalytics.query request; `previous` asks for the previous period. */
type Query = { dimensions: string[]; rowLimit: number; previous?: boolean };
/** previous is null when the previous period reaches past Search Console's data history. */
type Ranges = { range: { from: string; to: string }; previous: { from: string; to: string } | null };

/** Run several searchAnalytics.query requests on one filter; their bodies in order, or a Failure. */
async function runQueries(ctx: RouteContext, config: Config, state: State, ranges: Ranges, regex: string | null, queries: Query[]): Promise<unknown[] | Failure> {
	const auth = await accessToken(ctx, config, state);
	if ("ok" in auth) return auth;
	const http = ctx.http;
	if (!http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	const url = `${API_BASE}${encodeURIComponent(config.siteUrl)}/searchAnalytics/query`;
	const results = await Promise.all(
		queries.map(async (q): Promise<unknown | Failure> => {
			const range = q.previous ? ranges.previous : ranges.range;
			if (!range) return null;
			let response: Response;
			try {
				response = await http.fetch(url, {
					method: "POST",
					headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
					body: JSON.stringify(queryBody({ ...range, dimensions: q.dimensions, regex, rowLimit: q.rowLimit })),
				});
			} catch (error) {
				return fail("UNREACHABLE", `Could not reach Search Console: ${error instanceof Error ? error.message : String(error)}`);
			}
			const body: unknown = await response.json().catch(() => null);
			if (!response.ok) {
				const error = isRecord(body) && isRecord(body.error) ? body.error : {};
				const message = text(error.message) ?? `HTTP ${response.status}`;
				const hint =
					response.status === 403
						? ` Add ${config.account.clientEmail} as a user of the property ${config.siteUrl} in Search Console, and enable the Search Console API in its Google Cloud project.`
						: response.status === 404
							? " Check the property: sc-domain:example.com for a domain property, or the exact URL prefix with its trailing slash."
							: response.status === 429
								? " The Search Console API quota is used up for now; try again later."
								: "";
				const code = response.status === 401 || response.status === 403 ? "AUTH_ERROR" : response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR";
				return fail(code, `Search Console: ${message}.${hint}`);
			}
			return body;
		}),
	);
	const failure = results.find((r): r is Failure => isRecord(r) && r.ok === false);
	return failure ?? results;
}

function now(state: State): number {
	return state.deps.now?.() ?? Date.now();
}

/**
 * Keep successful answers in memory for config.cacheMinutes. The key holds the account,
 * the property, today's date in Pacific time and the question, so a new day never gets
 * yesterday's answer.
 */
async function cached<T extends PageStats | SiteStats | QueryStats>(state: State, config: Config, parts: string[], load: (time: number) => Promise<T | Failure>): Promise<T | Failure> {
	const key = hashKey([config.account.clientEmail, config.account.privateKey, config.siteUrl, dataDate(now(state)), ...parts]);
	const result = await state.cache.get(key, config.cacheMinutes, () => now(state), () => load(now(state)));
	if (!result.value.ok) return result.value;
	return { ...result.value, cached: result.cached, fetchedAt: new Date(result.fetchedAt).toISOString() };
}

function rangesFor(days: number, time: number): Ranges {
	return { range: dateRange(days, time), previous: hasPreviousData(days, time) ? previousRange(days, time) : null };
}

/** The previous period's totals, or null when it was not asked for. */
function previousTotals(ranges: Ranges, body: unknown): Metrics | null {
	return ranges.previous ? metrics(rows(body)[0]) : null;
}

function commonFields(args: { days: number; time: number; target: { host: string | null; path: string } | null; current: Metrics; previous: Metrics | null; link: string }): CommonFields {
	const { period, previousPeriod } = periods(args.days, args.time, DATA_TIME_ZONE);
	return {
		period,
		previousPeriod: args.previous ? previousPeriod : null,
		path: args.target?.path ?? null,
		url: args.target ? targetUrl(args.target) : null,
		metrics: metricList(args.current, args.previous),
		links: [{ label: "Search Console で開く", url: args.link }],
		cached: false,
		fetchedAt: new Date(args.time).toISOString(),
	};
}

async function siteStats(ctx: RouteContext, options: SearchConsoleOptions, state: State, days: number, top: number): Promise<SiteStats | Failure> {
	const config = await loadConfig(ctx, options, state.deps);
	if ("ok" in config) return config;
	return cached<SiteStats>(state, config, ["site", config.hostname ?? "", String(days), String(top)], async (time) => {
		const ranges = rangesFor(days, time);
		const regex = config.hostname ? hostRegex(config.hostname) : null;
		const result = await runQueries(ctx, config, state, ranges, regex, [
			{ dimensions: [], rowLimit: 1 },
			{ dimensions: ["date"], rowLimit: MAX_DAYS + 10 },
			{ dimensions: ["query"], rowLimit: top },
			{ dimensions: ["page"], rowLimit: top },
			{ dimensions: ["country"], rowLimit: top },
			{ dimensions: ["device"], rowLimit: top },
			{ dimensions: [], rowLimit: 1, previous: true },
		]);
		if ("ok" in result) return result;
		const [total, daily, queries, pages, countries, devices, previous] = result;
		const current = metrics(rows(total)[0]);
		const link = searchConsoleUrl({ siteUrl: config.siteUrl, days, linkPeriod: config.linkPeriod });
		return {
			ok: true,
			siteUrl: config.siteUrl,
			host: config.hostname,
			days,
			...ranges.range,
			...current,
			...commonFields({ days, time, target: null, current, previous: previousTotals(ranges, previous), link }),
			daily: dailyRows(daily, ranges.range.from, ranges.range.to),
			queries: keyed(queries, "query"),
			pages: keyed(pages, "page"),
			countries: keyed(countries, "country", upper),
			devices: keyed(devices, "device", (v) => (v ? v.toLowerCase() : "(unknown)")),
			searchConsoleUrl: link,
			note: NOTE,
		};
	});
}

/** Resolve a URL, a path, or an entry to host and path. */
async function resolveTarget(ctx: RouteContext, config: Config, input: { url?: string; collection?: string; id?: string }): Promise<{ host: string | null; path: string } | Failure> {
	if (input.url) {
		return parseTarget(input.url, config.defaultHost) ?? fail("INVALID_INPUT", "Give a full URL (https://…) or a path starting with /.");
	}
	if (input.collection && input.id) {
		const url = await ctx.content?.getPublicUrl?.(input.collection, input.id);
		if (!url) return fail("NO_PUBLIC_URL", "This entry has no public URL (not published, or its collection has no public route).");
		return parseTarget(url, config.defaultHost) ?? fail("INVALID_INPUT", `Unexpected public URL: ${url}`);
	}
	return fail("INVALID_INPUT", "Give url (a URL or a path), or collection and id.");
}

async function pageStats(
	ctx: RouteContext,
	options: SearchConsoleOptions,
	state: State,
	input: { url?: string; collection?: string; id?: string; days: number; top: number },
): Promise<PageStats | Failure> {
	const config = await loadConfig(ctx, options, state.deps);
	if ("ok" in config) return config;
	const target = await resolveTarget(ctx, config, input);
	if ("ok" in target) return target;
	return cached<PageStats>(state, config, ["page", target.host ?? "", target.path, String(input.days), String(input.top)], async (time) => {
		const ranges = rangesFor(input.days, time);
		const result = await runQueries(ctx, config, state, ranges, pageRegex(target.host, target.path), [
			{ dimensions: [], rowLimit: 1 },
			{ dimensions: ["date"], rowLimit: MAX_DAYS + 10 },
			{ dimensions: [], rowLimit: 1, previous: true },
			...(input.top > 0
				? [
						{ dimensions: ["query"], rowLimit: input.top },
						{ dimensions: ["country"], rowLimit: input.top },
					]
				: []),
		]);
		if ("ok" in result) return result;
		const [total, daily, previous, queries, countries] = result;
		const current = metrics(rows(total)[0]);
		const link = searchConsoleUrl({ siteUrl: config.siteUrl, page: target, days: input.days, linkPeriod: config.linkPeriod });
		return {
			ok: true,
			host: target.host,
			...ranges.range,
			days: input.days,
			...current,
			...commonFields({ days: input.days, time, target, current, previous: previousTotals(ranges, previous), link }),
			path: target.path,
			daily: dailyRows(daily, ranges.range.from, ranges.range.to),
			queries: input.top === 0 ? [] : keyed(queries, "query"),
			countries: input.top === 0 ? [] : keyed(countries, "country", upper),
			searchConsoleUrl: link,
			note: NOTE,
		};
	});
}

async function pageQueries(
	ctx: RouteContext,
	options: SearchConsoleOptions,
	state: State,
	input: { url?: string; collection?: string; id?: string; days: number; limit: number; sort: "impressions" | "clicks" },
): Promise<QueryStats | Failure> {
	const config = await loadConfig(ctx, options, state.deps);
	if ("ok" in config) return config;
	const target = await resolveTarget(ctx, config, input);
	if ("ok" in target) return target;
	return cached<QueryStats>(state, config, ["queries", target.host ?? "", target.path, String(input.days), String(input.limit), input.sort], async (time) => {
		const ranges = rangesFor(input.days, time);
		// Search Console returns rows by clicks: read more to sort by impressions, and to find each query in the previous period.
		const wide = Math.min(Math.max(input.limit * 5, 250), MAX_QUERY_ROWS);
		const result = await runQueries(ctx, config, state, ranges, pageRegex(target.host, target.path), [
			{ dimensions: [], rowLimit: 1 },
			{ dimensions: [], rowLimit: 1, previous: true },
			{ dimensions: ["query"], rowLimit: input.sort === "clicks" ? input.limit : wide },
			{ dimensions: ["query"], rowLimit: wide, previous: true },
		]);
		if ("ok" in result) return result;
		const [total, previous, queries, previousQueries] = result;
		const current = metrics(rows(total)[0]);
		const link = searchConsoleUrl({ siteUrl: config.siteUrl, page: target, days: input.days, linkPeriod: config.linkPeriod });
		return {
			ok: true,
			host: target.host,
			...ranges.range,
			days: input.days,
			sort: input.sort,
			...commonFields({ days: input.days, time, target, current, previous: previousTotals(ranges, previous), link }),
			path: target.path,
			queries: compareQueries(queries, previousQueries, input.sort, input.limit),
			searchConsoleUrl: link,
			note: NOTE,
		};
	});
}

// ---------------------------------------------------------------------------
// Block Kit (admin page, widget and editor panel)

type Blocks = Array<Record<string, unknown>>;

const CONTEXT_NOTE = "Google Search Console のウェブ検索。昨日までの日数（太平洋時間）で、直近2〜3日は速報値です。";

function failureBlocks(failure: Failure): Blocks {
	const settings = failure.error === "NOT_CONFIGURED";
	return [
		{ type: "banner", variant: "error", title: settings ? "設定が必要です" : "取得できませんでした", description: failure.message },
		...(settings ? [{ type: "actions", elements: [{ type: "link", label: "設定を開く", target: { kind: "plugin-settings" } }] }] : []),
	];
}

function openLink(stats: CommonFields): Record<string, unknown> {
	return { type: "actions", elements: stats.links.map((l) => ({ type: "link", label: l.label, target: { kind: "external", url: l.url } })) };
}

/** The previous period for the footnote, or why there is none. */
function previousText(stats: CommonFields): string {
	return stats.previousPeriod ? `と前期間 ${periodText(stats.previousPeriod)}` : "（前期間は Search Console のデータ保持期間の16か月を超えるため比べていません）";
}

const percent = (ctr: number) => `${(ctr * 100).toFixed(1)}%`;
const rank = (position: number) => (position > 0 ? position.toFixed(1) : "-");

/** The shared metrics with their change. Compact (the widget) shows clicks and impressions only. */
function totalsBlock(stats: CommonFields, compact = false): Record<string, unknown> {
	return metricsBlock(compact ? stats.metrics.filter((m) => m.name === "clicks" || m.name === "impressions") : stats.metrics);
}

/** Change of a count against the previous period, or "新規" for a query that had none. */
function countChange(value: number, previous: number | null): string {
	if (previous === null || previous === 0) return value > 0 ? "新規" : "-";
	const change = value - previous;
	return `${change > 0 ? "+" : change < 0 ? "−" : "±"}${Math.abs(change).toLocaleString("ja-JP")}`;
}

/** Change of an average position; a smaller number is better, so going up the ranking reads as ↑. */
function positionChange(value: number, previous: number | null): string {
	if (previous === null || previous === 0 || value === 0) return "-";
	const change = Math.round((value - previous) * 10) / 10;
	return change < 0 ? `↑${Math.abs(change).toFixed(1)}` : change > 0 ? `↓${change.toFixed(1)}` : "±0";
}

/** Queries of one page with impressions, clicks, position and the change from the previous period. */
export function queriesTable(stats: QueryStats): Record<string, unknown> {
	return {
		type: "table",
		page_action_id: "page_queries",
		columns: [
			{ key: "query", label: "検索キーワード" },
			{ key: "impressions", label: "表示", format: "number" },
			{ key: "impressionsChange", label: "表示の増減" },
			{ key: "clicks", label: "クリック", format: "number" },
			{ key: "position", label: "順位" },
			{ key: "positionChange", label: "順位の変化" },
		],
		rows: stats.queries.map((q) => ({
			query: q.query,
			impressions: q.impressions,
			impressionsChange: countChange(q.impressions, q.previous?.impressions ?? null),
			clicks: q.clicks,
			position: rank(q.position),
			positionChange: positionChange(q.position, q.previous?.position ?? null),
		})),
		empty_text: "データがありません",
	};
}

function dailyChart(daily: DailyRow[], height: number): Record<string, unknown> {
	const time = (d: DailyRow) => Date.parse(`${d.date}T00:00:00Z`);
	return {
		type: "chart",
		config: {
			chart_type: "timeseries",
			style: "line",
			height,
			series: [
				{ name: "表示回数", data: daily.map((d) => [time(d), d.impressions]) },
				{ name: "クリック数", data: daily.map((d) => [time(d), d.clicks]) },
			],
		},
	};
}

function metricColumns(compact: boolean) {
	return [
		{ key: "clicks", label: "クリック", format: "number" },
		{ key: "impressions", label: "表示", format: "number" },
		...(compact
			? []
			: [
					{ key: "ctr", label: "CTR" },
					{ key: "position", label: "順位" },
				]),
	];
}

function metricCells(row: Metrics, compact: boolean): Record<string, unknown> {
	return { clicks: row.clicks, impressions: row.impressions, ...(compact ? {} : { ctr: percent(row.ctr), position: rank(row.position) }) };
}

function table<T extends Metrics>(id: string, heading: string, rowsIn: T[], name: (row: T) => string, compact = false): Record<string, unknown> {
	return {
		type: "table",
		page_action_id: id,
		columns: [{ key: "name", label: heading }, ...metricColumns(compact)],
		rows: rowsIn.map((r) => ({ name: name(r), ...metricCells(r, compact) })),
		empty_text: "データがありません",
	};
}

function pageLabel(stats: PageStats): string {
	return `${stats.host ?? "（全ホスト）"}${stats.path}`;
}

export function pageBlocks(stats: PageStats | Failure, compact = false): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const blocks: Blocks = [totalsBlock(stats), dailyChart(stats.daily, compact ? 160 : 260), table("queries", "検索キーワード", stats.queries, (r) => r.query, compact)];
	if (!compact) blocks.push(table("countries", "国", stats.countries, (r) => r.country));
	blocks.push({ type: "context", text: `${pageLabel(stats)}、${periodText(stats.period)}${previousText(stats)}。${CONTEXT_NOTE}` }, openLink(stats));
	return blocks;
}

/** Path of a page URL, or the whole URL when it is on another host than the counted one. */
function shortPage(page: string, host: string | null): string {
	try {
		const url = new URL(page);
		return host && url.hostname === host ? `${url.pathname}${url.search}` : `${url.hostname}${url.pathname}${url.search}`;
	} catch {
		return page;
	}
}

/** The site overview. Compact (the dashboard widget) shows clicks, impressions, the chart and top pages. */
export function siteBlocks(stats: SiteStats | Failure, compact = false): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const shown = stats.host ?? propertyHost(stats.siteUrl);
	const pages = {
		type: "table",
		page_action_id: "pages",
		columns: [{ key: "name", label: "ページ" }, ...metricColumns(compact), ...(compact ? [] : [{ key: "open", label: "", format: "element" }])],
		rows: stats.pages.map((p) => ({
			name: shortPage(p.page, shown),
			...metricCells(p, compact),
			...(compact ? {} : { open: { type: "button", action_id: "page", label: "詳しく", value: { target: p.page, days: stats.days } } }),
		})),
		empty_text: "データがありません",
	};
	if (compact) {
		return [
			totalsBlock(stats, true),
			dailyChart(stats.daily, 120),
			pages,
			{ type: "actions", elements: [{ type: "link", label: "Search Console を開く", target: { kind: "plugin-page", path: "/" } }] },
		];
	}
	return [
		totalsBlock(stats),
		dailyChart(stats.daily, 260),
		{ type: "header", text: "検索キーワード" },
		table("queries", "キーワード", stats.queries, (r) => r.query),
		{ type: "header", text: "人気ページ" },
		pages,
		{
			type: "columns",
			columns: [[table("countries", "国", stats.countries, (r) => r.country, true)], [table("devices", "端末", stats.devices, (r) => r.device, true)]],
		},
		{ type: "context", text: `${stats.host ?? stats.siteUrl}、${periodText(stats.period)}${previousText(stats)}。${CONTEXT_NOTE}` },
		openLink(stats),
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
		block_id: "query",
		fields: [
			{ type: "text_input", action_id: "target", label: "ページごとに見る（URL またはパス）", placeholder: "https://example.com/posts/hello または /posts/hello", initial_value: target },
			{ type: "select", action_id: "days", label: "期間", options: periodOptions(), initial_value: String(PERIODS.includes(days) ? days : DEFAULT_DAYS) },
		],
		submit: { label: "表示", action_id: "show" },
	};
}

function clampDays(value: unknown): number {
	const days = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(days) ? Math.min(Math.max(Math.trunc(days), 1), MAX_DAYS) : DEFAULT_DAYS;
}

const HEADER = { type: "header", text: "Search Console" };

async function sitePage(ctx: RouteContext, options: SearchConsoleOptions, state: State, days: number): Promise<{ blocks: Blocks }> {
	const stats = await siteStats(ctx, options, state, days, DEFAULT_TOP);
	if (!stats.ok && stats.error === "NOT_CONFIGURED") return { blocks: [HEADER, ...failureBlocks(stats)] };
	return { blocks: [HEADER, periodButtons("site_period", days), ...siteBlocks(stats), { type: "divider" }, pageForm("", days)] };
}

async function onePage(ctx: RouteContext, options: SearchConsoleOptions, state: State, target: string, days: number): Promise<{ blocks: Blocks }> {
	const stats = await pageStats(ctx, options, state, { url: target, days, top: DEFAULT_TOP });
	return {
		blocks: [
			HEADER,
			{ type: "actions", elements: [{ type: "button", action_id: "site_period", label: "サイト全体に戻る", value: days }] },
			pageForm(target, days),
			{ type: "divider" },
			...pageBlocks(stats),
		],
	};
}

async function adminPage(ctx: RouteContext, options: SearchConsoleOptions, state: State): Promise<{ blocks: Blocks }> {
	const input = isRecord(ctx.input) ? ctx.input : {};
	if (input.type === "page_load" && input.page === `widget:${WIDGET_ID}`) {
		return { blocks: siteBlocks(await siteStats(ctx, options, state, WIDGET_DAYS, 5), true) };
	}
	if (input.type === "form_submit" && input.action_id === "show" && isRecord(input.values)) {
		const target = typeof input.values.target === "string" ? input.values.target : "";
		return onePage(ctx, options, state, target, clampDays(input.values.days));
	}
	if (input.type === "block_action" && input.action_id === "page" && isRecord(input.value) && typeof input.value.target === "string") {
		return onePage(ctx, options, state, input.value.target, clampDays(input.value.days));
	}
	const days = input.type === "block_action" && input.action_id === "site_period" ? clampDays(input.value) : DEFAULT_DAYS;
	return sitePage(ctx, options, state, days);
}

async function editorPanel(ctx: RouteContext, options: SearchConsoleOptions, state: State): Promise<{ blocks: Blocks }> {
	const entry = ctx.ui && "entry" in ctx.ui ? ctx.ui.entry : undefined;
	if (!entry) return { blocks: [{ type: "context", text: "記事を保存すると表示されます。" }] };
	const input = ctx.input;
	const days = isRecord(input) && input.type === "block_action" && input.action_id === "period" ? clampDays(input.value) : DEFAULT_DAYS;
	const url = await ctx.content?.getPublicUrl?.(entry.collection, entry.id);
	if (!url) return { blocks: [{ type: "context", text: "公開すると検索の数字を表示します。" }] };
	const [stats, queries] = await Promise.all([
		pageStats(ctx, options, state, { url, days, top: 0 }),
		pageQueries(ctx, options, state, { url, days, limit: 10, sort: "impressions" }),
	]);
	if (!stats.ok) return { blocks: [periodButtons("period", days), ...failureBlocks(stats)] };
	return {
		blocks: [
			periodButtons("period", days),
			totalsBlock(stats),
			dailyChart(stats.daily, 160),
			...(queries.ok ? [queriesTable(queries)] : failureBlocks(queries)),
			{ type: "context", text: `${periodText(stats.period)}${previousText(stats)}。${CONTEXT_NOTE}` },
			openLink(stats),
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
		days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete days ending yesterday (Pacific time), 1-${MAX_DAYS}. The previous period has the same length.`),
		top: z.number().int().min(0).max(50).default(DEFAULT_TOP).describe("How many queries and countries to return (0 for none)."),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const siteStatsInput = z.object({
	days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete days ending yesterday (Pacific time), 1-${MAX_DAYS}. The previous period has the same length.`),
	top: z.number().int().min(1).max(50).default(DEFAULT_TOP).describe("How many rows to return for queries, pages, countries and devices."),
});

const pageQueriesInput = z
	.object({
		url: z.string().min(1).optional().describe("Full URL (https://example.com/posts/hello) or site path (/posts/hello)."),
		collection: z.string().min(1).optional().describe("With id: an entry; its public URL is used."),
		id: z.string().min(1).optional(),
		days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete days ending yesterday (Pacific time), 1-${MAX_DAYS}. The previous period has the same length.`),
		limit: z.number().int().min(1).max(MAX_QUERY_LIMIT).default(DEFAULT_QUERY_LIMIT).describe(`How many queries to return, 1-${MAX_QUERY_LIMIT}.`),
		sort: z.enum(["impressions", "clicks"]).default("impressions").describe("Order of the queries: most impressions or most clicks first."),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const metricShape = { clicks: z.number(), impressions: z.number(), ctr: z.number(), position: z.number() };
const keyedRows = (field: string) => z.array(z.object({ [field]: z.string(), ...metricShape }));
const common = {
	...commonOutputShape,
	host: z.string().nullable().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	clicks: z.number().optional(),
	impressions: z.number().optional(),
	ctr: z.number().optional(),
	position: z.number().optional(),
	daily: keyedRows("date").optional(),
	queries: keyedRows("query").optional(),
	countries: keyedRows("country").optional(),
	searchConsoleUrl: z.string().optional(),
	note: z.string().optional(),
};

const siteStatsOutput = z.object({
	...common,
	siteUrl: z.string().optional(),
	pages: keyedRows("page").optional(),
	devices: keyedRows("device").optional(),
});

const pageStatsOutput = z.object(common);

const pageQueriesOutput = z.object({
	...commonOutputShape,
	host: z.string().nullable().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	sort: z.enum(["impressions", "clicks"]).optional(),
	queries: z.array(z.object({ query: z.string(), ...metricShape, previous: z.object(metricShape).nullable() })).optional(),
	searchConsoleUrl: z.string().optional(),
	note: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Plugin

export function createPlugin(options: SearchConsoleOptions = {}, deps: Deps = {}) {
	const state: State = { deps, tokens: {}, cache: new ShortCache() };
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["network:request", "content:read"],
		allowedHosts: ["oauth2.googleapis.com", "searchconsole.googleapis.com"],
		admin: {
			settingsSchema: {
				siteUrl: {
					type: "string",
					label: "プロパティ",
					description: "Search Console のプロパティ。ドメインプロパティなら sc-domain:example.com、URL プレフィックスなら https://example.com/（末尾のスラッシュまで）",
				},
				hostname: {
					type: "string",
					label: "ホスト名（任意）",
					description: "サイト全体の集計をこのホストのページだけにする（例: example.com）。パスだけを渡したときもこのホストで探す。空ならプロパティ全体",
				},
				serviceAccountKey: {
					type: "secret",
					label: "サービスアカウントの鍵（JSON）",
					description: "Search Console API を有効にしたプロジェクトのサービスアカウントの JSON 鍵をそのまま貼る。EMDASH_ENCRYPTION_KEY が必要。Workers シークレットで渡す場合は空のまま",
				},
				cacheMinutes: {
					type: "number",
					label: "キャッシュする時間（分）",
					description: "API の回数制限対策に、取得した数値をメモリ上に置いておく時間。0〜60 分。0 で毎回取得する。データベースなどには保存しない",
					default: DEFAULT_CACHE_MINUTES,
					min: 0,
					max: 60,
				},
			},
			pages: [{ path: "/", label: "Search Console", icon: "search" }],
			widgets: [{ id: WIDGET_ID, title: "Search Console（直近7日）", size: "half" }],
			editorPanels: [{ id: "search", title: "検索", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) }],
		},
		routes: {
			admin: {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => adminPage(ctx, options, state),
			},
			"editor-panel": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx) => editorPanel(ctx, options, state),
			},
			"site-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<SiteStats | Failure> => {
					const parsed = siteStatsInput.safeParse(ctx.input ?? {});
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return siteStats(ctx, options, state, parsed.data.days, parsed.data.top);
				},
			},
			"page-stats": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<PageStats | Failure> => {
					const parsed = pageStatsInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageStats(ctx, options, state, parsed.data);
				},
			},
			"page-queries": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read_drafts",
				handler: async (ctx): Promise<QueryStats | Failure> => {
					const parsed = pageQueriesInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return pageQueries(ctx, options, state, parsed.data);
				},
			},
		},
		mcp: {
			tools: {
				Site_Stats: {
					description:
						"Google Search Console (web search) for the whole site, read live (nothing is stored): clicks, impressions, CTR (0-1) and average position over the last `days` complete days ending yesterday in Pacific time (also in metrics, with the previous period of the same length and the change), a daily series, the top queries, top pages (full URLs), countries (ISO 3166-1 alpha-3) and devices, each with the same four metrics. Counts only the configured hostname's pages when one is set, otherwise the whole property. Use Page_Stats for one page. The last two or three days are preliminary. Query rows leave out anonymized queries. searchConsoleUrl (also in links) opens the property's performance report (needs a Google login with access to the property). Answers can come from a short in-memory cache (cached, fetchedAt).",
					route: "site-stats",
					input: siteStatsInput,
					output: siteStatsOutput,
					destructive: false,
				},
				Page_Stats: {
					description:
						"Google Search Console (web search) for one page of this site, read live (nothing is stored): clicks, impressions, CTR (0-1), average position, a daily series, and the queries and countries it was shown for, over the last `days` complete days ending yesterday in Pacific time (totals also in metrics, with the previous period of the same length and the change). Use Page_Queries for the queries compared with the previous period. Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used; unpublished entries have none). The URL is matched with and without a trailing slash; a path without a host is looked up on the configured hostname, else the property's domain. searchConsoleUrl (also in links) opens the same page in Search Console's performance report (needs a Google login with access to the property). Answers can come from a short in-memory cache (cached, fetchedAt).",
					route: "page-stats",
					input: pageStatsInput,
					output: pageStatsOutput,
					destructive: false,
				},
				Page_Queries: {
					description:
						"The Google Search (web) queries one page of this site was shown for, read live (nothing is stored): for each query, impressions, clicks, CTR (0-1) and average position (1 is the top) over the last `days` complete days ending yesterday in Pacific time, and `previous` with the same numbers over the previous period of the same length (null when the query had no impressions then, or was outside the rows read). Sorted by impressions (default) or clicks; `limit` rows. Give url (a full URL or a path) or collection and id of an entry. metrics has the page's totals with the previous period. Rare, anonymized queries are left out, so rows add up to less than the totals. Answers can come from a short in-memory cache (cached, fetchedAt).",
					route: "page-queries",
					input: pageQueriesInput,
					output: pageQueriesOutput,
					destructive: false,
				},
			},
		},
	});
}

export default createPlugin;
