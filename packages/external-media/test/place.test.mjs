// Checks Place_From_Url and Source_Get against a mocked plugin context. Run after `pnpm build`.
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
const place = plugin.routes["place-image"].handler;
const sget = plugin.routes["source-get"].handler;
const url = "https://export-download.canva.com/x.png";
const two = [{ slug: "cover", type: "image" }, { slug: "thumb", type: "image" }, { slug: "body", type: "portableText" }];
const one = [{ slug: "cover", type: "image" }, { slug: "body", type: "portableText" }];

// ambiguous field
let r = await place(makeCtx({ url, collection: "articles", id: "E1" }, { entryData: {}, fields: two }).ctx);
assert.equal(r.error, "AMBIGUOUS_FIELD"); assert.deepEqual(r.candidates, ["cover", "thumb"]);
// inferred field, empty -> added
let t = makeCtx({ url, collection: "articles", id: "E1", source: "https://www.canva.com/design/DAAAAAAAAAA/edit" }, { entryData: {}, fields: one });
r = await place(t.ctx); assert.equal(r.mode, "added"); assert.equal(r.field, "cover"); assert.equal(t.store.data.cover.id, "M1");
// existing without overwrite -> EXISTS, no change
t = makeCtx({ url, collection: "articles", id: "E1" }, { entryData: { cover: { id: "OLD", provider: "local" } }, fields: one, media: { OLD: { id: "OLD", mimeType: "image/jpeg" } } });
r = await place(t.ctx); assert.equal(r.error, "EXISTS"); assert.equal(r.current.mediaId, "OLD"); assert.equal(t.store.updates.length, 0);
// overwrite, different type, no SELF -> swapped
r = await place(makeCtx({ url, collection: "articles", id: "E1", overwrite: true }, { entryData: { cover: { id: "OLD", provider: "local" } }, fields: one, media: { OLD: { id: "OLD", mimeType: "image/jpeg" } } }).ctx);
assert.equal(r.mode, "swapped"); assert.equal(r.previousMediaId, "OLD"); assert.ok(r.warnings[0].includes("image/png"));
// insert after block
t = makeCtx({ url, collection: "articles", id: "E1", insertAfter: "b1", alt: "a" }, { entryData: { body: [{ _key: "b1", _type: "block" }, { _key: "b2", _type: "block" }] }, fields: one });
r = await place(t.ctx); assert.equal(r.mode, "inserted"); assert.equal(r.field, "body");
assert.deepEqual(t.store.data.body.map((b) => b._type), ["block", "image", "block"]); assert.equal(t.store.data.body[1]._key, r.blockKey);
// insert at end of empty body
t = makeCtx({ url, collection: "articles", id: "E1", insertAt: "end" }, { entryData: {}, fields: one });
r = await place(t.ctx); assert.equal(r.mode, "inserted"); assert.equal(t.store.data.body.length, 1);
// bad insertAfter key -> no download/update
t = makeCtx({ url, collection: "articles", id: "E1", insertAfter: "zz" }, { entryData: { body: [] }, fields: one });
r = await place(t.ctx); assert.equal(r.error, "BLOCK_NOT_FOUND"); assert.equal(t.store.updates.length, 0);
// two targets
r = await place(makeCtx({ url, collection: "articles", id: "E1", blockKey: "a", insertAt: "end" }, { entryData: {}, fields: one }).ctx);
assert.equal(r.error, "INVALID_INPUT");
// wrong field type
r = await place(makeCtx({ url, collection: "articles", id: "E1", field: "body" }, { entryData: {}, fields: one }).ctx);
assert.equal(r.error, "INVALID_FIELD"); assert.deepEqual(r.candidates, ["cover"]);
// missing collection
r = await place(makeCtx({ url, id: "E1" }, { entryData: {}, fields: one }).ctx); assert.equal(r.error, "INVALID_INPUT");
// source-get with inferred field
t = makeCtx({ collection: "articles", id: "E1" }, { entryData: { cover: { id: "OLD", provider: "local" } }, fields: one });
t.store.kv.set("source:OLD", "https://www.canva.com/design/DAAAAAAAAAA/edit");
r = await sget(t.ctx); assert.equal(r.mediaId, "OLD"); assert.ok(r.source.includes("canva"));
console.log("place: ok");
{
  const calls = [];
  const self = { fetch: async (req) => { calls.push(`${req.method} ${new URL(req.url).pathname}`);
    if (req.method === "PUT") return Response.json({ success: true, data: { item: { storageKey: "k2" } } });
    return Response.json({ success: true, data: { items: [], coverage: { status: "complete" } } }); } };
  const p2 = createPlugin({}, { selfFetcher: self });
  const t = makeCtx({ url, collection: "articles", id: "E1", overwrite: true }, { entryData: { cover: { id: "OLD", provider: "local" } }, fields: one, media: { OLD: { id: "OLD", mimeType: "image/png" } } });
  const r = await p2.routes["place-image"].handler(t.ctx);
  assert.equal(r.mode, "replaced"); assert.equal(r.mediaId, "OLD"); assert.equal(r.width, 100);
  assert.ok(calls.includes("PUT /_emdash/api/media/OLD/replace"));
  console.log("place in place: ok");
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
  // Without SELF the image stays in the Main library with a warning; placement still succeeds.
  const t4 = makeCtx({ url, collection: "articles", id: "E1" }, { entryData: {}, fields: one });
  const r4 = await createPlugin({}, { selfFetcher: null }).routes["place-image"].handler(t4.ctx);
  assert.equal(r4.mode, "added"); assert.equal(r4.folderId, undefined); assert.ok(r4.warnings[0].includes("Main library"));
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
