# @mosugi/emdash-plugin-search-console

EmDash native plugin that shows the main numbers of
[Google Search Console](https://search.google.com/search-console/about) inside the
EmDash admin and to MCP clients: for the whole site, and for one page. Numbers are
read live from the
[Search Console API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
(`searchAnalytics.query`, web search) each time you look, with a Google Cloud
service account. Nothing is stored in the site's database; only the short-lived
access token is kept in memory.

- **Admin page** "Search Console": the property over 7, 28 or 90 days, with
  clicks, impressions, CTR, average position, a daily chart, top queries, top
  pages, countries and devices. Each top page has a button that opens its own
  numbers and queries, and a form takes any URL or path.
- **Dashboard widget** "Search Console（直近7日）": clicks, impressions, a small
  chart and the top 5 pages of the last 7 days.
- **Entry editor panel** "検索": the numbers and top queries of the entry being
  edited, once it is published.
- **MCP tools** `search-console__Site_Stats` (the site overview) and
  `search-console__Page_Stats` (one URL, path or entry, with its queries), as JSON.
  Claude and other MCP clients connected to the site can use them.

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

Both take `days` (1 to 480, default 28; the range ends today in Pacific time, as
Search Console counts days) and `top` (rows per list, default 10).

### `search-console__Site_Stats`

The answer has `clicks`, `impressions`, `ctr` (0 to 1), `position` (average,
1 is the top), `daily`, and the top `queries`, `pages` (full URLs), `countries`
(ISO 3166-1 alpha-3, e.g. `JPN`) and `devices`, each row with the same four
metrics. With a hostname set, only that host's pages are counted.

### `search-console__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |

The answer has the four metrics, `daily`, the `queries` and `countries` the page
was shown for, the counted `host` and `path`, and `searchConsoleUrl`. The URL is
matched with and without a trailing slash. Failures come back as
`{ ok: false, error, message }`, e.g. `NOT_CONFIGURED`, `INVALID_KEY`,
`AUTH_ERROR`, `NO_PUBLIC_URL` or `GOOGLE_ERROR` (a 403 means the service account
isn't a user of the property, or the API isn't enabled).

## Notes

- The plugin needs `network:request` (only to `oauth2.googleapis.com` and
  `searchconsole.googleapis.com`) and `content:read` (to find an entry's public
  URL).
- The last two or three days are preliminary (`dataState: "all"`) and change as
  Search Console fills them in.
- Query rows leave out anonymized queries, so they add up to less than the
  totals. Site totals are by property; a page's totals are by page.
- Search Console keeps 16 months of data, hence the 480-day limit.
