# @mosugi/emdash-plugin-cloudflare-web-analytics

EmDash native plugin that shows the main numbers of
[Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/)
inside the EmDash admin: for the whole site, and for one page. Numbers are read
live from Cloudflare's
[GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/)
(datasets `rumPageloadEventsAdaptiveGroups` and `rumWebVitalsEventsAdaptiveGroups`)
each time you look. Nothing is stored in the site's database.

- **Admin page** "Web Analytics": the whole site over 7, 28 or 90 days, with
  pageviews and visits (each compared with the previous period of the same
  length), a daily chart, top pages, referrers, countries, devices,
  browsers and Core Web Vitals (LCP, INP and CLS at the 75th percentile, with the
  share of good samples). Each top page has a button that opens its own numbers,
  and a form takes any URL or path.
- **Dashboard widget** "Web Analytics（直近7日）": pageviews, visits, a small
  chart and the top 5 pages of the last 7 days.
- **Entry editor panel** "閲覧数": the pageviews and visits of the entry being
  edited, compared with the previous period, once it is published.
- **MCP tools** `cloudflare-web-analytics__Site_Stats` (the site overview) and
  `cloudflare-web-analytics__Page_Stats` (one URL, path or entry), as JSON.
  Claude and other MCP clients connected to the site can use them.

It covers the main numbers, not everything the Cloudflare dashboard has (no
filters or per-page Web Vitals); open the dashboard for those.
The site overview and each page's numbers end with a "Cloudflare で開く" link
to the same site, host, path and range in the dashboard's Web Analytics, and the
MCP tools return it as `dashboardUrl` and in `links`. The link needs a Cloudflare login, and the
dashboard shows at most the last 30 days, so a 90-day view links to its last 30.
The dashboard counts every path, so when paths are excluded from the site
overview (see `excludePaths` below) it shows a little more, and the admin page
says which paths were left out.

## Why not just the Cloudflare dashboard or Cloudflare's own MCP server

Both need a Cloudflare account on the site's Cloudflare account, and Cloudflare
roles don't separate Web Analytics from the rest of the account, so giving
writers access to the numbers means managing Cloudflare members and permissions
for them. With this plugin the site holds one read-only token, and who sees the
numbers follows EmDash's own roles: every screen and MCP tool needs
`content:read_drafts` (contributors and up). Subscribers can't see them, and
nobody needs a Cloudflare login.

The site must already send Web Analytics data (the JS beacon, or automatic setup
for a proxied hostname). Counts are sampled estimates from Cloudflare, often in
steps of 10, with bots excluded, so a page with few visits can
show 0. When Cloudflare samples, the admin page says so next to the top pages
("about 1 in 10 recorded") and the MCP tools return the rate as
`sampleInterval`. Core Web Vitals count bots too, as the dashboard does.

## Install

```sh
pnpm add @mosugi/emdash-plugin-cloudflare-web-analytics
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { cloudflareWebAnalyticsPlugin } from "@mosugi/emdash-plugin-cloudflare-web-analytics";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [cloudflareWebAnalyticsPlugin()],
    }),
  ],
});
```

After installing or upgrading, approve the plugin's MCP tool in the admin if
EmDash asks.

## Configure

The plugin needs four values. Set them on the plugin's settings page in the
admin (Plugins → Cloudflare Web Analytics → Settings), or pass the non-secret
ones as options. A value on the settings page wins over the option.

| Setting | Option | What it is |
| --- | --- | --- |
| Account ID | `accountId` | Your Cloudflare account ID. The dashboard shows it on the account home page and on the Workers & Pages overview. |
| Site tag | `siteTag` | The Web Analytics site. Open the site under Analytics & Logs → Web Analytics; the address bar shows `siteTag~in=<site tag>`. It is not the `token` in the JS snippet. |
| Hostname (optional) | `hostname` | The host to count, e.g. `example.com`. The site overview and the widget count only this host, and a path given without a host counts on it. Leave it empty to count every host of the site tag (top pages then show their host). A full URL always counts its own host. |
| API token | `apiTokenEnv` (name of a Workers secret) | A Cloudflare API token that can read analytics, see below. |
| Cache minutes (optional) | `cacheMinutes` | How long an answer is kept in the Worker's memory, 0 to 60 minutes, default 10. 0 asks Cloudflare every time. See [Cache](#cache). |
| Paths to leave out (optional) | `excludePaths` | Path prefixes the site overview, the widget and `Site_Stats` don't count, separated by commas or new lines. `*` matches any characters. Default `*/_emdash`, i.e. EmDash's admin and API. Enter `-` (or pass `[]`) to count every path. A pattern of only `*` is ignored, since it would leave nothing to count. One page's own numbers always count it. |

```js
cloudflareWebAnalyticsPlugin({
  accountId: "0123456789abcdef0123456789abcdef",
  siteTag: "fedcba9876543210fedcba9876543210",
  hostname: "example.com",
  excludePaths: ["*/_emdash", "/preview"], // default: ["*/_emdash"]
  cacheMinutes: 10, // 0-60, default 10
  collections: ["posts"], // editor panel only on these collections (default: all)
});
```

### API token

Create a token that can only read analytics:

1. Cloudflare dashboard → My Profile → API Tokens → **Create Token**.
2. **Create Custom Token** → Get started.
3. Permissions: **Account** · **Account Analytics** · **Read**.
4. Account Resources: **Include** · the account that has the Web Analytics site.
5. Continue to summary → Create Token, and copy the token.

Then give it to the plugin in one of two ways:

- **Settings page**: paste it into "API トークン". It is a secret field, which
  EmDash encrypts. This needs the `EMDASH_ENCRYPTION_KEY` secret on the site
  (`emdash secrets generate` makes one); without it the token can't be saved
  or read.
- **Workers secret**: `wrangler secret put CLOUDFLARE_WEB_ANALYTICS_API_TOKEN`
  and leave the settings field empty. Use `apiTokenEnv` to pick another name.

The settings page value is used when it is set and readable; otherwise the
Workers secret.

## MCP tools

### `cloudflare-web-analytics__Site_Stats`

| Input | |
| --- | --- |
| `days` | 1 to 90, default 28. Complete UTC days ending yesterday. |
| `top` | Rows for pages, referrers, countries, devices and browsers, 1 to 20, default 10. |

The answer has the [shared fields](#shared-fields), `pageviews`, `visits`, `daily`, `pages` (`host`, `path`,
`pageviews`, `visits`), `referrers`, `countries`, `devices`, `browsers`, and
`vitals` with `lcp`, `inp` and `cls`: each has `p75` (milliseconds for LCP and
INP, a score for CLS) and the `good`, `needsImprovement` and `poor` sample
counts. `vitals` is `null` when Cloudflare has no samples, and a `p75` is `null`
when Cloudflare has no value for it. With a hostname set,
only that host is counted. `excludedPaths` lists the paths left out, and
`sampleInterval` is Cloudflare's average sampling rate (1 means every event was
recorded, 10 about 1 in 10); counts are already scaled up by it.

### `cloudflare-web-analytics__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | 1 to 90, default 28. Complete UTC days ending yesterday. |
| `top` | How many referrers and countries to return, 0 to 20, default 5. |

The answer has the [shared fields](#shared-fields), `pageviews`, `visits`,
`daily` (one row per UTC day, 0 when there is no data), `referrers` (`(direct)`
means no referrer), `countries`, the counted `host` and `path`, `from` and `to`
(the period as moments) and `sampleInterval`.

A path is matched with and without a trailing slash.

### Shared fields

The four analytics plugins of this repository (Cloudflare Web Analytics, Google
Analytics, Search Console and Clarity) answer in the same shape, so their
numbers can be read side by side:

| Field | |
| --- | --- |
| `period` | `{ start, end, days, timeZone }`: the days counted, both ends included. Here the last `days` complete days ending yesterday, in UTC. Today is left out because it is partial. |
| `previousPeriod` | The same number of days right before `period`. |
| `path`, `url` | The page's path, and its full URL when the host is known (`null` for the whole site). |
| `metrics` | `{ name, label, unit, value, previous, change, changeRate }` for each main number. `previous` is the value over `previousPeriod`, `change` is `value - previous`, and `changeRate` is `change / previous` (`0.25` for +25%; `null` when `previous` is 0). |
| `links` | `{ label, url }`: the same numbers in the Cloudflare dashboard. |
| `cached`, `fetchedAt` | Whether the answer came from the [cache](#cache), and when Cloudflare was asked. |

Failures come back as `{ ok: false, error, message }`. `error` is one of
`NOT_CONFIGURED`, `INVALID_INPUT` (a bad URL or missing input), `NO_PUBLIC_URL`,
`NO_NETWORK`, `UNREACHABLE` (Cloudflare could not be reached), `AUTH_ERROR` (the
token was refused, or has no access to the account), `RATE_LIMITED` or
`UPSTREAM_ERROR` (any other error from Cloudflare).

## Metrics

| Name | Label | How Cloudflare counts it |
| --- | --- | --- |
| `pageviews` | 閲覧数 | Pages the Web Analytics beacon reported, one per HTML page load; the beacon also reports route changes of single-page apps. Bots are left out. |
| `visits` | 訪問数 | Page views whose referrer is another site or empty (a direct link), i.e. arrivals from outside the site. One visit can have several page views. There are no cookies, so a reader who comes back later is a new visit. Bots are left out. |
| Core Web Vitals | LCP, INP, CLS | The 75th percentile of the samples, bots included as on the dashboard. |

Both counts are sampled estimates (see `sampleInterval`). Cloudflare's own definitions:
[High-level metrics](https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/).

The same words mean different things in the other analytics plugins:

- **Pageviews** here are what Cloudflare's beacon reported. Google Analytics'
  views come from its own tag, and ad blockers and consent banners stop the two
  differently, so the numbers differ even for the same page.
- **Visits** here are arrivals from outside the site. They are not Google
  Analytics' sessions (which end after 30 minutes without activity and can
  start again mid-site) nor its users, and not Clarity's sessions.
- Search Console counts appearances and clicks in Google Search, not visits to
  the site.

## Cache

Cloudflare limits how often its GraphQL API can be asked. To spare that limit,
the plugin keeps each successful answer in the Worker's memory for
`cacheMinutes` (default 10, at most 60), keyed by a hash of the token, the site
and the question. Nothing is written to the site's database, KV or any other
storage: the cache lives only as long as the Worker isolate, every isolate has
its own, and errors are never kept. Answers from it say `cached: true`. Set 0
to ask Cloudflare every time.

## Notes

- The plugin needs `network:request` (only to `api.cloudflare.com`) and
  `content:read` (to find an entry's public URL).
- The token's Account Analytics Read covers every analytics dataset of the
  Cloudflare account, read-only; the plugin only asks for Web Analytics.
- Core Web Vitals come from the same beacon. LCP and INP are shown in
  milliseconds or seconds, CLS as a score; "良好" is the share of samples
  Cloudflare rates good. CLS and INP are only measured in Chromium browsers;
  without such samples the admin page shows "データなし".
- Cloudflare keeps Web Analytics data for about six months and answers up to
  about three months per query, hence the 90-day limit.
