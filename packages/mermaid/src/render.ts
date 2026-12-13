/**
 * Mermaid source → SVG that can be inlined into a page, rendered with
 * beautiful-mermaid (no DOM, runs on Cloudflare Workers).
 *
 * beautiful-mermaid returns a standalone SVG document. Inlined as is, its
 * `<style>` would apply to the whole page (`svg { … }`, `text { … }`), its ids
 * (`arrowhead`, node ids taken from the source such as `A`) would collide with
 * other diagrams and page elements, and it would load Inter from Google Fonts.
 * `renderDiagram()` therefore:
 *
 * - drops the `@import` font loads, so text uses the page's fonts;
 * - prefixes every id and `url(#…)` reference with a per-diagram id;
 * - scopes every style rule to that id;
 * - takes its colours from CSS custom properties (`--mermaid-bg`,
 *   `--mermaid-fg`, `--mermaid-accent`, …) with the system colours `Canvas` /
 *   `CanvasText` as fallbacks, so a diagram follows the site's light and dark
 *   theme without being rendered twice;
 * - swaps the fixed width and height for a responsive size.
 */
import { renderMermaidASCII, renderMermaidSVG } from "beautiful-mermaid";

/** Diagram types beautiful-mermaid can draw, by the keyword the source starts with. */
export const DIAGRAM_TYPES: Record<string, string> = {
	graph: "flowchart",
	flowchart: "flowchart",
	sequenceDiagram: "sequence",
	stateDiagram: "state",
	"stateDiagram-v2": "state",
	classDiagram: "class",
	erDiagram: "er",
	"xychart-beta": "xychart",
};

/** Space around the diagram inside the SVG, in px (beautiful-mermaid's default is 40). The figure's margins do the rest. */
const PADDING = 16;

/** Colour roles a site can set as `--mermaid-<role>`. */
const ENRICHMENTS = ["line", "accent", "muted", "surface", "border"] as const;

export interface RenderedDiagram {
	ok: true;
	/** SVG markup, safe to inline. */
	svg: string;
	/** The diagram's natural size in CSS pixels. */
	width: number;
	height: number;
	/** flowchart, sequence, state, class, er or xychart. */
	diagramType: string;
	/** `title` from the front matter, if any. */
	title: string | null;
	/** `accTitle` / `accDescr` from the source, if any. */
	accTitle: string | null;
	accDescr: string | null;
}

export interface DiagramError {
	ok: false;
	error: "EMPTY" | "UNSUPPORTED_TYPE" | "INVALID_DIAGRAM" | "UNSAFE_OUTPUT";
	message: string;
}

export interface RenderOptions {
	/** Prefix for ids in the SVG; must be unique on the page. Defaults to a hash of the source. */
	idPrefix?: string;
}

/** The first keyword of the source, skipping blank lines, `%%` comments and front matter. */
export function diagramKeyword(code: string): string | null {
	let inFrontMatter = false;
	for (const raw of code.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === "---") {
			inFrontMatter = !inFrontMatter;
			continue;
		}
		if (inFrontMatter || !line || line.startsWith("%%")) continue;
		return line.split(/[\s;]/)[0] ?? null;
	}
	return null;
}

/** Short, stable hash for ids and cache keys (FNV-1a, base 36). */
export function hash(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export interface DiagramMeta {
	/** `title:` in the YAML front matter: the caption. */
	title: string | null;
	/** `accTitle:` / `accDescr:` (one line or `accDescr { … }`): for screen readers. */
	accTitle: string | null;
	accDescr: string | null;
	/** The source without front matter and accessibility lines, as beautiful-mermaid reads it. */
	body: string;
}

const FRONT_MATTER = /^\s*---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function unquote(value: string): string {
	const v = value.trim();
	return (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1) : v;
}

/**
 * Split off what beautiful-mermaid does not read but Mermaid defines: YAML
 * front matter (its `title` is the diagram's caption) and the `accTitle` /
 * `accDescr` accessibility lines, which beautiful-mermaid would otherwise draw
 * as nodes. Everything stays in the code block's text.
 */
export function parseMeta(code: string): DiagramMeta {
	let body = code;
	let title: string | null = null;
	const fm = body.match(FRONT_MATTER);
	if (fm) {
		const line = fm[1]!.split(/\r?\n/).find((l) => /^title\s*:/.test(l));
		if (line) title = unquote(line.replace(/^title\s*:/, "")) || null;
		body = body.slice(fm[0].length);
	}
	let accTitle: string | null = null;
	let accDescr: string | null = null;
	body = body.replace(/^[ \t]*accDescr\s*\{([\s\S]*?)\}[ \t]*(?:\r?\n|$)/m, (_, text: string) => {
		accDescr = text
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean)
			.join(" ");
		return "";
	});
	body = body.replace(/^[ \t]*(accTitle|accDescr)\s*:(.*)(?:\r?\n|$)/gm, (_, key: string, text: string) => {
		if (key === "accTitle") accTitle = text.trim() || null;
		else accDescr = text.trim() || null;
		return "";
	});
	return { title, accTitle, accDescr: accDescr || null, body: unquoteCategories(body) };
}

/** Split a bracketed list on commas that are outside double quotes. */
function splitList(list: string): string[] {
	const items: string[] = [];
	let current = "";
	let quoted = false;
	for (const ch of list) {
		if (ch === '"') quoted = !quoted;
		if (ch === "," && !quoted) {
			items.push(current);
			current = "";
		} else current += ch;
	}
	items.push(current);
	return items.map((item) => item.trim());
}

/**
 * Mermaid lets XY chart categories be quoted (`x-axis ["1月", "2月"]`), but
 * beautiful-mermaid draws the quotes. Unquote them; a quoted category that
 * contains a comma is left as is, since it cannot be written unquoted.
 */
export function unquoteCategories(body: string): string {
	return body.replace(/^([ \t]*x-axis\b[^\[\n]*)\[([^\]\n]*)\]/gm, (line, head: string, list: string) => {
		const items = splitList(list);
		if (items.some((item) => /^".*,.*"$/.test(item))) return line;
		return `${head}[${items.map((item) => (/^".*"$/.test(item) ? item.slice(1, -1) : item)).join(", ")}]`;
	});
}

/** The source as beautiful-mermaid reads it. */
export function stripFrontMatter(code: string): string {
	return parseMeta(code).body;
}

/** Validate the source and say which diagram type it is, without rendering. */
export function checkSource(code: string): { ok: true; diagramType: string } | DiagramError {
	if (!code.trim()) return { ok: false, error: "EMPTY", message: "The diagram source is empty" };
	const keyword = diagramKeyword(code);
	const diagramType = keyword ? DIAGRAM_TYPES[keyword] : undefined;
	if (!diagramType) {
		return {
			ok: false,
			error: "UNSUPPORTED_TYPE",
			message: `Unsupported diagram type "${keyword ?? ""}". Supported: ${Object.keys(DIAGRAM_TYPES).join(", ")}`,
		};
	}
	return { ok: true, diagramType };
}

/** Scope one stylesheet's flat rules to `#id`, dropping `@import`s and comments. */
export function scopeCss(css: string, id: string): string {
	const withoutNoise = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import\s+url\([^)]*\)[^;]*;/g, "");
	return withoutNoise.replace(/([^{}]+)\{([^{}]*)\}/g, (_, selectors: string, body: string) => {
		const scoped = selectors
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean)
			.map((s) => (s === "svg" ? `#${id}` : s.startsWith("svg ") ? `#${id}${s.slice(3)}` : `#${id} ${s}`))
			.join(", ");
		return `\n${scoped} {${body}}`;
	});
}

/** Fonts: the page's text font unless the site sets `--mermaid-font`. */
function fontRules(css: string): string {
	return css
		.replace(/text\s*\{\s*font-family:[^}]*\}/, "text { font-family: var(--mermaid-font, inherit); }")
		.replace(
			/\.mono\s*\{\s*font-family:[^}]*\}/,
			".mono { font-family: var(--mermaid-mono-font, ui-monospace, SFMono-Regular, Menlo, monospace); }",
		);
}

/**
 * Elements and attributes beautiful-mermaid never emits; refuse the output
 * rather than inline it. Checked on the markup with text content and attribute
 * values blanked out: those are escaped, and labels may contain any text.
 */
const UNSAFE = /<(script|foreignObject|iframe|object|embed|a)[\s>]|[\s:](on[a-z]+|href)\s*=/i;

function skeleton(svg: string): string {
	return svg.replace(/<text[\s\S]*?<\/text>/g, "").replace(/"[^"]*"/g, '""');
}

/**
 * Prefix ids, scope styles and make the root responsive. Exported for tests;
 * use `renderDiagram()`.
 */
export function makeInlineable(svg: string, id: string): { svg: string; width: number; height: number } {
	const viewBox = svg.match(/<svg[^>]*\sviewBox="([^"]+)"/)?.[1]?.split(/\s+/).map(Number) ?? [];
	const width = Math.ceil(viewBox[2] ?? 0);
	const height = Math.ceil(viewBox[3] ?? 0);

	let out = svg
		.replace(/<style>([\s\S]*?)<\/style>/g, (_, css: string) => `<style>${scopeCss(fontRules(css), id)}\n</style>`)
		.replace(/\sid="([^"]+)"/g, (_, value: string) => ` id="${id}-${value}"`)
		.replace(/url\(#([^)]+)\)/g, (_, value: string) => `url(#${id}-${value})`);

	// Root element: our id, theme variables, responsive size.
	const colours = [
		"--bg:var(--mermaid-bg,Canvas)",
		"--fg:var(--mermaid-fg,CanvasText)",
		...ENRICHMENTS.map((role) => `--${role}:var(--mermaid-${role})`),
	].join(";");
	out = out.replace(/<svg([^>]*)>/, (_, attrs: string) => {
		const kept = attrs
			.replace(/\s(width|height|style)="[^"]*"/g, "")
			.replace(/\sxmlns="[^"]*"/, "");
		return `<svg xmlns="http://www.w3.org/2000/svg" id="${id}"${kept} width="${width}" height="${height}" style="${colours};max-width:100%;height:auto">`;
	});
	return { svg: out, width, height };
}

/**
 * Run `fn` with `globalThis.global` defined. beautiful-mermaid's layout engine
 * (elkjs, GWT-compiled) looks up its global object as `window`, then `global`,
 * then `self`, but beautiful-mermaid hides `self` while starting it. On
 * Workers without `nodejs_compat` none is left and the first render fails, so
 * `global` is provided for that moment and removed again.
 */
function withGlobal<T>(fn: () => T): T {
	const g = globalThis as { global?: unknown };
	if (typeof g.global !== "undefined") return fn();
	g.global = globalThis;
	try {
		return fn();
	} finally {
		delete g.global;
	}
}

/** Render Mermaid source to inlineable SVG. Never throws. */
export function renderDiagram(code: string, options: RenderOptions = {}): RenderedDiagram | DiagramError {
	const checked = checkSource(code);
	if (!checked.ok) return checked;
	const meta = parseMeta(code);
	let raw: string;
	try {
		// Colours are replaced by CSS variables in makeInlineable(); transparent
		// keeps the page background behind the diagram.
		raw = withGlobal(() => renderMermaidSVG(meta.body, { transparent: true, padding: PADDING }));
	} catch (error) {
		return { ok: false, error: "INVALID_DIAGRAM", message: errorMessage(error) };
	}
	const id = options.idPrefix ?? `mermaid-${hash(code)}`;
	const { svg, width, height } = makeInlineable(raw, id);
	if (UNSAFE.test(skeleton(svg))) {
		return { ok: false, error: "UNSAFE_OUTPUT", message: "The rendered SVG contained markup that is not allowed" };
	}
	return {
		ok: true,
		svg,
		width,
		height,
		diagramType: checked.diagramType,
		title: meta.title,
		accTitle: meta.accTitle,
		accDescr: meta.accDescr,
	};
}

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&amp;": "&" };

/**
 * The text drawn in a rendered SVG, in document order, every occurrence kept
 * (a label used twice appears twice).
 * beautiful-mermaid skips lines it cannot parse instead of failing, so this is
 * how to confirm that every node, edge label and message made it in.
 */
export function drawnLabels(svg: string): string[] {
	const labels: string[] = [];
	for (const [, inner] of svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
		const text = (inner ?? "")
			.replace(/<[^>]+>/g, "")
			.replace(/&(lt|gt|quot|#39|apos|amp);/g, (m) => ENTITIES[m] ?? m)
			.trim();
		if (text) labels.push(text);
	}
	return labels;
}

/** Plain-text drawing of the diagram, for checking its shape without a browser. Null when not available. */
export function renderAscii(code: string): string | null {
	try {
		return renderMermaidASCII(stripFrontMatter(code), { colorMode: "none" });
	} catch {
		return null;
	}
}

const cache = new Map<string, RenderedDiagram | DiagramError>();
const CACHE_SIZE = 200;

/** `renderDiagram()` with a small in-memory cache, for page rendering. */
export function renderDiagramCached(code: string, options: RenderOptions = {}): RenderedDiagram | DiagramError {
	const key = `${options.idPrefix ?? ""}\n${code}`;
	const hit = cache.get(key);
	if (hit) {
		cache.delete(key);
		cache.set(key, hit);
		return hit;
	}
	const result = renderDiagram(code, options);
	cache.set(key, result);
	if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
	return result;
}
