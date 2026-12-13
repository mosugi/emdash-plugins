// Checks Place_Media, Replace_Media, Import_From_Url and Source_Get against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
const { createPlugin } = await import(new URL("../dist/index.js", import.meta.url).href);

const png = new Uint8Array(24); png.set([0x89,0x50,0x4e,0x47]); new DataView(png.buffer).setUint32(16, 100); new DataView(png.buffer).setUint32(20, 50);
function makeCtx(input, { entryData, fields, media = {} }) {
  const store = { data: structuredClone(entryData), updates: [], media: structuredClone(media), kv: new Map() };
  let n = 0;
  const ctx = {
    input,
    request: new Request("https://site.example/_emdash/api/x", { headers: { authorization: "Bearer t" } }),
    log: { info() {}, warn() {} },
    kv: { get: async (k) => store.kv.get(k), set: async (k, v) => store.kv.set(k, v), delete: async (k) => store.kv.delete(k), list: async () => [] },
    http: { fetch: async () => new Response(png, { headers: { "content-type": input.__type ?? "image/png" } }) },
    schema: { getCollection: async (slug) => (slug === "articles" ? { slug, fields } : null), listCollections: async () => [] },
    content: {
      get: async (c, id) => (id === "E1" ? { id, status: "draft", data: store.data } : null),
      update: async (c, id, data) => { store.updates.push(data); Object.assign(store.data, data); return { id, status: "draft" }; },
      list: async () => ({ items: [], hasMore: false }),
    },
    media: {
      get: async (id) => store.media[id] ?? null,
      upload: async (filename, mimeType) => { const id = `M${++n}`; store.media[id] = { id, filename, mimeType, url: `/m/${id}` }; return { mediaId: id, storageKey: id, url: `/m/${id}` }; },
      updateMetadata: async () => {},
    },
  };
  return { ctx, store };
}
const plugin = createPlugin({}, { selfFetcher: null });
const placeMedia = plugin.routes["place-media"].handler;
const sget = plugin.routes["source-get"].handler;
const url = "https://export-download.canva.com/x.png";
const two = [{ slug: "cover", type: "image" }, { slug: "body", type: "portableText" }, { slug: "notes", type: "portableText" }];
const one = [{ slug: "cover", type: "image" }, { slug: "body", type: "portableText" }];
const M = { M9: { id: "M9", mimeType: "image/png", url: "/m/M9", alt: "a", width: 100, height: 50 } };

// Place_Media: ambiguous body field
let r = await placeMedia(makeCtx({ mediaId: "M9", collection: "articles", id: "E1", insertAt: "end" }, { entryData: {}, fields: two, media: M }).ctx);
assert.equal(r.error, "AMBIGUOUS_FIELD"); assert.deepEqual(r.candidates, ["body", "notes"]);
// insert after a block, with the media's size and alt
let t = makeCtx({ mediaId: "M9", collection: "articles", id: "E1", insertAfter: "b1" }, { entryData: { body: [{ _key: "b1", _type: "block" }, { _key: "b2", _type: "block" }] }, fields: one, media: M });
r = await placeMedia(t.ctx); assert.equal(r.mode, "inserted"); assert.equal(r.field, "body");
assert.deepEqual(t.store.data.body.map((b) => b._type), ["block", "image", "block"]);
assert.deepEqual(t.store.data.body[1], { _key: r.blockKey, _type: "image", asset: { _ref: "M9", url: "/m/M9" }, alt: "a", width: 100, height: 50 });
// insert at the end of an empty body
t = makeCtx({ mediaId: "M9", collection: "articles", id: "E1", insertAt: "end" }, { entryData: {}, fields: one, media: M });
r = await placeMedia(t.ctx); assert.equal(r.mode, "inserted"); assert.equal(t.store.data.body.length, 1);
// repoint an image block, keeping its other settings
t = makeCtx({ mediaId: "M9", collection: "articles", id: "E1", blockKey: "i1" }, { entryData: { body: [{ _key: "i1", _type: "image", asset: { _ref: "OLD" }, align: "wide", width: 1 }] }, fields: one, media: M });
r = await placeMedia(t.ctx); assert.equal(r.mode, "set"); assert.equal(r.previousMediaId, "OLD");
assert.equal(t.store.data.body[0].asset._ref, "M9"); assert.equal(t.store.data.body[0].align, "wide"); assert.equal(t.store.data.body[0].width, 100);
// a non-image block for blockKey, a bad insertAfter key, no target, two targets, unknown media: nothing saved
for (const [input, error] of [
  [{ blockKey: "b1" }, "BLOCK_NOT_FOUND"],
  [{ insertAfter: "zz" }, "BLOCK_NOT_FOUND"],
  [{}, "INVALID_INPUT"],
  [{ blockKey: "i1", insertAt: "end" }, "INVALID_INPUT"],
  [{ insertAt: "end", mediaId: "NOPE" }, "NOT_FOUND"],
]) {
  t = makeCtx({ mediaId: "M9", collection: "articles", id: "E1", ...input }, { entryData: { body: [{ _key: "b1", _type: "block" }] }, fields: one, media: M });
  r = await placeMedia(t.ctx); assert.equal(r.error, error, JSON.stringify(input)); assert.equal(t.store.updates.length, 0);
}
// wrong field type
r = await placeMedia(makeCtx({ mediaId: "M9", collection: "articles", id: "E1", field: "cover", insertAt: "end" }, { entryData: {}, fields: one, media: M }).ctx);
assert.equal(r.error, "INVALID_FIELD"); assert.deepEqual(r.candidates, ["body"]);
// The URL placement tools are gone; image fields are set with content_update.
assert.equal(plugin.routes["place-image"], undefined); assert.equal(plugin.mcp.tools.Place_From_Url, undefined);
// source-get with inferred field
t = makeCtx({ collection: "articles", id: "E1" }, { entryData: { cover: { id: "OLD", provider: "local" } }, fields: one });
t.store.kv.set("source:OLD", "https://www.canva.com/design/DAAAAAAAAAA/edit");
r = await sget(t.ctx); assert.equal(r.mediaId, "OLD"); assert.ok(r.source.includes("canva"));
console.log("place: ok");
{
  // Replace_Media from a URL: same id, copies refreshed in the entries the usage index lists.
  const calls = [];
  const self = { fetch: async (req) => { calls.push(`${req.method} ${new URL(req.url).pathname}`);
    if (req.method === "PUT") return Response.json({ success: true, data: { item: { storageKey: "k2" } } });
    return Response.json({ success: true, data: { items: [{ collection: "articles", contentId: "E1" }], coverage: { status: "complete" } } }); } };
  const p2 = createPlugin({}, { selfFetcher: self });
  const t = makeCtx({ mediaId: "OLD", url, source: "https://www.canva.com/design/DABBBBBBBBB/edit" }, { entryData: { cover: { id: "OLD", provider: "local", width: 1 } }, fields: one, media: { OLD: { id: "OLD", mimeType: "image/png", width: 100, height: 50 } } });
  let r = await p2.routes["replace-media"].handler(t.ctx);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.mediaId, "OLD"); assert.equal(r.width, 100); assert.equal(r.usageLookup, "index");
  assert.deepEqual(r.copiesUpdated, [{ collection: "articles", id: "E1" }]); assert.equal(t.store.data.cover.width, 100);
  assert.equal(t.store.kv.get("source:OLD"), "https://www.canva.com/design/DABBBBBBBBB/edit");
  assert.ok(calls.includes("PUT /_emdash/api/media/OLD/replace"));
  // Another type: refused before anything changes.
  const t2 = makeCtx({ mediaId: "OLD", url }, { entryData: {}, fields: one, media: { OLD: { id: "OLD", mimeType: "image/jpeg" } } });
  r = await p2.routes["replace-media"].handler(t2.ctx); assert.equal(r.error, "TYPE_MISMATCH"); assert.ok(r.message.includes("Import"));
  // Not replaceable, missing media, url and uploadId both or neither, no SELF.
  r = await p2.routes["replace-media"].handler(makeCtx({ mediaId: "G", url }, { entryData: {}, fields: one, media: { G: { id: "G", mimeType: "image/gif" } } }).ctx); assert.equal(r.error, "NOT_REPLACEABLE");
  r = await p2.routes["replace-media"].handler(makeCtx({ mediaId: "X", url }, { entryData: {}, fields: one }).ctx); assert.equal(r.error, "NOT_FOUND");
  r = await p2.routes["replace-media"].handler(makeCtx({ mediaId: "OLD", url, uploadId: "u" }, { entryData: {}, fields: one }).ctx); assert.equal(r.error, "INVALID_INPUT");
  r = await p2.routes["replace-media"].handler(makeCtx({ mediaId: "OLD" }, { entryData: {}, fields: one }).ctx); assert.equal(r.error, "INVALID_INPUT");
  r = await createPlugin({}, { selfFetcher: null }).routes["replace-media"].handler(makeCtx({ mediaId: "OLD", url }, { entryData: {}, fields: one, media: { OLD: { id: "OLD", mimeType: "image/png" } } }).ctx);
  assert.equal(r.error, "REPLACE_UNAVAILABLE");
  console.log("replace in place: ok");
}
{
  // New images are filed in the folder, created when missing.
  const calls = [];
  const self = { fetch: async (req) => { const u = new URL(req.url); calls.push(`${req.method} ${u.pathname}`);
    if (req.method === "GET" && u.pathname.endsWith("/folders")) return Response.json({ success: true, data: { items: [{ id: "F0", name: "外部メディア (old)" }] } });
    if (req.method === "POST") { assert.deepEqual(await req.json(), { name: "Canva" }); return Response.json({ success: true, data: { item: { id: "F1", name: "Canva" } } }, { status: 201 }); }
    if (req.method === "PUT") { assert.deepEqual(await req.json(), { folderId: "F1" }); return Response.json({ success: true, data: { item: {} } }); }
    return new Response("no", { status: 404 }); } };
  const p3 = createPlugin({ folder: "Canva" }, { selfFetcher: self });
  const t = makeCtx({ url }, { entryData: {}, fields: one });
  const r = await p3.routes["import-from-url"].handler(t.ctx);
  assert.equal(r.ok, true); assert.equal(r.folderId, "F1"); assert.equal(r.folder, "Canva"); assert.equal(r.warnings, undefined);
  assert.deepEqual(calls, ["GET /_emdash/api/media/folders", "POST /_emdash/api/media/folders", "PUT /_emdash/api/media/M1"]);
  // Existing folder is reused.
  const reuse = { fetch: async (req) => req.method === "GET"
    ? Response.json({ success: true, data: { items: [{ id: "F9", name: "外部メディア" }] } })
    : Response.json({ success: true, data: { item: {} } }) };
  const r2 = await createPlugin({}, { selfFetcher: reuse }).routes["import-from-url"].handler(makeCtx({ url }, { entryData: {}, fields: one }).ctx);
  assert.equal(r2.folderId, "F9"); assert.equal(r2.folder, "外部メディア");
  // Without SELF the image stays in the Main library with a warning; the import still succeeds.
  const r4 = await createPlugin({}, { selfFetcher: null }).routes["import-from-url"].handler(makeCtx({ url }, { entryData: {}, fields: one }).ctx);
  assert.equal(r4.ok, true); assert.equal(r4.folderId, undefined); assert.ok(r4.warnings[0].includes("Main library"));
  // folder: false keeps the Main library silently.
  const r5 = await createPlugin({ folder: false }, { selfFetcher: null }).routes["import-from-url"].handler(makeCtx({ url }, { entryData: {}, fields: one }).ctx);
  assert.equal(r5.warnings, undefined);
  // No admin page any more; the editor panel stays.
  assert.equal(p3.admin.pages?.length ?? 0, 0); assert.equal(p3.routes.admin, undefined); assert.equal(p3.admin.editorPanels.length, 1);
  console.log("folder: ok");
}
{
  // A create conflict (another request made the folder first) reuses that folder.
  let lists = 0;
  const self = { fetch: async (req) => {
    if (req.method === "GET") return Response.json({ success: true, data: { items: lists++ ? [{ id: "F7", name: "外部メディア" }] : [] } });
    if (req.method === "POST") return Response.json({ success: false, error: { code: "CONFLICT", message: "exists" } }, { status: 409 });
    return Response.json({ success: true, data: { item: {} } }); } };
  const r = await createPlugin({}, { selfFetcher: self }).routes["import-from-url"].handler(makeCtx({ url }, { entryData: {}, fields: one }).ctx);
  assert.equal(r.folderId, "F7"); assert.equal(r.warnings, undefined);
  console.log("folder conflict: ok");
}
