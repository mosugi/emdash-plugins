# @mosugi/emdash-plugin-clarity

## 0.2.0

### Minor Changes

- [#24](https://github.com/mosugi/emdash-plugins/pull/24) [`529070c`](https://github.com/mosugi/emdash-plugins/commit/529070cf9c34e22128f4e372724be96d6581efb6) Thanks [@mosugi](https://github.com/mosugi)! - Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`). Clarity's Data Export API covers only the last 1 to 3 days, so `previousPeriod` and every metric's `previous` value are `null`. In `metrics`, percentages and scroll depth are ratios from 0 to 1; the existing top-level fields are unchanged.

  New `clarity__Page_Links` MCP tool: links to Clarity's dashboard, recordings and heatmaps filtered to one page, without a request to Clarity. The entry editor panel shows these links right away, before anything is fetched.

  New setting "キャッシュする時間（分）" (`cacheMinutes`, 0 to 60, default 60) on the settings page. The `cacheMinutes` option still works and is now capped at 60.

  Breaking: error codes are now shared by the four analytics plugins. `CLARITY_ERROR` becomes `AUTH_ERROR` (HTTP 401 and 403) or `UPSTREAM_ERROR` (anything else), `CLARITY_UNREACHABLE` becomes `UNREACHABLE`, and `INVALID_URL` becomes `INVALID_INPUT`.
