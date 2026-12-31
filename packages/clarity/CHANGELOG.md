# @mosugi/emdash-plugin-clarity

## 0.3.0

### Minor Changes

- [#27](https://github.com/mosugi/emdash-plugins/pull/27) [`0dad585`](https://github.com/mosugi/emdash-plugins/commit/0dad5850e8ea24904ba8f9c2f47355f57d597e75) Thanks [@mosugi](https://github.com/mosugi)! - The admin page, the widget and the entry editor panel now pick up to five recordings worth watching (sessions with rage clicks, errors and so on, then the longest) and link to each. They come from the endpoint of Microsoft's Clarity MCP server, with the same API token, so the plugin now also connects to `clarity.microsoft.com`. When it can't be used, the numbers still show, with a link to Clarity's list of recordings.

  The screens are readable on a phone: recordings come first with a button that opens the top one, numbers are folded into a two-column grid instead of one row of narrow cards, only the events that happened are listed, and notes and breakdowns are folded.

## 0.2.0

### Minor Changes

- [#24](https://github.com/mosugi/emdash-plugins/pull/24) [`529070c`](https://github.com/mosugi/emdash-plugins/commit/529070cf9c34e22128f4e372724be96d6581efb6) Thanks [@mosugi](https://github.com/mosugi)! - Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`). Clarity's Data Export API covers only the last 1 to 3 days, so `previousPeriod` and every metric's `previous` value are `null`. In `metrics`, percentages and scroll depth are ratios from 0 to 1; the existing top-level fields are unchanged.

  New `clarity__Page_Links` MCP tool: links to Clarity's dashboard, recordings and heatmaps filtered to one page, without a request to Clarity. The entry editor panel shows these links right away, before anything is fetched.

  New setting "キャッシュする時間（分）" (`cacheMinutes`, 0 to 60, default 60) on the settings page. The `cacheMinutes` option still works and is now capped at 60.

  Breaking: error codes are now shared by the four analytics plugins. `CLARITY_ERROR` becomes `AUTH_ERROR` (HTTP 401 and 403) or `UPSTREAM_ERROR` (anything else), `CLARITY_UNREACHABLE` becomes `UNREACHABLE`, and `INVALID_URL` becomes `INVALID_INPUT`.
