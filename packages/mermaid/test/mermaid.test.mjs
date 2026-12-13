// Checks rendering and the MCP routes against a mocked plugin context. Run after `pnpm build`.
import assert from "node:assert/strict";
import { test } from "node:test";
const { createPlugin, renderDiagram, check, parseMeta } = await import(new URL("../dist/index.js", import.meta.url).href);

const flow = 'graph TD\n  A["記事を書く"] --> B{"図にする？"}\n  B -->|"する"| C["Mermaidで描く"]\n  B -->|"しない"| D["公開"]\n  C --> D';

test("renders inlineable, scoped SVG", () => {
  const r = renderDiagram(flow, { idPrefix: "m1" });
  assert.equal(r.ok, true);
  assert.equal(r.diagramType, "flowchart");
  assert.ok(r.width > 0 && r.height > 0);
  assert.match(r.svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" id="m1"/);
  assert.doesNotMatch(r.svg, /@import|fonts\.googleapis/);
  assert.match(r.svg, /--bg:var\(--mermaid-bg,Canvas\)/);
  // Every id is prefixed and every reference points at a prefixed id.
  for (const [, id] of r.svg.matchAll(/\sid="([^"]+)"/g)) assert.ok(id === "m1" || id.startsWith("m1-"), id);
  for (const [, ref] of r.svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ref.startsWith("m1-"), ref);
  // Every style rule is scoped to the diagram.
  for (const [, css] of r.svg.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    for (const [, sel] of css.matchAll(/([^{}]+)\{/g)) {
      for (const s of sel.split(",")) assert.ok(s.trim().startsWith("#m1"), `unscoped selector: ${s.trim()}`);
    }
  }
  assert.match(r.svg, /font-family: var\(--mermaid-font, inherit\)/);
});

test("renders every supported type", () => {
  const sources = {
    sequence: "sequenceDiagram\n  利用者->>サイト: 記事を開く\n  サイト-->>利用者: 図入りのページ",
    state: "stateDiagram-v2\n  [*] --> 下書き\n  下書き --> 公開\n  公開 --> [*]",
    class: "classDiagram\n  Animal <|-- Duck",
    er: "erDiagram\n  POST ||--o{ COMMENT : has",
    xychart: 'xychart-beta\n  x-axis ["1月", "2月"]\n  bar [3, 5]',
  };
  for (const [type, code] of Object.entries(sources)) {
    const r = renderDiagram(code);
    assert.equal(r.ok, true, `${type}: ${r.message}`);
    assert.equal(r.diagramType, type);
  }
});

test("escapes labels and attribute values", () => {
  const r = renderDiagram('graph LR\n  A["<script>alert(1)</script>"] -->|"<img src=x onerror=alert(1)>"| B\n  classDef x fill:#f00" onmouseover="alert(1)\n  class A x');
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.svg, /<script|<img|" onmouseover=/);
});

test("reports bad sources", () => {
  assert.equal(renderDiagram("").error, "EMPTY");
  assert.equal(renderDiagram("pie\n  \"a\": 1").error, "UNSUPPORTED_TYPE");
  const fm = renderDiagram("---\ntitle: x\n---\n%% comment\ngraph LR\n  A --> B");
  assert.equal(fm.ok, true, fm.message);
});

test("reads caption and accessibility text from the source", () => {
  const code = '---\ntitle: "公開までの流れ"\n---\ngraph TD\n  accTitle: 公開の流れ\n  accDescr {\n    下書きから\n    公開まで\n  }\n  A["下書き"] --> B["公開"]';
  const meta = parseMeta(code);
  assert.equal(meta.title, "公開までの流れ");
  assert.equal(meta.accTitle, "公開の流れ");
  assert.equal(meta.accDescr, "下書きから 公開まで");
  assert.doesNotMatch(meta.body, /accTitle|accDescr|title:/);
  const r = check(code);
  assert.equal(r.ok, true);
  assert.deepEqual(r.labels, ["下書き", "公開"]);
  assert.equal(r.title, "公開までの流れ");
  assert.equal(parseMeta("sequenceDiagram\n  accDescr: 一行の説明\n  A->>B: hi").accDescr, "一行の説明");
});

test("unquotes XY chart categories", () => {
  const r = check('xychart-beta\n  x-axis ["1月", "2月", 3月]\n  bar [3, 5, 4]');
  assert.deepEqual(r.labels.filter((l) => l.includes("月")), ["1月", "2月", "3月"]);
});

test("check returns ascii and warns on wide diagrams", () => {
  const r = check(flow);
  assert.equal(r.ok, true);
  assert.equal(typeof r.ascii, "string");
  for (const label of ["記事を書く", "図にする？", "Mermaidで描く", "公開", "する", "しない"]) assert.ok(r.labels.includes(label), label);
  const twice = check('graph TD\n  A["同じ"] --> B["別"]\n  C["同じ"] --> B');
  assert.equal(twice.labels.filter((l) => l === "同じ").length, 2);
  const wide = check("graph LR\n" + Array.from({ length: 12 }, (_, i) => `  N${i}["ノード${i}"] --> N${i + 1}["ノード${i + 1}"]`).join("\n"));
  assert.ok(wide.warnings?.[0]?.includes("wide"));
});

function makeCtx(input, data, fields = [{ slug: "body", type: "portableText" }]) {
  const store = { data: structuredClone(data), updates: [] };
  return {
    store,
    ctx: {
      input,
      schema: { getCollection: async (slug) => (slug === "posts" ? { slug, fields } : null) },
      content: {
        get: async (c, id) => (id === "E1" ? { id, status: "published", liveRevisionId: "r1", draftRevisionId: "r1", data: store.data } : null),
        update: async (c, id, d) => { store.updates.push(d); Object.assign(store.data, d); return { id, status: "published" }; },
      },
    },
  };
}

const body = [
  { _type: "block", _key: "p1", children: [{ _type: "span", text: "はじめに" }] },
  { _type: "code", _key: "m1", language: "mermaid", code: "graph LR\n  A --> B" },
  { _type: "block", _key: "p2", children: [{ _type: "span", text: "おわりに" }] },
];

test("Diagram_Place inserts after a block", async () => {
  const place = createPlugin().routes["diagram-place"].handler;
  const t = makeCtx({ collection: "posts", id: "E1", code: flow, insertAfter: "p1" }, { body });
  const r = await place(t.ctx);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.mode, "inserted");
  assert.equal(r.field, "body");
  const blocks = t.store.data.body;
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks[1], { _type: "code", _key: r.blockKey, language: "mermaid", code: flow });
});

test("Diagram_Place updates a code block", async () => {
  const place = createPlugin().routes["diagram-place"].handler;
  const t = makeCtx({ collection: "posts", id: "E1", code: flow, blockKey: "m1" }, { body });
  const r = await place(t.ctx);
  assert.equal(r.mode, "updated");
  assert.deepEqual(t.store.data.body[1], { _type: "code", _key: "m1", language: "mermaid", code: flow });
});

test("Diagram_Place leaves other code blocks alone unless convert", async () => {
  const place = createPlugin().routes["diagram-place"].handler;
  const withJs = [...body, { _type: "code", _key: "js1", language: "javascript", code: "let a = 1;", filename: "a.js" }];
  const t = makeCtx({ collection: "posts", id: "E1", code: flow, blockKey: "js1" }, { body: withJs });
  const r = await place(t.ctx);
  assert.equal(r.error, "NOT_MERMAID");
  assert.equal(t.store.updates.length, 0);
  const t2 = makeCtx({ collection: "posts", id: "E1", code: flow, blockKey: "js1", convert: true }, { body: withJs });
  const r2 = await place(t2.ctx);
  assert.equal(r2.mode, "updated");
  assert.deepEqual(t2.store.data.body[3], { _type: "code", _key: "js1", language: "mermaid", code: flow, filename: "a.js" });
});

test("Diagram_Place refuses bad input without saving", async () => {
  const place = createPlugin().routes["diagram-place"].handler;
  const cases = [
    [{ collection: "posts", id: "E1", code: "pie\n  \"a\": 1", insertAt: "end" }, "UNSUPPORTED_TYPE"],
    [{ collection: "posts", id: "E1", code: flow, blockKey: "p1" }, "BLOCK_NOT_FOUND"],
    [{ collection: "posts", id: "E1", code: flow }, "INVALID_INPUT"],
    [{ collection: "posts", id: "E1", code: flow, insertAt: "end", blockKey: "m1" }, "INVALID_INPUT"],
    [{ collection: "posts", id: "NOPE", code: flow, insertAt: "end" }, "NOT_FOUND"],
  ];
  for (const [input, error] of cases) {
    const t = makeCtx(input, { body });
    const r = await place(t.ctx);
    assert.equal(r.ok, false, JSON.stringify(input));
    if (error) assert.equal(r.error, error);
    assert.equal(t.store.updates.length, 0);
  }
  const two = makeCtx({ collection: "posts", id: "E1", code: flow, insertAt: "end" }, { body }, [
    { slug: "body", type: "portableText" },
    { slug: "summary", type: "portableText" },
  ]);
  const r = await place(two.ctx);
  assert.equal(r.error, "AMBIGUOUS_FIELD");
  assert.deepEqual(r.candidates, ["body", "summary"]);
});

test("plugin definition", () => {
  const plugin = createPlugin();
  assert.equal(plugin.admin?.portableTextBlocks, undefined);
  assert.deepEqual(Object.keys(plugin.mcp?.tools ?? {}).sort(), ["Diagram_Check", "Diagram_Place"]);
  assert.equal(plugin.mcp.tools.Diagram_Place.destructive, true);
  assert.equal(plugin.mcp.tools.Diagram_Check.destructive, false);
});
