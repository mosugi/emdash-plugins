/**
 * og-image: a default Open Graph image for every entry that has none.
 *
 * - `page:metadata` hook: on a content page with no image of its own (no SEO
 *   panel image and no `image` passed by the template), contributes
 *   `og:image` / `twitter:image` pointing at the route below. Plugin
 *   contributions win over the site-wide default OG image, and an entry's
 *   own image always wins over this plugin because the hook steps aside.
 * - `image` route (public GET, raw PNG): renders a 1200x630 card with the
 *   entry's title and the site name. Only published entries are rendered,
 *   and the text comes from the database, never from the query string.
 * - `preview` route (admin GET, raw PNG): the same card for any title or
 *   entry, drafts included, for checking a design before it goes live.
 *
 * The look follows the site's design through options: layout (`card` or
 * `frame`), colours (or `themeFromCss()` to read them from the site's CSS
 * custom properties), corner radii, fonts, weights, tracking, phrase-based
 * line breaking for Japanese and an optional date.
 *
 * Fonts come from Google Fonts, subset to the characters on the card, so
 * Japanese titles stay small to fetch. Rendered images are kept in the
 * Workers Cache API, keyed by what they are drawn from.
 */
import { definePlugin } from "emdash";
import type { PageMetadataContribution, PluginContext, PluginDescriptor, PublicPageContext, RouteContext } from "emdash";
import { pluginResponse } from "emdash/plugin";
import pkg from "../package.json" with { type: "json" };
import { buildCard, cardConfig, HEIGHT, monogramOf, WIDTH } from "./card.ts";
import type { CardConfig, CardContent, CardNode, FontWeight, OgImageLayout, OgImageShape, OgImageTheme, OgImageTypography } from "./card.ts";
import { glyphs } from "./text.ts";

export { buildCard, cardConfig, DEFAULT_THEME, titleSize } from "./card.ts";
export type { CardConfig, CardContent, CardNode, FontWeight, OgImageLayout, OgImageShape, OgImageTheme, OgImageTypography } from "./card.ts";
export { customProperties, DEFAULT_THEME_TOKENS, resolveValue, themeFromCss } from "./css.ts";
export type { ThemeFromCssOptions, ThemeTokenMap } from "./css.ts";
export { glyphs, phrases, withPhraseBreaks } from "./text.ts";

const PLUGIN_ID = "og-image";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

const ROUTE = "image";
const PREVIEW_ROUTE = "preview";
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
const CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800";
const PREVIEW_TITLE = "Open Graph image preview: how a long entry title wraps onto a second line";

export interface OgImageDateOptions {
	/** BCP 47 locale. Default: `typography.locale`, else the runtime's. */
	locale?: string;
	/** `Intl.DateTimeFormat` options. Default `{ year: "numeric", month: "long", day: "numeric" }`. */
	format?: Intl.DateTimeFormatOptions;
}

export interface OgImageOptions {
	/** Collections that get a generated image. Default `["posts"]`. */
	collections?: string[];
	/** Field holding the title. Default `"title"`; the SEO title is used first when set. */
	titleField?: string;
	/** Name shown on the card. Default: the site title from settings. */
	siteName?: string;
	/** Google Fonts family for the card text. Default `"Noto Sans JP"`. */
	fontFamily?: string;
	/** Google Fonts family for the host name. Default `"JetBrains Mono"`. */
	monoFontFamily?: string;
	/** `card` (rounded card on a canvas, default) or `frame` (hairline rails and a ruled band). */
	layout?: OgImageLayout;
	/** Colours. `themeFromCss()` builds this from the site's CSS custom properties. */
	theme?: OgImageTheme;
	/** Corner radii, shadow and inset. */
	shape?: OgImageShape;
	/** Weights, leading, tracking, title size and line breaking. */
	typography?: OgImageTypography;
	/** Show the publish date above the title. Default false. */
	date?: boolean | OgImageDateOptions;
}

/** Descriptor for `emdash({ plugins: [ogImagePlugin()] })` in astro.config.mjs. */
export function ogImagePlugin(options: OgImageOptions = {}): PluginDescriptor<OgImageOptions> {
	return {
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		format: "native",
		entrypoint: ENTRYPOINT,
		options,
	};
}

// ── Fonts ───────────────────────────────────────────────────────────

type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

interface LoadedFont {
	name: "body" | "mono";
	data: ArrayBuffer;
	weight: FontWeight;
}

/**
 * Fetch one Google Fonts weight subset to `text`. Without a modern browser
 * User-Agent the CSS API serves TrueType, which Satori reads (it cannot read WOFF2).
 */
async function loadGoogleFont(fetcher: HttpFetch, family: string, weight: number, text: string): Promise<ArrayBuffer> {
	const params = new URLSearchParams({ family: `${family}:wght@${weight}`, text });
	const css = await fetcher(`https://fonts.googleapis.com/css2?${params}`);
	if (!css.ok) throw new Error(`Google Fonts CSS ${css.status} for ${family} ${weight}`);
	const match = (await css.text()).match(/src:\s*url\(([^)]+)\)\s*format\('(?:truetype|opentype)'\)/);
	if (!match?.[1]) throw new Error(`No TrueType source for ${family} ${weight}`);
	const font = await fetcher(match[1]);
	if (!font.ok) throw new Error(`Google Fonts file ${font.status} for ${family} ${weight}`);
	return font.arrayBuffer();
}

/** Text each body weight has to cover: the title in one weight, the site name, monogram and date in another. */
export function fontRequests(content: CardContent, config: CardConfig): Map<FontWeight, string> {
	const byWeight = new Map<FontWeight, string[]>();
	const add = (weight: FontWeight, ...texts: string[]) => byWeight.set(weight, [...(byWeight.get(weight) ?? []), ...texts]);
	add(config.typography.titleWeight, content.title);
	add(config.typography.nameWeight, content.siteName, monogramOf(content.siteName), content.date ?? "");
	return new Map([...byWeight].map(([weight, texts]) => [weight, glyphs(...texts)] as const).filter(([, text]) => text));
}

async function loadFonts(fetcher: HttpFetch, content: CardContent, config: CardConfig, families: { body: string; mono: string }): Promise<LoadedFont[]> {
	const body = [...fontRequests(content, config)].map(async ([weight, text]) => ({
		name: "body" as const,
		data: await loadGoogleFont(fetcher, families.body, weight, text),
		weight,
	}));
	const mono = content.host
		? [loadGoogleFont(fetcher, families.mono, 500, glyphs(content.host)).then((data) => ({ name: "mono" as const, data, weight: 500 as const }))]
		: [];
	return Promise.all([...body, ...mono]);
}

// ── Helpers ─────────────────────────────────────────────────────────

/** FNV-1a, 32-bit: a short cache-busting token, not a security measure. */
export function hash(value: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		h ^= value.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "";
	}
}

/** The publish date as shown on the card, or "" when off or unknown. */
export function formatCardDate(value: string | Date | null | undefined, option: OgImageOptions["date"], fallbackLocale?: string): string {
	if (!option || !value) return "";
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const { locale, format } = option === true ? {} : option;
	try {
		return new Intl.DateTimeFormat(locale ?? fallbackLocale, format ?? { year: "numeric", month: "long", day: "numeric" }).format(date);
	} catch {
		return date.toISOString().slice(0, 10);
	}
}

/**
 * Site-relative path of the generated image for an entry, for templates that
 * show it in place of a missing featured image. `id` is the database id (ULID),
 * `title` only feeds the cache-busting `v` token; the route reads the title itself.
 */
export function ogImagePath(collection: string, id: string, title: string): string {
	const params = new URLSearchParams({ collection, id, v: hash(`${title}\n${PLUGIN_VERSION}`) });
	return `/_emdash/api/plugins/${PLUGIN_ID}/${ROUTE}?${params}`;
}

/** Admin-only preview of the card for a title, or for an entry (drafts included). */
export function ogImagePreviewPath(query: { title?: string; collection?: string; id?: string } = {}): string {
	const params = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
	const search = params.toString();
	return `/_emdash/api/plugins/${PLUGIN_ID}/${PREVIEW_ROUTE}${search ? `?${search}` : ""}`;
}

/** The contributions for a page, or null when the page has its own image or is out of scope. */
export function metadataFor(page: PublicPageContext, collections: string[]): PageMetadataContribution[] | null {
	if (page.kind !== "content" || !page.content) return null;
	if (!collections.includes(page.content.collection)) return null;
	if (page.seo?.ogImage || page.image) return null;

	const origin = (page.siteUrl && URL.canParse(page.siteUrl) ? new URL(page.siteUrl) : new URL(page.url)).origin;
	const title = page.seo?.ogTitle ?? page.pageTitle ?? page.title ?? "";
	const url = `${origin}${ogImagePath(page.content.collection, page.content.id, title)}`;
	return [
		{ kind: "property", property: "og:image", content: url },
		{ kind: "property", property: "og:image:width", content: String(WIDTH) },
		{ kind: "property", property: "og:image:height", content: String(HEIGHT) },
		{ kind: "property", property: "og:image:type", content: "image/png" },
		...(title ? [{ kind: "property", property: "og:image:alt", content: title } as const] : []),
		{ kind: "meta", name: "twitter:card", content: "summary_large_image" },
		{ kind: "meta", name: "twitter:image", content: url },
	];
}

function textResponse(status: number, message: string) {
	return pluginResponse({
		status,
		headers: { "Content-Type": "text/plain; charset=utf-8" },
		body: { kind: "text", value: message },
	});
}

function pngResponse(bytes: Uint8Array) {
	return pluginResponse({
		headers: { "Content-Type": "image/png" },
		body: { kind: "bytes", value: bytes },
	});
}

interface EdgeCache {
	match(request: Request | string): Promise<Response | undefined>;
	put(request: Request | string, response: Response): Promise<void>;
}

/** `caches.default` on Cloudflare Workers; absent elsewhere (Node dev, tests). */
function edgeCache(): EdgeCache | null {
	const store = (globalThis as { caches?: { default?: EdgeCache } }).caches;
	return store?.default ?? null;
}

async function renderPng(card: CardNode, fonts: LoadedFont[]): Promise<Uint8Array<ArrayBuffer>> {
	// Loaded on first request only: the module instantiates Satori and resvg (WebAssembly).
	const og = await import("@cf-wasm/og");
	const result = og.render(card as never, {
		width: WIDTH,
		height: HEIGHT,
		fonts: fonts.map((font) => ({ name: font.name, data: font.data, weight: font.weight, style: "normal" as const })),
	});
	const png = await result.asPng();
	return new Uint8Array(png.image);
}

// ── Plugin ──────────────────────────────────────────────────────────

interface EntryLike {
	slug?: string | null;
	status?: string;
	publishedAt?: string | null;
	data: Record<string, unknown>;
	seo?: { title?: string | null } | null;
}

export function createPlugin(options: OgImageOptions = {}) {
	const collections = options.collections?.length ? options.collections : ["posts"];
	const titleField = options.titleField ?? "title";
	const families = { body: options.fontFamily ?? "Noto Sans JP", mono: options.monoFontFamily ?? "JetBrains Mono" };
	const config = cardConfig(options);

	const siteNameOf = (ctx: PluginContext) => options.siteName ?? ctx.site.name ?? "";
	const hostFor = (ctx: RouteContext) => hostOf(ctx.site.url) || hostOf(ctx.request.url);
	const titleOf = (entry: EntryLike) => {
		const fieldTitle = entry.data[titleField];
		return (entry.seo?.title || (typeof fieldTitle === "string" ? fieldTitle : "") || entry.slug || "").trim();
	};
	const contentFor = (ctx: RouteContext, title: string, publishedAt: string | Date | null | undefined): CardContent => ({
		title,
		siteName: siteNameOf(ctx),
		host: hostFor(ctx),
		date: formatCardDate(publishedAt, options.date, config.typography.locale),
	});

	/** The PNG, or an error response when the fonts cannot be fetched. */
	async function render(ctx: RouteContext, content: CardContent): Promise<Uint8Array<ArrayBuffer> | ReturnType<typeof textResponse>> {
		if (!ctx.http) return textResponse(500, "Network access is not available");
		const fetcher: HttpFetch = (url, init) => ctx.http!.fetch(url, init);
		let fonts: LoadedFont[];
		try {
			fonts = await loadFonts(fetcher, content, config, families);
		} catch (error) {
			ctx.log.warn("Font load failed", { error: error instanceof Error ? error.message : String(error) });
			return textResponse(503, "Font unavailable");
		}
		return renderPng(buildCard(content, config), fonts);
	}

	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["content:read", "network:request"],
		allowedHosts: FONT_HOSTS,
		hooks: {
			"page:metadata": async (event) => metadataFor(event.page, collections),
		},
		routes: {
			[ROUTE]: {
				public: true,
				methods: ["GET", "HEAD"],
				request: { body: "none" },
				response: "raw",
				cacheControl: CACHE_CONTROL,
				handler: async (ctx: RouteContext) => {
					const query = (ctx.input ?? {}) as Record<string, unknown>;
					const collection = typeof query.collection === "string" ? query.collection : "";
					const id = typeof query.id === "string" ? query.id : "";
					if (!collections.includes(collection) || !id || id.length > 100) return textResponse(404, "Not found");

					const entry = (await ctx.content?.get(collection, id)) as EntryLike | null | undefined;
					// Drafts and scheduled entries stay private: their titles are not public yet.
					if (!entry || entry.status !== "published") return textResponse(404, "Not found");

					const content = contentFor(ctx, titleOf(entry), entry.publishedAt);

					// Key the cache on what the image is drawn from, not on the request URL:
					// `v` and any other query parameters cannot force a fresh render.
					const cache = edgeCache();
					const digest = hash(JSON.stringify([content, families, config, PLUGIN_VERSION]));
					const cacheKey = `${new URL(ctx.request.url).origin}/_emdash/api/plugins/${PLUGIN_ID}/${ROUTE}/${encodeURIComponent(collection)}/${encodeURIComponent(id)}/${digest}`;
					const cached = await cache?.match(cacheKey).catch(() => undefined);
					if (cached?.ok) return pngResponse(new Uint8Array(await cached.arrayBuffer()));

					const png = await render(ctx, content);
					if (!(png instanceof Uint8Array)) return png;
					await cache
						?.put(cacheKey, new Response(png, { headers: { "Content-Type": "image/png", "Cache-Control": CACHE_CONTROL } }))
						.catch(() => undefined);
					return pngResponse(png);
				},
			},
			// Signed-in admins only (plugins:manage). Not cached: it is for trying out a design.
			[PREVIEW_ROUTE]: {
				methods: ["GET"],
				request: { body: "none" },
				response: "raw",
				handler: async (ctx: RouteContext) => {
					const query = (ctx.input ?? {}) as Record<string, unknown>;
					const collection = typeof query.collection === "string" ? query.collection : "";
					const id = typeof query.id === "string" ? query.id.slice(0, 100) : "";
					let content: CardContent;
					if (collection && id) {
						const entry = (await ctx.content?.get(collection, id)) as EntryLike | null | undefined;
						if (!entry) return textResponse(404, "Not found");
						content = contentFor(ctx, titleOf(entry), entry.publishedAt ?? new Date());
					} else {
						const title = typeof query.title === "string" && query.title.trim() ? query.title.trim().slice(0, 200) : PREVIEW_TITLE;
						content = contentFor(ctx, title, new Date());
					}
					const png = await render(ctx, content);
					return png instanceof Uint8Array ? pngResponse(png) : png;
				},
			},
		},
	});
}

export default createPlugin;
