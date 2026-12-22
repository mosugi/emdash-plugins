import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts"],
	format: "esm",
	platform: "neutral",
	// The shared analytics helpers are a private workspace package: bundle them, types included.
	dts: { resolve: [/^@mosugi\/emdash-analytics-shared/], tsconfig: "tsconfig.json", eager: true },
	outDir: "dist",
	hash: false,
	// Resolved by the Workers runtime. Peer dependencies (astro, emdash) stay external by default.
	deps: { neverBundle: [/^cloudflare:/] },
});
