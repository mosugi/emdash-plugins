---
"@mosugi/emdash-plugin-cloudflare-web-analytics": minor
---

Answers now carry the fields shared by the analytics plugins (`period`, `previousPeriod`, `path`, `url`, `metrics`, `links`, `cached`, `fetchedAt`), and pageviews and visits are compared with the previous period of the same length, in the MCP tools, the admin page, the widget and the editor panel.

Breaking changes:

- The period is now the last `days` complete UTC days ending yesterday (it used to end now), and the default is 28 days (was 30). The period buttons are 7, 28 and 90 days.
- Error codes follow the shared set: `CLOUDFLARE_UNREACHABLE` is now `UNREACHABLE`; `CLOUDFLARE_ERROR` is now `AUTH_ERROR`, `RATE_LIMITED` or `UPSTREAM_ERROR`; `NO_ACCOUNT` is now `AUTH_ERROR`; `INVALID_URL` is now `INVALID_INPUT`.
- The dashboard link opens the exact period for up to 30 days instead of the dashboard's rolling presets.

New setting `cacheMinutes` (0-60, default 10): answers are kept in the Worker's memory for that long, never in storage.
