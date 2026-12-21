/**
 * Runtime entry: the two marker blocks (「パーツ（ここから）」/「パーツ（ここまで）」)
 * and the admin page 「パーツ一覧」 (admin.jsx), where parts are previewed and
 * imported as user sections. Rendering is done by lib/PortableText.astro
 * (see src/integration.ts). No hooks, no capabilities.
 */
import { definePlugin } from "emdash";
import { markers } from "./lib/markers";
import pkg from "../package.json" with { type: "json" };
import { PARTS_ADMIN_ENTRY, PARTS_ADMIN_PAGE, PARTS_PLUGIN_ID } from "./lib/meta";

export function createPlugin() {
	return definePlugin({
		id: PARTS_PLUGIN_ID,
		version: pkg.version,
		capabilities: [],
		admin: {
			entry: PARTS_ADMIN_ENTRY,
			pages: [PARTS_ADMIN_PAGE],
			portableTextBlocks: markers,
		},
	});
}

export default createPlugin;
