// Checks Upload_Url -> POST -> Place_Uploaded / Import_Uploaded against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";

const { createPlugin, sniffImageType } = await import(new URL("../dist/index.js", import.meta.url).href);

// --- sample files -----------------------------------------------------------

function pngChunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, "latin1");
	data.copy(out, 8);
	out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), data])), 8 + data.length);
	return out;
}

/** A real 2x1 PNG carrying draw.io's diagram in a zTXt and a tEXt chunk, as draw.io's PNG export does. */
function drawioPng() {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(2, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr.set([8, 2, 0, 0, 0], 8);
	const xml = '<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1">7ZZNb5swGMc/jY+VAAeSHEOSbtJUaVKk9ewa8yLAJsYkpJ9+NtjhpaRbt2mXHSKF3P/n7+Mf2/QBeXZwvRqxwE0Fgqf1C94J8cB4j+/</diagram></mxfile>';
	const ztxt = Buffer.concat([Buffer.from("mxfile\0\0", "latin1"), deflateSync(Buffer.from(xml))]);
	const text = Buffer.from(`mxGraphModel\0${encodeURIComponent(xml)}`, "latin1");
	const raw = Buffer.from([0, 255, 0, 0, 0, 0, 255]); // filter byte + two RGB pixels
	return new Uint8Array(
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			pngChunk("IHDR", ihdr),
			pngChunk("zTXt", ztxt),
			pngChunk("tEXt", text),
			pngChunk("IDAT", deflateSync(raw)),
			pngChunk("IEND", Buffer.alloc(0)),
		]),
	);
}

function jpeg() {
	// SOI, APP0, SOF0 (height 30, width 40), EOI
	return new Uint8Array([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
		0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x1e, 0x00, 0x28, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
	]);
}

function webp() {
	const b = new Uint8Array(30);
	b.set(Buffer.from("RIFF"), 0);
	new DataView(b.buffer).setUint32(4, 22, true);
	b.set(Buffer.from("WEBPVP8 "), 8);
	new DataView(b.buffer).setUint16(26, 64, true);
	new DataView(b.buffer).setUint16(28, 48, true);
	return b;
}

const FILES = { "image/png": drawioPng(), "image/jpeg": jpeg(), "image/webp": webp() };

// --- mocked site ------------------------------------------------------------

function makeSite({ entryData = {}, media = {} } = {}) {
	const store = {
		data: structuredClone(entryData),
		updates: [],
		media: structuredClone(media),
		bytes: new Map(),
		kv: new Map(),
		replaced: [],
		deleted: [],
	};
	let n = 0;
	let rev = 0;
	const fields = [{ slug: "cover", type: "image" }, { slug: "body", type: "portableText" }];
	const kv = {
		get: async (k) => store.kv.get(k)?.value ?? null,
		getVersioned: async (k) => (store.kv.has(k) ? structuredClone(store.kv.get(k)) : null),
		compareAndSet: async (k, expected, value) => {
			const current = store.kv.get(k);
			if ((current?.revision ?? null) !== expected) return { applied: false };
			const revision = String(++rev);
			store.kv.set(k, { value: structuredClone(value), revision });
			return { applied: true, revision };
		},
		set: async (k, value) => void store.kv.set(k, { value: structuredClone(value), revision: String(++rev) }),
		delete: async (k) => store.kv.delete(k),
		list: async (prefix = "") => [...store.kv].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, value: structuredClone(v.value) })),
	};
	const base = (user) => ({
		log: { info() {}, warn() {} },
		kv,
		site: { url: "https://site.example", name: "t", locale: "ja" },
		schema: { getCollection: async (slug) => (slug === "articles" ? { slug, fields } : null), listCollections: async () => [] },
		content: {
			get: async (c, id) => (id === "E1" ? { id, status: "draft", data: store.data } : null),
			update: async (c, id, data) => {
				store.updates.push(data);
				Object.assign(store.data, data);
				return { id, status: "draft" };
			},
			list: async () => ({ items: [], hasMore: false }),
		},
		media: {
			get: async (id) => store.media[id] ?? null,
			upload: async (filename, mimeType, bytes) => {
				const id = `M${++n}`;
				store.media[id] = { id, filename, mimeType, url: `/m/${id}`, width: 1, height: 1 };
				store.bytes.set(id, new Uint8Array(bytes.slice(0)));
				return { mediaId: id, storageKey: `${id}.bin`, url: `/m/${id}` };
			},
			readBytes: async (id) => {
				const bytes = store.bytes.get(id);
				if (!bytes) throw new Error("missing");
				return { bytes: new Uint8Array(bytes), filename: store.media[id].filename, mimeType: store.media[id].mimeType, size: bytes.byteLength };
			},
			delete: async (id) => {
				store.deleted.push(id);
				delete store.media[id];
				return store.bytes.delete(id);
			},
			updateMetadata: async (id, patch) => Object.assign(store.media[id], patch),
		},
		...(user ? { user: { id: user, email: `${user}@x`, name: user, role: 40 } } : {}),
	});
	// SELF binding: only the endpoints in-place replacement needs.
	const selfFetcher = {
		fetch: async (request) => {
			const url = new URL(request.url);
			const replace = /^\/_emdash\/api\/media\/([^/]+)\/replace$/.exec(url.pathname);
			if (replace && request.method === "PUT") {
				const form = await request.formData();
				const bytes = new Uint8Array(await form.get("file").arrayBuffer());
				store.replaced.push({ id: replace[1], bytes });
				store.bytes.set(replace[1], bytes);
				return Response.json({ success: true, data: { item: { storageKey: `${replace[1]}.png` } } });
			}
			if (url.pathname.endsWith("/usage")) {
				return Response.json({ success: true, data: { items: [], coverage: { status: "complete" } } });
			}
			return Response.json({ success: false, error: { message: "not mocked" } }, { status: 404 });
		},
	};
	const plugin = createPlugin({ folder: false }, { selfFetcher });
	const call = (route, input, user = "U1") =>
		plugin.routes[route].handler({
			...base(user),
			input,
			request: new Request("https://site.example/_emdash/api/x", { method: "POST", headers: { authorization: "Bearer t" } }),
		});
	const post = (uploadUrl, body, contentType = "application/octet-stream") =>
		plugin.routes.upload.handler({
			...base(null),
			input: body,
			request: new Request(uploadUrl, { method: "POST", headers: contentType ? { "content-type": contentType } : {} }),
		});
	return { store, call, post, plugin };
}

async function rejects(promise, code, status) {
	await assert.rejects(promise, (error) => {
		assert.equal(error.code, code);
		assert.equal(error.status, status);
		return true;
	});
}

async function issue(site, type, file, user) {
	const r = await site.call("upload-url", { filename: `diagram.${type.split("/")[1]}`, contentType: type, size: file.byteLength }, user);
	assert.equal(r.ok, true, JSON.stringify(r));
	return r;
}

// --- tests ------------------------------------------------------------------

test("sniffImageType reads PNG, JPEG and WebP", () => {
	for (const [type, file] of Object.entries(FILES)) assert.equal(sniffImageType(file), type);
	assert.equal(sniffImageType(new Uint8Array([1, 2, 3, 4])), null);
});

test("Upload_Url -> POST -> Place_Uploaded works for PNG, JPEG and WebP", async () => {
	for (const [type, file] of Object.entries(FILES)) {
		const site = makeSite();
		const u = await issue(site, type, file);
		assert.match(u.uploadUrl, /^https:\/\/site\.example\/_emdash\/api\/plugins\/external-media\/upload\?id=[\w-]+&t=[\w-]{40,}$/);
		assert.equal(u.method, "POST");
		assert.deepEqual(u.headers, { "Content-Type": "application/octet-stream" });
		assert.ok(Date.parse(u.expiresAt) - Date.now() <= 10 * 60 * 1000);

		const posted = await site.post(u.uploadUrl, file);
		assert.equal(posted.status, "uploaded");

		const r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1", alt: "図", source: "https://app.diagrams.net/#Hx" });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.mode, "added");
		assert.equal(r.mimeType, type);
		assert.equal(r.size, file.byteLength);
		assert.equal(site.store.data.cover.id, r.mediaId);
		assert.equal(site.store.media[r.mediaId].alt, "図");
		assert.equal(site.store.kv.get(`source:${r.mediaId}`).value, "https://app.diagrams.net/#Hx");
		assert.ok(site.store.media[r.mediaId].filename.endsWith(`.${type === "image/jpeg" ? "jpg" : type.split("/")[1]}`));
	}
});

test("a draw.io PNG is stored byte for byte", async () => {
	const site = makeSite();
	const file = FILES["image/png"];
	const u = await issue(site, "image/png", file);
	await site.post(u.uploadUrl, file);
	const r = await site.call("import-uploaded", { uploadId: u.uploadId });
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.deepEqual(site.store.bytes.get(r.mediaId), file);
	assert.ok(Buffer.from(site.store.bytes.get(r.mediaId)).includes(Buffer.from("zTXtmxfile")));
	assert.equal(site.store.updates.length, 0, "Import_Uploaded does not change entries");
});

test("overwrite with the same type keeps the media id and stores the bytes unchanged", async () => {
	const site = makeSite({ entryData: { cover: { id: "OLD", provider: "local" } }, media: { OLD: { id: "OLD", mimeType: "image/png", filename: "old.png" } } });
	const file = FILES["image/png"];
	const u = await issue(site, "image/png", file);
	await site.post(u.uploadUrl, file);

	let r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1" });
	assert.equal(r.error, "EXISTS");
	assert.equal(site.store.kv.get(`upload:${u.uploadId}`).value.status, "uploaded", "EXISTS leaves the upload usable");

	r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1", overwrite: true });
	assert.equal(r.ok, true, JSON.stringify(r));
	assert.equal(r.mode, "replaced");
	assert.equal(r.mediaId, "OLD");
	assert.equal(site.store.data.cover.id, "OLD");
	assert.deepEqual(site.store.replaced[0].bytes, file);
	const uploadMedia = site.store.kv.get(`upload:${u.uploadId}`).value.mediaId;
	assert.ok(site.store.deleted.includes(uploadMedia), "the upload's own media item is removed after an in-place replace");
	assert.equal(site.store.kv.get(`upload:${u.uploadId}`).value.status, "used");
});

test("overwrite with another type swaps in the uploaded media", async () => {
	const site = makeSite({ entryData: { cover: { id: "OLD", provider: "local" } }, media: { OLD: { id: "OLD", mimeType: "image/jpeg" } } });
	const file = FILES["image/png"];
	const u = await issue(site, "image/png", file);
	await site.post(u.uploadUrl, file);
	const r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1", overwrite: true });
	assert.equal(r.mode, "swapped");
	assert.equal(r.previousMediaId, "OLD");
	assert.equal(site.store.data.cover.id, r.mediaId);
	assert.equal(site.store.deleted.length, 0);
});

test("insertAt puts an uploaded image block into a Portable Text field", async () => {
	const site = makeSite({ entryData: { body: [{ _key: "b1", _type: "block" }] } });
	const file = FILES["image/webp"];
	const u = await issue(site, "image/webp", file);
	await site.post(u.uploadUrl, file);
	const r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1", insertAt: "end" });
	assert.equal(r.mode, "inserted");
	assert.equal(site.store.data.body[1].asset._ref, r.mediaId);
});

test("the POST rejects a size mismatch, a type mismatch, other body types and a bad token", async () => {
	const site = makeSite();
	const png = FILES["image/png"];

	let u = await issue(site, "image/png", png);
	await rejects(site.post(u.uploadUrl, png.slice(0, png.byteLength - 1)), "SIZE_MISMATCH", 400);
	await rejects(site.post(u.uploadUrl, png), "UPLOAD_URL_USED", 409);
	assert.equal(Object.keys(site.store.media).length, 0);

	u = await site.call("upload-url", { filename: "a.jpg", contentType: "image/jpeg", size: png.byteLength });
	await rejects(site.post(u.uploadUrl, png), "TYPE_MISMATCH", 400);

	u = await issue(site, "image/png", png);
	await rejects(site.post(u.uploadUrl, png, "multipart/form-data; boundary=x"), "UNSUPPORTED_MEDIA_TYPE", 415);
	u = await issue(site, "image/png", png);
	await rejects(site.post(u.uploadUrl, png, null), "UNSUPPORTED_MEDIA_TYPE", 415);

	u = await issue(site, "image/png", png);
	const forged = new URL(u.uploadUrl);
	forged.searchParams.set("t", "x".repeat(43));
	await rejects(site.post(forged.href, png), "INVALID_UPLOAD_URL", 403);
	await rejects(site.post(u.uploadUrl.replace(/id=[^&]+/, "id=nope"), png), "INVALID_UPLOAD_URL", 403);
	// A wrong token does not spend the URL.
	assert.equal((await site.post(u.uploadUrl, png)).status, "uploaded");
	await rejects(site.post(u.uploadUrl, png), "UPLOAD_URL_USED", 409);
	assert.equal(Object.keys(site.store.media).length, 1);
});

test("Place_Uploaded rejects used, foreign, unsent and expired uploads", async () => {
	const site = makeSite();
	const png = FILES["image/png"];

	const u = await issue(site, "image/png", png);
	let r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1" });
	assert.equal(r.error, "NOT_UPLOADED");
	await site.post(u.uploadUrl, png);

	r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1" }, "U2");
	assert.equal(r.error, "UPLOAD_NOT_FOUND", "another user's upload");
	r = await site.call("import-uploaded", { uploadId: u.uploadId }, "U2");
	assert.equal(r.error, "UPLOAD_NOT_FOUND");

	r = await site.call("place-uploaded", { uploadId: u.uploadId, collection: "articles", id: "E1" });
	assert.equal(r.mode, "added");
	r = await site.call("import-uploaded", { uploadId: u.uploadId });
	assert.equal(r.error, "UPLOAD_USED");

	r = await site.call("import-uploaded", { uploadId: "unknown" });
	assert.equal(r.error, "UPLOAD_NOT_FOUND");

	// Expiry: the URL after 10 minutes, the upload after an hour.
	const realNow = Date.now;
	try {
		const late = await issue(site, "image/png", png);
		Date.now = () => realNow() + 11 * 60 * 1000;
		await rejects(site.post(late.uploadUrl, png), "UPLOAD_URL_EXPIRED", 410);
		Date.now = realNow;

		const unplaced = await issue(site, "image/png", png);
		await site.post(unplaced.uploadUrl, png);
		Date.now = () => realNow() + 61 * 60 * 1000;
		r = await site.call("import-uploaded", { uploadId: unplaced.uploadId });
		assert.ok(r.error === "UPLOAD_EXPIRED" || r.error === "UPLOAD_NOT_FOUND", r.error);
	} finally {
		Date.now = realNow;
	}
});

test("expired uploads and their unplaced files are cleaned up", async () => {
	const site = makeSite();
	const png = FILES["image/png"];
	const placed = await issue(site, "image/png", png);
	await site.post(placed.uploadUrl, png);
	const placedResult = await site.call("place-uploaded", { uploadId: placed.uploadId, collection: "articles", id: "E1" });
	const unplaced = await issue(site, "image/png", png);
	await site.post(unplaced.uploadUrl, png);
	const unplacedMedia = site.store.kv.get(`upload:${unplaced.uploadId}`).value.mediaId;
	const unsent = await issue(site, "image/png", png);

	const realNow = Date.now;
	try {
		Date.now = () => realNow() + 2 * 60 * 60 * 1000;
		await issue(site, "image/png", png); // Upload_Url sweeps first
	} finally {
		Date.now = realNow;
	}
	for (const id of [placed.uploadId, unplaced.uploadId, unsent.uploadId]) assert.equal(site.store.kv.has(`upload:${id}`), false, id);
	assert.ok(site.store.deleted.includes(unplacedMedia), "the unplaced file is deleted");
	assert.ok(site.store.media[placedResult.mediaId], "a placed file stays");
});

test("Upload_Url validates its input and needs a user", async () => {
	const site = makeSite();
	let r = await site.call("upload-url", { filename: "a.gif", contentType: "image/gif", size: 10 });
	assert.equal(r.error, "INVALID_INPUT");
	r = await site.call("upload-url", { filename: "noext", contentType: "image/png", size: 10 });
	assert.equal(r.error, "INVALID_INPUT");
	r = await site.call("upload-url", { filename: "a.png", contentType: "image/png", size: 8 * 1024 * 1024 + 1 });
	assert.equal(r.error, "INVALID_INPUT");
	r = await site.call("upload-url", { filename: "a.png", contentType: "image/png", size: 10 }, null);
	assert.equal(r.error, "NO_USER");
});

test("the plugin declares the upload route public and byte-bodied, and the new tools", () => {
	const { plugin } = makeSite();
	assert.equal(plugin.routes.upload.public, true);
	assert.deepEqual(plugin.routes.upload.request, { body: "bytes", maxBytes: 8 * 1024 * 1024, headers: ["content-type"] });
	for (const name of ["Import_From_Url", "Place_From_Url", "Source_Get", "Source_Set", "Upload_Url", "Place_Uploaded", "Import_Uploaded"]) {
		assert.ok(plugin.mcp.tools[name], name);
	}
});
