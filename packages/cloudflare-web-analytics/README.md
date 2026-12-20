# @mosugi/emdash-plugin-cloudflare-web-analytics

EmDash native plugin that shows the main numbers of
[Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/)
inside the EmDash admin: for the whole site, and for one page. Numbers are read
live from Cloudflare's
[GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/)
(datasets `rumPageloadEventsAdaptiveGroups` and `rumWebVitalsEventsAdaptiveGroups`)
each time you look. Nothing is stored in the site's database.

- **Admin page** "Web Analytics": the whole site over 7, 30 or 90 days, with
  pageviews, visits, a daily chart, top pages, referrers, countries, devices,
  browsers and Core Web Vitals (LCP, INP and CLS at the 75th percentile, with the
  share of good samples). Each top page has a button that opens its own numbers,
  and a form takes any URL or path.
- **Dashboard widget** "Web Analytics（直近7日）": pageviews, visits, a small
  chart and the top 5 pages of the last 7 days.
- **Entry editor panel** "閲覧数": the numbers for the entry being edited, once it
  is published.
- **MCP tools** `cloudflare-web-analytics__Site_Stats` (the site overview) and
  `cloudflare-web-analytics__Page_Stats` (one URL, path or entry), as JSON.
  Claude and other MCP clients connected to the site can use them.

It covers the main numbers, not everything the Cloudflare dashboard has (no
filters, comparisons or per-page Web Vitals); open the dashboard for those.
The site overview and each page's numbers end with a "Cloudflare で開く" link
to the same site, host, path and range in the dashboard's Web Analytics, and the
MCP tools return it as `dashboardUrl`. The link needs a Cloudflare login, and the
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
steps of 10, with bots excluded and days in UTC, so a page with few visits can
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
| Paths to leave out (optional) | `excludePaths` | Path prefixes the site overview, the widget and `Site_Stats` don't count, separated by commas or new lines. `*` matches any characters. Default `*/_emdash`, i.e. EmDash's admin and API. Enter `-` (or pass `[]`) to count every path. A pattern of only `*` is ignored, since it would leave nothing to count. One page's own numbers always count it. |

```js
cloudflareWebAnalyticsPlugin({
  accountId: "0123456789abcdef0123456789abcdef",
  siteTag: "fedcba9876543210fedcba9876543210",
  hostname: "example.com",
  excludePaths: ["*/_emdash", "/preview"], // default: ["*/_emdash"]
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
| `days` | 1 to 90, default 30. The period ends now. |
| `top` | Rows for pages, referrers, countries, devices and browsers, 1 to 20, default 10. |

The answer has `pageviews`, `visits`, `daily`, `pages` (`host`, `path`,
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
| `days` | 1 to 90, default 30. The period ends now. |
| `top` | How many referrers and countries to return, 0 to 20, default 5. |

The answer has `pageviews`, `visits`, `daily` (one row per UTC day, 0 when
there is no data), `referrers` (`(direct)` means no referrer), `countries`,
the counted `host` and `path`, the period and `sampleInterval`. Failures come back as
`{ ok: false, error, message }`, e.g. `NOT_CONFIGURED`, `NO_PUBLIC_URL` or
`CLOUDFLARE_ERROR`.

A path is matched with and without a trailing slash.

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
