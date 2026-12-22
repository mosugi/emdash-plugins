/**
 * Shared pieces of the analytics plugins (Cloudflare Web Analytics, Google Analytics 4,
 * Search Console, Clarity). This package is private: each plugin bundles it at build
 * time, so nothing extra is published or installed.
 *
 * - The common output shape: period, previous period, path, URL, metrics (value,
 *   previous value, change) and links, added to every MCP tool's output.
 * - Error codes shared by all four plugins.
 * - Calendar periods and the previous period of the same length.
 * - A short-lived in-memory cache (per Workers isolate) for API rate limits. It is
 *   not storage: nothing is written to the database, entries expire after a few
 *   minutes and are gone whenever the isolate is recycled.
 * - Block Kit pieces for the admin page and the entry editor panel.
 */
import { z } from "astro/zod";

// ---------------------------------------------------------------------------
// Errors

export const ERROR_CODES = [
	/** Settings (IDs, token, key) are missing or unusable. */
	"NOT_CONFIGURED",
	/** The tool input is wrong (bad URL, missing collection and id, …). */
	"INVALID_INPUT",
	/** The entry has no public URL (unpublished, or no public route). */
	"NO_PUBLIC_URL",
	/** The plugin has no network access. */
	"NO_NETWORK",
	/** The service could not be reached. */
	"UNREACHABLE",
	/** The service refused the credentials or their access. */
	"AUTH_ERROR",
	/** The service's request limit is used up for now. */
	"RATE_LIMITED",
	/** The service answered with another error. */
	"UPSTREAM_ERROR",
	/** Nothing has been fetched yet (Clarity, which fetches only on request). */
	"NOT_FETCHED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface Failure {
	ok: false;
	error: ErrorCode;
	message: string;
}

export function fail(error: ErrorCode, message: string): Failure {
	return { ok: false, error, message };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFailure(value: unknown): value is Failure {
	return isRecord(value) && value.ok === false;
}

export function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

// ---------------------------------------------------------------------------
// Targets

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

/** The path with and without a trailing slash, as the services record either. */
export function pathVariants(path: string): string[] {
	if (path === "/") return ["/"];
	const bare = path.replace(/\/+$/, "") || "/";
	return [bare, `${bare}/`];
}

/** The page's URL when the host is known, otherwise null. */
export function targetUrl(target: { host: string | null; path: string }): string | null {
	return target.host ? `https://${target.host}${target.path}` : null;
}

// ---------------------------------------------------------------------------
// Periods

const DAY_MS = 86_400_000;

/** A run of calendar days, both ends included (YYYY-MM-DD), in a time zone. */
export interface Period {
	start: string;
	end: string;
	days: number;
	timeZone: string;
}

/** Calendar date (YYYY-MM-DD) of a moment in a time zone. */
export function localDate(time: number, timeZone: string): string {
	try {
		return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(time);
	} catch {
		return new Date(time).toISOString().slice(0, 10);
	}
}

/** A date (YYYY-MM-DD) moved by n days. */
export function addDays(date: string, n: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The last `days` complete days, ending yesterday in the time zone, and the period of the
 * same length right before it. Today is left out on purpose: it is partial, and comparing
 * a partial day with a full one would always show a drop.
 */
export function periods(days: number, now: number, timeZone: string): { period: Period; previousPeriod: Period } {
	const end = addDays(localDate(now, timeZone), -1);
	const start = addDays(end, -(days - 1));
	const previousEnd = addDays(start, -1);
	return {
		period: { start, end, days, timeZone },
		previousPeriod: { start: addDays(previousEnd, -(days - 1)), end: previousEnd, days, timeZone },
	};
}

/** Every date of the period, oldest first. */
export function dateList(period: Period): string[] {
	return Array.from({ length: period.days }, (_, i) => addDays(period.start, i));
}

// ---------------------------------------------------------------------------
// Metrics

export type MetricUnit = "count" | "ratio" | "seconds" | "position";

export interface Metric {
	/** Stable key, the same across tools of one plugin (e.g. "pageviews", "clicks"). */
	name: string;
	/** Label shown in the admin (Japanese). */
	label: string;
	/** count: a number of things; ratio: 0 to 1; seconds: a duration; position: an average rank (lower is better). */
	unit: MetricUnit;
	value: number | null;
	/** The same metric over the previous period, or null when there is none to compare with. */
	previous: number | null;
	/** value - previous, or null. */
	change: number | null;
	/** change / previous (0.125 for +12.5%), or null when previous is null or 0. */
	changeRate: number | null;
}

function round(value: number, digits = 4): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

export function metric(name: string, label: string, unit: MetricUnit, value: number | null, previous: number | null = null): Metric {
	const change = value !== null && previous !== null ? round(value - previous) : null;
	const changeRate = change !== null && previous ? round(change / previous) : null;
	return { name, label, unit, value, previous, change, changeRate };
}

export interface Link {
	label: string;
	url: string;
}

/** The fields every tool output of the four plugins carries on success. */
export interface CommonFields {
	/** The period counted, or null when the service gives no fixed dates. */
	period: Period | null;
	/** The period of the same length right before, or null when the service can't be asked for it. */
	previousPeriod: Period | null;
	/** The page's path, or null for the whole site. */
	path: string | null;
	/** The page's full URL when the host is known, otherwise null. */
	url: string | null;
	metrics: Metric[];
	links: Link[];
	/** True when this answer came from the short-lived cache. */
	cached: boolean;
	/** When the service was asked (ISO 8601). */
	fetchedAt: string;
}

// Zod shapes for the MCP output schemas, so the common fields are not stripped.

export const periodSchema = z.object({ start: z.string(), end: z.string(), days: z.number(), timeZone: z.string() });

export const metricSchema = z.object({
	name: z.string(),
	label: z.string(),
	unit: z.enum(["count", "ratio", "seconds", "position"]),
	value: z.number().nullable(),
	previous: z.number().nullable(),
	change: z.number().nullable(),
	changeRate: z.number().nullable(),
});

export const linkSchema = z.object({ label: z.string(), url: z.string() });

export const commonOutputShape = {
	ok: z.boolean(),
	error: z.enum(ERROR_CODES).optional(),
	message: z.string().optional(),
	period: periodSchema.nullable().optional(),
	previousPeriod: periodSchema.nullable().optional(),
	path: z.string().nullable().optional(),
	url: z.string().nullable().optional(),
	metrics: z.array(metricSchema).optional(),
	links: z.array(linkSchema).optional(),
	cached: z.boolean().optional(),
	fetchedAt: z.string().optional(),
};

// ---------------------------------------------------------------------------
// Short-lived cache (memory of this isolate only)

export const MAX_CACHE_MINUTES = 60;

/** Minutes from a setting or option, clamped to 0-60; the fallback when unset or not a number. */
export function parseCacheMinutes(value: unknown, fallback: number): number {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
	if (!Number.isFinite(n)) return fallback;
	return Math.min(Math.max(Math.trunc(n), 0), MAX_CACHE_MINUTES);
}

/** FNV-1a (two 32-bit lanes) of the parts, so credentials never appear in a key. */
export function hashKey(parts: string[]): string {
	const input = parts.join("\u0000");
	let a = 0x811c9dc5;
	let b = 0x01000193 ^ 0x9e3779b9;
	for (let i = 0; i < input.length; i++) {
		const c = input.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193) >>> 0;
		b = Math.imul(b ^ c, 0x01000193 ^ 0x5bd1e995) >>> 0;
	}
	return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

interface Entry {
	value: unknown;
	fetchedAt: number;
}

/**
 * Answers kept in this isolate's memory for a few minutes, so repeated views and tool
 * calls don't use up the service's request limit. Failures are never kept.
 */
export class ShortCache {
	readonly #entries = new Map<string, Entry>();
	readonly #inflight = new Map<string, Promise<{ value: unknown; fetchedAt: number }>>();
	readonly #maxEntries: number;

	constructor(maxEntries = 200) {
		this.#maxEntries = maxEntries;
	}

	/**
	 * A kept answer younger than ttlMinutes, or null. The age is checked against the
	 * minutes given now, so lowering the setting also shortens answers kept before.
	 */
	peek<T>(key: string, now: number, ttlMinutes: number): { value: T; fetchedAt: number } | null {
		const entry = this.#entries.get(key);
		if (!entry) return null;
		if (now - entry.fetchedAt >= ttlMinutes * 60_000) {
			this.#entries.delete(key);
			return null;
		}
		return { value: entry.value as T, fetchedAt: entry.fetchedAt };
	}

	/**
	 * The kept answer for key, or a fresh one from load. Concurrent calls for the same key
	 * share one request. With ttlMinutes 0 nothing is kept.
	 */
	async get<T extends { ok: boolean }>(
		key: string,
		ttlMinutes: number,
		now: () => number,
		load: () => Promise<T>,
	): Promise<{ value: T; cached: boolean; fetchedAt: number }> {
		if (ttlMinutes > 0) {
			const hit = this.peek<T>(key, now(), ttlMinutes);
			if (hit) return { ...hit, cached: true };
		}
		const running = this.#inflight.get(key);
		if (running) {
			const shared = await running;
			return { value: shared.value as T, fetchedAt: shared.fetchedAt, cached: false };
		}
		const promise = (async () => {
			const fetchedAt = now();
			const value = await load();
			if (ttlMinutes > 0 && value.ok) this.#store(key, { value, fetchedAt });
			return { value: value as unknown, fetchedAt };
		})();
		this.#inflight.set(key, promise);
		try {
			const result = await promise;
			return { value: result.value as T, fetchedAt: result.fetchedAt, cached: false };
		} finally {
			this.#inflight.delete(key);
		}
	}

	clear(): void {
		this.#entries.clear();
		this.#inflight.clear();
	}

	#store(key: string, entry: Entry): void {
		this.#entries.delete(key);
		this.#entries.set(key, entry);
		while (this.#entries.size > this.#maxEntries) {
			const oldest = this.#entries.keys().next().value;
			if (oldest === undefined) break;
			this.#entries.delete(oldest);
		}
	}
}

// ---------------------------------------------------------------------------
// Block Kit pieces

type Block = Record<string, unknown>;

function formatValue(unit: MetricUnit, value: number | null): string {
	if (value === null) return "—";
	if (unit === "ratio") return `${(value * 100).toFixed(1)}%`;
	if (unit === "position") return value.toFixed(1);
	if (unit === "seconds") return value >= 60 ? `${Math.floor(value / 60)}分${Math.round(value % 60)}秒` : `${Math.round(value)}秒`;
	return Math.round(value).toLocaleString("ja-JP");
}

/** "前期間 120（+12.5%）" for a metric, or "" without a previous value. */
export function changeText(m: Metric): string {
	if (m.previous === null) return "";
	const previous = formatValue(m.unit, m.previous);
	if (m.change === null || m.change === 0) return `前期間 ${previous}（増減なし）`;
	const sign = m.change > 0 ? "+" : "−";
	const amount =
		m.unit === "ratio" ? `${sign}${Math.abs(m.change * 100).toFixed(1)}pt` : m.changeRate !== null ? `${sign}${Math.abs(m.changeRate * 100).toFixed(1)}%` : `${sign}${formatValue(m.unit, Math.abs(m.change))}`;
	return `前期間 ${previous}（${amount}）`;
}

/** Up is good except for the average position, where a smaller number is better. */
function trend(m: Metric): "up" | "down" | "neutral" | undefined {
	if (m.change === null) return undefined;
	if (m.change === 0) return "neutral";
	const better = m.unit === "position" ? m.change < 0 : m.change > 0;
	return better ? "up" : "down";
}

/** A stats block of the metrics, with the previous period and change under each value. */
export function metricsBlock(metrics: Metric[]): Block {
	return {
		type: "stats",
		items: metrics.map((m) => {
			const t = trend(m);
			const description = changeText(m);
			return { label: m.label, value: formatValue(m.unit, m.value), ...(description ? { description } : {}), ...(t ? { trend: t } : {}) };
		}),
	};
}

/** "2026-11-24〜2026-12-21（Asia/Tokyo）": the period and its time zone. */
export function periodText(period: Period | null): string {
	if (!period) return "";
	return `${period.start}〜${period.end}（${period.timeZone}）`;
}

/** A row of links that open in a new tab, or nothing without links. */
export function linksBlocks(links: Link[]): Block[] {
	if (links.length === 0) return [];
	return [{ type: "actions", elements: links.map((l) => ({ type: "link", label: l.label, target: { kind: "external", url: l.url } })) }];
}
