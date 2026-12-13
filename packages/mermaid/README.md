# @mosugi/emdash-plugin-mermaid

EmDash native plugin for diagrams written in [Mermaid](https://mermaid.js.org/).
Entries keep the diagram as text in a Portable Text block; the page draws it as
an inline SVG on the server with
[beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) (no DOM,
runs on Cloudflare Workers, no client-side JavaScript). Colours come from the
site's CSS custom properties, so diagrams follow light and dark themes.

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

The block's Astro component is registered with `<PortableText>` automatically
(`componentsEntry`). After installing or upgrading, approve the plugin's MCP
tools again in the admin if EmDash asks.

## Editor block

「図解（Mermaid）」 in the editor's / menu (category Media) opens a form with:

| Field | Key | |
| --- | --- | --- |
| キャプション | `caption` | Shown under the diagram as `<figcaption>`. Optional. |
| Mermaid | `code` | The Mermaid source. |
| 図の説明 | `alt` | What the diagram shows, used as the SVG's `aria-label`. |

Stored as `{ "_type": "mermaid", "_key": "…", "caption": "…", "code": "…", "alt": "…" }`.

## Rendering

The component outputs

```html
<figure class="emdash-mermaid" data-diagram-type="flowchart">
  <div class="emdash-mermaid__canvas"><svg role="img" aria-label="…">…</svg></div>
  <figcaption>…</figcaption>
</figure>
```

The SVG is made safe to inline: its styles are scoped to the diagram, its ids
are prefixed per block, Google Fonts imports are removed (text uses the page's
font), and its width and height scale down to the column. Rendered SVGs are
cached in memory per isolate. A source that cannot be drawn is shown as a
`<pre><code class="language-mermaid">` block instead.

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

- **`mermaid__Diagram_Check`** `{ code }` — renders without saving. Returns
  `diagramType`, `width`, `height`, `labels` (every text drawn, in order, repeats kept),
  `ascii` (a plain-text drawing of the layout) and `warnings` (e.g. wider than
  720px, which gets small on phones), or `UNSUPPORTED_TYPE`. The parser skips
  lines it cannot read rather than failing, so `labels` is how to tell that
  every node and message made it in.
- **`mermaid__Diagram_Place`** `{ collection, id, field?, code, caption?, alt?, blockKey | insertAfter | insertAt }`
  — inserts a diagram block (`insertAfter` a block's `_key`, or `insertAt`
  `start` / `end`) or changes the one with `blockKey` (its caption and alt are
  kept unless given). The source is rendered first and nothing is saved if it
  fails. Works on the entry's draft revision, so published entries get a draft
  change. Needs `content:edit_any`.

## Notes

- beautiful-mermaid and its layout engine (elkjs) add about 1.5 MB minified
  (about 470 KB gzipped) to the Worker bundle. Tested on workerd with and
  without `nodejs_compat`; a diagram takes some milliseconds to draw once the
  engine has started, and repeated renders are served from the cache.
- Only the diagram types above are drawn; pie, gantt, mindmap, timeline and
  others are not supported by the renderer.
- `style`, `classDef` and `%%{init}%%` colours are drawn as written and do not
  follow dark mode; leave colours to the theme.

## License

MIT
