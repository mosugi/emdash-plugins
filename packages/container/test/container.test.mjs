// Checks the descriptor, the integration and body splitting. Run after `pnpm build`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
const { containerPlugin, containerIntegration, segment, splitByHeading } = await import(
	new URL("../dist/index.js", import.meta.url).href
);
const pkg = (await import(new URL("../package.json", import.meta.url).href, { with: { type: "json" } })).default;

const h = (level, text) => ({ _type: "block", style: `h${level}`, children: [{ _type: "span", text }] });
const p = (text) => ({ _type: "block", style: "normal", children: [{ _type: "span", text }] });
const start = (section, _key = "s") => ({ _type: "part-start", _key, section });
const end = () => ({ _type: "part-end", edge: "end" });

test("descriptor points at the package's own entries", () => {
	const d = containerPlugin();
	assert.equal(d.id, "parts");
	assert.equal(d.version, pkg.version);
	assert.equal(d.format, "native");
	assert.equal(d.entrypoint, `${pkg.name}/plugin`);
	assert.equal(d.componentsEntry, `${pkg.name}/components`);
	assert.equal(d.adminEntry, `${pkg.name}/admin`);
	for (const sub of ["./plugin", "./components", "./admin"]) {
		assert.ok(pkg.exports[sub] && pkg.publishConfig.exports[sub], sub);
		assert.ok(existsSync(fileURLToPath(new URL(`.${pkg.exports[sub].slice(1)}`, new URL("../", import.meta.url)))), sub);
	}
});

test("a closed range keeps its headings", () => {
	const s = segment([p("a"), start("cards"), h(2, "x"), p("1"), h(2, "y"), end(), p("b")]);
	assert.deepEqual(
		s.map((x) => x.kind),
		["blocks", "region", "blocks"],
	);
	assert.equal(s[1].layout, "cards");
	assert.equal(s[1].blocks.length, 3);
});

test("a range without an end stops at an outer heading", () => {
	const s = segment([h(2, "outer"), start("steps"), h(3, "1"), p("a"), h(2, "next"), p("b")]);
	assert.deepEqual(
		s.map((x) => [x.kind, x.blocks.length]),
		[
			["blocks", 1],
			["region", 2],
			["blocks", 2],
		],
	);
});

test("empty ranges and stray ends render nothing", () => {
	const s = segment([end(), start("note"), end(), p("a")]);
	assert.deepEqual(
		s.map((x) => x.kind),
		["blocks"],
	);
});

test("splitByHeading groups by the first heading's level", () => {
	const { intro, groups } = splitByHeading([p("lead"), h(3, "a"), p("1"), h(4, "deep"), h(3, "b")]);
	assert.equal(intro.length, 1);
	assert.equal(groups.length, 2);
	assert.equal(groups[0].body.length, 2);
});

test("integration redirects emdash/ui imports from site files only", () => {
	let vite;
	const routes = [];
	containerIntegration().hooks["astro:config:setup"]({
		command: "build",
		config: { root: new URL("file:///site/") },
		updateConfig: (c) => (vite = c.vite),
		injectRoute: (r) => routes.push(r.pattern),
	});
	assert.deepEqual(routes, ["/_emdash/media/[...key]"]);
	const plugin = vite.plugins[0];
	const virtualId = plugin.resolveId("emdash/ui", "/site/src/pages/post.astro");
	assert.ok(virtualId);
	assert.equal(plugin.resolveId("emdash/ui", "/site/node_modules/x/y.astro"), null);
	assert.equal(plugin.resolveId("emdash/ui", fileURLToPath(new URL("../src/lib/Blocks.astro", import.meta.url))), null);
	const code = plugin.load(virtualId);
	assert.match(code, /export \* from "emdash\/ui"/);
	const wrapper = /PortableText } from "(.+)"/.exec(code)?.[1] ?? JSON.parse(/from (".+");$/m.exec(code)[1]);
	assert.ok(existsSync(wrapper), wrapper);
});
