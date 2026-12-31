/**
 * The two editor blocks: 「パーツ（ここから）」 (`part-start`, with the part
 * picked in its one field) and 「パーツ（ここまで）」 (`part-end`). They show in
 * the / menu, but editors normally insert whole parts as user sections
 * imported from the parts list.
 *
 * The admin shows a marker's stored values under its label, so the start
 * marker reads 「パーツ（ここから）」 / `cards`. The end marker needs one field
 * too: a block with none gets EmDash's URL form instead.
 */
import { SECTIONS } from "../sections";
import { definePart } from "./define";
import { END_VALUE, REGION_END, REGION_START, SECTION_FIELD } from "./names";

export const regionStart = definePart({
	type: REGION_START,
	label: "パーツ（ここから）",
	description: "ここから「パーツ（ここまで）」までを、選んだパーツの形で表示する",
	fields: [
		{
			type: "select",
			action_id: SECTION_FIELD,
			label: "パーツ",
			initial_value: SECTIONS[0].id,
			options: SECTIONS.map((s) => ({ label: `${s.name}: ${s.description}`, value: s.id })),
		},
	],
});

export const regionEnd = definePart({
	type: REGION_END,
	label: "パーツ（ここまで）",
	description: "「パーツ（ここから）」で始めた範囲を閉じる",
	fields: [
		{
			type: "select",
			action_id: "edge",
			label: "種類",
			initial_value: END_VALUE,
			options: [{ label: "ここまで", value: END_VALUE }],
		},
	],
});

export const markers = [regionStart, regionEnd];
