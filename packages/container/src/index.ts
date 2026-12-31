/**
 * container: 「枠」 sections (cards, steps, FAQ, tabs, ...) inside Portable
 * Text bodies, drawn on the server in the site's own design.
 *
 * - 「パーツ（ここから）」 (`part-start`, its `section` names the part) and
 *   「パーツ（ここまで）」 (`part-end`) wrap ordinary body blocks; everything
 *   inside stays standard blocks, edited in place.
 * - The admin page 「パーツ一覧」 shows every part with its preview image and
 *   imports the ones you pick as user sections; editors insert whole
 *   templates with / → Section.
 * - On the site, each range is rendered on the server by its section
 *   component (src/sections/), e.g. cards, steps or a FAQ. No JavaScript.
 * - Pages are not edited: containerIntegration() points their `PortableText`
 *   import at src/lib/PortableText.astro at build time.
 * - No block types, fields, collections, hooks or capabilities; imported
 *   user sections are the only rows it leads to. With the plugin removed,
 *   the text stays body text.
 *
 * This file is built to dist/ and imported by astro.config.mjs, so it stays
 * free of .astro files and virtual modules. The plugin's runtime, site
 * components and admin page are shipped as source (`./plugin`,
 * `./components`, `./admin`) and compiled by the site's Vite.
 */
import type { PluginDescriptor } from "emdash";
import pkg from "../package.json" with { type: "json" };
import { PARTS_ADMIN_PAGE, PARTS_PLUGIN_ID } from "./lib/meta.ts";

export { containerIntegration } from "./integration.ts";
export type { ContainerIntegrationOptions } from "./integration.ts";
export { segment, splitByHeading, headingLevel, hasMarkers } from "./lib/group.ts";
export type { PTNode, Segment } from "./lib/group.ts";
export { END_VALUE, REGION_END, REGION_START, SECTION_FIELD } from "./lib/names.ts";
export { PARTS_PLUGIN_ID };

const ENTRYPOINT: string = pkg.name;
export const PARTS_PLUGIN_VERSION: string = pkg.version;

/** Descriptor for `emdash({ plugins: [containerPlugin()] })` in astro.config.mjs. */
export function containerPlugin(): PluginDescriptor {
	return {
		id: PARTS_PLUGIN_ID,
		version: PARTS_PLUGIN_VERSION,
		format: "native",
		entrypoint: `${ENTRYPOINT}/plugin`,
		componentsEntry: `${ENTRYPOINT}/components`,
		adminEntry: `${ENTRYPOINT}/admin`,
		adminPages: [PARTS_ADMIN_PAGE],
		options: {},
	};
}
