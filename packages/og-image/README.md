# @mosugi/emdash-plugin-og-image

EmDash native plugin that gives every entry without an image a default Open
Graph image: a 1200×630 card with the entry title and the site name, rendered
on the server with [Satori](https://github.com/vercel/satori) and resvg
(`@cf-wasm/og`, WebAssembly on Cloudflare Workers).

The card can be matched to the site's design: two layouts, colours read
straight from the site's CSS custom properties, corner radii, fonts, weights,
tracking, phrase-based line breaking for Japanese titles and an optional date.
An admin-only preview route shows the result for any title before it goes live.

## Install

```sh
pnpm add @mosugi/emdash-plugin-og-image
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { ogImagePlugin } from "@mosugi/emdash-plugin-og-image";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [
        ogImagePlugin(),
        // or: ogImagePlugin({ collections: ["posts", "pages"], theme: { brand: "#0f766e" } })
      ],
    }),
  ],
});
```

No template change is needed as long as the layout renders `<EmDashHead>` with
a `content` reference in the page context (the EmDash blog template does).

## How it works

- **`page:metadata` hook.** On a content page in one of `collections` whose
  page context has no image (no SEO panel image and no `image` passed by the
  template, e.g. a featured image), it adds `og:image`, `og:image:width`,
  `og:image:height`, `og:image:alt`, `twitter:image` and
  `twitter:card=summary_large_image`. Pages with their own image are left
  alone. Plugin metadata takes precedence over the site-wide default OG image
  in site settings, so the generated card replaces that default on these pages.
- **Public route** `GET /_emdash/api/plugins/og-image/image?collection=…&id=…&v=…`
  returns the PNG. Only published entries are rendered; the title and site
  name come from the database and settings, never from the query string.
  `v` is a hash of the title, so the URL changes when the title does.
- **Fonts** are fetched from Google Fonts per image, subset to the characters
  on the card, so Japanese titles stay small to download.
- **Caching.** Responses carry `Cache-Control: public, max-age=86400,
  stale-while-revalidate=604800`, and rendered PNGs are kept in the Workers
  Cache API (`caches.default`) keyed by the URL.

## Matching the site's design

```js
// astro.config.mjs
import { readFileSync } from "node:fs";
import { ogImagePlugin, themeFromCss } from "@mosugi/emdash-plugin-og-image";

const css = ["src/styles/tokens.css", "src/styles/theme.css"].map((file) => readFileSync(file, "utf8"));

ogImagePlugin({
  layout: "frame",
  theme: themeFromCss(css),
  fontFamily: "Zen Kaku Gothic New",
  monoFontFamily: "Geist Mono",
  shape: { markRadius: 16 },
  typography: { lineHeight: 1.6, letterSpacing: 0.04, maxTitleSize: 64 },
  date: { locale: "ja-JP" },
});
```

- **Layouts.** `card` (default) is a rounded card on a tinted canvas.
  `frame` draws the EmDash templates' frame: two vertical hairline rails, a
  ruled band at the bottom holding the site name and host, and crosshairs
  where the rule meets the rails.
- **`themeFromCss(sheets, { scheme, tokens })`** reads the colours from CSS
  custom properties at build time. Later sheets win, `light-dark()` resolves
  to the `scheme` side (default light) and `var()` is followed. It looks for
  the EmDash template token names (`--color-bg`, `--color-surface`,
  `--color-border`, `--color-border-strong`, `--color-text`,
  `--color-text-secondary`, `--color-brand`, `--color-on-brand`); an
  `--og-*` property (`--og-background`, `--og-text`, …) takes precedence, and
  `tokens` maps any theme colour to other property names. Values Satori
  cannot draw (`color-mix()`, `calc()`) are skipped and fall back to the
  defaults. Spread the result to override single colours:
  `theme: { ...themeFromCss(css), background: "#fafaf9" }`.
- **Phrase breaking.** Satori breaks CJK text between any two characters, so a
  title can wrap inside a word. With `typography.phraseBreak` (on by default)
  the title is split into phrases with `Intl.Segmenter` (a word plus the
  particles and okurigana after it; brackets kept with their contents) and
  lines break only between phrases. Titles are cut after three lines.
- **Preview.** `GET /_emdash/api/plugins/og-image/preview?title=…` renders the
  card for any title, and `?collection=posts&id=…` for an entry, drafts
  included. It needs a signed-in user with `plugins:manage` and is never
  cached. `ogImagePreviewPath()` builds the URL.

## Using the image as a featured image fallback

`ogImagePath(collection, id, title)` returns the site-relative URL of the
generated image, so templates can show it where an entry has no featured
image (the same image as `og:image`):

```astro
---
import { ogImagePath } from "@mosugi/emdash-plugin-og-image";
---
{post.data.featured_image
  ? <Image image={post.data.featured_image} />
  : <img src={ogImagePath("posts", post.data.id, post.data.title)} width="1200" height="630" alt="" />}
```

`id` is the database id (`entry.data.id`), not the slug. The card is text, so
`object-fit: contain` keeps it whole in boxes of other aspect ratios.

## Options

| Option | Default | |
| --- | --- | --- |
| `collections` | `["posts"]` | Collections that get a generated image. |
| `titleField` | `"title"` | Field holding the title. The SEO title is used first when set. |
| `siteName` | site title from settings | Name shown on the card. Left out when empty. |
| `fontFamily` | `"Noto Sans JP"` | Google Fonts family for the title, site name and date. |
| `monoFontFamily` | `"JetBrains Mono"` | Google Fonts family for the host name. |
| `layout` | `"card"` | `"card"` or `"frame"`. |
| `theme` | neutral light | `background`, `surface`, `border`, `rule`, `ruleStrong`, `text`, `muted`, `brand`, `onBrand`. See `themeFromCss()`. |
| `shape.radius` | `28` | Card corners in px (`card`). |
| `shape.markRadius` | `14` | Monogram corners in px. |
| `shape.shadow` | `true` | Soft shadow under the card (`card`). |
| `shape.inset` | `40` / `72` | Image edge to the card (`card`) or to the rails (`frame`), px. |
| `typography.titleWeight` | `700` | 400, 500 or 700. Each weight in use is fetched as its own subset. |
| `typography.nameWeight` | `700` | Weight of the site name, monogram and date. |
| `typography.lineHeight` | `1.35` | Title leading. |
| `typography.letterSpacing` | `-0.01` | Title tracking in em. |
| `typography.maxTitleSize` | `76` | Largest title size in px; longer titles step down to 64, 56 and 48. |
| `typography.phraseBreak` | `true` | Break CJK titles between phrases only. |
| `typography.locale` | `"ja"` for breaking | Locale for phrase breaking, and the date's default locale. |
| `date` | `false` | `true` or `{ locale, format }` (`Intl.DateTimeFormat` options) to show the publish date above the title. Dates are formatted in the Worker's time zone (UTC) unless `format.timeZone` is set. |

The rendered image is cached under a key built from everything it is drawn
from (text, fonts and all of the options above), so changing an option renders
fresh images on the next request.

## Requirements

- `emdash` ^1.3.0, `astro` >= 6
- Cloudflare Workers runtime (the WebAssembly modules are imported as Workers
  modules). The renderer adds roughly 750 KB gzipped to the Worker, so the
  site will usually need a Workers paid plan.
- Outbound access to `fonts.googleapis.com` and `fonts.gstatic.com`.

## License

MIT
