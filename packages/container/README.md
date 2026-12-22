# @mosugi/emdash-plugin-container

EmDash native plugin that lays out parts of a Portable Text body as sections:
cards, numbered steps, a FAQ accordion, image and text, note and warning
callouts, a call to action, tabs, badges, a profile, a testimonial and stats.
It is a small shadcn/ui-like component collection, rebuilt in Astro and CSS
and drawn with the site's own design tokens. Everything is rendered on the
server; tabs and the accordion work without JavaScript.

A range of ordinary body blocks is wrapped between two marker blocks,
「パーツ（ここから）」 and 「パーツ（ここまで）」. The text inside stays normal
headings, paragraphs and lists, edited in place in the admin and in the
site's edit mode. Nothing new is added to the content model: no block types,
fields or collections. Without the plugin the markers render nothing and the
text shows as plain body text.

The editor UI and sample text are in Japanese.

## Install

```sh
pnpm add @mosugi/emdash-plugin-container
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { containerIntegration, containerPlugin } from "@mosugi/emdash-plugin-container";

export default defineConfig({
  integrations: [
    // Lays out the ranges. Register it next to emdash().
    containerIntegration(),
    emdash({
      // Marker blocks and the admin page 「パーツ一覧」.
      plugins: [containerPlugin()],
    }),
  ],
});
```

`containerIntegration()` points every `import { PortableText } from "emdash/ui"`
in the site at the plugin's wrapper at build time, so page and layout files
are not edited. Keep rendering bodies through that import.

## Using it

1. Open the admin page 「パーツ一覧」 (`/_emdash/admin/plugins/parts`). It
   lists every part with a description and a preview image.
2. Press 「取り込む」 on the parts you want. Each becomes a user section
   (`parts-<id>`, source `import`) holding the markers and sample text, with
   its preview image added to the media library (deduplicated).
3. In the editor, insert it with `/` → Section and rewrite the sample text.

「最新の雛形で更新」 refreshes an imported section after the plugin's
templates change. Bodies that already use it are not touched.

| Section id | Looks like |
| --- | --- |
| `cards` | One card per heading (two columns for 2 or 4 cards, three otherwise) |
| `steps` | Numbered steps, one per heading |
| `faq` | Each heading is a question; the text below opens and closes |
| `media` / `media-end` | The first image beside the rest of the text (image left / right) |
| `note` / `warning` | The whole range in a box (warning has a red rule) |
| `cta` | A centred box for a short message and a button |
| `tabs` | Each heading is a tab showing the text below it |
| `badges` | List items as small labels in a row |
| `profile` | The first image as a round avatar beside a name and a blurb |
| `quote` | A testimonial; the last paragraph is the speaker |
| `stats` | Headings as large numbers with a caption below |

### How a range is read

- A range runs from `part-start` to `part-end`. If the end is missing, it
  stops at the first heading at or above the level of the heading it sits
  under (h2 if there is none), so a forgotten end never takes the rest of
  the body.
- Cards, steps, FAQ, tabs and stats split the range at its first heading's
  level; deeper headings stay inside the item. Blocks before the first
  heading are shown above the items.
- Ranges do not nest. An empty range renders nothing. An unknown section id
  (for example, one not deployed yet) renders as `note`.
- Headings inside a range are still real headings, so they appear in a
  table of contents.

### Writing bodies as Markdown (MCP)

With EmDash's MCP server, a body can be written as Markdown. A marker is one
line:

```md
<!--ec:block {"_type":"part-start","_key":"s1","section":"cards"} -->
### Feature 1
A sentence or two.
### Feature 2
A sentence or two.
<!--ec:block {"_type":"part-end","_key":"e1"} -->
```

`section` is a section id from the table above; `_key` must be unique in the
body.

## Matching the site's design

Parts render inside `.part-ui` and take their colours, radius, shadow,
spacing and type from `--part-*` custom properties (`src/lib/ui.css`). Each
one defaults to a common design token with a fallback value, for example
`--part-fg: var(--color-text, #31302e)` and `--part-gap: var(--spacing-4, 1rem)`,
so a site that defines those tokens is followed automatically, including
dark mode. Override any `--part-*` property on `.part-ui` to change it.

## Options

```js
containerIntegration({
  // The development-only preview page loads these, so preview images match
  // the site.
  catalog: {
    styles: ["src/styles/theme.css"], // site stylesheets, relative to the project root
    contentClass: "prose",            // class around each preview (the body-text class)
    fonts: ["--font-body"],           // astro:assets font CSS variables to load
  },
});
```

## Adding a section

1. Add one `.astro` to `src/sections/`. It receives `blocks` (the range),
   `pt` (the page's PortableText props) and the entry's `props`, and renders
   text through `src/lib/Blocks.astro`. Use `splitByHeading` from
   `src/lib/group.ts` to split by heading. Use the `--part-*` properties and
   the `part-card`, `part-stack`, `part-intro`, `part-short` and
   `part-plain-list` classes rather than literal values.
2. Add one entry to `SECTIONS` in `src/sections/index.ts`: `id`, name,
   description, component file name, template (built with
   `src/lib/template.ts`) and optional `props`. The markers' options, the
   admin page and the edit-mode labels are generated from it. Variations are
   separate entries sharing a component (`media` / `media-end`).
3. Add `src/sections/previews/<id>.png`. With a site using the workspace copy
   of this package running in `astro dev`, run
   `node packages/container/scripts/previews.cjs [http://127.0.0.1:4321]`.
   It needs Playwright, which is not a dependency; run it where Playwright is
   installed. Without an image the part still works but shows no preview.

Never rename a section `id` (stored in bodies and in the imported user
section's slug), the marker types `part-start` / `part-end` or the `section`
field.

## Notes

- The plugin id is `parts`, which names the admin page URL.
- `src/lib/media-redirect.ts` works around EmDash 1.5 building section
  preview URLs as `/_emdash/media/<key>` (files are served at
  `/_emdash/api/media/file/<key>`). It goes once EmDash fixes that.
- In edit mode, markers are relabelled with the part's name using EmDash's
  placeholder markup, which is not documented. If it changes, the default
  label comes back.
- The admin page uses the admin's own API helpers from `@emdash-cms/admin`,
  which EmDash provides to plugin admin code. Imports run in the browser as
  the signed-in user.
- The runtime, site components and admin page ship as source (`.ts`,
  `.astro`, `.jsx`) and are compiled by the site's Vite; only the descriptor
  and the integration are prebuilt.

## License

MIT
