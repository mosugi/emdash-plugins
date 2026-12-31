/**
 * Build-time hook-up (Astro integration API only):
 *
 * - Every `import { PortableText } from "emdash/ui"` in the site resolves to
 *   src/lib/PortableText.astro, which lays out 「枠」 ranges before handing the
 *   body to EmDash's own PortableText. Page files are not edited; imports
 *   from this plugin and from node_modules keep the original module.
 * - In `astro dev` only, adds a page that renders every part
 *   (src/lib/catalog/Previews.astro) for scripts/previews.cjs to screenshot.
 *
 * - Redirects `/_emdash/media/*` to the media file route, so section preview
 *   images show in the editor's picker (EmDash 1.5 builds that URL wrong;
 *   see media-redirect.ts).
 *
 * If this integration is not registered, ranges render as plain body text.
 */
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { PREVIEWS_PATH } from "./lib/meta.ts";

/** Forward slashes, as Vite gives importers (fileURLToPath uses "\\" on Windows). */
const slash = (path: string) => path.replace(/\\/g, "/");

// Paths are written from src/ and dist/ alike: this file sits directly in
// src/ and is bundled into dist/index.js, both one level under the package.
const PLUGIN_DIR = slash(fileURLToPath(new URL("../src/", import.meta.url)));
const WRAPPER = slash(fileURLToPath(new URL("../src/lib/PortableText.astro", import.meta.url)));
const PREVIEWS = fileURLToPath(new URL("../src/lib/catalog/Previews.astro", import.meta.url));
const MEDIA_REDIRECT = fileURLToPath(new URL("../src/lib/media-redirect.ts", import.meta.url));
const VIRTUAL_UI = "\0parts:emdash-ui";
const CATALOG_MODULE = "virtual:parts/catalog";
const RESOLVED_CATALOG_MODULE = "\0" + CATALOG_MODULE;

export interface ContainerIntegrationOptions {
	catalog?: {
		/** Site stylesheets the preview page loads, relative to the project root. */
		styles?: string[];
		/** Class put around each preview (the site's body-text class). */
		contentClass?: string;
		/** `astro:assets` font CSS variables to load, e.g. `--font-ja`. */
		fonts?: string[];
	};
}

function keepsOriginal(importer: string): boolean {
	const path = slash(importer.split("?")[0]);
	return path === VIRTUAL_UI || path.startsWith(PLUGIN_DIR) || path.includes("/node_modules/");
}

export function containerIntegration(options: ContainerIntegrationOptions = {}): AstroIntegration {
	const catalog = options.catalog ?? {};
	return {
		name: "emdash-plugin-container",
		hooks: {
			"astro:config:setup": ({ command, config, updateConfig, injectRoute }) => {
				const root = fileURLToPath(config.root);
				const styles = (catalog.styles ?? []).map((s) => slash(isAbsolute(s) ? s : resolve(root, s)));
				if (command === "dev") injectRoute({ pattern: PREVIEWS_PATH, entrypoint: PREVIEWS, prerender: false });
				// Section preview images in the editor (see media-redirect.ts).
				injectRoute({ pattern: "/_emdash/media/[...key]", entrypoint: MEDIA_REDIRECT, prerender: false });
				updateConfig({
					vite: {
						plugins: [
							{
								name: "emdash-plugin-container",
								enforce: "pre",
								resolveId(id, importer) {
									if (id === CATALOG_MODULE) return RESOLVED_CATALOG_MODULE;
									if (id !== "emdash/ui" || !importer || keepsOriginal(importer)) return null;
									return VIRTUAL_UI;
								},
								load(id) {
									if (id === VIRTUAL_UI) {
										return [
											`export * from "emdash/ui";`,
											`export { default as PortableText } from ${JSON.stringify(WRAPPER)};`,
										].join("\n");
									}
									if (id === RESOLVED_CATALOG_MODULE) {
										return [
											...styles.map((s) => `import ${JSON.stringify(s)};`),
											`export const contentClass = ${JSON.stringify(catalog.contentClass ?? "")};`,
											`export const fonts = ${JSON.stringify(catalog.fonts ?? [])};`,
										].join("\n");
									}
									return null;
								},
							},
						],
					},
				});
			},
		},
	};
}
