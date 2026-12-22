# @mosugi/emdash-plugin-search-console

EmDash native plugin that shows the main numbers of
[Google Search Console](https://search.google.com/search-console/about) inside the
EmDash admin and to MCP clients: for the whole site, and for one page. Numbers are
read live from the
[Search Console API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
(`searchAnalytics.query`, web search) each time you look, with a Google Cloud
service account. Nothing is stored in the site's database; only the short-lived
access token is kept in memory.

- **Admin page** "Search Console": the property over the last 7, 28 or 90
  complete days, with clicks, impressions, CTR and average position, each
  compared with the previous period of the same length, a daily chart, top queries, top
  pages, countries and devices. Each top page has a button that opens its own
  numbers and queries, and a form takes any URL or path.
- **Dashboard widget** "Search Console（直近7日）": clicks, impressions, a small
  chart and the top 5 pages of the last 7 days.
- **Entry editor panel** "検索": for the entry being edited, once it is
  published, clicks, impressions, CTR and average position against the previous
  period, a daily chart, and the top 10 queries it was shown for, with
  impressions, clicks, position and how impressions and position changed.
- **MCP tools** `search-console__Site_Stats` (the site overview),
  `search-console__Page_Stats` (one URL, path or entry, with its queries) and
  `search-console__Page_Queries` (the queries one page was shown for, each
  compared with the previous period), as JSON. Claude and other MCP clients
  connected to the site can use them.

It covers the main numbers, not everything Search Console has (no filters,
comparisons, indexing or URL inspection). The site overview and each page end
with a "Search Console で開く" link to the property's performance report, filtered
to the page (`page=!<URL>`), and the MCP tools return it as `searchConsoleUrl`.
The link needs a Google login with access to the property.

## Why not just Search Console

Search Console users are added per property, by Google account, and every user
sees every report of the property. With this plugin the site holds one read-only
service account, and who sees the numbers follows EmDash's own roles: every
screen and MCP tool needs `content:read_drafts` (contributors and up).
Subscribers can't see them, and writers need no Google account on the property.
Search Console has no official MCP server, so the MCP tools are also the simplest
way to let Claude read the numbers of one article.

## Install

```sh
pnpm add @mosugi/emdash-plugin-search-console
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { searchConsolePlugin } from "@mosugi/emdash-plugin-search-console";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [searchConsolePlugin({ siteUrl: "sc-domain:example.com" })],
    }),
  ],
});
```

After installing or upgrading, approve the plugin's MCP tools in the admin if
EmDash asks.

## Configure

Set the values on the plugin's settings page in the admin (Plugins → Search
Console → Settings), or pass the non-secret ones as options. A value on the
settings page wins over the option.

| Setting | Option | What it is |
| --- | --- | --- |
| プロパティ | `siteUrl` | The Search Console property: `sc-domain:example.com` for a domain property, or the exact URL prefix with its trailing slash (`https://example.com/`). |
| ホスト名（任意） | `hostname` | Count only this host's pages in the site overview and the widget (useful when a domain property also has subdomains). A path given without a host is looked up on it. When empty, the whole property is counted and a bare path is looked up on the property's own domain or host. |
| サービスアカウントの鍵 | `serviceAccountKeyEnv` (name of a Workers secret) | The service account's JSON key, see below. |
| キャッシュする時間（分） | `cacheMinutes` | How long to keep an answer in memory, 0 to 60 minutes, default 10. 0 turns the cache off. See [Cache](#cache). |
| | `linkPeriod` | `true` adds the period (`num_of_days`) to the "Search Console で開く" links. Off by default, because Google doesn't document that parameter. |
| | `collections` | Collections that get the editor panel (default: all). |

### Service account

1. In [Google Cloud](https://console.cloud.google.com/), create or pick a
   project and enable the **Google Search Console API**.
2. IAM & Admin → Service Accounts → **Create service account**. It needs no
   project roles.
3. Open it → Keys → Add key → **JSON**. Keep the downloaded file only until
   it is stored below, then delete it.
4. In Search Console, open the property → Settings → Users and permissions →
   **Add user**: the service account's email (`…@….iam.gserviceaccount.com`)
   with **Restricted** permission.

Then give the key to the plugin in one of two ways:

- **Workers secret**: `wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY` and paste
  the whole JSON. Leave the settings field empty. Use `serviceAccountKeyEnv` to
  pick another name. Other Google plugins in this repository read the same
  secret, so one service account can serve them all.
- **Settings page**: paste the whole JSON into "サービスアカウントの鍵（JSON）".
  It is a secret field, which EmDash encrypts. This needs the
  `EMDASH_ENCRYPTION_KEY` secret on the site (`emdash secrets generate` makes
  one).

The settings page value is used when it is set and readable; otherwise the
Workers secret. The plugin only asks for the
`https://www.googleapis.com/auth/webmasters.readonly` scope.

## MCP tools

All take `days` (1 to 480, default 28): the last complete days ending
yesterday in Pacific time, as Search Console counts days. The previous period
is the same number of days right before.

### `search-console__Site_Stats`

| Input | |
| --- | --- |
| `days` | See above. |
| `top` | Rows per list, 1 to 50, default 10. |

The answer has `clicks`, `impressions`, `ctr` (0 to 1), `position` (average,
1 is the top), `daily`, and the top `queries`, `pages` (full URLs), `countries`
(ISO 3166-1 alpha-3, e.g. `JPN`) and `devices`, each row with the same four
metrics, and the [shared fields](#shared-fields). With a hostname set, only
that host's pages are counted.

### `search-console__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | See above. |
| `top` | How many queries and countries to return, 0 to 50, default 10. |

The answer has the four metrics, `daily`, the `queries` and `countries` the page
was shown for, the counted `host` and `path`, `searchConsoleUrl`, and the
[shared fields](#shared-fields). The URL is matched with and without a trailing
slash.

### `search-console__Page_Queries`

| Input | |
| --- | --- |
| `url` or `collection`, `id` | The page, as for Page_Stats. |
| `days` | See above. |
| `limit` | How many queries to return, 1 to 100, default 20. |
| `sort` | `impressions` (default) or `clicks`: most first. |

`queries` has one row per query: `query`, `impressions`, `clicks`, `ctr`,
`position`, and `previous` with the same four numbers over the previous period
(`null` when the query had no impressions then, or was not among the rows
read). Search Console returns query rows by clicks, so the plugin reads up to
1,000 rows (at least 250) of each period to sort by impressions and to find
each query's previous numbers. `metrics` holds the page's totals.

### Shared fields

The four analytics plugins of this repository (Cloudflare Web Analytics, Google
Analytics, Search Console and Clarity) answer in the same shape, so their
numbers can be read side by side:

| Field | |
| --- | --- |
| `period` | `{ start, end, days, timeZone }`: the days counted, both ends included. Here the last `days` complete days ending yesterday, in `America/Los_Angeles`. |
| `previousPeriod` | The same number of days right before `period`, or `null` when that reaches past Search Console's 16 months of data. Then every `previous` is `null` too, instead of comparing with days Search Console no longer has. |
| `path`, `url` | The page's path, and its full URL when the host is known (`null` for the whole site). |
| `metrics` | `{ name, label, unit, value, previous, change, changeRate }` for `clicks`, `impressions`, `ctr` and `position`. `previous` is the value over `previousPeriod`, `change` is `value - previous`, and `changeRate` is `change / previous` (`null` when `previous` is 0). `unit` is `count`, `ratio` (0 to 1) or `position`; position is `null` without impressions, and a negative change means a better position. |
| `links` | `{ label, url }`: the same report in Search Console (`searchConsoleUrl`). |
| `cached`, `fetchedAt` | Whether the answer came from the [cache](#cache), and when Search Console was asked. |

Failures come back as `{ ok: false, error, message }`. `error` is one of
`NOT_CONFIGURED` (no property or key, or the key is not a valid service account
key), `INVALID_INPUT` (a bad URL or missing input), `NO_PUBLIC_URL`,
`NO_NETWORK`, `UNREACHABLE` (Google could not be reached), `AUTH_ERROR` (the key
was refused, or the service account isn't a user of the property or the API
isn't enabled), `RATE_LIMITED` or `UPSTREAM_ERROR` (any other error from Search
Console, e.g. a property that doesn't exist).

## Metrics

| Name | Label | How Search Console counts it |
| --- | --- | --- |
| `impressions` | 表示回数 | Times a link to the site was shown (or could have been seen) in Google's web search results. Scrolling away and back on the same results page doesn't add another. |
| `clicks` | クリック数 | Clicks in Google's web search results that left Google for the site. |
| `ctr` | クリック率 | Clicks divided by impressions. |
| `position` | 平均掲載順位 | For each search, the topmost position of a link to the site (or page), averaged over the searches it appeared in. 1 is the top; smaller is better. |

Site totals are counted by property (one search counts once, however many of
the site's links it showed) and a page's totals by page, so the pages' rows can
add up to more than the site's total. Data for duplicate URLs goes to the
canonical URL Google picked. Google's definitions:
[What are impressions, position, and clicks?](https://support.google.com/webmasters/answer/7042828)

The other analytics plugins count visits to the site, not search results:

- A **click** here is not a page view or a visit. Google Analytics' views and
  Cloudflare's page views are counted on the site, by a tag or a beacon that ad
  blockers and consent banners can stop, and include every other way in.
- **Impressions** have no counterpart in the other plugins.

## Cache

The Search Console API has per-property and per-project quotas. To spare them,
the plugin keeps each successful answer in the Worker's memory for
`cacheMinutes` (default 10, at most 60), keyed by a hash of the key, the
property, the date and the question. Nothing is written to the site's database,
KV or any other storage: the cache lives only as long as the Worker isolate,
every isolate has its own, and errors are never kept. Answers from it say
`cached: true`. Set 0 to ask Search Console every time.

## Notes

- The plugin needs `network:request` (only to `oauth2.googleapis.com` and
  `searchconsole.googleapis.com`) and `content:read` (to find an entry's public
  URL).
- Today is left out. The last two or three days are preliminary (`dataState: "all"`) and change as
  Search Console fills them in.
- Query rows leave out anonymized queries, so they add up to less than the
  totals. Site totals are by property; a page's totals are by page.
- Search Console keeps 16 months of data, hence the 480-day limit. When the
  previous period would start more than 16 months ago (about 240 days or more),
  it is not asked for: `previousPeriod` and every `previous` are `null`.
- The admin page asks seven queries per view, a page's numbers five, Page_Queries
  four and the editor panel seven (Page_Stats without lists and Page_Queries).
  Cached answers ask none.
