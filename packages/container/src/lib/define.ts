import type { PortableTextBlockConfig } from "emdash";

export const PART_CATEGORY = "パーツ";

/** An editor block in the / menu's 「パーツ」 group. */
export function definePart(definition: PortableTextBlockConfig): PortableTextBlockConfig {
	return { category: PART_CATEGORY, icon: "cube", ...definition };
}
