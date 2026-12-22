# @mosugi/emdash-plugin-google-analytics

## 0.2.0

### Minor Changes

- [#24](https://github.com/mosugi/emdash-plugins/pull/24) [`11c8277`](https://github.com/mosugi/emdash-plugins/commit/11c8277c4990ee16a21bb290fdbab8e811a5f64f) Thanks [@mosugi](https://github.com/mosugi)! - Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`), and the main numbers are compared with the previous period of the same length, in the MCP tools, the admin page, the widget and the editor panel.

  Breaking changes:

  - The period is now the last `days` complete days ending yesterday in the property's time zone (it used to end today). `from`, `to` and `daily` move one day earlier.
  - Error codes follow the shared set: `INVALID_KEY` is now `NOT_CONFIGURED`; `GOOGLE_AUTH_ERROR` is now `AUTH_ERROR`; `GOOGLE_UNREACHABLE` is now `UNREACHABLE`; `GOOGLE_ERROR` is now `AUTH_ERROR`, `RATE_LIMITED` or `UPSTREAM_ERROR`; `INVALID_URL` is now `INVALID_INPUT`.

  New setting `cacheMinutes` (0-60, default 10): answers are kept in the Worker's memory for that long, never in storage.
