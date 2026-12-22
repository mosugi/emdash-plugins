import { defineConfig } from "tsdown";

// Built only so the tests can import plain JavaScript. The plugins bundle the source.
export default defineConfig({
	entry: ["src/index.ts"],
	format: "esm",
	platform: "neutral",
	dts: false,
	outDir: "dist",
	hash: false,
});
