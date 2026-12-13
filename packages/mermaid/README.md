# @mosugi/emdash-plugin-mermaid

EmDash native plugin that draws [Mermaid](https://mermaid.js.org/) code
blocks as diagrams, as Notion does. Write a code block, set its language to
`mermaid`, and the page shows the diagram instead of the source. It is drawn
as an inline SVG on the server with
[beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) (no DOM,
runs on Cloudflare Workers, no client-side JavaScript), in colours taken from
the site's CSS custom properties, so diagrams follow light and dark themes.

Nothing new is stored: entries keep an ordinary code block. Without the
plugin, the same block shows as a code block with the source.

MCP tools let Claude check a diagram before saving it and put it into an
entry. The [`mermaid-diagram-to-emdash`](../../claude-plugins/mermaid-diagram-to-emdash)
skill uses them to pick what in an article to draw, write it and place it.

Supported diagram types: flowchart (`graph` / `flowchart`), sequence
(`sequenceDiagram`), state (`stateDiagram-v2`), class (`classDiagram`), ER
(`erDiagram`) and XY charts (`xychart-beta`).

## Install

```sh
pnpm add @mosugi/emdash-plugin-mermaid
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { mermaidPlugin } from "@mosugi/emdash-plugin-mermaid";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [mermaidPlugin()],
    }),
  ],
});
```

The plugin's Astro component replaces the `code` block component in
`<PortableText>` automatically (`componentsEntry`). Code blocks in any other
language are passed to EmDash's own `Code` component and render as before.
After installing or upgrading, approve the plugin's MCP tools again in the
admin if EmDash asks.

A site that passes its own `code` component to `<PortableText components>`
overrides this one. Render `Mermaid` from `@mosugi/emdash-plugin-mermaid/astro`
for `mermaid` blocks there. Only one plugin can provide `code`.

## Writing a diagram

In the editor, add a code block and set its language to `mermaid`. The
caption and the text for screen readers are part of the source, in Mermaid's
own syntax:

````md
```mermaid
---
title: 公開までの流れ
---
graph TD
  accTitle: 記事の公開フロー
  accDescr: 下書きをプレビューで確認してから公開する
  A["下書き"] --> B["プレビュー"] --> C["公開"]
```
````

| Source | Rendered as |
| --- | --- |
| front matter `title:` | `<figcaption>` |
| `accTitle:` | the SVG's `aria-label` (falls back to the title) |
| `accDescr:` or `accDescr { … }` | `<desc>`, referenced by `aria-describedby` |

These lines are removed before drawing (beautiful-mermaid would otherwise
draw them as nodes).

## Rendering

A `mermaid` block renders as

```html
<figure class="emdash-mermaid" data-diagram-type="flowchart">
  <div class="emdash-mermaid__canvas"><svg role="img" aria-label="…">…</svg></div>
  <figcaption>…</figcaption>
</figure>
```

The SVG is made safe to inline: its styles are scoped to the diagram, its ids
are prefixed per block, Google Fonts imports are removed (text uses the page's
font), and its width and height scale down to the column. Rendered SVGs are
cached in memory per isolate. A source that cannot be drawn falls back to the
ordinary code block.

### Theming

Set any of these on the page (e.g. in `:root` or `.prose`). Unset ones fall
back as shown; the enrichment colours otherwise derive from `bg` and `fg`.

| Property | Default | Used for |
| --- | --- | --- |
| `--mermaid-bg` | `Canvas` | Background the other colours are mixed with |
| `--mermaid-fg` | `CanvasText` | Text, and the base of lines and fills |
| `--mermaid-accent` | from fg | Arrow heads, chart series |
| `--mermaid-line` | from fg | Edges and connectors |
| `--mermaid-muted` | from fg | Edge labels, secondary text |
| `--mermaid-surface` | from fg | Node fill |
| `--mermaid-border` | from fg | Node stroke |
| `--mermaid-font` | `inherit` | Text |
| `--mermaid-mono-font` | `ui-monospace, …` | Class and ER attributes |

`Canvas` / `CanvasText` follow `color-scheme`, so a site that switches
`color-scheme` for dark mode gets dark diagrams with no extra CSS. Use
`light-dark()` in the properties for anything more specific.

## MCP tools

- **`mermaid__Diagram_Check`** `{ code }`: renders without saving. Returns
  `diagramType`, `width`, `height`, `title`, `accTitle`, `accDescr`, `labels`
  (every text drawn, in order, repeats kept), `ascii` (a plain-text drawing of
  the layout) and `warnings` (e.g. wider than 720px, which gets small on
  phones), or `UNSUPPORTED_TYPE`. The parser skips lines it cannot read rather
  than failing, so `labels` is how to tell that every node and message made it
  in.
- **`mermaid__Diagram_Place`** `{ collection, id, field?, code, blockKey | insertAfter | insertAt, convert? }`:
  inserts a code block `{ _type: "code", language: "mermaid", code }`
  (`insertAfter` a block's `_key`, or `insertAt` `start` / `end`) or changes
  the mermaid code block with `blockKey`. A code block in another language is
  left alone (`NOT_MERMAID`) unless `convert: true`. The source is rendered first and nothing is
  saved if it fails. Works on the entry's draft revision, so published entries
  get a draft change. Needs `content:edit_any`.

## Notes

- beautiful-mermaid and its layout engine (elkjs) add about 1.5 MB minified
  (about 470 KB gzipped) to the Worker bundle. Tested on workerd with and
  without `nodejs_compat`; a diagram takes some milliseconds to draw once the
  engine has started, and repeated renders are served from the cache.
- Only the diagram types above are drawn; pie, gantt, mindmap, timeline and
  others fall back to the code block.
- `style`, `classDef` and `%%{init}%%` colours are drawn as written and do not
  follow dark mode; leave colours to the theme.

## License

MIT
