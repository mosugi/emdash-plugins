/**
 * external-media: bring in images from outside the site (external media). Images are
 * downloaded from allowed URLs on the server and put into the media library or
 * into content.
 *
 * MCP tools:
 * - `external-media__Import_From_Url`: add an image to the media library.
 * - `external-media__Place_From_Url`: put an image into an entry: an image
 *   field, an image block in a Portable Text field, or a new block inserted
 *   into one. Changing an image that is already set needs `overwrite`; then a
 *   file of the same type replaces the media in place (same media id, like
 *   "Replace image" in the admin) and the copies of its metadata stored inside
 *   entries are refreshed, and a file of another type is added as new media
 *   for this entry only.
 * - `external-media__Source_Get` / `external-media__Source_Set`: read
 *   or record where an image came from, as a URL (e.g. the Canva design's edit
 *   URL `https://www.canva.com/design/DAxxxxxxxxx/edit`). The source
 *   is kept in this plugin's storage, keyed by media id, so it never appears
 *   in the editor or on the site.
 *
 * New images are filed in a media folder (`folder` option, default "外部メディア")
 * instead of the Main library.
 *
 * In-place replacement and filing use EmDash's public REST endpoints with the
 * caller's own credentials, reached through the Worker's self service binding
 * `SELF` (wrangler.jsonc of the site): `PUT /_emdash/api/media/{id}/replace`,
 * `GET /_emdash/api/media/{id}/usage` to find the entries using a media item,
 * `GET|POST /_emdash/api/media/folders` and `PUT /_emdash/api/media/{id}`.
 *
 * Only hosts listed in `allowedHosts` can be downloaded from. Downloads are
 * limited to 8 MiB and to the image types below.
 */
import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginContext, PluginDescriptor, RouteContext } from "emdash";
import pkg from "../package.json" with { type: "json" };

// The entry and media shapes the plugin context hands out. They differ from the
// `ContentItem` / `MediaItem` that "emdash" exports for site code, so derive
// them from the context itself.
type ContentItem = NonNullable<Awaited<ReturnType<NonNullable<RouteContext["content"]>["get"]>>>;
type MediaItem = NonNullable<Awaited<ReturnType<NonNullable<RouteContext["media"]>["get"]>>>;

const PLUGIN_ID = "external-media";
const PLUGIN_VERSION: string = pkg.version;
/** Module EmDash imports `createPlugin` from at build time. */
const ENTRYPOINT: string = pkg.name;

/** Hosts the plugin may download from unless the site overrides them. */
export const DEFAULT_ALLOWED_HOSTS = ["export-download.canva.com"];

/** Media folder new images are filed in unless the site overrides it. */
export const DEFAULT_FOLDER = "外部メディア";

/** Plugin KV prefix for image sources, keyed by media id. */
const SOURCE_KEY = "source:";

const IMAGE_TYPES: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"image/avif": "avif",
};

/** Types EmDash can replace in place (see the media replace endpoint). */
const REPLACEABLE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const MAX_BYTES = 8 * 1024 * 1024;
const PAGE = 100;

const sourceSchema = z
	.string()
	.url()
	.max(500)
	.refine((value) => /^https?:\/\//.test(value), "Use an http or https URL")
	.describe(
		"URL where the image came from, e.g. the Canva design's edit URL 'https://www.canva.com/design/DAHawbtGF5Q/edit'. Stored with the media, not shown in the editor or on the site.",
	);

const imageInputShape = {
	url: z.string().url().describe("HTTPS URL of the image (e.g. a Canva export download URL). The host must be allowed."),
	filename: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe("Filename for a newly added image, e.g. 'my-post-cover.png'. Ignored when replacing in place."),
	alt: z.string().max(1000).optional().describe("Alt text. Leave out to keep the current alt text, or pass an empty string to clear it."),
	caption: z.string().max(1000).optional().describe("Caption shown with the image. Leave out to keep it, or pass an empty string to clear it. Do not put the design ID here; use source."),
	source: sourceSchema.optional(),
};

const importInput = z.object(imageInputShape);

const collectionSchema = z
	.string()
	.min(1)
	.describe("Collection slug of the entry, e.g. 'posts'. Read it from content_get or schema_list_collections.");

const placeInput = z.object({
	...imageInputShape,
	collection: collectionSchema,
	id: z.string().min(1).describe("Entry ID (ULID). Slugs are not accepted; look the ID up with content_get first."),
	field: z
		.string()
		.min(1)
		.optional()
		.describe(
			"Image field, or with blockKey / insertAfter / insertAt a Portable Text field. Omit when the collection has only one field of that type; otherwise the call fails with AMBIGUOUS_FIELD and lists the candidates.",
		),
	blockKey: z
		.string()
		.min(1)
		.optional()
		.describe("_key of an image block in a Portable Text field to set or replace."),
	insertAfter: z
		.string()
		.min(1)
		.optional()
		.describe("Insert a new image block after the block with this _key in a Portable Text field."),
	insertAt: z
		.enum(["start", "end"])
		.optional()
		.describe("Insert a new image block at the start or the end of a Portable Text field."),
	overwrite: z
		.boolean()
		.default(false)
		.describe(
			"Required to change an image that is already set. Without it the call stops with EXISTS and changes nothing. Ask the user before passing true: in-place replacement cannot be undone and shows on published pages at once.",
		),
});

const sourceGetInput = z.object({
	mediaId: z.string().min(1).optional().describe("Media id. Or give collection and id (and field or blockKey) to look it up from an entry."),
	collection: collectionSchema.optional(),
	id: z.string().min(1).optional().describe("Entry ID (ULID)"),
	field: z
		.string()
		.min(1)
		.optional()
		.describe("Image field, or with blockKey a Portable Text field. Omit when the collection has only one field of that type."),
	blockKey: z.string().min(1).optional(),
});

const sourceSetInput = z.object({
	mediaId: z.string().min(1).describe("Media id"),
	source: sourceSchema.nullable().describe("Source URL to record, e.g. 'https://www.canva.com/design/DAHawbtGF5Q/edit', or null to clear it."),
});

const mediaFields = {
	mediaId: z.string().optional(),
	storageKey: z.string().optional(),
	url: z.string().optional(),
	filename: z.string().optional(),
	mimeType: z.string().optional(),
	size: z.number().optional(),
	width: z.number().nullable().optional(),
	height: z.number().nullable().optional(),
	source: z.string().nullable().optional(),
	/** Media folder the new image was filed in; absent when it stayed in the Main library. */
	folderId: z.string().optional(),
	folder: z.string().optional(),
	warnings: z.array(z.string()).optional(),
};

const errorFields = {
	ok: z.boolean(),
	error: z.string().optional(),
	message: z.string().optional(),
	/** AMBIGUOUS_FIELD / NO_FIELD / INVALID_FIELD: the fields that would fit. */
	candidates: z.array(z.string()).optional(),
	/** EXISTS: the image that is set now. */
	current: z
		.object({ mediaId: z.string(), mimeType: z.string().optional(), source: z.string().nullable().optional() })
		.optional(),
};

const entryRef = z.object({ collection: z.string(), id: z.string() });

const importOutput = z.object({ ...errorFields, ...mediaFields });

const placeOutput = z.object({
	...errorFields,
	...mediaFields,
	mode: z.enum(["replaced", "swapped", "added", "inserted"]).optional(),
	field: z.string().optional(),
	blockKey: z.string().optional(),
	previousMediaId: z.string().optional(),
	entryId: z.string().optional(),
	entryStatus: z.string().optional(),
	usageLookup: z.enum(["index", "scan"]).optional(),
	copiesUpdated: z.array(entryRef).optional(),
	copiesSkippedPublished: z.array(entryRef).optional(),
});

const sourceOutput = z.object({ ...errorFields, mediaId: z.string().optional(), source: z.string().nullable().optional() });

type Failure = {
	ok: false;
	error: string;
	message: string;
	candidates?: string[];
	current?: { mediaId: string; mimeType?: string; source?: string | null };
};
type ImportResult = z.infer<typeof importOutput>;
type PlaceResult = z.infer<typeof placeOutput>;
type SourceResult = z.infer<typeof sourceOutput>;
type EntryRef = z.infer<typeof entryRef>;

interface Downloaded {
	ok: true;
	bytes: ArrayBuffer;
	mimeType: string;
	ext: string;
	url: URL;
}

interface ImportedImage {
	ok: true;
	mediaId: string;
	storageKey: string;
	url: string;
	filename: string;
	mimeType: string;
	size: number;
	width: number | null;
	height: number | null;
	alt: string | null;
	caption: string | null;
	blurhash: string | null;
	dominantColor: string | null;
	folderId?: string;
	folder?: string;
	warnings: string[];
}

export interface ExternalMediaOptions {
	/** Hosts images may be downloaded from. `*.example.com` matches subdomains. Defaults to `DEFAULT_ALLOWED_HOSTS`. */
	allowedHosts?: string[];
	/** Media folder new images are filed in, created when missing. `false` keeps them in the Main library. Defaults to `DEFAULT_FOLDER`. */
	folder?: string | false;
	/** Collections whose editor shows the "外部メディア" panel. Defaults to every collection. */
	collections?: string[];
}

type MediaImportOptions = ExternalMediaOptions;

export interface Fetcher {
	fetch(request: Request): Promise<Response>;
}

/** Descriptor for `emdash({ plugins: [externalMediaPlugin()] })` in astro.config.mjs. */
export function externalMediaPlugin(options: MediaImportOptions = {}): PluginDescriptor<MediaImportOptions> {
	return {
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		format: "native",
		entrypoint: ENTRYPOINT,
		options,
	};
}

function isAllowedHost(hostname: string, allowedHosts: string[]): boolean {
	const host = hostname.toLowerCase();
	return allowedHosts.some((pattern) => {
		const p = pattern.toLowerCase();
		if (p.startsWith("*.")) return host.endsWith(p.slice(1)) || host === p.slice(2);
		return host === p;
	});
}

function fail(error: string, message: string): Failure {
	return { ok: false, error, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Use the given name (or the URL's last path segment) with an extension matching the type. */
function resolveFilename(requested: string | undefined, url: URL, ext: string): string {
	const fromUrl = decodeURIComponent(url.pathname.split("/").pop() ?? "");
	const raw = (requested ?? fromUrl).trim() || "image";
	const safe = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-");
	const dot = safe.lastIndexOf(".");
	const stem = dot > 0 ? safe.slice(0, dot) : safe;
	return `${stem || "image"}.${ext}`;
}

async function getSource(ctx: PluginContext, mediaId: string): Promise<string | null> {
	return (await ctx.kv.get<string>(`${SOURCE_KEY}${mediaId}`)) ?? null;
}

async function setSource(ctx: PluginContext, mediaId: string, source: string | null | undefined): Promise<void> {
	if (source === undefined) return;
	if (source === null) await ctx.kv.delete(`${SOURCE_KEY}${mediaId}`);
	else await ctx.kv.set(`${SOURCE_KEY}${mediaId}`, source);
}

/** Apply alt text and caption when given. An empty string clears the value. */
async function applyMetadata(ctx: PluginContext, mediaId: string, input: { alt?: string; caption?: string }) {
	if ((input.alt === undefined && input.caption === undefined) || !ctx.media?.updateMetadata) return;
	await ctx.media.updateMetadata(mediaId, {
		...(input.alt !== undefined ? { alt: input.alt || null } : {}),
		...(input.caption !== undefined ? { caption: input.caption || null } : {}),
	});
}

/** Download an image from an allowed host and check its type and size. */
async function download(ctx: PluginContext, rawUrl: string, allowedHosts: string[]): Promise<Downloaded | Failure> {
	const url = new URL(rawUrl);
	if (url.protocol !== "https:") return fail("INVALID_URL", "Only https URLs are accepted");
	if (!isAllowedHost(url.hostname, allowedHosts)) {
		return fail("HOST_NOT_ALLOWED", `Host ${url.hostname} is not allowed. Allowed: ${allowedHosts.join(", ")}`);
	}
	if (!ctx.http) return fail("HTTP_UNAVAILABLE", "Outbound requests are not available");

	let response: Response;
	try {
		response = await ctx.http.fetch(url.href);
	} catch (error) {
		ctx.log.warn("external-media fetch failed", { host: url.hostname });
		return fail("FETCH_FAILED", error instanceof Error ? error.message : "Download failed");
	}
	if (!response.ok) return fail("FETCH_FAILED", `Download returned HTTP ${response.status}`);

	const mimeType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	const ext = IMAGE_TYPES[mimeType];
	if (!ext) return fail("UNSUPPORTED_TYPE", `Unsupported content type: ${mimeType || "unknown"}`);

	const bytes = await response.arrayBuffer();
	if (bytes.byteLength === 0) return fail("EMPTY_FILE", "Downloaded file is empty");
	if (bytes.byteLength > MAX_BYTES) return fail("TOO_LARGE", "File exceeds 8 MiB");
	return { ok: true, bytes, mimeType, ext, url };
}

/** Where new media goes: a folder name (null for the Main library) and the binding used to file it. */
interface Filing {
	folder: string | null;
	self: Fetcher | null;
}

type ApiBody<T> = { success?: boolean; data?: T; error?: { code?: string; message?: string } } | null;

/** The id of the media folder named `name`, created when there is none. */
async function folderId(ctx: RouteContext, self: Fetcher, headers: Headers, name: string): Promise<string> {
	const findFolder = async (): Promise<string | undefined> => {
		const list = new URL("/_emdash/api/media/folders", ctx.request.url);
		list.searchParams.set("q", name);
		list.searchParams.set("limit", String(PAGE));
		const listed = await self.fetch(new Request(list, { headers }));
		const found = (await listed.json().catch(() => null)) as ApiBody<{ items?: Array<{ id: string; name: string }> }>;
		if (!listed.ok || !found?.success) throw new Error(found?.error?.message ?? `folder list returned HTTP ${listed.status}`);
		return found.data?.items?.find((f) => f.name === name)?.id;
	};
	const existing = await findFolder();
	if (existing) return existing;

	const createHeaders = new Headers(headers);
	createHeaders.set("Content-Type", "application/json");
	const created = await self.fetch(
		new Request(new URL("/_emdash/api/media/folders", ctx.request.url), {
			method: "POST",
			headers: createHeaders,
			body: JSON.stringify({ name }),
		}),
	);
	const body = (await created.json().catch(() => null)) as ApiBody<{ item?: { id: string } }>;
	// Another request created it first (folder names are unique): use that one.
	if (body?.error?.code === "CONFLICT") {
		const raced = await findFolder();
		if (raced) return raced;
	}
	if (!created.ok || !body?.data?.item?.id) throw new Error(body?.error?.message ?? `folder create returned HTTP ${created.status}`);
	return body.data.item.id;
}

/** Move a media item into the folder named `name`. Returns the folder id, or a reason it stayed in the Main library. */
async function fileInFolder(
	ctx: RouteContext,
	filing: Filing,
	mediaId: string,
): Promise<{ ok: true; folderId: string } | { ok: false; warning: string } | null> {
	if (!filing.folder) return null;
	const headers = callerAuthHeaders(ctx.request);
	const keep = `kept in the Main library instead of folder "${filing.folder}"`;
	if (!filing.self) return { ok: false, warning: `${keep}: the SELF service binding is not configured` };
	if (!headers) return { ok: false, warning: `${keep}: the request carries no credentials to forward` };
	try {
		const id = await folderId(ctx, filing.self, headers, filing.folder);
		const putHeaders = new Headers(headers);
		putHeaders.set("Content-Type", "application/json");
		const moved = await filing.self.fetch(
			new Request(new URL(`/_emdash/api/media/${encodeURIComponent(mediaId)}`, ctx.request.url), {
				method: "PUT",
				headers: putHeaders,
				body: JSON.stringify({ folderId: id }),
			}),
		);
		const body = (await moved.json().catch(() => null)) as ApiBody<unknown>;
		if (!moved.ok || !body?.success) throw new Error(body?.error?.message ?? `media update returned HTTP ${moved.status}`);
		return { ok: true, folderId: id };
	} catch (error) {
		ctx.log.warn("external-media could not file image", { mediaId });
		return { ok: false, warning: `${keep}: ${error instanceof Error ? error.message : "filing failed"}` };
	}
}

/** Register downloaded bytes as a new media item. */
async function addMedia(
	ctx: RouteContext,
	file: Downloaded,
	input: z.infer<typeof importInput>,
	filing: Filing,
): Promise<ImportedImage | Failure> {
	if (!ctx.media?.upload) return fail("MEDIA_UNAVAILABLE", "Media upload is not available on this site");
	const filename = resolveFilename(input.filename, file.url, file.ext);
	const uploaded = await ctx.media.upload(filename, file.mimeType, file.bytes);

	await applyMetadata(ctx, uploaded.mediaId, input);
	await setSource(ctx, uploaded.mediaId, input.source);
	const filed = await fileInFolder(ctx, filing, uploaded.mediaId);

	const item = await ctx.media.get(uploaded.mediaId);
	ctx.log.info("external-media added image", { mediaId: uploaded.mediaId, size: file.bytes.byteLength });
	return {
		...(filed?.ok ? { folderId: filed.folderId, folder: filing.folder! } : {}),
		warnings: filed && !filed.ok ? [filed.warning] : [],
		ok: true,
		mediaId: uploaded.mediaId,
		storageKey: uploaded.storageKey,
		url: uploaded.url,
		filename,
		mimeType: file.mimeType,
		size: file.bytes.byteLength,
		width: item?.width ?? null,
		height: item?.height ?? null,
		alt: item?.alt ?? input.alt ?? null,
		caption: item?.caption ?? input.caption ?? null,
		blurhash: item?.blurhash ?? null,
		dominantColor: item?.dominantColor ?? null,
	};
}

function mediaSummary(image: ImportedImage) {
	return {
		mediaId: image.mediaId,
		storageKey: image.storageKey,
		url: image.url,
		filename: image.filename,
		mimeType: image.mimeType,
		size: image.size,
		width: image.width,
		height: image.height,
		...(image.folderId ? { folderId: image.folderId, folder: image.folder } : {}),
		...(image.warnings.length ? { warnings: image.warnings } : {}),
	};
}

/** Read width and height from PNG, JPEG or WebP bytes. */
export function imageDimensions(buffer: ArrayBuffer): { width: number; height: number } | null {
	const b = new Uint8Array(buffer);
	const dv = new DataView(buffer);
	// PNG: IHDR is the first chunk.
	if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
		return { width: dv.getUint32(16), height: dv.getUint32(20) };
	}
	// JPEG: walk markers to the first start-of-frame.
	if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
		let i = 2;
		while (i + 9 < b.length) {
			if (b[i] !== 0xff) return null;
			const marker = b[i + 1]!;
			if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
				i += 2;
				continue;
			}
			const length = dv.getUint16(i + 2);
			const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
			if (isSof) return { height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
			i += 2 + length;
		}
		return null;
	}
	// WebP: RIFF container with a VP8, VP8L or VP8X chunk.
	const tag = (at: number) => String.fromCharCode(...b.slice(at, at + 4));
	if (b.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
		const chunk = tag(12);
		if (chunk === "VP8 ") return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
		if (chunk === "VP8L") {
			const bits = dv.getUint32(21, true);
			return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
		}
		if (chunk === "VP8X") {
			const w = b[24]! | (b[25]! << 8) | (b[26]! << 16);
			const h = b[27]! | (b[28]! << 8) | (b[29]! << 16);
			return { width: w + 1, height: h + 1 };
		}
	}
	return null;
}

/** The Worker's own service binding, used to call EmDash's REST API in-process. */
async function selfBinding(): Promise<Fetcher | null> {
	try {
		const workers = (await import("cloudflare:workers")) as { env?: Record<string, unknown> };
		const self = workers.env?.SELF as Fetcher | undefined;
		return self && typeof self.fetch === "function" ? self : null;
	} catch {
		return null;
	}
}

/** Credentials of the caller, forwarded so EmDash applies the caller's own permissions. */
function callerAuthHeaders(request: Request): Headers | null {
	const headers = new Headers();
	const authorization = request.headers.get("authorization");
	const cookie = request.headers.get("cookie");
	if (authorization) headers.set("Authorization", authorization);
	else if (cookie) {
		headers.set("Cookie", cookie);
		headers.set("X-EmDash-Request", "1");
	} else return null;
	return headers;
}

/** Overwrite an existing media item's file through `PUT /_emdash/api/media/{id}/replace`. */
async function replaceInPlace(
	ctx: RouteContext,
	self: Fetcher,
	headers: Headers,
	mediaId: string,
	file: Downloaded,
): Promise<{ ok: true; width: number; height: number; storageKey: string | null } | Failure> {
	if (!REPLACEABLE_TYPES.has(file.mimeType)) {
		return fail("UNSUPPORTED_TYPE", `EmDash can replace only PNG, JPEG or WebP in place, got ${file.mimeType}`);
	}
	const dims = imageDimensions(file.bytes);
	if (!dims || dims.width <= 0 || dims.height <= 0) return fail("INVALID_IMAGE", "Could not read the image dimensions");

	const form = new FormData();
	form.set("file", new File([file.bytes], `replacement.${file.ext}`, { type: file.mimeType }));
	form.set("width", String(dims.width));
	form.set("height", String(dims.height));
	const endpoint = new URL(`/_emdash/api/media/${encodeURIComponent(mediaId)}/replace`, ctx.request.url);
	const response = await self.fetch(new Request(endpoint, { method: "PUT", headers, body: form }));
	const body = (await response.json().catch(() => null)) as
		| { success?: boolean; data?: { item?: { storageKey?: string } }; error?: { code?: string; message?: string } }
		| null;
	if (!response.ok || !body?.success) {
		return fail(body?.error?.code ?? "REPLACE_FAILED", body?.error?.message ?? `Replace returned HTTP ${response.status}`);
	}
	return { ok: true, ...dims, storageKey: body.data?.item?.storageKey ?? null };
}

/** Image field value in the same shape the admin and the MCP tools store. */
function imageFieldValue(image: ImportedImage) {
	return {
		id: image.mediaId,
		provider: "local",
		filename: image.filename,
		mimeType: image.mimeType,
		width: image.width,
		height: image.height,
		alt: image.alt,
		...(image.caption ? { caption: image.caption } : {}),
		meta: {
			storageKey: image.storageKey,
			caption: image.caption,
			blurhash: image.blurhash,
			dominantColor: image.dominantColor,
		},
	};
}

/** Portable Text image block for new media, keeping an existing block's identity and layout. */
function imageBlockValue(previous: Record<string, unknown>, image: ImportedImage) {
	const { asset: _asset, width: _w, height: _h, ...rest } = previous;
	return {
		...rest,
		_type: "image",
		asset: { _ref: image.mediaId, url: image.url },
		...(image.alt ? { alt: image.alt } : {}),
		...(image.caption ? { caption: image.caption } : {}),
		...(image.width ? { width: image.width } : {}),
		...(image.height ? { height: image.height } : {}),
	};
}

/** Local media id referenced by an image field value or Portable Text image block. */
function referencedMediaId(value: unknown): string | null {
	if (!isRecord(value)) return null;
	if (typeof value.provider === "string" && value.provider !== "local") return null;
	if (isRecord(value.asset)) return typeof value.asset._ref === "string" ? value.asset._ref : null;
	return typeof value.id === "string" ? value.id : null;
}

/**
 * The field to use in a collection: the one given, checked against the type the
 * call needs, or else the collection's only field of that type.
 */
async function resolveField(
	ctx: RouteContext,
	collectionSlug: string,
	field: string | undefined,
	want: "image" | "portableText",
): Promise<{ ok: true; field: string } | Failure> {
	if (!ctx.schema) return fail("CONTENT_UNAVAILABLE", "Schema access is not available");
	const collection = await ctx.schema.getCollection(collectionSlug);
	if (!collection) return fail("NOT_FOUND", `Collection ${collectionSlug} not found`);
	const candidates = collection.fields.filter((f) => f.type === want).map((f) => f.slug);
	if (field) {
		const type = collection.fields.find((f) => f.slug === field)?.type;
		if (type === want) return { ok: true, field };
		return { ...fail("INVALID_FIELD", `${collectionSlug}.${field} is ${type ?? "missing"}, expected ${want}`), candidates };
	}
	if (candidates.length === 1) return { ok: true, field: candidates[0]! };
	if (!candidates.length) return { ...fail("NO_FIELD", `${collectionSlug} has no ${want} field`), candidates };
	return {
		...fail("AMBIGUOUS_FIELD", `${collectionSlug} has several ${want} fields (${candidates.join(", ")}); pass field`),
		candidates,
	};
}

/** A Portable Text `_key` for a new block. */
function newBlockKey(): string {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

/** The entry's current editable data: its pending draft revision if there is one, else the stored row. */
async function editableData(
	ctx: PluginContext,
	collection: string,
	entry: ContentItem,
): Promise<Record<string, unknown> | null> {
	if (!hasPendingDraft(entry)) return entry.data;
	if (!ctx.content?.getRevision) return null;
	const draft = await ctx.content.getRevision(collection, entry.id, entry.draftRevisionId!);
	return draft ? draft.data : null;
}

function hasPendingDraft(entry: ContentItem): boolean {
	return Boolean(entry.draftRevisionId && entry.draftRevisionId !== entry.liveRevisionId);
}

function isPublishedWithoutDraft(entry: ContentItem): boolean {
	return Boolean(entry.liveRevisionId) && !hasPendingDraft(entry);
}

/** Set `key` to `value` on `target`, reporting whether anything changed. */
function assign(target: Record<string, unknown>, key: string, value: unknown): boolean {
	if (value === undefined) return false;
	if (target[key] === value) return false;
	target[key] = value;
	return true;
}

/**
 * Rewrite every copy of `media`'s metadata found in `value` (image field values
 * and Portable Text image blocks, at any depth). Returns the new value and
 * whether anything changed; the input is not modified.
 */
export function syncMediaCopies(value: unknown, media: MediaItem): { value: unknown; changed: boolean } {
	if (Array.isArray(value)) {
		let changed = false;
		const next = value.map((item) => {
			const result = syncMediaCopies(item, media);
			changed ||= result.changed;
			return result.value;
		});
		return { value: changed ? next : value, changed };
	}
	if (!isRecord(value)) return { value, changed: false };

	let changed = false;
	const next: Record<string, unknown> = { ...value };
	const isBlock = value._type === "image" && isRecord(value.asset) && value.asset._ref === media.id;
	const isField = !isBlock && value.id === media.id && (value.provider === undefined || value.provider === "local");
	if (isBlock) {
		changed = assign(next, "width", media.width ?? undefined) || changed;
		changed = assign(next, "height", media.height ?? undefined) || changed;
		for (const key of ["alt", "caption"] as const) {
			const v = media[key];
			if (v) changed = assign(next, key, v) || changed;
			else if (key in next) {
				delete next[key];
				changed = true;
			}
		}
	} else if (isField) {
		changed = assign(next, "width", media.width ?? null) || changed;
		changed = assign(next, "height", media.height ?? null) || changed;
		changed = assign(next, "mimeType", media.mimeType) || changed;
		changed = assign(next, "alt", media.alt ?? null) || changed;
		changed = assign(next, "caption", media.caption ?? null) || changed;
		changed = assign(next, "blurhash", media.blurhash ?? null) || changed;
		changed = assign(next, "dominantColor", media.dominantColor ?? null) || changed;
		const meta = isRecord(value.meta) ? { ...value.meta } : {};
		let metaChanged = assign(meta, "caption", media.caption ?? null);
		metaChanged = assign(meta, "blurhash", media.blurhash ?? null) || metaChanged;
		metaChanged = assign(meta, "dominantColor", media.dominantColor ?? null) || metaChanged;
		if (metaChanged) {
			next.meta = meta;
			changed = true;
		}
	} else {
		for (const [key, child] of Object.entries(value)) {
			const result = syncMediaCopies(child, media);
			if (result.changed) {
				next[key] = result.value;
				changed = true;
			}
		}
	}
	return { value: changed ? next : value, changed };
}

/** Entries using a media item, from EmDash's media usage index. Null when the index cannot be read or is incomplete. */
async function usageFromIndex(ctx: RouteContext, self: Fetcher, headers: Headers, mediaId: string): Promise<EntryRef[] | null> {
	const refs: EntryRef[] = [];
	let cursor: string | undefined;
	do {
		const url = new URL(`/_emdash/api/media/${encodeURIComponent(mediaId)}/usage`, ctx.request.url);
		url.searchParams.set("limit", String(PAGE));
		if (cursor) url.searchParams.set("cursor", cursor);
		const response = await self.fetch(new Request(url, { headers }));
		if (!response.ok) return null;
		const body = (await response.json().catch(() => null)) as
			| {
					success?: boolean;
					data?: {
						items?: Array<{ collection?: string; contentId?: string; deletedAt?: string | null }>;
						nextCursor?: string;
						coverage?: { status?: string };
					};
			  }
			| null;
		if (!body?.success || !body.data) return null;
		// Only a complete index lists every entry; while it is being built or is stale, scan instead.
		if (body.data.coverage?.status !== "complete") return null;
		for (const item of body.data.items ?? []) {
			if (item.collection && item.contentId && !item.deletedAt) refs.push({ collection: item.collection, id: item.contentId });
		}
		cursor = body.data.nextCursor;
	} while (cursor);
	return refs;
}

/** Entries mentioning a media id, found by scanning every entry and pending draft. */
async function usageFromScan(ctx: PluginContext, mediaId: string): Promise<EntryRef[]> {
	const refs: EntryRef[] = [];
	if (!ctx.schema || !ctx.content) return refs;
	for (const collection of await ctx.schema.listCollections()) {
		let cursor: string | undefined;
		do {
			const page = await ctx.content.list(collection.slug, { limit: PAGE, cursor });
			for (const item of page.items) {
				const data = await editableData(ctx, collection.slug, item);
				if (JSON.stringify(item.data).includes(mediaId) || (data && JSON.stringify(data).includes(mediaId))) {
					refs.push({ collection: collection.slug, id: item.id });
				}
			}
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
	}
	return refs;
}

/**
 * Bring every entry's copy of the media metadata in line with the media item.
 * Published entries without a pending draft are skipped: EmDash would turn the
 * update into a new draft, and this copy refresh should not create one.
 */
async function syncEntries(ctx: RouteContext, refs: EntryRef[], media: MediaItem) {
	const updated: EntryRef[] = [];
	const skipped: EntryRef[] = [];
	const warnings: string[] = [];
	const content = ctx.content;
	if (!content?.update) return { updated, skipped, warnings: ["content write access is not available"] };
	const seen = new Set<string>();
	for (const ref of refs) {
		const key = `${ref.collection}/${ref.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const entry = await content.get(ref.collection, ref.id);
		if (!entry) continue;
		if (isPublishedWithoutDraft(entry)) {
			skipped.push(ref);
			continue;
		}
		const data = await editableData(ctx, ref.collection, entry);
		if (!data) {
			warnings.push(`could not read the draft of ${key}`);
			continue;
		}
		const changes: Record<string, unknown> = {};
		for (const [field, value] of Object.entries(data)) {
			const result = syncMediaCopies(value, media);
			if (result.changed) changes[field] = result.value;
		}
		if (Object.keys(changes).length) {
			await content.update(ref.collection, ref.id, changes);
			updated.push(ref);
		}
	}
	return { updated, skipped, warnings };
}


// ---------------------------------------------------------------------------
// Admin UI: a "外部メディア" panel in the entry editor's settings sidebar that
// lists the entry's images with where they came from and a link to edit the
// original (e.g. the Canva design) in a new tab.
// ---------------------------------------------------------------------------

type Block = Record<string, unknown>;

/** Link for a recorded source: the URL itself, or a Canva edit URL for the older `canva:<designId>` form. */
export function sourceEditUrl(source: string | null): { label: string; url: string } | null {
	if (!source) return null;
	const canva = /^canva:(D[A-Za-z0-9_-]{10})$/.exec(source);
	if (canva) return { label: "ソースを開く", url: `https://www.canva.com/design/${canva[1]}/edit` };
	if (/^https?:\/\//.test(source)) return { label: "ソースを開く", url: source };
	return null;
}

interface ImageUse {
	mediaId: string;
	where: string;
}

/** Images used by an entry: image fields and Portable Text image blocks at any depth, in order. */
export function collectImages(data: Record<string, unknown>, fieldLabels: Map<string, string>): ImageUse[] {
	const uses: ImageUse[] = [];
	for (const [field, value] of Object.entries(data)) {
		const label = fieldLabels.get(field) ?? field;
		const direct = isRecord(value) && !isRecord(value.asset) ? referencedMediaId(value) : null;
		if (direct) {
			uses.push({ mediaId: direct, where: label });
			continue;
		}
		let n = 0;
		const walk = (node: unknown) => {
			if (Array.isArray(node)) return node.forEach(walk);
			if (!isRecord(node)) return;
			if (node._type === "image" && isRecord(node.asset)) {
				const id = referencedMediaId(node);
				n += 1;
				if (id) uses.push({ mediaId: id, where: `${label}の画像 ${n}` });
				return;
			}
			Object.values(node).forEach(walk);
		};
		walk(value);
	}
	return uses;
}

async function imageBlocks(ctx: PluginContext, mediaId: string, heading: string): Promise<Block[]> {
	const media = await ctx.media?.get(mediaId);
	const source = await getSource(ctx, mediaId);
	const edit = sourceEditUrl(source);
	const blocks: Block[] = [];
	if (media) blocks.push({ type: "image", url: media.url, alt: media.alt || media.filename, title: media.filename });
	if (!media) blocks.push({ type: "context", text: `${heading}（メディアが見つかりません）` });
	if (edit) {
		blocks.push({ type: "actions", elements: [{ type: "link", label: edit.label, target: { kind: "external", url: edit.url }, appearance: "secondary" }] });
	} else {
		blocks.push({ type: "context", text: source ? `出どころ: ${source}` : "出どころは記録されていません" });
	}
	return blocks;
}

async function editorPanelBlocks(ctx: RouteContext): Promise<Block[]> {
	const entryRef = ctx.ui && "entry" in ctx.ui ? ctx.ui.entry : undefined;
	if (!entryRef || !ctx.content || !ctx.schema) return [{ type: "context", text: "記事を保存すると表示されます。" }];
	const entry = await ctx.content.get(entryRef.collection, entryRef.id);
	if (!entry) return [{ type: "context", text: "記事が見つかりません。" }];
	const data = (await editableData(ctx, entryRef.collection, entry)) ?? entry.data;
	const collection = await ctx.schema.getCollection(entryRef.collection);
	const labels = new Map((collection?.fields ?? []).map((f) => [f.slug, f.label]));
	const uses = collectImages(data, labels);
	if (!uses.length) return [{ type: "context", text: "この記事には画像がありません。" }];
	const blocks: Block[] = [];
	for (const [i, use] of uses.entries()) {
		if (i > 0) blocks.push({ type: "divider" });
		blocks.push(...(await imageBlocks(ctx, use.mediaId, use.where)));
	}
	return blocks;
}

export function createPlugin(options: MediaImportOptions = {}, deps: { selfFetcher?: Fetcher } = {}) {
	const allowedHosts = options.allowedHosts?.length ? options.allowedHosts : DEFAULT_ALLOWED_HOSTS;
	const folder = options.folder === false ? null : options.folder?.trim() || DEFAULT_FOLDER;
	const filing = async (): Promise<Filing> => ({
		folder,
		self: folder ? (deps.selfFetcher !== undefined ? deps.selfFetcher : await selfBinding()) : null,
	});

	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: [
			"network:request",
			"media:write",
			"media:metadata:write",
			"content:write",
			"content:revisions:read",
			"schema:read",
		],
		allowedHosts,
		admin: {
			editorPanels: [
				{ id: "media", title: "外部メディア", route: "editor-panel", ...(options.collections ? { collections: options.collections } : {}) },
			],
		},
		routes: {
			"editor-panel": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx) => ({ blocks: await editorPanelBlocks(ctx) }),
			},
			"import-from-url": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "media:upload",
				handler: async (ctx): Promise<ImportResult> => {
					const parsed = importInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const file = await download(ctx, parsed.data.url, allowedHosts);
					if (!file.ok) return file;
					const image = await addMedia(ctx, file, parsed.data, await filing());
					if (!image.ok) return image;
					return { ok: true, ...mediaSummary(image), source: parsed.data.source ?? null };
				},
			},
			"place-image": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:edit_any",
				handler: async (ctx): Promise<PlaceResult> => {
					const parsed = placeInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const input = parsed.data;
					if (!ctx.content?.update || !ctx.schema || !ctx.media) {
						return fail("CONTENT_UNAVAILABLE", "Content or media access is not available");
					}
					const targets = [input.blockKey, input.insertAfter, input.insertAt].filter((v) => v !== undefined);
					if (targets.length > 1) return fail("INVALID_INPUT", "Give only one of blockKey, insertAfter and insertAt");
					const inBody = targets.length === 1;

					// Validate the target before downloading so a bad request changes nothing.
					const resolved = await resolveField(ctx, input.collection, input.field, inBody ? "portableText" : "image");
					if (!resolved.ok) return resolved;
					const field = resolved.field;
					const entry: ContentItem | null = await ctx.content.get(input.collection, input.id);
					if (!entry) return fail("NOT_FOUND", `Entry ${input.id} not found in ${input.collection}`);

					// In collections with revisions, edits live in the draft revision until publish.
					const entryData = await editableData(ctx, input.collection, entry);
					if (!entryData) return fail("DRAFT_UNREADABLE", `Could not read the draft of ${input.collection}/${entry.id}`);
					const blocks = Array.isArray(entryData[field]) ? [...(entryData[field] as unknown[])] : [];

					// Insert a new image block into a Portable Text field.
					if (input.insertAfter !== undefined || input.insertAt !== undefined) {
						let at = input.insertAt === "start" ? 0 : blocks.length;
						if (input.insertAfter !== undefined) {
							const index = blocks.findIndex((b) => isRecord(b) && b._key === input.insertAfter);
							if (index < 0) return fail("BLOCK_NOT_FOUND", `No block with _key ${input.insertAfter} in ${field}`);
							at = index + 1;
						}
						const file = await download(ctx, input.url, allowedHosts);
						if (!file.ok) return file;
						const image = await addMedia(ctx, file, input, await filing());
						if (!image.ok) return image;
						const blockKey = newBlockKey();
						blocks.splice(at, 0, imageBlockValue({ _key: blockKey }, image));
						const updated = await ctx.content.update(input.collection, entry.id, { [field]: blocks });
						return {
							ok: true,
							mode: "inserted",
							...mediaSummary(image),
							source: input.source ?? null,
							field,
							blockKey,
							entryId: updated.id,
							entryStatus: updated.status,
						};
					}

					let current: unknown = entryData[field];
					let blockIndex = -1;
					if (input.blockKey) {
						blockIndex = blocks.findIndex((b) => isRecord(b) && b._key === input.blockKey);
						const block = blocks[blockIndex];
						if (!isRecord(block) || block._type !== "image") {
							return fail("BLOCK_NOT_FOUND", `No image block with _key ${input.blockKey} in ${field}`);
						}
						current = block;
					}
					const mediaId = referencedMediaId(current);
					const existing = mediaId ? await ctx.media.get(mediaId) : null;
					if (existing && !input.overwrite) {
						return {
							...fail("EXISTS", `${input.collection}/${entry.id} already has an image in ${field}. Pass overwrite: true to change it.`),
							current: { mediaId: existing.id, mimeType: existing.mimeType, source: await getSource(ctx, existing.id) },
						};
					}

					const file = await download(ctx, input.url, allowedHosts);
					if (!file.ok) return file;
					const warnings: string[] = [];

					/** Point the entry's field or block at `image`. Draft-aware: a published entry gets a draft change. */
					const setOnEntry = async (image: ImportedImage) => {
						const data: Record<string, unknown> = {};
						if (input.blockKey) {
							blocks[blockIndex] = imageBlockValue(blocks[blockIndex] as Record<string, unknown>, image);
							data[field] = blocks;
						} else data[field] = imageFieldValue(image);
						return ctx.content!.update!(input.collection, entry.id, data);
					};

					if (existing) {
						// Same media id where possible: every place that uses it shows the new image at once.
						const self = deps.selfFetcher ?? (await selfBinding());
						const headers = callerAuthHeaders(ctx.request);
						let swapReason: string | null = null;
						if (!REPLACEABLE_TYPES.has(existing.mimeType)) swapReason = `EmDash cannot replace ${existing.mimeType} in place`;
						else if (file.mimeType !== existing.mimeType) swapReason = `the new file is ${file.mimeType}, the current one ${existing.mimeType}`;
						else if (!self) swapReason = "the SELF service binding is not configured";
						else if (!headers) swapReason = "the request carries no credentials to forward";

						if (!swapReason && self && headers) {
							const replaced = await replaceInPlace(ctx, self, headers, existing.id, file);
							if (!replaced.ok) return replaced;
							await applyMetadata(ctx, existing.id, input);
							await setSource(ctx, existing.id, input.source);

							// EmDash keeps a copy of the media metadata inside each entry; refresh them all.
							const media = (await ctx.media.get(existing.id)) ?? existing;
							const indexed = await usageFromIndex(ctx, self, headers, existing.id);
							const refs = indexed ?? (await usageFromScan(ctx, existing.id));
							refs.push({ collection: input.collection, id: entry.id });
							const sync = await syncEntries(ctx, refs, media);
							warnings.push(...sync.warnings);
							const after = await ctx.content.get(input.collection, entry.id);
							return {
								ok: true,
								mode: "replaced",
								mediaId: existing.id,
								storageKey: replaced.storageKey ?? undefined,
								mimeType: file.mimeType,
								size: file.bytes.byteLength,
								width: replaced.width,
								height: replaced.height,
								source: await getSource(ctx, existing.id),
								field,
								...(input.blockKey ? { blockKey: input.blockKey } : {}),
								entryId: entry.id,
								entryStatus: after?.status ?? entry.status,
								usageLookup: indexed ? "index" : "scan",
								copiesUpdated: sync.updated,
								copiesSkippedPublished: sync.skipped,
								...(warnings.length ? { warnings } : {}),
							};
						}

						// Not replaceable in place: add the file as new media and point this entry at it.
						const image = await addMedia(ctx, file, input, await filing());
						if (!image.ok) return image;
						const updated = await setOnEntry(image);
						warnings.push(
							`added as new media because ${swapReason}; only this entry now uses it, and ${existing.id} stays in the media library for other entries that use it`,
							...image.warnings,
						);
						return {
							ok: true,
							mode: "swapped",
							...mediaSummary(image),
							source: input.source ?? null,
							field,
							...(input.blockKey ? { blockKey: input.blockKey } : {}),
							previousMediaId: existing.id,
							entryId: updated.id,
							entryStatus: updated.status,
							warnings,
						};
					}

					// Nothing to replace: add the image and set it on the entry.
					if (mediaId) warnings.push(`current media ${mediaId} no longer exists; added a new image`);
					const image = await addMedia(ctx, file, input, await filing());
					if (!image.ok) return image;
					warnings.push(...image.warnings);
					const updated = await setOnEntry(image);
					return {
						ok: true,
						mode: "added",
						...mediaSummary(image),
						source: input.source ?? null,
						field,
						...(input.blockKey ? { blockKey: input.blockKey } : {}),
						entryId: updated.id,
						entryStatus: updated.status,
						...(warnings.length ? { warnings } : {}),
					};
				},
			},
			"source-get": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx): Promise<SourceResult> => {
					const parsed = sourceGetInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const input = parsed.data;
					let mediaId = input.mediaId ?? null;
					if (!mediaId) {
						if (!input.id || !input.collection || !ctx.content) return fail("INVALID_INPUT", "Give mediaId, or collection and id");
						const resolved = await resolveField(ctx, input.collection, input.field, input.blockKey ? "portableText" : "image");
						if (!resolved.ok) return resolved;
						const entry = await ctx.content.get(input.collection, input.id);
						if (!entry) return fail("NOT_FOUND", `Entry ${input.id} not found in ${input.collection}`);
						const data = await editableData(ctx, input.collection, entry);
						if (!data) return fail("DRAFT_UNREADABLE", `Could not read the draft of ${input.collection}/${entry.id}`);
						let value: unknown = data[resolved.field];
						if (input.blockKey) {
							value = (Array.isArray(value) ? value : []).find((b) => isRecord(b) && b._key === input.blockKey);
						}
						mediaId = referencedMediaId(value);
						if (!mediaId) return fail("NO_IMAGE", `${input.collection}/${entry.id} has no image in ${resolved.field}`);
					}
					return { ok: true, mediaId, source: await getSource(ctx, mediaId) };
				},
			},
			"source-set": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "media:edit_any",
				handler: async (ctx): Promise<SourceResult> => {
					const parsed = sourceSetInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const { mediaId, source } = parsed.data;
					if (!(await ctx.media?.get(mediaId))) return fail("NOT_FOUND", `Media ${mediaId} not found`);
					await setSource(ctx, mediaId, source);
					return { ok: true, mediaId, source };
				},
			},
		},
		mcp: {
			tools: {
				Import_From_Url: {
					description:
						"Download an image from an allowed HTTPS URL (e.g. a Canva export download URL) and add it to the media library (filed in the site's external media folder, not the Main library) without changing any content. Pass source (a URL such as the Canva design's edit URL) to record where it came from. To put an image into an entry, use external-media__Place_From_Url instead.",
					route: "import-from-url",
					input: importInput,
					output: importOutput,
					destructive: false,
				},
				Place_From_Url: {
					description:
						"Put an image from an allowed HTTPS URL (e.g. a Canva export) into an entry, in one call: an image field, an image block in a Portable Text field (blockKey), or a new image block inserted into a Portable Text field (insertAfter a block's _key, or insertAt start / end). collection is required; field may be omitted when the collection has only one field of the needed type. An empty target gets a new image (published entries get a draft change). A target that already has an image is changed only with overwrite: true, otherwise the call returns EXISTS with the current image; ask the user before overwriting. With overwrite, a file of the same type (PNG, JPEG or WebP) replaces the media in place, keeping its id: this cannot be undone and every page using it, published ones included, shows the new image at once. A file of another type is added as new media and only this entry is pointed at it (mode 'swapped'). Pass source (e.g. https://www.canva.com/design/<designId>/edit) to record where the image came from.",
					route: "place-image",
					input: placeInput,
					output: placeOutput,
					destructive: true,
				},
				Source_Get: {
					description:
						"Get the URL an image came from (e.g. a Canva design's edit URL, from which the design ID can be read), by media id or by the entry and field that use it. Use it to find the Canva design to edit before replacing an image. Older records may use the form 'canva:<designId>'.",
					route: "source-get",
					input: sourceGetInput,
					output: sourceOutput,
					destructive: false,
				},
				Source_Set: {
					description:
						"Record or clear the URL an image came from (e.g. the Canva design's edit URL https://www.canva.com/design/<designId>/edit). Usually not needed: Import_From_Url and Place_From_Url record source themselves. Use it for images added without one. Stored with the media in this plugin, never shown on the site; the entry editor's 外部メディア panel shows it as a 'ソースを開く' link.",
					route: "source-set",
					input: sourceSetInput,
					output: sourceOutput,
					destructive: false,
				},
			},
		},
	});
}

export default createPlugin;
