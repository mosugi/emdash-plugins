import { defineConfig } from "tsdown";

// Only the descriptor and the Astro integration are built: astro.config.mjs
// imports them in Node. The runtime, the site components and the admin page
// ship as source (.ts / .astro / .jsx) and are compiled by the site's Vite.
export default defineConfig({
	entry: ["src/index.ts"],
	format: "esm",
	platform: "node",
	dts: true,
	outDir: "dist",
	hash: false,
	fixedExtension: false,
});
