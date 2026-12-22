/**
 * google-analytics: read Google Analytics 4 for the site and for one page, on demand.
 * Nothing is stored: every call asks the Google Analytics Data API (runReport,
 * batchRunReports, runRealtimeReport) and returns what it says.
 *
 * - Admin page "Google Analytics": the whole site over 7, 28 or 90 days (views,
 *   active users, sessions, engagement rate and time, a daily chart, top pages,
 *   sources, countries, devices, browsers, and active users in the last 30 minutes),
 *   with a drill-down from a top page, or a typed URL or path, to that page's numbers.
 * - Dashboard widget: the last 7 days and the top pages.
 * - Entry editor panel: the entry being edited (once published).
 * - MCP tool `google-analytics__Site_Stats`: the site overview as JSON.
 * - MCP tool `google-analytics__Page_Stats`: views, active users, engagement time,
 *   a daily series, top sources and countries for a URL, a path, or an entry.
 *
 * Every route needs EmDash's content:read_drafts permission (contributors and up),
 * so the site's writers can see the numbers, in the admin or through MCP, without
 * access to the GA4 property. Subscribers can't.
 *
 * Every answer also carries the fields shared by the analytics plugins of this
 * repository: the period (complete days ending yesterday, property time zone), the
 * previous period of the same length, the path and URL, metrics with their previous
 * value and change, and links. Answers are kept in this isolate's memory for a few
 * minutes (cacheMinutes) to spare the API quota; that cache is never written anywhere.
 *
 * Configuration: the GA4 property ID and an optional hostname, from the plugin's
 * settings page or the descriptor options; a Google Cloud service account key (JSON)
 * that has Viewer on the property, from the settings page (a secret field, which needs
 * EMDASH_ENCRYPTION_KEY) or a Workers secret (GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY by
 * default).
 */
import {
	type CommonFields,
	type Failure,
	type Link,
	type Metric,
	type Period,
	ShortCache,
	commonOutputShape,
	dateList as periodDates,
	fail,
	hashKey,
	isFailure,
	isRecord,
	localDate,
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

const PLUGIN_ID = "google-analytics";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

const DATA_API = "https://analyticsdata.googleapis.com/v1beta";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const DEFAULT_KEY_ENV = "GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY";
const MAX_DAYS = 365;
const DEFAULT_DAYS = 28;
const DEFAULT_TOP = 5;
const PERIODS = [7, 28, 90];
const DEFAULT_CACHE_MINUTES = 10;
const WIDGET_ID = "overview";
const WIDGET_DAYS = 7;

export interface GoogleAnalyticsOptions {
	/** GA4 property ID (digits only, e.g. "123456789"). The settings page value wins when set. */
	propertyId?: string;
	/** Host to count (e.g. "example.com"): the site overview counts only it, and a path given without a host counts on it. Without it, every host of the property is counted. */
	hostname?: string;
	/** Workers secret (env var) holding the service account key JSON, used when the settings page has none. Default GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY. */
	serviceAccountKeyEnv?: string;
	/** Minutes an answer is kept in memory (0-60, 0 keeps nothing). The settings page value wins when set. Default 10. */
	cacheMinutes?: number;
	/** Collections that get the entry editor panel. Default: all. */
	collections?: string[];
}

export function googleAnalyticsPlugin(options: GoogleAnalyticsOptions = {}): PluginDescriptor<GoogleAnalyticsOptions> {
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

export { localDate, parseTarget, pathVariants };
export type { Failure };

type DailyRow = { date: string; views: number; activeUsers: number };

export interface PageStats extends CommonFields {
	ok: true;
	/** Host counted, or null when every host of the property was counted. */
	host: string | null;
	path: string;
	days: number;
	/** First and last day of the range, in the property's time zone (YYYY-MM-DD). */
	from: string;
	to: string;
	timeZone: string;
	views: number;
	activeUsers: number;
	/** Engaged time per active user, in seconds. */
	engagementSecondsPerUser: number;
	/** One row per day in the range (property time zone), days without data as 0. */
	daily: DailyRow[];
	/** Session source / medium (e.g. "google / organic") by views of this page. */
	sources: Array<{ source: string; views: number }>;
	countries: Array<{ country: string; views: number }>;
	/** GA4's Pages and screens report, searched for this page (see README). */
	reportUrl: string;
	/** True when GA4 withheld rows to protect privacy (thresholding); counts can then be low. */
	thresholded: boolean;
	note: string;
}

export interface SiteStats extends CommonFields {
	ok: true;
	host: string | null;
	days: number;
	from: string;
	to: string;
	timeZone: string;
	views: number;
	activeUsers: number;
	sessions: number;
	/** Share of sessions that were engaged, 0 to 1. */
	engagementRate: number;
	engagementSecondsPerUser: number;
	/** Active users in the last 30 minutes, or null when the realtime report failed. */
	realtimeActiveUsers: number | null;
	daily: DailyRow[];
	pages: Array<{ host: string; path: string; views: number; activeUsers: number; engagementSecondsPerUser: number }>;
	sources: Array<{ source: string; views: number }>;
	countries: Array<{ country: string; views: number }>;
	devices: Array<{ device: string; views: number }>;
	browsers: Array<{ browser: string; views: number }>;
	reportUrl: string;
	thresholded: boolean;
	note: string;
}

export interface ServiceAccountKey {
	client_email: string;
	private_key: string;
	token_uri?: string;
}

interface Config {
	propertyId: string;
	hostname: string | null;
	key: ServiceAccountKey;
	cacheMinutes: number;
}

interface Deps {
	/** Stands in for the Workers env (tests). */
	env?: Record<string, unknown>;
	/** Stands in for the clock (tests), in milliseconds. */
	now?: () => number;
}

/** What one plugin instance shares between requests: the short-lived cache and the property time zones seen. */
interface Runtime {
	options: GoogleAnalyticsOptions;
	deps: Deps;
	cache: ShortCache;
	timeZones: Map<string, string>;
}

const NOTE =
	"Google Analytics 4 (Data API). Views are screen_page_view events. The period is complete days ending yesterday in the property's time zone; the last two days can still change for up to 48 hours.";

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** Property IDs are digits; accept "properties/123" and "p123" too. */
export function normalizePropertyId(value: string | null): string | null {
	const match = value?.trim().match(/^(?:properties\/|p)?(\d+)$/i);
	return match ? match[1]! : null;
}

/** Parse a service account key (the JSON file Google Cloud downloads). */
export function parseServiceAccountKey(raw: string | null): ServiceAccountKey | Failure | null {
	if (!raw) return null;
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		return fail("NOT_CONFIGURED", "The service account key is not valid JSON. Paste the whole key file Google Cloud downloaded.");
	}
	if (!isRecord(json) || typeof json.client_email !== "string" || typeof json.private_key !== "string") {
		return fail("NOT_CONFIGURED", "The service account key needs client_email and private_key (a JSON key of type service_account).");
	}
	return { client_email: json.client_email, private_key: json.private_key, ...(typeof json.token_uri === "string" ? { token_uri: json.token_uri } : {}) };
}

/** GA4 dimension filter for one page (and host), or for the host only when path is null. */
export function buildFilter(host: string | null, path: string | null): Record<string, unknown> | undefined {
	const parts: Record<string, unknown>[] = [];
	if (host) parts.push({ filter: { fieldName: "hostName", stringFilter: { matchType: "EXACT", value: host, caseSensitive: false } } });
	if (path) parts.push({ filter: { fieldName: "pagePath", inListFilter: { values: pathVariants(path), caseSensitive: true } } });
	if (parts.length === 0) return undefined;
	return parts.length === 1 ? parts[0] : { andGroup: { expressions: parts } };
}

/** The `days` calendar dates ending yesterday in the time zone, oldest first. */
export function dateList(days: number, timeZone: string, now: number): string[] {
	return periodDates(periods(days, now, timeZone).period);
}

/** GA4 date ranges for the period (ending yesterday) and the previous one, relative to the property's time zone. */
export function dateRanges(days: number): { period: { startDate: string; endDate: string }; previous: { startDate: string; endDate: string } } {
	return {
		period: { startDate: `${days}daysAgo`, endDate: "yesterday" },
		previous: { startDate: `${days * 2}daysAgo`, endDate: `${days + 1}daysAgo` },
	};
}

/**
 * GA4's Pages and screens report. With a path, its search box is filled with the
 * page's last path segment (GA4 matches it against the report's rows). This URL form
 * (`filterTerm` in `params`, double-encoded) is not documented by Google.
 */
export function reportUrl(propertyId: string, path: string | null): string {
	const base = `https://analytics.google.com/analytics/web/#/p${propertyId}/reports/explorer`;
	const term = path ? (path.replace(/\/+$/, "").split("/").pop() ?? "") : "";
	if (!term) return `${base}?r=all-pages-and-screens`;
	const params = encodeURIComponent(`_u..nav=maui&_r.explorerCard..filterTerm=${encodeURIComponent(term)}`);
	return `${base}?params=${params}&r=all-pages-and-screens`;
}

// Data API report rows

interface Report {
	rows: Array<{ dims: string[]; mets: number[] }>;
	timeZone: string | null;
	thresholded: boolean;
}

function toReport(value: unknown): Report {
	const report = isRecord(value) ? value : {};
	const rows = Array.isArray(report.rows) ? report.rows.filter(isRecord) : [];
	const metadata = isRecord(report.metadata) ? report.metadata : {};
	const values = (list: unknown) => (Array.isArray(list) ? list.map((v) => (isRecord(v) && typeof v.value === "string" ? v.value : "")) : []);
	return {
		rows: rows.map((row) => ({
			dims: values(row.dimensionValues),
			mets: values(row.metricValues).map((v) => {
				const n = Number(v);
				return Number.isFinite(n) ? n : 0;
			}),
		})),
		timeZone: typeof metadata.timeZone === "string" ? metadata.timeZone : null,
		thresholded: metadata.subjectToThresholding === true,
	};
}

function perUser(seconds: number, users: number): number {
	return users > 0 ? Math.round(seconds / users) : 0;
}

/** GA4 dates come as YYYYMMDD. */
function isoDate(value: string): string {
	return /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value;
}

function dailyRows(report: Report, dates: string[]): DailyRow[] {
	const byDate = new Map(report.rows.map((r) => [isoDate(r.dims[0] ?? ""), r.mets]));
	return dates.map((date) => {
		const m = byDate.get(date);
		return { date, views: m?.[0] ?? 0, activeUsers: m?.[1] ?? 0 };
	});
}

function counted<K extends string>(report: Report, field: K, empty: string) {
	return report.rows.map((r) => ({ [field]: r.dims[0] || empty, views: r.mets[0] ?? 0 }) as Record<K, string> & { views: number });
}

const VIEWS = { name: "screenPageViews" };
const byViews = [{ metric: { metricName: "screenPageViews" }, desc: true }];

const PAGE_TOTALS = [VIEWS, { name: "activeUsers" }, { name: "userEngagementDuration" }];
const SITE_TOTALS = [VIEWS, { name: "activeUsers" }, { name: "sessions" }, { name: "engagementRate" }, { name: "userEngagementDuration" }];

/** The five reports of Page_Stats (one batch): total, daily, sources, countries, and the previous period's total. */
export function pageRequests(args: { host: string | null; path: string; days: number; top: number }): Record<string, unknown>[] {
	const ranges = dateRanges(args.days);
	const dimensionFilter = buildFilter(args.host, args.path);
	const filter = dimensionFilter ? { dimensionFilter } : {};
	const base = { dateRanges: [ranges.period], ...filter };
	const top = Math.max(args.top, 1);
	return [
		{ ...base, metrics: PAGE_TOTALS },
		{ ...base, dimensions: [{ name: "date" }], metrics: [VIEWS, { name: "activeUsers" }], limit: args.days + 1 },
		{ ...base, dimensions: [{ name: "sessionSourceMedium" }], metrics: [VIEWS], orderBys: byViews, limit: top },
		{ ...base, dimensions: [{ name: "country" }], metrics: [VIEWS], orderBys: byViews, limit: top },
		{ dateRanges: [ranges.previous], ...filter, metrics: PAGE_TOTALS },
	];
}

/** The eight reports of Site_Stats: total, daily, pages, sources, countries, devices, browsers, and the previous period's total. */
export function siteRequests(args: { host: string | null; days: number; top: number }): Record<string, unknown>[] {
	const ranges = dateRanges(args.days);
	const dimensionFilter = buildFilter(args.host, null);
	const filter = dimensionFilter ? { dimensionFilter } : {};
	const base = { dateRanges: [ranges.period], ...filter };
	const ranked = (dimension: string) => ({ ...base, dimensions: [{ name: dimension }], metrics: [VIEWS], orderBys: byViews, limit: args.top });
	return [
		{ ...base, metrics: SITE_TOTALS },
		{ ...base, dimensions: [{ name: "date" }], metrics: [VIEWS, { name: "activeUsers" }], limit: args.days + 1 },
		{
			...base,
			dimensions: [{ name: "hostName" }, { name: "pagePath" }],
			metrics: [VIEWS, { name: "activeUsers" }, { name: "userEngagementDuration" }],
			orderBys: byViews,
			limit: args.top,
		},
		ranked("sessionSourceMedium"),
		ranked("country"),
		ranked("deviceCategory"),
		ranked("browser"),
		{ dateRanges: [ranges.previous], ...filter, metrics: SITE_TOTALS },
	];
}

interface ShapeArgs {
	propertyId: string;
	host: string | null;
	days: number;
	now: number;
}

function commonFields(args: ShapeArgs, timeZone: string, path: string | null, metrics: Metric[], reportLink: string): CommonFields {
	const { period, previousPeriod } = periods(args.days, args.now, timeZone);
	return {
		period,
		previousPeriod,
		path,
		url: path ? targetUrl({ host: args.host, path }) : null,
		metrics,
		links: [{ label: "GA4 で開く", url: reportLink }],
		cached: false,
		fetchedAt: new Date(args.now).toISOString(),
	};
}

/** Turn the reports of pageRequests into PageStats. */
export function shapePage(reports: unknown[], args: ShapeArgs & { path: string }): PageStats {
	const [total, daily, sources, countries, previous] = reports.map(toReport) as [Report, Report, Report, Report, Report | undefined];
	const timeZone = total.timeZone ?? daily.timeZone ?? "UTC";
	const dates = dateList(args.days, timeZone, args.now);
	const m = total.rows[0]?.mets ?? [];
	const p = previous?.rows[0]?.mets ?? [];
	const link = reportUrl(args.propertyId, args.path);
	const metrics = [
		metric("views", "表示回数", "count", m[0] ?? 0, previous ? (p[0] ?? 0) : null),
		metric("activeUsers", "アクティブユーザー", "count", m[1] ?? 0, previous ? (p[1] ?? 0) : null),
		metric("engagementSecondsPerUser", "平均エンゲージメント時間", "seconds", perUser(m[2] ?? 0, m[1] ?? 0), previous ? perUser(p[2] ?? 0, p[1] ?? 0) : null),
	];
	return {
		ok: true,
		...commonFields(args, timeZone, args.path, metrics, link),
		host: args.host,
		path: args.path,
		days: args.days,
		from: dates[0]!,
		to: dates.at(-1)!,
		timeZone,
		views: m[0] ?? 0,
		activeUsers: m[1] ?? 0,
		engagementSecondsPerUser: perUser(m[2] ?? 0, m[1] ?? 0),
		daily: dailyRows(daily, dates),
		sources: counted(sources, "source", "(not set)"),
		countries: counted(countries, "country", "(not set)"),
		reportUrl: link,
		thresholded: [total, daily, sources, countries].some((r) => r.thresholded),
		note: NOTE,
	};
}

/** Turn the reports of siteRequests (and the realtime count) into SiteStats. */
export function shapeSite(
	reports: unknown[],
	realtime: number | null,
	args: ShapeArgs,
): SiteStats {
	const shaped = reports.map(toReport);
	const [total, daily, pages, sources, countries, devices, browsers, previous] = shaped as [Report, Report, Report, Report, Report, Report, Report, Report | undefined];
	const timeZone = total.timeZone ?? daily.timeZone ?? "UTC";
	const dates = dateList(args.days, timeZone, args.now);
	const m = total.rows[0]?.mets ?? [];
	const p = previous?.rows[0]?.mets ?? [];
	const prev = (value: number) => (previous ? value : null);
	const rate = (value: number) => Math.round(value * 1000) / 1000;
	const link = reportUrl(args.propertyId, null);
	const metrics = [
		metric("views", "表示回数", "count", m[0] ?? 0, prev(p[0] ?? 0)),
		metric("activeUsers", "アクティブユーザー", "count", m[1] ?? 0, prev(p[1] ?? 0)),
		metric("sessions", "セッション", "count", m[2] ?? 0, prev(p[2] ?? 0)),
		metric("engagementRate", "エンゲージメント率", "ratio", rate(m[3] ?? 0), prev(rate(p[3] ?? 0))),
		metric("engagementSecondsPerUser", "平均エンゲージメント時間", "seconds", perUser(m[4] ?? 0, m[1] ?? 0), prev(perUser(p[4] ?? 0, p[1] ?? 0))),
	];
	return {
		ok: true,
		...commonFields(args, timeZone, null, metrics, link),
		host: args.host,
		days: args.days,
		from: dates[0]!,
		to: dates.at(-1)!,
		timeZone,
		views: m[0] ?? 0,
		activeUsers: m[1] ?? 0,
		sessions: m[2] ?? 0,
		engagementRate: Math.round((m[3] ?? 0) * 1000) / 1000,
		engagementSecondsPerUser: perUser(m[4] ?? 0, m[1] ?? 0),
		realtimeActiveUsers: realtime,
		daily: dailyRows(daily, dates),
		pages: pages.rows.map((r) => ({
			host: r.dims[0] ?? "",
			path: r.dims[1] || "/",
			views: r.mets[0] ?? 0,
			activeUsers: r.mets[1] ?? 0,
			engagementSecondsPerUser: perUser(r.mets[2] ?? 0, r.mets[1] ?? 0),
		})),
		sources: counted(sources, "source", "(not set)"),
		countries: counted(countries, "country", "(not set)"),
		devices: counted(devices, "device", "(not set)"),
		browsers: counted(browsers, "browser", "(not set)"),
		reportUrl: link,
		thresholded: shaped.some((r) => r.thresholded),
		note: NOTE,
	};
}

// ---------------------------------------------------------------------------
// Service account sign-in (OAuth 2.0 JWT bearer grant, RS256 with WebCrypto)

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
	const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
	const binary = atob(body);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** A signed JWT asking for a read-only Analytics access token. */
export async function signAssertion(key: ServiceAccountKey, nowSeconds: number): Promise<string> {
	const encoder = new TextEncoder();
	const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
	const claims = base64url(
		encoder.encode(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: key.token_uri ?? TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 })),
	);
	const cryptoKey = await crypto.subtle.importKey("pkcs8", pemToDer(key.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, encoder.encode(`${header}.${claims}`));
	return `${header}.${claims}.${base64url(new Uint8Array(signature))}`;
}

/** Access tokens kept in memory for this isolate only, until shortly before they expire. */
const tokenCache = new Map<string, { token: string; expires: number }>();

/** Forget cached access tokens (tests). */
export function clearTokenCache(): void {
	tokenCache.clear();
}

async function accessToken(ctx: RouteContext, key: ServiceAccountKey, deps: Deps): Promise<{ token: string } | Failure> {
	const now = (deps.now ?? Date.now)();
	const cached = tokenCache.get(key.client_email);
	if (cached && cached.expires > now) return { token: cached.token };
	let assertion: string;
	try {
		assertion = await signAssertion(key, Math.floor(now / 1000));
	} catch (error) {
		return fail("NOT_CONFIGURED", `Could not read the service account's private key: ${error instanceof Error ? error.message : String(error)}`);
	}
	let response: Response;
	try {
		response = await ctx.http!.fetch(key.token_uri ?? TOKEN_URL, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Google: ${error instanceof Error ? error.message : String(error)}`);
	}
	const body: unknown = await response.json().catch(() => null);
	const token = isRecord(body) && typeof body.access_token === "string" ? body.access_token : null;
	if (!response.ok || !token) {
		const reason = isRecord(body) ? text(body.error_description) ?? text(body.error) : null;
		return fail("AUTH_ERROR", `Google sign-in for the service account failed: ${reason ?? `HTTP ${response.status}`}. Check that the key is current and not deleted.`);
	}
	const expiresIn = isRecord(body) && typeof body.expires_in === "number" ? body.expires_in : 3600;
	tokenCache.set(key.client_email, { token, expires: now + Math.max(expiresIn - 120, 60) * 1000 });
	return { token };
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
	const keyEnv = options.serviceAccountKeyEnv ?? DEFAULT_KEY_ENV;
	const propertyId = normalizePropertyId((await setting(ctx, "propertyId")) ?? text(options.propertyId));
	const hostname = ((await setting(ctx, "hostname")) ?? text(options.hostname))?.toLowerCase() ?? null;
	const key = parseServiceAccountKey((await setting(ctx, "serviceAccountKey")) ?? text((await workersEnv(deps))[keyEnv]));
	if (key && "ok" in key) return key;
	const missing = [!propertyId && "GA4 property ID (digits)", !key && "service account key"].filter(Boolean);
	if (!propertyId || !key) {
		return fail("NOT_CONFIGURED", `Set the ${missing.join(" and ")} on the plugin's settings page (or the ${keyEnv} Workers secret for the key).`);
	}
	const cacheMinutes = parseCacheMinutes(await rawSetting(ctx, "cacheMinutes"), parseCacheMinutes(options.cacheMinutes, DEFAULT_CACHE_MINUTES));
	return { propertyId, hostname, key, cacheMinutes };
}

function googleError(status: number, body: unknown, clientEmail: string): Failure {
	const error = isRecord(body) && isRecord(body.error) ? body.error : {};
	const message = text(error.message) ?? `HTTP ${status}`;
	let hint = "";
	if (/SERVICE_DISABLED|has not been used|is disabled/i.test(message)) {
		hint = " Enable the Google Analytics Data API in the service account's Google Cloud project.";
	} else if (status === 403) {
		hint = ` Add ${clientEmail} to the GA4 property (Admin → Property access management) with the Viewer role.`;
	} else if (status === 429) {
		hint = " The property's Data API quota is used up for now; try again later.";
	}
	const code = status === 401 || status === 403 ? "AUTH_ERROR" : status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR";
	return fail(code, `Google Analytics: ${message}.${hint}`);
}

/** POST to the Data API; the parsed body, or a Failure. */
async function dataApi(ctx: RouteContext, config: Config, deps: Deps, method: string, body: Record<string, unknown>): Promise<Record<string, unknown> | Failure> {
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	const auth = await accessToken(ctx, config.key, deps);
	if ("ok" in auth) return auth;
	let response: Response;
	try {
		response = await ctx.http.fetch(`${DATA_API}/properties/${config.propertyId}:${method}`, {
			method: "POST",
			headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	} catch (error) {
		return fail("UNREACHABLE", `Could not reach Google: ${error instanceof Error ? error.message : String(error)}`);
	}
	const json: unknown = await response.json().catch(() => null);
	if (!response.ok) {
		if (response.status === 401) tokenCache.delete(config.key.client_email);
		return googleError(response.status, json, config.key.client_email);
	}
	return isRecord(json) ? json : {};
}

/** Run up to five reports in one batch per call; the reports in order, or a Failure. */
async function runReports(ctx: RouteContext, config: Config, deps: Deps, requests: Record<string, unknown>[]): Promise<unknown[] | Failure> {
	const batches: Record<string, unknown>[][] = [];
	for (let i = 0; i < requests.length; i += 5) batches.push(requests.slice(i, i + 5));
	const results = await Promise.all(batches.map((batch) => dataApi(ctx, config, deps, "batchRunReports", { requests: batch })));
	const reports: unknown[] = [];
	for (const result of results) {
		if (isFailure(result)) return result;
		if (Array.isArray(result.reports)) reports.push(...result.reports);
	}
	return reports;
}

async function realtimeUsers(ctx: RouteContext, config: Config, deps: Deps): Promise<number | null> {
	const body: Record<string, unknown> = { metrics: [{ name: "activeUsers" }] };
	const result = await dataApi(ctx, config, deps, "runRealtimeReport", body);
	if (isFailure(result)) return null;
	const report = toReport(result);
	return report.rows[0]?.mets[0] ?? 0;
}

function now(rt: Runtime): number {
	return (rt.deps.now ?? Date.now)();
}

/**
 * The answer from the short-lived cache, or a fresh one. The key holds the property's
 * current date (in its time zone once known), so a new day never gets yesterday's answer.
 */
async function cached<T extends PageStats | SiteStats>(rt: Runtime, config: Config, parts: string[], load: (time: number) => Promise<T | Failure>): Promise<T | Failure> {
	const day = localDate(now(rt), rt.timeZones.get(config.propertyId) ?? "UTC");
	const key = hashKey([config.key.client_email, config.key.private_key, config.propertyId, day, ...parts]);
	const result = await rt.cache.get(key, config.cacheMinutes, () => now(rt), () => load(now(rt)));
	if (!result.value.ok) return result.value;
	if (result.value.period) rt.timeZones.set(config.propertyId, result.value.period.timeZone);
	return { ...result.value, cached: result.cached, fetchedAt: new Date(result.fetchedAt).toISOString() };
}

async function siteStats(ctx: RouteContext, rt: Runtime, days: number, top: number): Promise<SiteStats | Failure> {
	const config = await loadConfig(ctx, rt);
	if ("ok" in config) return config;
	if (!ctx.http) return fail("NO_NETWORK", "The plugin has no network access (network:request).");
	return cached<SiteStats>(rt, config, ["site", config.hostname ?? "", String(days), String(top)], async (time) => {
		// Sign in once before the parallel requests, so they share one access token.
		const auth = await accessToken(ctx, config.key, rt.deps);
		if ("ok" in auth) return auth;
		const [reports, realtime] = await Promise.all([
			runReports(ctx, config, rt.deps, siteRequests({ host: config.hostname, days, top })),
			// Realtime has no hostName dimension, so it counts the whole property.
			realtimeUsers(ctx, config, rt.deps),
		]);
		if ("ok" in reports) return reports as Failure;
		return shapeSite(reports, realtime, { propertyId: config.propertyId, host: config.hostname, days, now: time });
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
	return cached<PageStats>(rt, config, ["page", target.host ?? "", target.path, String(input.days), String(input.top)], async (time) => {
		const reports = await runReports(ctx, config, rt.deps, pageRequests({ ...target, days: input.days, top: input.top }));
		if ("ok" in reports) return reports as Failure;
		const stats = shapePage(reports, { propertyId: config.propertyId, ...target, days: input.days, now: time });
		return input.top === 0 ? { ...stats, sources: [], countries: [] } : stats;
	});
}

// ---------------------------------------------------------------------------
// Block Kit (admin page and editor panel)

type Blocks = Array<Record<string, unknown>>;

const CONTEXT_NOTE = "Google Analytics 4 の値（昨日までの完全な日。直近2日ほどの数字は48時間ほど変わることがあります。日付はプロパティのタイムゾーン）。増減は同じ長さの直前の期間との比較。";

function failureBlocks(failure: Failure): Blocks {
	const settings = failure.error === "NOT_CONFIGURED";
	return [
		{ type: "banner", variant: "error", title: settings ? "設定が必要です" : "取得できませんでした", description: failure.message },
		...(settings ? [{ type: "actions", elements: [{ type: "link", label: "設定を開く", target: { kind: "plugin-settings" } }] }] : []),
	];
}

function reportLink(stats: { links: Link[] }): Blocks {
	return [{ type: "actions", elements: stats.links.map((l) => ({ type: "link", label: l.label, target: { kind: "external", url: l.url } })) }];
}

/** Seconds as "1分23秒". */
export function duration(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	return s >= 60 ? `${Math.floor(s / 60)}分${String(s % 60).padStart(2, "0")}秒` : `${s}秒`;
}

function thresholdNote(stats: { thresholded: boolean }): Blocks {
	return stats.thresholded ? [{ type: "context", text: "GA4 がプライバシー保護のため一部の行を伏せています（しきい値）。数字が実際より少なく出ることがあります。" }] : [];
}

function dailyChart(daily: DailyRow[], height: number): Record<string, unknown> {
	return {
		type: "chart",
		config: {
			chart_type: "timeseries",
			style: "bar",
			height,
			series: [{ name: "表示回数", data: daily.map((d) => [Date.parse(`${d.date}T00:00:00Z`), d.views]) }],
		},
	};
}

function countTable(id: string, heading: string, field: string, rows: Array<Record<string, unknown>>): Record<string, unknown> {
	return {
		type: "table",
		page_action_id: id,
		columns: [
			{ key: field, label: heading },
			{ key: "views", label: "表示回数", format: "number" },
		],
		rows,
		empty_text: "データがありません",
	};
}

export function statsBlocks(stats: PageStats | Failure, compact = false): Blocks {
	if (!stats.ok) return failureBlocks(stats);
	const blocks: Blocks = [
		metricsBlock(stats.metrics),
		dailyChart(stats.daily, compact ? 160 : 260),
		countTable("sources", "参照元 / メディア", "source", stats.sources),
	];
	if (!compact) blocks.push(countTable("countries", "国", "country", stats.countries));
	blocks.push(...thresholdNote(stats), { type: "context", text: `${stats.host ?? "（全ホスト）"}${stats.path}。${periodText(stats.period)}。${CONTEXT_NOTE}` }, ...reportLink(stats));
	return blocks;
}

function pageUrl(page: { host: string; path: string }): string {
	return page.host ? `https://${page.host}${page.path}` : page.path;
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
			{ key: "views", label: "表示回数", format: "number" },
			...(compact
				? []
				: [
						{ key: "activeUsers", label: "ユーザー", format: "number" },
						{ key: "engagement", label: "平均エンゲージメント" },
						{ key: "open", label: "", format: "element" },
					]),
		],
		rows: stats.pages.map((p) => ({
			page: pageLabel(p),
			views: p.views,
			...(compact
				? {}
				: {
						activeUsers: p.activeUsers,
						engagement: duration(p.engagementSecondsPerUser),
						open: { type: "button", action_id: "page", label: "詳しく", value: { target: pageUrl(p), days: stats.days } },
					}),
		})),
		empty_text: "データがありません",
	};
	const realtime = stats.realtimeActiveUsers === null ? [] : [{ label: "リアルタイム", value: stats.realtimeActiveUsers.toLocaleString("ja-JP"), description: "過去30分のユーザー" }];
	/** The metrics as a stats block, with the realtime count after them. */
	const totals = (names: string[]) => {
		const block = metricsBlock(stats.metrics.filter((m) => names.includes(m.name)));
		return { ...block, items: [...(block.items as unknown[]), ...realtime] };
	};
	if (compact) {
		return [
			totals(["views", "activeUsers"]),
			dailyChart(stats.daily, 120),
			pages,
			{ type: "actions", elements: [{ type: "link", label: "Google Analytics を開く", target: { kind: "plugin-page", path: "/" } }] },
		];
	}
	return [
		totals(stats.metrics.map((m) => m.name)),
		dailyChart(stats.daily, 260),
		{ type: "header", text: "人気ページ" },
		pages,
		{
			type: "columns",
			columns: [[countTable("sources", "参照元 / メディア", "source", stats.sources)], [countTable("countries", "国", "country", stats.countries)]],
		},
		{
			type: "columns",
			columns: [[countTable("devices", "端末", "device", stats.devices)], [countTable("browsers", "ブラウザ", "browser", stats.browsers)]],
		},
		...thresholdNote(stats),
		{ type: "context", text: `${stats.host ?? "全ホスト"}。${periodText(stats.period)}。${CONTEXT_NOTE}` },
		...reportLink(stats),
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
	const header = { type: "header", text: "Google Analytics" };
	if (!stats.ok && stats.error === "NOT_CONFIGURED") return { blocks: [header, ...failureBlocks(stats)] };
	return { blocks: [header, periodButtons("site_period", days), ...siteBlocks(stats), { type: "divider" }, pageForm("", days)] };
}

async function onePage(ctx: RouteContext, rt: Runtime, target: string, days: number): Promise<{ blocks: Blocks }> {
	const stats = await pageStats(ctx, rt, { url: target, days, top: 10 });
	return {
		blocks: [
			{ type: "header", text: "Google Analytics" },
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
	if (!url) return { blocks: [{ type: "context", text: "公開すると GA4 の数字を表示します。" }] };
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
		days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete days ending yesterday (property time zone), 1-${MAX_DAYS}. The previous period has the same length.`),
		top: z.number().int().min(0).max(20).default(DEFAULT_TOP).describe("How many sources and countries to return (0 for none)."),
	})
	.refine((v) => v.url !== undefined || (v.collection !== undefined && v.id !== undefined), {
		message: "Give url, or collection and id.",
	});

const siteStatsInput = z.object({
	days: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS).describe(`Complete days ending yesterday (property time zone), 1-${MAX_DAYS}. The previous period has the same length.`),
	top: z.number().int().min(1).max(20).default(10).describe("How many rows to return for pages, sources, countries, devices and browsers."),
});

const countRows = (field: string) => z.array(z.object({ [field]: z.string(), views: z.number() }));
const dailyOutput = z.array(z.object({ date: z.string(), views: z.number(), activeUsers: z.number() }));

const common = {
	...commonOutputShape,
	host: z.string().nullable().optional(),
	days: z.number().optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	timeZone: z.string().optional(),
	views: z.number().optional(),
	activeUsers: z.number().optional(),
	engagementSecondsPerUser: z.number().optional(),
	daily: dailyOutput.optional(),
	sources: countRows("source").optional(),
	countries: countRows("country").optional(),
	reportUrl: z.string().optional(),
	thresholded: z.boolean().optional(),
	note: z.string().optional(),
};

const siteStatsOutput = z.object({
	...common,
	sessions: z.number().optional(),
	engagementRate: z.number().optional(),
	realtimeActiveUsers: z.number().nullable().optional(),
	pages: z
		.array(z.object({ host: z.string(), path: z.string(), views: z.number(), activeUsers: z.number(), engagementSecondsPerUser: z.number() }))
		.optional(),
	devices: countRows("device").optional(),
	browsers: countRows("browser").optional(),
});

const pageStatsOutput = z.object(common);

// ---------------------------------------------------------------------------
// Plugin

export function createPlugin(options: GoogleAnalyticsOptions = {}, deps: Deps = {}) {
	const rt: Runtime = { options, deps, cache: new ShortCache(), timeZones: new Map() };
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["network:request", "content:read"],
		allowedHosts: ["oauth2.googleapis.com", "analyticsdata.googleapis.com"],
		admin: {
			settingsSchema: {
				propertyId: { type: "string", label: "プロパティ ID", description: "GA4 の 管理 → プロパティの詳細 にある数字だけの ID（G- で始まる測定 ID とは別）" },
				hostname: { type: "string", label: "ホスト名（任意）", description: "数えるホスト（例: example.com）。サイト全体の集計と、パスだけを渡したときに使う。空ならプロパティの全ホスト" },
				serviceAccountKey: {
					type: "secret",
					label: "サービスアカウントの鍵（JSON）",
					description: "Google Cloud でダウンロードした鍵ファイルの中身。プロパティに閲覧者として追加したサービスアカウントのもの。EMDASH_ENCRYPTION_KEY が必要。Workers シークレットで渡す場合は空のまま",
				},
				cacheMinutes: {
					type: "number",
					label: "キャッシュする時間（分）",
					description: "同じ問い合わせの答えを Worker のメモリに置いておく時間。0〜60。0 なら毎回 Google に問い合わせる。データベースなどには保存しない",
					default: DEFAULT_CACHE_MINUTES,
					min: 0,
					max: 60,
				},
			},
			pages: [{ path: "/", label: "Google Analytics", icon: "chart-line" }],
			widgets: [{ id: WIDGET_ID, title: "Google Analytics（直近7日）", size: "half" }],
			editorPanels: [{ id: "analytics", title: "GA4", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) }],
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
						"Google Analytics 4 for the whole site, read live (nothing is stored): views (screen_page_view events), active users, sessions, engagement rate (0-1) and engaged seconds per active user over the last `days` complete days ending yesterday (also in metrics, with the previous period of the same length and the change), a daily series, the top pages (host and path, with views, active users and engaged seconds per user), session source / medium, countries, device categories and browsers, and active users in the last 30 minutes (realtimeActiveUsers, whole property; null if the realtime report failed). Counts only the configured hostname when one is set, otherwise every host of the property. Use Page_Stats for one page. Days are in the property's time zone; the last two days can change for up to 48 hours. thresholded is true when GA4 withheld rows for privacy. reportUrl (also in links) opens GA4's Pages and screens report (needs access to the property). Answers can come from a short in-memory cache (cached, fetchedAt).",
					route: "site-stats",
					input: siteStatsInput,
					output: siteStatsOutput,
					destructive: false,
				},
				Page_Stats: {
					description:
						"Google Analytics 4 for one page of this site, read live (nothing is stored): views, active users, engaged seconds per active user, a daily series, top session source / medium and countries over the last `days` complete days ending yesterday (also in metrics, with the previous period of the same length and the change). Give url (a full URL or a path such as /posts/hello) or collection and id of an entry (its public URL is used; unpublished entries have none). The path is matched with and without a trailing slash; a path without a host counts on the configured hostname, or on every host of the property when none is set. Days are in the property's time zone. reportUrl (also in links) opens GA4's Pages and screens report searched for the page's last path segment (an undocumented link form; needs access to the property). Answers can come from a short in-memory cache (cached, fetchedAt).",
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
