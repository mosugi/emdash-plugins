import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/plugin.ts", "src/admin.jsx"],
	format: "esm",
	platform: "neutral",
	dts: true,
	outDir: "dist",
	hash: false,
	// The admin provides React and its own API helpers; both must be the admin's copies.
	deps: { neverBundle: [/^react(\/|$)/, "@emdash-cms/admin"] },
});
