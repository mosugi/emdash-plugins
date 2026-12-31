/**
 * The plugin id is kept as "parts": it names the admin page's URL
 * (`/_emdash/admin/plugins/parts`) and the plugin's record on installed
 * sites, so it does not follow the package name.
 */
export const PARTS_PLUGIN_ID = "parts";

/** Development-only preview renderer (lib/catalog/Previews.astro) for scripts/previews.cjs. */
export const PREVIEWS_PATH = `/_emdash/admin/plugins/${PARTS_PLUGIN_ID}/previews`;

/** The admin page; its React component is src/admin.jsx (`adminEntry`). */
export const PARTS_ADMIN_ENTRY = "parts/admin";
export const PARTS_ADMIN_PAGE = { path: "/", label: "パーツ一覧", icon: "cube" };
