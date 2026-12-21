import { REGION_END, REGION_START, SECTION_FIELD } from "./names";

export type PTNode = { _type: string; _key?: string; style?: unknown; [key: string]: unknown };

/** A run of ordinary blocks, or a 「枠」 range with its section id. */
export type Segment =
	| { kind: "blocks"; blocks: PTNode[] }
	| { kind: "region"; key: string; layout: unknown; blocks: PTNode[] };

const HEADING = /^h([1-6])$/;

/** Heading level of a block (1–6), or 0 when it is not a heading. */
export function headingLevel(node: PTNode | undefined): number {
	if (node?._type !== "block" || typeof node.style !== "string") return 0;
	const match = HEADING.exec(node.style);
	return match ? Number(match[1]) : 0;
}

export function hasMarkers(value: unknown): boolean {
	return Array.isArray(value) && value.some((n: PTNode) => n?._type === REGION_START || n?._type === REGION_END);
}

/**
 * Splits a body into ordinary runs and 「枠」 ranges.
 *
 * - A range runs from `part-start` (its `section` names the part) to `part-end`.
 * - Without an end (before the next start), it stops at the first heading
 *   at or above the level of the heading the range sits under (h2 when
 *   there is none), so a forgotten end never swallows the rest of the body.
 * - A start inside an open range closes it; an end with no open range is
 *   dropped. Ranges do not nest. A range with no blocks renders nothing.
 */
export function segment(value: PTNode[]): Segment[] {
	const segments: Segment[] = [];
	let run: PTNode[] = [];
	let contextLevel = 0; // level of the last heading outside a range
	let i = 0;

	const flush = () => {
		if (run.length) segments.push({ kind: "blocks", blocks: run });
		run = [];
	};

	while (i < value.length) {
		const node = value[i];
		if (node?._type === REGION_END) {
			i++;
			continue;
		}
		if (node?._type !== REGION_START) {
			const level = headingLevel(node);
			if (level) contextLevel = level;
			run.push(node);
			i++;
			continue;
		}

		// Find where this range ends.
		let end = i + 1;
		while (end < value.length && value[end]?._type !== REGION_START && value[end]?._type !== REGION_END) end++;
		const closed = value[end]?._type === REGION_END;
		const stopLevel = contextLevel || 2;
		const blocks: PTNode[] = [];
		let j = i + 1;
		for (; j < end; j++) {
			const level = headingLevel(value[j]);
			if (!closed && level && level <= stopLevel) break;
			blocks.push(value[j]);
		}

		// An empty range (adjacent markers, or a missing end right before an
		// outer heading) renders nothing rather than an empty box.
		if (blocks.length > 0) {
			flush();
			segments.push({ kind: "region", key: node._key ?? String(i), layout: node[SECTION_FIELD], blocks });
		}
		i = closed && j === end ? end + 1 : j;
	}
	flush();
	return segments;
}

/**
 * Splits a range into the blocks before the first heading (`intro`) and one
 * group per item heading. The item level is the first heading's level;
 * deeper headings stay inside the item. Used by cards, steps and FAQ.
 */
export function splitByHeading<T extends PTNode>(blocks: T[]) {
	const intro: T[] = [];
	const groups: Array<{ heading: T; body: T[] }> = [];
	let itemLevel = 0;
	for (const block of blocks) {
		const level = headingLevel(block);
		if (level && (!itemLevel || level <= itemLevel)) {
			itemLevel ||= level;
			groups.push({ heading: block, body: [] });
		} else if (groups.length) groups[groups.length - 1].body.push(block);
		else intro.push(block);
	}
	return { intro, groups };
}
