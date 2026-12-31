/**
 * In edit mode EmDash's inline editor shows plugin blocks as
 * "Plugin block: <type> (edit in admin)". These rules swap that text for the
 * part's name. They key on the editor's markup (the placeholder's class and
 * `data-block-type`), which EmDash does not document; if it changes, the
 * default text simply comes back.
 *
 * Every start marker has the same type, so the n-th start marker in the
 * field is matched to the n-th `section` in the body (`:nth-child(n of ...)`).
 * Moving a marker in edit mode leaves the labels in the old order until the
 * page reloads.
 */
import { findSection } from "../sections";
import { REGION_END, REGION_START } from "./names";

const placeholder = (type: string) => `.emdash-plugin-block-placeholder[data-block-type="${type}"]`;
const label = (sel: string, text: string) =>
	`${sel}{font-size:0}${sel}::before{content:${JSON.stringify(text)};font-size:.9rem}`;

/** Rules for one field's editor, scoped to `[data-parts-edit="<scope>"]`. */
export function editLabelsCss(scope: string, sections: unknown[]): string {
	const root = `[data-parts-edit="${scope}"]`;
	const start = placeholder(REGION_START);
	return [
		label(`${root} ${start}`, "▼ パーツ（ここから）"),
		...sections.map((id, i) => {
			const s = findSection(id);
			return label(`${root} ${start}:nth-child(${i + 1} of ${start})`, `▼ パーツ「${s.name}」（ここから）— ${s.description}`);
		}),
		label(`${root} ${placeholder(REGION_END)}`, "▲ パーツ（ここまで）"),
	].join("");
}
