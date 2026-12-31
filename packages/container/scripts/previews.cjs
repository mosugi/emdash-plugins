/**
 * Regenerates the preview images (src/sections/previews/<id>.png) shown in the
 * editor's section picker and on the admin page. Screenshots each part
 * from the development-only preview page.
 *
 *   pnpm dev            # a site with this plugin, in another terminal
 *   node packages/container/scripts/previews.cjs [http://127.0.0.1:4321]
 *
 * Run it from this repository with the site using the workspace copy of the
 * package (e.g. `pnpm link`), so the images land in src/sections/previews/.
 *
 * The images are committed; the site and the admin page only use those.
 * Regenerating them needs Playwright, which is deliberately not a
 * dependency: run this where Playwright is already installed (e.g. an AI
 * agent's environment), or install it outside the project. It also needs the
 * dev server's login bypass (development only).
 */
const fs = require("node:fs");
const path = require("node:path");

let chromium;
try {
	({ chromium } = require("playwright"));
} catch {
	console.error(
		"Playwright is not installed. It is not a dependency on purpose; run this where Playwright is available. The committed images in src/sections/previews/ keep working.",
	);
	process.exit(1);
}

const base = process.argv[2] ?? "http://127.0.0.1:4321";
const out = path.join(__dirname, "..", "src", "sections", "previews");

(async () => {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 720, height: 800 }, deviceScaleFactor: 2, colorScheme: "light" });
	await page.goto(`${base}/_emdash/api/setup/dev-bypass?redirect=/`);
	await page.waitForLoadState("networkidle");
	await page.goto(`${base}/_emdash/admin/plugins/parts/previews`, { waitUntil: "load" });
	await page.waitForSelector(".catalog__item");
	await page.addStyleTag({ content: "#emdash-toolbar, [data-emdash-toolbar], astro-dev-toolbar { display: none !important; }" });
	// Take every shot before writing: new files under src/ make the dev server
	// reload the page.
	const shots = [];
	for (const item of await page.locator(".catalog__item").all()) {
		const id = await item.getAttribute("id");
		await item.locator("details").evaluateAll((all) => all.forEach((d) => (d.open = true)));
		// Fit the part into a 16:9 frame, the shape of the section picker's image.
		await item.locator(".catalog__preview").evaluate((frame) => {
			const content = frame.firstElementChild;
			Object.assign(frame.style, { aspectRatio: "16 / 9", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", padding: "0 1.5rem" });
			Object.assign(content.style, { width: "100%", margin: "0" });
			const scale = Math.min(1, (frame.clientHeight * 0.88) / content.scrollHeight);
			if (scale < 1) Object.assign(content.style, { transform: `scale(${scale})`, transformOrigin: "center" });
		});
		shots.push([id, await item.locator(".catalog__preview").screenshot()]);
	}
	await browser.close();
	for (const [id, png] of shots) {
		fs.writeFileSync(path.join(out, `${id}.png`), png);
		console.log(`${id}.png`);
	}
})();
