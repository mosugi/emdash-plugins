/**
 * mermaid: Mermaid diagrams written as ordinary code blocks, as in Notion.
 *
 * A Portable Text code block whose language is `mermaid` is drawn as an SVG
 * on the server when the page renders (beautiful-mermaid, no browser
 * JavaScript, works on Cloudflare Workers). Every other code block renders as
 * before. Nothing new is stored: without this plugin the same block shows as
 * a code block with the source.
 *
 * - Caption and description are part of the source, in Mermaid's own syntax:
 *   `title:` in the front matter becomes the figure caption, and `accTitle` /
 *   `accDescr` the SVG's accessible name and description.
 * - The componentsEntry (`./astro`) replaces the `code` block component and
 *   hands non-mermaid blocks to EmDash's own `Code` component.
 * - MCP tools:
 *   - `mermaid__Diagram_Check`: render a source without saving and report
 *     the diagram type, size, the labels drawn, a plain-text drawing and any
 *     problem.
 *   - `mermaid__Diagram_Place`: insert a mermaid code block into a Portable
 *     Text field, or change an existing one. The source is checked first, so
 *     a diagram that does not render is never saved.
 */
import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginDescriptor, RouteContext } from "emdash";
import pkg from "../package.json" with { type: "json" };
import { DIAGRAM_TYPES, drawnLabels, renderAscii, renderDiagram } from "./render.ts";

export { DIAGRAM_TYPES, drawnLabels, parseMeta, renderDiagram, renderDiagramCached, renderAscii } from "./render.ts";
export type { RenderedDiagram, DiagramError, DiagramMeta } from "./render.ts";

type ContentItem = NonNullable<Awaited<ReturnType<NonNullable<RouteContext["content"]>["get"]>>>;

const PLUGIN_ID = "mermaid";
const PLUGIN_VERSION: string = pkg.version;
const ENTRYPOINT: string = pkg.name;

/** Portable Text `_type` and `language` of a diagram block. */
export const BLOCK_TYPE = "code";
export const LANGUAGE = "mermaid";

/** Width above which a diagram is shrunk noticeably on phones. */
const WIDE = 720;
/** Upper bound for a stored source, well above any diagram that is still readable. */
const MAX_CODE = 20_000;

const codeSchema = z
	.string()
	.min(1)
	.max(MAX_CODE)
	.describe(
		`Mermaid source. Supported: ${Object.keys(DIAGRAM_TYPES).join(", ")}. Labels with spaces, punctuation or Japanese go in quotes, e.g. A["記事を書く"]. Put the caption in front matter (---\ntitle: …\n---) and a description for screen readers in an accDescr: line; both stay in the code block.`,
	);

const checkInput = z.object({ code: codeSchema });

const placeInput = z.object({
	collection: z.string().min(1).describe("Collection slug of the entry, e.g. 'posts'."),
	id: z.string().min(1).describe("Entry ID (ULID). Slugs are not accepted; look the ID up with content_get first."),
	field: z
		.string()
		.min(1)
		.optional()
		.describe(
			"Portable Text field. Omit when the collection has only one; otherwise the call fails with AMBIGUOUS_FIELD and lists the candidates.",
		),
	code: codeSchema,
	blockKey: z.string().min(1).optional().describe("_key of an existing mermaid code block to change."),
	convert: z
		.boolean()
		.default(false)
		.describe(
			"With blockKey: allow changing a code block in another language (or none) into a mermaid diagram. Without it such a block is left alone and the call returns NOT_MERMAID. Ask the user first: the code they wrote is replaced.",
		),
	insertAfter: z.string().min(1).optional().describe("Insert a new mermaid code block after the block with this _key."),
	insertAt: z.enum(["start", "end"]).optional().describe("Insert a new mermaid code block at the start or the end of the field."),
});

const errorFields = {
	ok: z.boolean(),
	error: z.string().optional(),
	message: z.string().optional(),
	candidates: z.array(z.string()).optional(),
	warnings: z.array(z.string()).optional(),
};

const checkOutput = z.object({
	...errorFields,
	diagramType: z.string().optional(),
	width: z.number().optional(),
	height: z.number().optional(),
	title: z.string().nullable().optional(),
	accTitle: z.string().nullable().optional(),
	accDescr: z.string().nullable().optional(),
	labels: z.array(z.string()).optional(),
	ascii: z.string().nullable().optional(),
});

const placeOutput = z.object({
	...checkOutput.shape,
	mode: z.enum(["inserted", "updated"]).optional(),
	field: z.string().optional(),
	blockKey: z.string().optional(),
	entryId: z.string().optional(),
	entryStatus: z.string().optional(),
});

type Failure = { ok: false; error: string; message: string; candidates?: string[] };
type CheckResult = z.infer<typeof checkOutput>;
type PlaceResult = z.infer<typeof placeOutput>;

// biome-ignore lint/complexity/noBannedTypes: no options yet; kept for forward compatibility.
export type MermaidPluginOptions = {};

/** Descriptor for `emdash({ plugins: [mermaidPlugin()] })` in astro.config.mjs. */
export function mermaidPlugin(options: MermaidPluginOptions = {}): PluginDescriptor<MermaidPluginOptions> {
	return {
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		format: "native",
		entrypoint: ENTRYPOINT,
		// Replaces the `code` block component; other languages go to EmDash's own.
		componentsEntry: `${ENTRYPOINT}/astro`,
		options,
	};
}

function fail(error: string, message: string): Failure {
	return { ok: false, error, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Render the source and describe the result, for both tools. */
export function check(code: string): CheckResult {
	const rendered = renderDiagram(code);
	if (!rendered.ok) return { ok: false, error: rendered.error, message: rendered.message };
	const warnings: string[] = [];
	if (rendered.width > WIDE) {
		warnings.push(
			`The diagram is ${rendered.width}px wide and is scaled down on narrow screens, which makes its text small. Prefer a top-down layout (graph TD), shorter labels or fewer nodes per row.`,
		);
	}
	return {
		ok: true,
		diagramType: rendered.diagramType,
		width: rendered.width,
		height: rendered.height,
		title: rendered.title,
		accTitle: rendered.accTitle,
		accDescr: rendered.accDescr,
		labels: drawnLabels(rendered.svg),
		ascii: renderAscii(code),
		...(warnings.length ? { warnings } : {}),
	};
}

async function resolveField(ctx: RouteContext, collectionSlug: string, field: string | undefined) {
	if (!ctx.schema) return fail("CONTENT_UNAVAILABLE", "Schema access is not available");
	const collection = await ctx.schema.getCollection(collectionSlug);
	if (!collection) return fail("NOT_FOUND", `Collection ${collectionSlug} not found`);
	const candidates = collection.fields.filter((f) => f.type === "portableText").map((f) => f.slug);
	if (field) {
		const type = collection.fields.find((f) => f.slug === field)?.type;
		if (type === "portableText") return { ok: true as const, field };
		return { ...fail("INVALID_FIELD", `${collectionSlug}.${field} is ${type ?? "missing"}, expected portableText`), candidates };
	}
	if (candidates.length === 1) return { ok: true as const, field: candidates[0]! };
	if (!candidates.length) return { ...fail("NO_FIELD", `${collectionSlug} has no portableText field`), candidates };
	return {
		...fail("AMBIGUOUS_FIELD", `${collectionSlug} has several portableText fields (${candidates.join(", ")}); pass field`),
		candidates,
	};
}

function newBlockKey(): string {
	return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

function hasPendingDraft(entry: ContentItem): boolean {
	return Boolean(entry.draftRevisionId && entry.draftRevisionId !== entry.liveRevisionId);
}

/** The entry's current editable data: its pending draft revision if there is one, else the stored row. */
async function editableData(ctx: RouteContext, collection: string, entry: ContentItem) {
	if (!hasPendingDraft(entry)) return entry.data;
	if (!ctx.content?.getRevision) return null;
	const draft = await ctx.content.getRevision(collection, entry.id, entry.draftRevisionId!);
	return draft ? draft.data : null;
}

/** The stored block: an ordinary Portable Text code block in Mermaid. */
export function diagramBlock(key: string, code: string) {
	return { _type: BLOCK_TYPE, _key: key, language: LANGUAGE, code };
}

async function place(ctx: RouteContext): Promise<PlaceResult> {
	const parsed = placeInput.safeParse(ctx.input);
	if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
	const input = parsed.data;
	if (!ctx.content?.update) return fail("CONTENT_UNAVAILABLE", "Content access is not available");
	const targets = [input.blockKey, input.insertAfter, input.insertAt].filter((v) => v !== undefined);
	if (targets.length !== 1) return fail("INVALID_INPUT", "Give exactly one of blockKey, insertAfter and insertAt");

	// A diagram that does not render is never saved.
	const checked = check(input.code);
	if (!checked.ok) return checked;

	const resolved = await resolveField(ctx, input.collection, input.field);
	if (!resolved.ok) return resolved;
	const field = resolved.field;
	const entry = await ctx.content.get(input.collection, input.id);
	if (!entry) return fail("NOT_FOUND", `Entry ${input.id} not found in ${input.collection}`);
	// In collections with revisions, edits live in the draft revision until publish.
	const data = await editableData(ctx, input.collection, entry);
	if (!data) return fail("DRAFT_UNREADABLE", `Could not read the draft of ${input.collection}/${entry.id}`);
	const blocks = Array.isArray(data[field]) ? [...(data[field] as unknown[])] : [];

	let mode: "inserted" | "updated";
	let blockKey: string;
	if (input.blockKey) {
		const index = blocks.findIndex((b) => isRecord(b) && b._key === input.blockKey);
		const block = blocks[index];
		if (!isRecord(block) || block._type !== BLOCK_TYPE) {
			return fail("BLOCK_NOT_FOUND", `No code block with _key ${input.blockKey} in ${field}`);
		}
		const language = typeof block.language === "string" ? block.language.trim().toLowerCase() : "";
		if (language !== LANGUAGE && !input.convert) {
			return fail(
				"NOT_MERMAID",
				`The code block ${input.blockKey} is ${language || "plain text"}, not mermaid. Pass convert: true to replace it with a diagram.`,
			);
		}
		// Keep anything else the block carries (e.g. filename); replace language and code.
		blocks[index] = { ...block, ...diagramBlock(input.blockKey, input.code) };
		mode = "updated";
		blockKey = input.blockKey;
	} else {
		let at = input.insertAt === "start" ? 0 : blocks.length;
		if (input.insertAfter !== undefined) {
			const index = blocks.findIndex((b) => isRecord(b) && b._key === input.insertAfter);
			if (index < 0) return fail("BLOCK_NOT_FOUND", `No block with _key ${input.insertAfter} in ${field}`);
			at = index + 1;
		}
		blockKey = newBlockKey();
		blocks.splice(at, 0, diagramBlock(blockKey, input.code));
		mode = "inserted";
	}

	const updated = await ctx.content.update(input.collection, entry.id, { [field]: blocks });
	return { ...checked, mode, field, blockKey, entryId: updated.id, entryStatus: updated.status };
}

export function createPlugin(_options: MermaidPluginOptions = {}) {
	return definePlugin({
		id: PLUGIN_ID,
		version: PLUGIN_VERSION,
		capabilities: ["content:write", "content:revisions:read", "schema:read"],
		routes: {
			"diagram-check": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:read",
				handler: async (ctx): Promise<CheckResult> => {
					const parsed = checkInput.safeParse(ctx.input);
					if (!parsed.success) return fail("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Invalid input");
					return check(parsed.data.code);
				},
			},
			"diagram-place": {
				methods: ["POST"],
				request: { body: "json" },
				permission: "content:edit_any",
				handler: place,
			},
		},
		mcp: {
			tools: {
				Diagram_Check: {
					description:
						"Render Mermaid source the way the site will, without saving anything. Returns the diagram type, its width and height in px, the caption (title) and accessibility text (accTitle, accDescr) read from the source, labels (every text drawn, in order, repeats kept), a plain-text drawing of the layout (ascii, null when not available) and warnings (e.g. too wide for phones), or UNSUPPORTED_TYPE / INVALID_DIAGRAM with a message. The parser skips lines it cannot read instead of failing, so compare labels with the nodes, edge labels and messages you meant to draw: a missing one means its line has a syntax error. Use it to check and refine a diagram before mermaid__Diagram_Place.",
					route: "diagram-check",
					input: checkInput,
					output: checkOutput,
					destructive: false,
				},
				Diagram_Place: {
					description:
						"Put a Mermaid diagram into an entry's Portable Text field as a code block with language 'mermaid', which the site draws as a diagram: insert a new one (insertAfter a block's _key, or insertAt start / end) or change an existing one (blockKey of a block with _type 'code'). Caption and description go in the source (front matter title, accDescr). The source is rendered first and nothing is saved if it fails. Published entries get a draft change, so nothing goes live until the entry is published. Read the entry with content_get first to choose the position.",
					route: "diagram-place",
					input: placeInput,
					output: placeOutput,
					destructive: true,
				},
			},
		},
	});
}

export default createPlugin;
