# @mosugi/emdash-plugin-cloudflare-web-analytics

## 0.3.0

### Minor Changes

- [#24](https://github.com/mosugi/emdash-plugins/pull/24) [`8066904`](https://github.com/mosugi/emdash-plugins/commit/80669046bb551f8b68182ff4b57475fae35415bd) Thanks [@mosugi](https://github.com/mosugi)! - Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`), and pageviews and visits are compared with the previous period of the same length, in the MCP tools, the admin page, the widget and the editor panel.

  Breaking changes:

  - The period is now the last `days` complete UTC days ending yesterday (it used to end now), and the default is 28 days (was 30). The period buttons are 7, 28 and 90 days.
  - Error codes follow the shared set: `CLOUDFLARE_UNREACHABLE` is now `UNREACHABLE`; `CLOUDFLARE_ERROR` is now `AUTH_ERROR`, `RATE_LIMITED` or `UPSTREAM_ERROR`; `NO_ACCOUNT` is now `AUTH_ERROR`; `INVALID_URL` is now `INVALID_INPUT`.
  - The dashboard link opens the exact period for up to 30 days instead of the dashboard's rolling presets.

  New setting `cacheMinutes` (0-60, default 10): answers are kept in the Worker's memory for that long, never in storage.

## 0.2.0

### Minor Changes

- [#21](https://github.com/mosugi/emdash-plugins/pull/21) [`9c97ee7`](https://github.com/mosugi/emdash-plugins/commit/9c97ee7422173b2a04a20908f79f5feac2c58fc5) Thanks [@mosugi](https://github.com/mosugi)! - Match the Cloudflare dashboard more closely and explain the differences that remain.

  - Core Web Vitals now count bots, as the dashboard does, so LCP, INP and CLS show the same values.
  - The "Cloudflare で開く" link now opens the same site (not "all sites") in the dashboard.
  - New `excludePaths` setting and option. By default the site overview, widget and `Site_Stats` leave out EmDash's admin (`*/_emdash`); the admin page says which paths were left out. Enter `-` to count every path.
  - When Cloudflare samples, the admin page says so next to the top pages, and both MCP tools return `sampleInterval`.
  - Fixed: after changing the period, the page form kept showing the old period.
