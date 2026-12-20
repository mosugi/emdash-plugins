# @mosugi/emdash-plugin-clarity

EmDash native plugin that shows the main numbers of
[Microsoft Clarity](https://clarity.microsoft.com/) inside the EmDash admin, for
the whole site and for one page, and gives them to MCP clients such as Claude.
Numbers are read from Clarity's
[Data Export API](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-data-export-api)
when you ask for them. Nothing is written to the site's database.

- **Admin page** "Clarity": sessions (bots excluded), users, pages per session,
  average scroll depth, engagement time, and the share of sessions with rage
  clicks, dead clicks, quick backs, excessive scrolling, script errors and error
  clicks, for the last 1, 2 or 3 days. Below that, the pages with their sessions,
  scroll depth and rage and dead click shares; each has a button that opens the
  page's own numbers, and a form takes any URL or path. If Clarity also returns
  breakdowns such as devices or browsers, they are shown as tables.
- **Dashboard widget** "Clarity（直近3日）": sessions, users, scroll depth and
  the top 5 pages.
- **Entry editor panel** "Clarity": the numbers for the entry being edited, once
  it is published.
- **MCP tools** `clarity__Site_Stats` (the site and its pages) and
  `clarity__Page_Stats` (one URL, path or entry), as JSON.

Heatmaps and session recordings stay in Clarity; the API doesn't export them.
When a project ID is set, every view ends with a "Clarity で開く" link (it
needs a Clarity login). For the site it opens the project's dashboard; for one
page it opens the dashboard filtered to sessions that visited that page, with
links to the page's recordings and heatmaps beside it. The MCP tools return
them as `dashboardUrl`, `recordingsUrl` and `heatmapsUrl`. The filter is the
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
- **Answers are reused from memory** for 60 minutes (`cacheMinutes`), by every
  screen and both MCP tools. They live only in the Worker's memory, are never
  written to the database or KV, and are gone when the isolate is recycled, which
  can happen sooner. `cached` and `fetchedAt` in the MCP answers say which.

So the most a period costs is 2 requests per hour, and usually less.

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

| Option only | |
| --- | --- |
| `cacheMinutes` | Minutes an answer is reused from memory. Default 60. `0` asks Clarity every time (each press then uses requests). |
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

Failures come back as `{ ok: false, error, message }`, e.g. `NOT_CONFIGURED`,
`RATE_LIMITED`, `NO_PUBLIC_URL` or `CLARITY_ERROR`.

## Notes

- The plugin needs `network:request` (only to `www.clarity.ms`) and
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
