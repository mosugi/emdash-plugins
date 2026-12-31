# @mosugi/emdash-plugin-clarity

EmDash native plugin that shows the main numbers of
[Microsoft Clarity](https://clarity.microsoft.com/) inside the EmDash admin, for
the whole site and for one page, and gives them to MCP clients such as Claude.
Numbers are read from Clarity's
[Data Export API](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-data-export-api)
when you ask for them. Nothing is written to the site's database.

- **Admin page** "Clarity": the
  [recordings worth watching](#recordings-worth-watching) of the last 1, 2 or 3
  days, with a button that opens the top one, and the events that happened (rage
  clicks, dead clicks, quick backs, excessive scrolling, script errors, error
  clicks) with their share of sessions. Folded below: sessions (bots excluded),
  users, pages per session, average scroll depth and engagement time. Then the
  pages; each has a button that opens the page's own recordings and numbers, and
  a form takes any URL or path.
  If Clarity also returns breakdowns such as devices or browsers, they are shown
  as tables.
- **Dashboard widget** "Clarity（直近3日）": three recordings, the main
  numbers (folded) and the top 5 pages.
- **Entry editor panel** "Clarity": links that open Clarity's dashboard,
  recordings and heatmaps for the entry being edited, right away and without a
  request, and its numbers once fetched. It shows once the entry is published.
- **MCP tools** `clarity__Site_Stats` (the site and its pages),
  `clarity__Page_Stats` (one URL, path or entry) and `clarity__Page_Links`
  (links to Clarity's screens for one page, without a request), as JSON.

Heatmaps and session recordings stay in Clarity; the plugin only links to them.
When a project ID is set, every view ends with a "Clarity で開く" link (it
needs a Clarity login). For the site it opens the project's dashboard; for one
page it opens the dashboard filtered to sessions that visited that page, with
links to the page's recordings and heatmaps beside it. The MCP tools return
them in `links` (and as `dashboardUrl`, `recordingsUrl` and `heatmapsUrl`). The filter is the
one Clarity's own screens put in the address (`URL=2;4;<page URL>`, "Visited
URL is exactly"); Clarity doesn't document it, so it may change.

## What the Data Export API allows

- Only the **last 1, 2 or 3 days** (24, 48 or 72 hours before the request), as one
  total. There are no daily numbers and no older data.
- **10 requests per project per day.** A further request fails with HTTP 429
  until the next day (UTC).
- At most 1,000 rows per answer, without paging.

The plugin is built around those limits:

- **Opening a screen asks Clarity nothing.** The admin page, the widget and the
  editor panel show what was fetched recently, or a button that fetches (with how
  many of the 10 requests it uses).
- **One request covers every page.** The page numbers come from one request with
  `dimension1=URL`, so the page list, any drill-down and every editor panel share
  it: one request per period. The site totals are a second request without a
  dimension, because sessions span pages and page rows can't be added up.
- **Answers are reused from memory** for 60 minutes by default, by every screen
  and MCP tool. See [Cache](#cache).
- **Links cost nothing.** `Page_Links` and the editor panel's links don't ask
  Clarity.

So the most a period's numbers cost is 2 requests per hour, and usually less.
[Recordings](#recordings-worth-watching) use another endpoint.

## Recordings worth watching

When a button fetches the numbers, the plugin also picks up to five recordings
(three in the widget) and links to each:

1. Sessions with an event the numbers say happened, those with several first.
   Up to three kinds are looked up, in this order: rage clicks, error clicks,
   script errors, dead clicks, quick backs, excessive scrolling.
2. Then the longest sessions.

The Data Export API has no recordings. They come from
`https://clarity.microsoft.com/mcp/recordings/sample`, the endpoint of
Microsoft's [Clarity MCP server](https://github.com/microsoft/clarity-mcp-server),
with the same token. One press sends 1 to 4 requests there, after the numbers;
the result is kept in memory like the numbers. Things to know:

- Microsoft documents neither the answer's fields nor a request limit for this
  endpoint, so whether it counts toward the 10 daily requests is unknown. Start
  time, length and device are shown only when the answer has them in a clear form.
- Microsoft is deprecating Data Export tokens for its MCP server in favor of
  signing in, so this may stop working. The numbers are then unaffected, and a
  link to Clarity's own list of recordings is shown instead.

## Why not just the Clarity dashboard or Clarity's own MCP server

Both need a Clarity login on the project, so showing the numbers to the site's
writers means adding them to the Clarity project. With this plugin the site holds
one Data Export token, and who sees the numbers follows EmDash's own roles: every
screen and MCP tool needs `content:read_drafts` (contributors and up).
Subscribers can't see them. Clarity's MCP server also runs on your own computer,
while these tools come with the site's own MCP server.

## Install

```sh
pnpm add @mosugi/emdash-plugin-clarity
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { clarityPlugin } from "@mosugi/emdash-plugin-clarity";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [clarityPlugin()],
    }),
  ],
});
```

The site must already send data to Clarity (its tracking code). After installing
or upgrading, approve the plugin's MCP tools in the admin if EmDash asks.

## Configure

Set the values on the plugin's settings page in the admin (Plugins → Clarity →
Settings), or pass the non-secret ones as options. A value on the settings page
wins over the option.

| Setting | Option | What it is |
| --- | --- | --- |
| API token | `apiTokenEnv` (name of a Workers secret) | A Data Export API token, see below. |
| Project ID (optional) | `projectId` | Only for the "Clarity で開く" links. Open the project in Clarity; the address has `/projects/view/<project ID>/`. |
| Hostname (optional) | `hostname` | The host to list, e.g. `example.com`. The page list shows only this host, and a path given without a host counts on it. Leave it empty to list every host Clarity recorded. The site totals always cover the whole Clarity project. |
| キャッシュする時間（分） | `cacheMinutes` | Minutes an answer is reused from memory, 0 to 60. Default 60. `0` asks Clarity every time (each press then uses requests). See [Cache](#cache). |

| Option only | |
| --- | --- |
| `collections` | Collections that get the editor panel. Default: all. |

```js
clarityPlugin({
  projectId: "abcdefghij",
  hostname: "example.com",
  collections: ["posts"],
});
```

### API token

Only a project admin can create one:

1. Open the project in Clarity → **Settings** → **Data Export**.
2. **Generate new API token**, give it a name (4 to 32 letters, digits, `-`, `_`
   or `.`), and copy the token.

Then give it to the plugin in one of two ways:

- **Settings page**: paste it into "API トークン". It is a secret field, which
  EmDash encrypts. This needs the `EMDASH_ENCRYPTION_KEY` secret on the site
  (`emdash secrets generate` makes one); without it the token can't be saved
  or read.
- **Workers secret**: `wrangler secret put CLARITY_API_TOKEN` and leave the
  settings field empty. Use `apiTokenEnv` to pick another name.

The settings page value is used when it is set and readable; otherwise the
Workers secret.

## MCP tools

### `clarity__Site_Stats`

| Input | |
| --- | --- |
| `days` | 1, 2 or 3, default 3. |
| `top` | How many pages to return, most sessions first, 0 to 100, default 10. `0` skips the page request. |

The answer has `sessions` (bots excluded), `botSessions`, `users`,
`pagesPerSession`, `scrollDepth` (average, 0 to 100), `totalTime` and
`activeTime` (engagement time in seconds, as Clarity returns it), `frictions`
(`rageClicks`, `deadClicks`, `quickbacks`, `excessiveScroll`, `scriptErrors`,
`errorClicks`, each with `sessionsPercentage`, 0 to 100, and `count`), `pages`
(`url` and the same numbers), `breakdowns` (other tables Clarity returned, if
any), `fetchedAt`, `cached` and `dashboardUrl`. It uses up to 2 requests.

### `clarity__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | 1, 2 or 3, default 3. |

The answer has the same numbers for the page, the counted `host` and `path`, and
`urls`: Clarity's URLs that matched. Clarity records URLs with their query
strings, so rows for the same path with different queries or a trailing slash
are merged (counts add up; averages and shares are weighed by sessions). `urls`
is empty when Clarity has no record of the page in the period. `dashboardUrl`,
`recordingsUrl` and `heatmapsUrl` open Clarity filtered to the page. It uses at
most 1 request.

### `clarity__Page_Links`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used. |

The answer has `path`, `url` and `links`: "Clarity で開く" (the dashboard),
"録画" (recordings) and "ヒートマップ" (heatmaps), each filtered to sessions that
visited the page, over the last 3 days. It asks Clarity nothing and needs no
token, only the project ID. Heatmaps and recordings are not fetched; the links
open them in a browser signed in to Clarity. When a page request is kept in
memory, the URL Clarity recorded is used for the filter, otherwise the page's
own URL. Without a known host (a path with no hostname set) only the plain
dashboard is linked.

### Shared fields

The four analytics plugins of this repository (Cloudflare Web Analytics, Google
Analytics, Search Console and Clarity) answer in the same shape, so their
numbers can be read side by side. `Site_Stats` and `Page_Stats` add:

| Field | |
| --- | --- |
| `period` | `{ start, end, days, timeZone }`. Clarity counts the `days` × 24 hours before `fetchedAt`, not calendar days, so `start` and `end` are the UTC dates that window touches (three dates for `days: 2`). |
| `previousPeriod` | Always `null`: the API only covers the last 1 to 3 days, so the period before can't be asked for. |
| `path`, `url` | The page's path, and its full URL when the host is known (`null` for the whole site). |
| `metrics` | `{ name, label, unit, value, previous, change, changeRate }` for the metrics below. `previous`, `change` and `changeRate` are always `null`, for the same reason. `unit` is `count`, `ratio` (0 to 1) or `seconds`. |
| `links` | `{ label, url }`: the Clarity screens above (none without a project ID). |
| `cached`, `fetchedAt` | Whether the answer came from the [cache](#cache), and when Clarity was asked. |

The older top-level fields (`sessions`, `scrollDepth`, `frictions` and so on)
stay as they were, with Clarity's 0 to 100 for percentages and scroll depth;
in `metrics` the same values are ratios from 0 to 1.

Failures come back as `{ ok: false, error, message }`. `error` is one of
`NOT_CONFIGURED` (no token, or for `Page_Links` no project ID),
`INVALID_INPUT` (a bad URL or missing input), `NO_PUBLIC_URL`, `NO_NETWORK`,
`UNREACHABLE` (Clarity could not be reached), `AUTH_ERROR` (the token was
refused, HTTP 401 or 403), `RATE_LIMITED` (the 10 daily requests are used up)
or `UPSTREAM_ERROR` (any other error from Clarity). The screens also use
`NOT_FETCHED` for "nothing fetched yet".

## Metrics

| Name | Label | How Clarity counts it |
| --- | --- | --- |
| `sessions` | セッション | Sessions without bot sessions. Clarity's session ends after 30 minutes of inactivity, so one reader can have several. For one page, sessions that visited it. |
| `users` | ユーザー | Distinct users (Clarity: "total distinct users"). |
| `pagesPerSession` | ページ/セッション | Pages viewed per session, as Clarity returns it. |
| `scrollDepth` | スクロール深度 | Average scroll depth as Clarity returns it, as a ratio (0 to 1). |
| `activeTime`, `totalTime` | エンゲージメント時間（アクティブ／全体） | Clarity's engagement time, active and total, in seconds as Clarity returns it. |
| `rageClicks` | レイジクリックのあったセッション | Share of sessions where the reader clicked many times in rapid succession in one small area. |
| `deadClicks` | デッドクリックのあったセッション | Share of sessions with a click that got no visible response and no navigation. |
| `quickbacks` | クイックバックのあったセッション | Share of sessions where the reader followed a link and came back within a short time. |
| `excessiveScroll` | 過剰なスクロールのあったセッション | Share of sessions with more vertical scrolling than expected. |
| `scriptErrors` | スクリプトエラーのあったセッション | Share of sessions with a JavaScript error. |
| `errorClicks` | エラークリックのあったセッション | Share of sessions with a click followed by a JavaScript error. |

Microsoft's definitions:
[glossary (sessions)](https://learn.microsoft.com/en-us/clarity/setup-and-installation/glossary-of-terms),
[behavioral metrics](https://learn.microsoft.com/en-us/clarity/insights/semantic-metrics),
[Data Export API](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-data-export-api).
Microsoft doesn't define `pagesPerSession`, `scrollDepth`, `totalTime` and
`activeTime` in the Data Export API documentation; the plugin passes them on as
returned.

The same words mean different things in the other analytics plugins:

- **Sessions** here come from Clarity's own tag and cookie. Google Analytics'
  sessions come from the GA4 tag, and Cloudflare Web Analytics has visits
  (arrivals from another site or a direct link, without cookies) instead. Ad
  blockers and consent banners stop each tag differently, so the counts differ.
- **Users** here are not Google Analytics' active users, which count only
  users who engaged, and Clarity tells users apart with its own tag.
- Clarity has no page views in this API; use Google Analytics or Cloudflare Web
  Analytics for those.

## Cache

Clarity allows 10 requests per project per day, so the plugin keeps each
successful answer in the Worker's memory for `cacheMinutes` (default 60, at
most 60), keyed by a hash of the token, the period and the breakdown, and
shares it between every screen and MCP tool. Nothing is written to the site's
database, KV or any other storage: the cache lives only as long as the Worker
isolate, which can be recycled sooner, every isolate has its own, and errors
are never kept. Answers from it say `cached: true`. Set 0 to ask Clarity every
time.

## Notes

- The plugin needs `network:request` (only to `www.clarity.ms` and
  `clarity.microsoft.com`) and
  `content:read` (to find an entry's public URL).
- Clarity counts bot sessions inside its session total; the plugin subtracts
  them and returns them separately as `botSessions`.
- Microsoft's documentation and the live API spell metric and field names
  differently (for example "Rage Click Count" and `RageClickCount`,
  `distantUserCount` and `distinctUserCount`); the plugin accepts both.
- When Clarity recorded one page under several URLs (query strings, a
  trailing slash), `Page_Stats` adds the rows up and lists them in `urls`.
  Clarity gives no session IDs, so a session that saw more than one of them
  counts once per URL: sessions and users are then an upper bound. The editor
  panel says so when it happens.
- Requests for the same period and breakdown that arrive while one is still
  on its way share it, so a burst of page loads costs one of the 10 daily
  requests.
