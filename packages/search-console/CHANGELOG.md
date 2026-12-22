# @mosugi/emdash-plugin-search-console

## 0.2.0

### Minor Changes

- [#24](https://github.com/mosugi/emdash-plugins/pull/24) [`5582040`](https://github.com/mosugi/emdash-plugins/commit/55820406b12f0af3d681050be8bece348f92d53f) Thanks [@mosugi](https://github.com/mosugi)! - Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`), and clicks, impressions, CTR and average position are compared with the previous period of the same length, in the MCP tools, the admin page, the widget and the editor panel. When that previous period would start more than 16 months ago, past Search Console's data history, there is no comparison and `previousPeriod` is `null`.

  New MCP tool `Page_Queries`: the queries one page was shown for, sorted by impressions or clicks, each with its numbers in the previous period. The entry editor panel now shows those queries with impressions, clicks, position and their change.

  Breaking changes:

  - The period is now the last `days` complete days ending yesterday in Pacific time (it used to end today). `from`, `to` and `daily` move one day earlier.
  - Error codes follow the shared set: `INVALID_KEY` is now `NOT_CONFIGURED`; `GOOGLE_UNREACHABLE` is now `UNREACHABLE`; `GOOGLE_ERROR` is now `AUTH_ERROR`, `RATE_LIMITED` or `UPSTREAM_ERROR`; `INVALID_URL` is now `INVALID_INPUT`.
  - The stats label "CTR" is now "クリック率".

  New setting `cacheMinutes` (0-60, default 10): answers are kept in the Worker's memory for that long, never in storage.
