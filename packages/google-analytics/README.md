# @mosugi/emdash-plugin-google-analytics

EmDash native plugin that shows the main numbers of
[Google Analytics 4](https://support.google.com/analytics/answer/10089681)
inside the EmDash admin and to MCP clients: for the whole site, and for one
page. Numbers are read live from the
[Google Analytics Data API](https://developers.google.com/analytics/devguides/reporting/data/v1)
(`batchRunReports` and `runRealtimeReport`) each time you look. Nothing is stored
in the site's database.

- **Admin page** "Google Analytics": the whole site over 7, 28 or 90 days, with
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

```js
googleAnalyticsPlugin({
  propertyId: "123456789",
  hostname: "example.com",
  collections: ["posts"], // editor panel only on these collections (default: all)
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
| `days` | 1 to 365, default 28. The period ends today, in the property's time zone. |
| `top` | Rows for pages, sources, countries, devices and browsers, 1 to 20, default 10. |

The answer has `views`, `activeUsers`, `sessions`, `engagementRate` (0 to 1),
`engagementSecondsPerUser`, `realtimeActiveUsers` (last 30 minutes; `null` if
that report failed), `daily` (`date`, `views`, `activeUsers`), `pages` (`host`,
`path`, `views`, `activeUsers`, `engagementSecondsPerUser`), `sources`
(session source / medium), `countries`, `devices`, `browsers`, the period
(`from`, `to`, `timeZone`), `thresholded` and `reportUrl`.

### `google-analytics__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | 1 to 365, default 28. The period ends today, in the property's time zone. |
| `top` | How many sources and countries to return, 0 to 20, default 5. |

The answer has `views`, `activeUsers`, `engagementSecondsPerUser`, `daily` (one
row per day, 0 when there is no data), `sources`, `countries`, the counted
`host` and `path`, the period, `thresholded` and `reportUrl`. Failures come
back as `{ ok: false, error, message }`, e.g. `NOT_CONFIGURED`, `INVALID_KEY`,
`NO_PUBLIC_URL`, `GOOGLE_AUTH_ERROR` or `GOOGLE_ERROR` (with a hint when the
service account lacks access or the API is not enabled).

A path is matched against GA4's `pagePath` with and without a trailing slash.

## Notes

- The plugin needs `network:request` (only to `oauth2.googleapis.com` and
  `analyticsdata.googleapis.com`) and `content:read` (to find an entry's public
  URL).
- "Views" are GA4's `screenPageViews`, "engagement time" is
  `userEngagementDuration` divided by active users, as in GA4's Pages and
  screens report.
- Today's numbers are partial, and GA4 can still change recent days for up to
  48 hours. When GA4 applies [data thresholds](https://support.google.com/analytics/answer/9383630),
  some rows are withheld; the answer says so with `thresholded: true`.
- Each view of the admin page runs eight Data API reports (two batches and one
  realtime report); a page's numbers run four. Standard properties have a
  generous daily quota, which this stays far below.
