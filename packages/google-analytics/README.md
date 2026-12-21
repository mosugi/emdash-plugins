# @mosugi/emdash-plugin-google-analytics

EmDash native plugin that shows the main numbers of
[Google Analytics 4](https://support.google.com/analytics/answer/10089681)
inside the EmDash admin and to MCP clients: for the whole site, and for one
page. Numbers are read live from the
[Google Analytics Data API](https://developers.google.com/analytics/devguides/reporting/data/v1)
(`batchRunReports` and `runRealtimeReport`) each time you look. Nothing is stored
in the site's database.

- **Admin page** "Google Analytics": the whole site over the last 7, 28 or 90
  complete days, each number with the previous period of the same length, with
  views, active users, sessions, engagement rate, average engagement time per
  user, active users in the last 30 minutes, a daily chart, top pages, session
  source / medium, countries, devices and browsers. Each top page has a button
  that opens its own numbers, and a form takes any URL or path.
- **Dashboard widget** "Google Analytics（直近7日）": views, active users,
  realtime users, a small chart and the top 5 pages of the last 7 days.
- **Entry editor panel** "GA4": the numbers for the entry being edited, once it
  is published.
- **MCP tools** `google-analytics__Site_Stats` (the site overview) and
  `google-analytics__Page_Stats` (one URL, path or entry), as JSON. Claude and
  other MCP clients connected to the site can use them.

It covers the main numbers, not everything GA4 has (no explorations,
comparisons, events or conversions); open GA4 for those. The site overview and
each page's numbers end with a "GA4 で開く" link to GA4's Pages and screens
report, and the MCP tools return it as `reportUrl`. For one page the link fills
the report's search box with the page's last path segment (for
`/posts/hello` it searches `hello`). That link form is not documented by
Google, opens GA4's default date range, and needs access to the property.

## Why not GA4 itself or Google's own MCP server

Both need a Google account with access to the GA4 property, and Google's
[Analytics MCP server](https://developers.google.com/analytics/devguides/MCP)
runs on your own computer, or on a server you host with Google sign-in set up.
With this plugin the site holds one read-only service account, and who sees the
numbers follows EmDash's own roles: every screen and MCP tool needs
`content:read_drafts` (contributors and up). Subscribers can't see them, and
nobody else needs access to the property. The numbers also come through the MCP
server the site already has.

The site must already send GA4 data (for example with a measurement ID `G-…`
in an analytics plugin).

## Install

```sh
pnpm add @mosugi/emdash-plugin-google-analytics
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { googleAnalyticsPlugin } from "@mosugi/emdash-plugin-google-analytics";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [googleAnalyticsPlugin()],
    }),
  ],
});
```

After installing or upgrading, approve the plugin's MCP tools in the admin if
EmDash asks.

## Configure

The plugin needs a GA4 property ID and a service account key. Set them on the
plugin's settings page in the admin (Plugins → Google Analytics → Settings), or
pass the non-secret ones as options. A value on the settings page wins over the
option.

| Setting | Option | What it is |
| --- | --- | --- |
| プロパティ ID | `propertyId` | The GA4 property's numeric ID, from Admin → Property details (e.g. `123456789`). It is not the measurement ID `G-…`. `properties/123456789` is accepted too. |
| ホスト名（任意） | `hostname` | The host to count, e.g. `example.com`. The site overview and the widget count only this host, and a path given without a host counts on it. Leave it empty to count every host of the property (top pages then show their host). A full URL always counts its own host. Realtime users always count the whole property. |
| サービスアカウントの鍵（JSON） | `serviceAccountKeyEnv` (name of a Workers secret) | The service account key, see below. |
| キャッシュする時間（分） | `cacheMinutes` | How long to keep an answer in memory, 0 to 60 minutes, default 10. 0 turns the cache off. See [Cache](#cache). |

```js
googleAnalyticsPlugin({
  propertyId: "123456789",
  hostname: "example.com",
  collections: ["posts"], // editor panel only on these collections (default: all)
  cacheMinutes: 10,
});
```

### Service account

1. In [Google Cloud](https://console.cloud.google.com/), pick or create a
   project and enable the **Google Analytics Data API** (APIs & Services →
   Library).
2. IAM & Admin → Service Accounts → **Create service account**. It needs no
   Google Cloud role.
3. On the service account, Keys → Add key → Create new key → **JSON**. The key
   file downloads once; keep it only until you have stored it below.
4. In GA4, Admin → Property access management → **+** → Add users, enter the
   service account's email (`…@….iam.gserviceaccount.com`) and give it the
   **Viewer** role.

Then give the key to the plugin in one of two ways:

- **Workers secret**: `wrangler secret put GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY`
  and paste the whole JSON file, or `wrangler secret put
  GOOGLE_ANALYTICS_SERVICE_ACCOUNT_KEY < key.json`. Use `serviceAccountKeyEnv`
  to pick another name.
- **Settings page**: paste the whole JSON into "サービスアカウントの鍵（JSON）".
  It is a secret field, which EmDash encrypts. This needs the
  `EMDASH_ENCRYPTION_KEY` secret on the site (`emdash secrets generate` makes
  one); without it the key can't be saved or read.

The settings page value is used when it is set and readable; otherwise the
Workers secret. The plugin signs in with the key (OAuth 2.0 JWT bearer, scope
`analytics.readonly`) and keeps the short-lived access token in memory only.

## MCP tools

### `google-analytics__Site_Stats`

| Input | |
| --- | --- |
| `days` | 1 to 365, default 28. Complete days ending yesterday, in the property's time zone. |
| `top` | Rows for pages, sources, countries, devices and browsers, 1 to 20, default 10. |

The answer has `views`, `activeUsers`, `sessions`, `engagementRate` (0 to 1),
`engagementSecondsPerUser`, `realtimeActiveUsers` (last 30 minutes; `null` if
that report failed), `daily` (`date`, `views`, `activeUsers`), `pages` (`host`,
`path`, `views`, `activeUsers`, `engagementSecondsPerUser`), `sources`
(session source / medium), `countries`, `devices`, `browsers`, the period
(`from`, `to`, `timeZone`), `thresholded`, `reportUrl`, and the
[shared fields](#shared-fields). Its `metrics` are `views`, `activeUsers`,
`sessions`, `engagementRate` and `engagementSecondsPerUser`.

### `google-analytics__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | 1 to 365, default 28. Complete days ending yesterday, in the property's time zone. |
| `top` | How many sources and countries to return, 0 to 20, default 5. |

The answer has `views`, `activeUsers`, `engagementSecondsPerUser`, `daily` (one
row per day, 0 when there is no data), `sources`, `countries`, the counted
`host` and `path`, the period, `thresholded`, `reportUrl`, and the
[shared fields](#shared-fields). Its `metrics` are `views`, `activeUsers` and
`engagementSecondsPerUser`.

A path is matched against GA4's `pagePath` with and without a trailing slash.

### Shared fields

The four analytics plugins of this repository (Cloudflare Web Analytics, Google
Analytics, Search Console and Clarity) answer in the same shape, so their
numbers can be read side by side:

| Field | |
| --- | --- |
| `period` | `{ start, end, days, timeZone }`: the days counted, both ends included. Here the last `days` complete days ending yesterday, in the property's time zone. Today is left out because it is partial. |
| `previousPeriod` | The same number of days right before `period`. |
| `path`, `url` | The page's path, and its full URL when the host is known (`null` for the whole site). |
| `metrics` | `{ name, label, unit, value, previous, change, changeRate }` for each main number. `previous` is the value over `previousPeriod`, `change` is `value - previous`, and `changeRate` is `change / previous` (`0.25` for +25%; `null` when `previous` is 0). `unit` is `count`, `ratio` (0 to 1) or `seconds`. |
| `links` | `{ label, url }`: the same report in GA4 (`reportUrl`). |
| `cached`, `fetchedAt` | Whether the answer came from the [cache](#cache), and when Google was asked. |

Failures come back as `{ ok: false, error, message }`. `error` is one of
`NOT_CONFIGURED` (no property ID or key, or the key is not a valid service
account key), `INVALID_INPUT` (a bad URL, period or missing input),
`NO_PUBLIC_URL`, `NO_NETWORK`, `UNREACHABLE` (Google could not be reached),
`AUTH_ERROR` (the key was refused, the service account has no access to the
property, or the Data API is not enabled; the message says which and what to
do), `RATE_LIMITED` (the property's quota is used up) or `UPSTREAM_ERROR` (any
other error from Google).

## Metrics

| Name | Label | How GA4 counts it |
| --- | --- | --- |
| `views` | 表示回数 | Web pages and app screens viewed (`screenPageViews`: `page_view` and `screen_view` events). Repeated views of the same page count each time. |
| `activeUsers` | アクティブユーザー | Distinct users who engaged with the site in the period: a user with an engaged session, or for whom GA4 collected a `first_visit` event or engagement time. Users are told apart by GA4's cookie (and User-ID when set). |
| `sessions` | セッション | Sessions that started in the period. A session ends after 30 minutes without activity by default (the timeout can be changed in GA4), so one reader can have several. |
| `engagementRate` | エンゲージメント率 | Engaged sessions divided by sessions. An engaged session lasts longer than 10 seconds, has a key event, or has 2 or more page views. |
| `engagementSecondsPerUser` | 平均エンゲージメント時間 | `userEngagementDuration` (seconds the page was in the foreground) divided by active users, as in GA4's Pages and screens report. |

Google's definitions:
[user metrics](https://support.google.com/analytics/answer/12253918),
[engagement rate](https://support.google.com/analytics/answer/12195621),
[sessions](https://support.google.com/analytics/answer/12798876).

The same words mean different things in the other analytics plugins:

- **Views** here come from the GA4 tag. Cloudflare Web Analytics' page views
  come from its own beacon, and ad blockers and consent banners stop the two
  differently, so the numbers differ even for the same page.
- **Sessions** and **active users** here are not Cloudflare's visits (arrivals
  from another site or a direct link, without cookies) nor Clarity's sessions.
- Search Console counts appearances and clicks in Google Search, not visits to
  the site.

## Cache

The Data API has per-property quotas. To spare them, the plugin keeps each
successful answer in the Worker's memory for `cacheMinutes` (default 10, at
most 60), keyed by a hash of the key, the property, the date and the question.
Nothing is written to the site's database, KV or any other storage: the cache
lives only as long as the Worker isolate, every isolate has its own, and errors
are never kept. Answers from it say `cached: true`. Set 0 to ask Google every
time. The access token is kept in memory the same way, until it expires.

## Notes

- The plugin needs `network:request` (only to `oauth2.googleapis.com` and
  `analyticsdata.googleapis.com`) and `content:read` (to find an entry's public
  URL).
- Today is left out because it is partial, and GA4 can still change the last
  days for up to 48 hours. When GA4 applies [data thresholds](https://support.google.com/analytics/answer/9383630),
  some rows are withheld; the answer says so with `thresholded: true`.
- Each view of the admin page runs nine Data API reports (eight in two batches,
  including the previous period's totals, and one realtime report); a page's
  numbers run five in one batch. Cached answers run none. Standard properties have a
  generous daily quota, which this stays far below.
