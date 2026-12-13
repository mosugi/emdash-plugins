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
 * - `external-media__Upload_Url`, then `external-media__Place_Uploaded` /
 *   `external-media__Import_Uploaded`: the same, for a file the caller has
 *   rather than a URL. Upload_Url issues a one-time URL on the site's own
 *   origin; the caller POSTs the raw bytes there (no base64 in tool
 *   arguments), which adds them to the media library as they are, and then
 *   places or imports that upload by its id.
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
import { definePlugin, PluginRouteError } from "emdash";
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

/** Also the cap on uploads: EmDash reads at most 8 MiB from a plugin route's body. */
const MAX_BYTES = 8 * 1024 * 1024;

/** Plugin KV prefix for uploads issued by Upload_Url, keyed by upload id. */
const UPLOAD_KEY = "upload:";
/** How long an upload URL accepts its POST. */
const UPLOAD_URL_TTL_MS = 10 * 60 * 1000;
/** How long an upload can be placed or imported after Upload_Url; later, the uploaded file is deleted. */
const UPLOAD_TTL_MS = 60 * 60 * 1000;
/** Expired uploads removed per call, so a backlog never makes one call slow. */
const SWEEP_LIMIT = 20;
/** Route the upload URL points at: /_emdash/api/plugins/external-media/upload */
const UPLOAD_ROUTE = "upload";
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

const uploadIdSchema = z.string().min(1).max(100).describe("uploadId returned by external-media__Upload_Url, after its uploadUrl received the file.");

/** Same as imageInputShape, with an upload in place of the URL. */
const uploadedImageShape = {
	uploadId: uploadIdSchema,
	filename: z
		.string()
		.min(1)
		.max(200)
		.optional()
		.describe("Accepted for symmetry with the URL tools but not used: the filename was fixed by Upload_Url."),
	alt: imageInputShape.alt,
	caption: imageInputShape.caption,
	source: sourceSchema.optional(),
};

const importUploadedInput = z.object(uploadedImageShape);

const uploadUrlInput = z.object({
	filename: z
		.string()
		.min(1)
		.max(200)
		.regex(/[^.\s]\.[A-Za-z0-9]+$/, "Give a name with an extension, e.g. 'diagram.png'")
		.describe("Filename with extension, e.g. 'network-diagram.png'. The extension is set to match contentType."),
	contentType: z.enum(["image/png", "image/jpeg", "image/webp"]).describe("Type of the file: image/png, image/jpeg or image/webp."),
	size: z
		.number()
		.int()
		.positive()
		.max(MAX_BYTES)
		.describe("Exact size of the file in bytes (at most 8 MiB). The upload is rejected unless the body has exactly this size."),
});

const collectionSchema = z
	.string()
	.min(1)
	.describe("Collection slug of the entry, e.g. 'posts'. Read it from content_get or schema_list_collections.");

/** Where Place_From_Url / Place_Uploaded put the image: everything but the image itself. */
const placeTargetShape = {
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
};

const placeInput = z.object({ ...imageInputShape, ...placeTargetShape });

const placeUploadedInput = z.object({ ...uploadedImageShape, ...placeTargetShape });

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

const uploadUrlOutput = z.object({
	...errorFields,
	uploadUrl: z.string().optional(),
	uploadId: z.string().optional(),
	/** The POST must arrive before this. */
	expiresAt: z.string().optional(),
	/** Place_Uploaded / Import_Uploaded must be called before this; after it the uploaded file is deleted. */
	placeBy: z.string().optional(),
	method: z.literal("POST").optional(),
	headers: z.record(z.string(), z.string()).optional(),
	maxBytes: z.number().optional(),
});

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

/** Alt text, caption and source for an image, as the tools take them. */
interface MediaInput {
	alt?: string;
	caption?: string;
	source?: string;
}

/**
 * Finish a media item that is already in the library: apply alt text, caption
 * and source, file it in the folder, and describe it in the shape the tools return.
 */
async function adoptMedia(
	ctx: RouteContext,
	uploaded: { mediaId: string; storageKey: string; url: string; filename: string; mimeType: string; size: number },
	input: MediaInput,
	filing: Filing,
): Promise<ImportedImage> {
	await applyMetadata(ctx, uploaded.mediaId, input);
	await setSource(ctx, uploaded.mediaId, input.source);
	const filed = await fileInFolder(ctx, filing, uploaded.mediaId);
	const item = await ctx.media?.get(uploaded.mediaId);
	return {
		...(filed?.ok ? { folderId: filed.folderId, folder: filing.folder! } : {}),
		warnings: filed && !filed.ok ? [filed.warning] : [],
		ok: true,
		mediaId: uploaded.mediaId,
		storageKey: uploaded.storageKey,
		url: uploaded.url,
		filename: uploaded.filename,
		mimeType: uploaded.mimeType,
		size: uploaded.size,
		width: item?.width ?? null,
		height: item?.height ?? null,
		alt: item?.alt ?? input.alt ?? null,
		caption: item?.caption ?? input.caption ?? null,
		blurhash: item?.blurhash ?? null,
		dominantColor: item?.dominantColor ?? null,
	};
}

/** Register downloaded bytes as a new media item. */
async function addMedia(
	ctx: RouteContext,
	file: Downloaded,
	input: MediaInput & { filename?: string },
	filing: Filing,
): Promise<ImportedImage | Failure> {
	if (!ctx.media?.upload) return fail("MEDIA_UNAVAILABLE", "Media upload is not available on this site");
	const filename = resolveFilename(input.filename, file.url, file.ext);
	const uploaded = await ctx.media.upload(filename, file.mimeType, file.bytes);
	const image = await adoptMedia(
		ctx,
		{ ...uploaded, filename, mimeType: file.mimeType, size: file.bytes.byteLength },
		input,
		filing,
	);
	ctx.log.info("external-media added image", { mediaId: uploaded.mediaId, size: file.bytes.byteLength });
	return image;
}

/** File bytes ready to replace a media item in place. */
interface ImageBytes {
	ok: true;
	bytes: ArrayBuffer;
	mimeType: string;
	ext: string;
}

/**
 * Where the image of a Place or Import call comes from. The tools differ only
 * in this: Place_From_Url downloads a URL, Place_Uploaded uses a file already
 * POSTed to an upload URL (and so already in the media library).
 */
interface ImageSource {
	mimeType: string;
	size: number;
	/** Make the image a media item of its own, with metadata, source and folder. */
	toMedia(input: MediaInput, filing: Filing): Promise<ImportedImage | Failure>;
	/** The bytes, to replace another media item's file in place. */
	read(): Promise<ImageBytes | Failure>;
	/**
	 * Called right before the first write that makes anything use this image
	 * (an entry update or an in-place replacement). After it the image counts
	 * as used even if a later step fails. A failure here stops the call before
	 * that write.
	 */
	commit(): Promise<Failure | null>;
	/** Undo `commit` when the write it guarded is known not to have happened. */
	rollback(): Promise<void>;
	/** The bytes replaced another media item in place; drop anything kept only for this call. */
	consumedByReplace(): Promise<void>;
}

function downloadedSource(ctx: RouteContext, file: Downloaded, filename: string | undefined): ImageSource {
	return {
		mimeType: file.mimeType,
		size: file.bytes.byteLength,
		toMedia: (input, filing) => addMedia(ctx, file, { ...input, filename }, filing),
		read: async () => ({ ok: true, bytes: file.bytes, mimeType: file.mimeType, ext: file.ext }),
		commit: async () => null,
		rollback: async () => {},
		consumedByReplace: async () => {},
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
	file: ImageBytes,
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
// Uploads: Upload_Url issues a one-time URL on the site's origin; a POST of
// the raw bytes to it adds them to the media library unchanged (the "uploaded,
// not placed" state); Place_Uploaded / Import_Uploaded then take it over.
// The record lives in plugin KV under `upload:<uploadId>`; only a hash of the
// URL's token is stored.
// ---------------------------------------------------------------------------

type UploadStatus = "issued" | "receiving" | "uploaded" | "claimed" | "used" | "rejected";

interface UploadRecord {
	userId: string;
	tokenHash: string;
	filename: string;
	contentType: string;
	size: number;
	issuedAt: string;
	urlExpiresAt: string;
	expiresAt: string;
	status: UploadStatus;
	mediaId?: string;
	storageKey?: string;
	url?: string;
}

/** The image type the bytes start with (PNG, JPEG or WebP), regardless of what the sender claims. */
export function sniffImageType(bytes: Uint8Array): string | null {
	const b = bytes;
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
		return "image/png";
	}
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (
		b.length >= 12 &&
		String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === "RIFF" &&
		String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === "WEBP"
	) {
		return "image/webp";
	}
	return null;
}

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(byteLength: number): string {
	return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return base64url(new Uint8Array(digest));
}

/** Compare two equal-length strings without stopping at the first difference. */
function sameString(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

function isUploadRecord(value: unknown): value is UploadRecord {
	return isRecord(value) && typeof value.userId === "string" && typeof value.tokenHash === "string" && typeof value.status === "string";
}

/** Change an upload's status only if nobody else changed the record since it was read. */
async function moveUpload(
	ctx: PluginContext,
	uploadId: string,
	revision: string,
	record: UploadRecord,
	patch: Partial<UploadRecord>,
): Promise<string | null> {
	const result = await ctx.kv.compareAndSet(`${UPLOAD_KEY}${uploadId}`, revision, { ...record, ...patch });
	return result.applied ? result.revision : null;
}

/**
 * Whether any entry uses a media item, from the media usage index when it is
 * complete, else by scanning entries and drafts.
 */
async function mediaInUse(ctx: RouteContext, mediaId: string, selfFetcher: Fetcher | null | undefined): Promise<boolean> {
	const self = selfFetcher ?? (await selfBinding());
	const headers = callerAuthHeaders(ctx.request);
	const indexed = self && headers ? await usageFromIndex(ctx, self, headers, mediaId) : null;
	const refs = indexed ?? (await usageFromScan(ctx, mediaId));
	return refs.length > 0;
}

/**
 * Delete an expired upload's record, and its file if nothing uses it. A file
 * that was never placed through the tools may still have been picked by hand
 * in the admin, or placed by a call that failed before marking the upload
 * used, so it is kept when any entry uses it. Returns false to keep the record
 * for a later sweep.
 */
async function discardUpload(
	ctx: RouteContext,
	uploadId: string,
	record: UploadRecord,
	selfFetcher: Fetcher | null | undefined,
): Promise<boolean> {
	if (record.mediaId && record.status !== "used" && (await ctx.media?.get(record.mediaId))) {
		if (!ctx.media?.delete) {
			ctx.log.warn("external-media cannot delete an expired upload: media delete is not available", { uploadId, mediaId: record.mediaId });
			return false;
		}
		try {
			if (!(await mediaInUse(ctx, record.mediaId, selfFetcher))) await ctx.media.delete(record.mediaId);
		} catch {
			ctx.log.warn("external-media could not delete an expired upload", { uploadId, mediaId: record.mediaId });
			return false;
		}
	}
	await ctx.kv.delete(`${UPLOAD_KEY}${uploadId}`);
	return true;
}

/** Remove expired uploads: their records, and their files when never placed and unused. */
async function sweepUploads(ctx: RouteContext, selfFetcher: Fetcher | null | undefined, now = Date.now()): Promise<number> {
	let handled = 0;
	let removed = 0;
	for (const { key, value } of await ctx.kv.list(UPLOAD_KEY)) {
		if (handled >= SWEEP_LIMIT) break;
		const uploadId = key.slice(UPLOAD_KEY.length);
		if (!isUploadRecord(value)) {
			await ctx.kv.delete(key);
			handled += 1;
			removed += 1;
			continue;
		}
		// A claimed upload is being placed right now; give it the URL lifetime again before treating it as abandoned.
		const grace = value.status === "claimed" ? UPLOAD_URL_TTL_MS : 0;
		if (Date.parse(value.expiresAt) + grace > now) continue;
		handled += 1;
		if (await discardUpload(ctx, uploadId, value, selfFetcher)) removed += 1;
	}
	return removed;
}

async function sweepQuietly(ctx: RouteContext, selfFetcher: Fetcher | null | undefined): Promise<void> {
	try {
		await sweepUploads(ctx, selfFetcher);
	} catch {
		ctx.log.warn("external-media could not sweep expired uploads");
	}
}

/** Public origin of the site, for the upload URL. */
function siteOrigin(ctx: RouteContext): string {
	const configured = ctx.site?.url;
	if (configured) {
		try {
			return new URL(configured).origin;
		} catch {
			// fall through to the request
		}
	}
	return new URL(ctx.request.url).origin;
}

/** Issue an upload for the calling user. */
async function issueUpload(ctx: RouteContext, input: z.infer<typeof uploadUrlInput>, selfFetcher: Fetcher | null | undefined) {
	const userId = ctx.user?.id;
	if (!userId) return fail("NO_USER", "Upload_Url needs a signed-in user; this token is not bound to one");
	if (!ctx.media?.upload) return fail("MEDIA_UNAVAILABLE", "Media upload is not available on this site");
	await sweepQuietly(ctx, selfFetcher);

	const uploadId = randomToken(16);
	const token = randomToken(32);
	const now = Date.now();
	const ext = IMAGE_TYPES[input.contentType]!;
	const record: UploadRecord = {
		userId,
		tokenHash: await sha256(token),
		filename: resolveFilename(input.filename, new URL("https://upload.invalid/"), ext),
		contentType: input.contentType,
		size: input.size,
		issuedAt: new Date(now).toISOString(),
		urlExpiresAt: new Date(now + UPLOAD_URL_TTL_MS).toISOString(),
		expiresAt: new Date(now + UPLOAD_TTL_MS).toISOString(),
		status: "issued",
	};
	await ctx.kv.set(`${UPLOAD_KEY}${uploadId}`, record);

	const uploadUrl = new URL(`/_emdash/api/plugins/${PLUGIN_ID}/${UPLOAD_ROUTE}`, siteOrigin(ctx));
	uploadUrl.searchParams.set("id", uploadId);
	uploadUrl.searchParams.set("t", token);
	return {
		ok: true,
		uploadUrl: uploadUrl.href,
		uploadId,
		expiresAt: record.urlExpiresAt,
		placeBy: record.expiresAt,
		method: "POST" as const,
		headers: { "Content-Type": "application/octet-stream" },
		maxBytes: MAX_BYTES,
	};
}

function reject(code: string, message: string, status: number): never {
	throw new PluginRouteError(code, message, status);
}

/**
 * The public upload route: check the URL's token and the body against what
 * Upload_Url declared, then add the bytes to the media library unchanged.
 * Errors are HTTP errors (curl -f fails on them).
 */
async function receiveUpload(ctx: RouteContext) {
	const url = new URL(ctx.request.url);
	const uploadId = url.searchParams.get("id") ?? "";
	const token = url.searchParams.get("t") ?? "";
	if (!uploadId || !token) reject("INVALID_UPLOAD_URL", "The upload URL is incomplete", 400);

	const key = `${UPLOAD_KEY}${uploadId}`;
	const stored = await ctx.kv.getVersioned<UploadRecord>(key);
	// Unknown id and wrong token look the same, so the response tells nothing about which ids exist.
	if (!stored || !isUploadRecord(stored.value) || !sameString(await sha256(token), stored.value.tokenHash)) {
		reject("INVALID_UPLOAD_URL", "The upload URL is not valid", 403);
	}
	const record = stored.value;
	if (record.status !== "issued") reject("UPLOAD_URL_USED", "This upload URL has already been used", 409);
	if (Date.now() > Date.parse(record.urlExpiresAt)) reject("UPLOAD_URL_EXPIRED", "This upload URL has expired; call Upload_Url again", 410);

	// Spend the URL before reading anything else, so it works once even when two POSTs race.
	const receiving = await moveUpload(ctx, uploadId, stored.revision, record, { status: "receiving" });
	if (receiving === null) reject("UPLOAD_URL_USED", "This upload URL has already been used", 409);

	const failWith = async (code: string, message: string, status: number): Promise<never> => {
		try {
			await ctx.kv.set(key, { ...record, status: "rejected" });
		} catch {
			ctx.log.warn("external-media could not mark an upload rejected", { uploadId });
		}
		reject(code, `${message}. The URL is now spent; call Upload_Url again`, status);
	};

	const contentType = (ctx.request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	if (contentType !== "application/octet-stream") {
		await failWith("UNSUPPORTED_MEDIA_TYPE", `Send the raw file with Content-Type: application/octet-stream (got ${contentType || "none"}); multipart and base64 bodies are not accepted`, 415);
	}
	const body = ctx.input instanceof Uint8Array ? ctx.input : null;
	if (!body || body.byteLength === 0) await failWith("EMPTY_FILE", "The request has no body", 400);
	if (body!.byteLength !== record.size) {
		await failWith("SIZE_MISMATCH", `The body is ${body!.byteLength} bytes; Upload_Url declared ${record.size}`, 400);
	}
	const sniffed = sniffImageType(body!);
	if (sniffed !== record.contentType) {
		await failWith("TYPE_MISMATCH", `The file is ${sniffed ?? "not a PNG, JPEG or WebP image"}; Upload_Url declared ${record.contentType}`, 400);
	}
	if (!ctx.media?.upload) return await failWith("MEDIA_UNAVAILABLE", "Media upload is not available on this site", 500);

	// Stored exactly as received: no re-encoding, so metadata chunks (e.g. draw.io's) survive.
	const bytes = body!.buffer.slice(body!.byteOffset, body!.byteOffset + body!.byteLength) as ArrayBuffer;
	let uploaded: { mediaId: string; storageKey: string; url: string };
	try {
		uploaded = await ctx.media.upload(record.filename, record.contentType, bytes);
	} catch {
		ctx.log.warn("external-media could not store an upload", { uploadId });
		return await failWith("STORAGE_FAILED", "The file could not be stored", 500);
	}
	try {
		await ctx.kv.set(key, { ...record, status: "uploaded", mediaId: uploaded.mediaId, storageKey: uploaded.storageKey, url: uploaded.url });
	} catch {
		// Without the record nothing could place or clean up this file, so take it back out.
		try {
			await ctx.media.delete?.(uploaded.mediaId);
		} catch {
			ctx.log.warn("external-media could not remove an unrecorded upload", { uploadId, mediaId: uploaded.mediaId });
		}
		return await failWith("STORAGE_FAILED", "The upload could not be recorded", 500);
	}
	ctx.log.info("external-media received upload", { uploadId, mediaId: uploaded.mediaId, size: body!.byteLength });
	return { ok: true, uploadId, status: "uploaded", size: body!.byteLength, mimeType: record.contentType };
}

/**
 * An upload claimed for one Place or Import call. `source.commit()` marks it
 * used right before the first write that uses it. Call `finish` on success and
 * `release` otherwise; `release` hands the upload back only if it was never
 * committed, so a partly applied call cannot be repeated with it.
 */
interface ClaimedUpload {
	source: ImageSource;
	finish(): Promise<void>;
	release(): Promise<void>;
}

/**
 * Take an uploaded file for the calling user. Fails for another user's upload,
 * one not POSTed yet, one already used and one past its placeBy time.
 */
async function claimUpload(ctx: RouteContext, uploadId: string): Promise<ClaimedUpload | Failure> {
	const key = `${UPLOAD_KEY}${uploadId}`;
	const stored = await ctx.kv.getVersioned<UploadRecord>(key);
	const record = stored && isUploadRecord(stored.value) ? stored.value : null;
	// Another user's upload reads as unknown, like a missing one.
	if (!stored || !record || !ctx.user?.id || record.userId !== ctx.user.id) {
		return fail("UPLOAD_NOT_FOUND", `No upload ${uploadId} for this user`);
	}
	if (Date.now() > Date.parse(record.expiresAt)) return fail("UPLOAD_EXPIRED", `Upload ${uploadId} has expired; call Upload_Url again`);
	switch (record.status) {
		case "issued":
		case "receiving":
			return fail("NOT_UPLOADED", `Nothing has been uploaded to ${uploadId} yet; POST the file to its uploadUrl first`);
		case "rejected":
			return fail("UPLOAD_REJECTED", `The upload to ${uploadId} was rejected; call Upload_Url again`);
		case "claimed":
			return fail("UPLOAD_IN_USE", `Upload ${uploadId} is being used by another call`);
		case "used":
			return fail("UPLOAD_USED", `Upload ${uploadId} has already been used`);
	}
	if (!record.mediaId || !record.storageKey || !record.url) return fail("UPLOAD_NOT_FOUND", `Upload ${uploadId} has no file`);
	if (!ctx.media) return fail("MEDIA_UNAVAILABLE", "Media access is not available on this site");
	if (!(await ctx.media.get(record.mediaId))) return fail("UPLOAD_NOT_FOUND", `The file of upload ${uploadId} is no longer in the media library`);

	const claimed = await moveUpload(ctx, uploadId, stored.revision, record, { status: "claimed" });
	if (claimed === null) return fail("UPLOAD_IN_USE", `Upload ${uploadId} is being used by another call`);

	const mediaId = record.mediaId;
	const upload = { mediaId, storageKey: record.storageKey, url: record.url, filename: record.filename, mimeType: record.contentType, size: record.size };
	const claimedRecord: UploadRecord = { ...record, status: "claimed" };
	let revision = claimed;
	let committed = false;
	let replaced = false;
	const commit = async (): Promise<Failure | null> => {
		if (committed) return null;
		const used = await moveUpload(ctx, uploadId, revision, claimedRecord, { status: "used" });
		if (used === null) return fail("UPLOAD_IN_USE", `Upload ${uploadId} changed while this call was using it; nothing was written`);
		committed = true;
		revision = used;
		return null;
	};
	return {
		source: {
			mimeType: record.contentType,
			size: record.size,
			toMedia: async (input, filing) => adoptMedia(ctx, upload, input, filing),
			read: async () => {
				if (!ctx.media?.readBytes) return fail("MEDIA_UNAVAILABLE", "Reading media bytes is not available on this site");
				const file = await ctx.media.readBytes(mediaId, { maxBytes: MAX_BYTES });
				const bytes = file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer;
				return { ok: true, bytes, mimeType: record.contentType, ext: IMAGE_TYPES[record.contentType]! };
			},
			commit,
			rollback: async () => {
				if (!committed) return;
				const back = await moveUpload(ctx, uploadId, revision, { ...claimedRecord, status: "used" }, { status: "claimed" });
				if (back !== null) {
					committed = false;
					revision = back;
				}
			},
			consumedByReplace: async () => {
				replaced = true;
			},
		},
		finish: async () => {
			if (!committed) await commit();
			// The bytes now live in the replaced media item; the upload's own copy is no longer needed.
			if (replaced) {
				try {
					await ctx.media?.delete?.(mediaId);
				} catch {
					ctx.log.warn("external-media could not delete a replaced upload", { uploadId, mediaId });
				}
			}
		},
		release: async () => {
			if (committed) {
				// Partly applied: keep it used, and drop the upload's copy if its bytes already went into another item.
				if (replaced) {
					try {
						await ctx.media?.delete?.(mediaId);
					} catch {
						ctx.log.warn("external-media could not delete a replaced upload", { uploadId, mediaId });
					}
				}
				return;
			}
			await moveUpload(ctx, uploadId, revision, claimedRecord, { status: "uploaded" });
		},
	};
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

/** Options shared by the Place tools. */
interface PlaceOptions {
	filing: () => Promise<Filing>;
	selfFetcher?: Fetcher | null;
}

type PlaceTarget = z.infer<typeof placeInput> | z.infer<typeof placeUploadedInput>;

/**
 * Put an image into an entry: Place_From_Url and Place_Uploaded. They differ
 * only in where the image comes from (`acquire`), which is called once the
 * target is known to be valid and, when it has an image, `overwrite` is set.
 */
async function placeImage(
	ctx: RouteContext,
	input: PlaceTarget,
	acquire: () => Promise<{ ok: true; source: ImageSource } | Failure>,
	options: PlaceOptions,
): Promise<PlaceResult> {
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
		const file = await acquire();
		if (!file.ok) return file;
		const image = await file.source.toMedia(input, await options.filing());
		if (!image.ok) return image;
		const committed = await file.source.commit();
		if (committed) return committed;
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

	const acquired = await acquire();
	if (!acquired.ok) return acquired;
	const file = acquired.source;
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
		const self = options.selfFetcher ?? (await selfBinding());
		const headers = callerAuthHeaders(ctx.request);
		let swapReason: string | null = null;
		if (!REPLACEABLE_TYPES.has(existing.mimeType)) swapReason = `EmDash cannot replace ${existing.mimeType} in place`;
		else if (file.mimeType !== existing.mimeType) swapReason = `the new file is ${file.mimeType}, the current one ${existing.mimeType}`;
		else if (!self) swapReason = "the SELF service binding is not configured";
		else if (!headers) swapReason = "the request carries no credentials to forward";

		if (!swapReason && self && headers) {
			const bytes = await file.read();
			if (!bytes.ok) return bytes;
			const committed = await file.commit();
			if (committed) return committed;
			const replaced = await replaceInPlace(ctx, self, headers, existing.id, bytes);
			if (!replaced.ok) {
				await file.rollback();
				return replaced;
			}
			await file.consumedByReplace();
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
				size: file.size,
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
		const image = await file.toMedia(input, await options.filing());
		if (!image.ok) return image;
		const committed = await file.commit();
		if (committed) return committed;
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
	const image = await file.toMedia(input, await options.filing());
	if (!image.ok) return image;
	warnings.push(...image.warnings);
	const committed = await file.commit();
	if (committed) return committed;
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
}

export function createPlugin(options: MediaImportOptions = {}, deps: { selfFetcher?: Fetcher } = {}) {
	const allowedHosts = options.allowedHosts?.length ? options.allowedHosts : DEFAULT_ALLOWED_HOSTS;
	const folder = options.folder === false ? null : options.folder?.trim() || DEFAULT_FOLDER;
	const filing = async (): Promise<Filing> => ({
		folder,
		self: folder ? (deps.selfFetcher !== undefined ? deps.selfFetcher : await selfBinding()) : null,
	});
	const placeOptions: PlaceOptions = { filing, selfFetcher: deps.selfFetcher };

	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: [
			"network:request",
			"media:write",
			"media:metadata:write",
			"media:bytes:read",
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
					return placeImage(
						ctx,
						input,
						async () => {
							const file = await download(ctx, input.url, allowedHosts);
							return file.ok ? { ok: true, source: downloadedSource(ctx, file, input.filename) } : file;
						},
						placeOptions,
					);
				},
			},
			"upload-url": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "media:upload",
				handler: async (ctx) => {
					const parsed = uploadUrlInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return issueUpload(ctx, parsed.data, deps.selfFetcher);
				},
			},
			// Where the upload URL points. Public: the URL's own token is the authorization,
			// so a client without the MCP credentials (e.g. curl in a sandbox) can send the file.
			[UPLOAD_ROUTE]: {
				methods: ["POST"],
				public: true,
				request: { body: "bytes", maxBytes: MAX_BYTES, headers: ["content-type"] },
				handler: async (ctx) => receiveUpload(ctx),
			},
			"import-uploaded": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "media:upload",
				handler: async (ctx): Promise<ImportResult> => {
					const parsed = importUploadedInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const input = parsed.data;
					await sweepQuietly(ctx, deps.selfFetcher);
					const upload = await claimUpload(ctx, input.uploadId);
					if (!("source" in upload)) return upload;
					try {
						const committed = await upload.source.commit();
						if (committed) return committed;
						const image = await upload.source.toMedia(input, await filing());
						if (!image.ok) {
							await upload.release();
							return image;
						}
						await upload.finish();
						return { ok: true, ...mediaSummary(image), source: input.source ?? null };
					} catch (error) {
						await upload.release();
						throw error;
					}
				},
			},
			"place-uploaded": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:edit_any",
				handler: async (ctx): Promise<PlaceResult> => {
					const parsed = placeUploadedInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					const input = parsed.data;
					await sweepQuietly(ctx, deps.selfFetcher);
					let upload: ClaimedUpload | null = null;
					try {
						const result = await placeImage(
							ctx,
							input,
							async () => {
								const claimed = await claimUpload(ctx, input.uploadId);
								if (!("source" in claimed)) return claimed;
								upload = claimed;
								return { ok: true, source: claimed.source };
							},
							placeOptions,
						);
						const claimed = upload as ClaimedUpload | null;
						if (claimed) await (result.ok ? claimed.finish() : claimed.release());
						return result;
					} catch (error) {
						const claimed = upload as ClaimedUpload | null;
						if (claimed) await claimed.release();
						throw error;
					}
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
				Upload_Url: {
					description:
						"Get a one-time URL to send an image file you have locally (e.g. a PNG exported from draw.io) to the site, without base64 and without a public URL. Give filename (with extension), contentType (image/png, image/jpeg or image/webp) and the exact size in bytes (at most 8 MiB). Then POST the raw file to uploadUrl within 10 minutes, with Content-Type: application/octet-stream, e.g. `curl -fsS -X POST -H 'Content-Type: application/octet-stream' --data-binary @diagram.png \"$uploadUrl\"`. The bytes are stored exactly as sent (no re-encoding), so embedded data such as draw.io's diagram survives. The file is then in the media library but not yet placed: call external-media__Place_Uploaded or external-media__Import_Uploaded with uploadId before placeBy (1 hour), or it is deleted. The URL works once, for the user who asked for it. The uploadUrl is on the site's own domain; a sandbox with a network allowlist must allow that domain.",
					route: "upload-url",
					input: uploadUrlInput,
					output: uploadUrlOutput,
					destructive: false,
				},
				Place_Uploaded: {
					description:
						"Same as external-media__Place_From_Url, for a file sent through external-media__Upload_Url: pass uploadId instead of url. Puts the image into an entry: an image field, an image block in a Portable Text field (blockKey), or a new image block inserted into one (insertAfter a block's _key, or insertAt start / end). A target that already has an image is changed only with overwrite: true, otherwise the call returns EXISTS and the upload stays available; ask the user before overwriting. With overwrite, a file of the same type (PNG, JPEG or WebP) replaces the media in place, keeping its id: this cannot be undone and every page using it, published ones included, shows the new image at once. A file of another type becomes new media and only this entry is pointed at it (mode 'swapped'). Pass source to record where the image came from (e.g. the draw.io file's URL). Each upload can be used once.",
					route: "place-uploaded",
					input: placeUploadedInput,
					output: placeOutput,
					destructive: true,
				},
				Import_Uploaded: {
					description:
						"Same as external-media__Import_From_Url, for a file sent through external-media__Upload_Url: pass uploadId instead of url. Keeps the uploaded file in the media library (filed in the site's external media folder) with alt, caption and source, without changing any entry. Each upload can be used once.",
					route: "import-uploaded",
					input: importUploadedInput,
					output: importOutput,
					destructive: false,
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
