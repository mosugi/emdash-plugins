/**
 * Small builders for section templates (the sample blocks a section is
 * imported with). Keys are filled in by `template()`.
 */
import { END_VALUE, REGION_END, REGION_START, SECTION_FIELD } from "./names";

type Block = { _type: string; _key?: string; [key: string]: unknown };

const text = (style: string, value: string): Block => ({
	_type: "block",
	style,
	markDefs: [],
	children: [{ _type: "span", text: value, marks: [] }],
});

export const h2 = (value: string) => text("h2", value);
export const h3 = (value: string) => text("h3", value);
export const p = (value: string) => text("normal", value);

export const bullets = (...items: string[]): Block[] =>
	items.map((value) => ({ ...text("normal", value), listItem: "bullet", level: 1 }));

export const button = (label: string, url: string, style: "fill" | "outline" = "fill"): Block => ({
	_type: "buttons",
	layout: "horizontal",
	buttons: [{ text: label, url, style }],
});

const PLACEHOLDER_IMAGE =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="#e5e5e2"/><text x="300" y="210" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#8a8a86">画像を差し替え</text></svg>',
	);

export const image = (alt = "画像を差し替えてください"): Block => ({
	_type: "image",
	asset: { _ref: "", url: PLACEHOLDER_IMAGE },
	alt,
});

/**
 * A section's full template: its start marker, the sample blocks and the
 * end marker, with keys filled in.
 */
export function template(sectionId: string, blocks: Array<Block | Block[]>): Block[] {
	let n = 0;
	const key = () => `${sectionId}-${(n++).toString(36)}`;
	const withKeys = (block: Block): Block => {
		const out: Block = { ...block, _key: key() };
		if (Array.isArray(block.children)) {
			out.children = (block.children as Block[]).map((child) => ({ ...child, _key: key() }));
		}
		if (Array.isArray(block.buttons)) {
			out.buttons = (block.buttons as Block[]).map((b) => ({ ...b, _key: key() }));
		}
		return out;
	};
	return [
		{ _type: REGION_START, _key: key(), [SECTION_FIELD]: sectionId },
		...blocks.flat().map(withKeys),
		{ _type: REGION_END, _key: key(), edge: END_VALUE },
	];
}
