# @mosugi/emdash-plugin-og-image

## 0.2.0

### Minor Changes

- [#5](https://github.com/mosugi/emdash-plugins/pull/5) [`247238e`](https://github.com/mosugi/emdash-plugins/commit/247238e95dcc60f408799a4a541789e31b74c375) Thanks [@mosugi](https://github.com/mosugi)! - Match the card to a site's design: a `frame` layout (hairline rails, a ruled band and crosshairs), `themeFromCss()` to read the colours from the site's CSS custom properties, `shape` (corner radii, shadow, inset) and `typography` (weights, leading, tracking, largest title size) options, an optional publish date, phrase-based line breaking for Japanese titles (on by default), and an admin-only `preview` route. `buildCard()` now takes a `CardConfig` from `cardConfig()` instead of a theme.

## 0.1.0

### Minor Changes

- [#3](https://github.com/mosugi/emdash-plugins/pull/3) [`9da0ced`](https://github.com/mosugi/emdash-plugins/commit/9da0cedaa31eeb2e26c44e911a7fb7084a561c37) Thanks [@mosugi](https://github.com/mosugi)! - First release: a default Open Graph image (entry title and site name, rendered on Workers) for content pages that have no image of their own.
