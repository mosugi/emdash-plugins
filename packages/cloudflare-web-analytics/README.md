# @mosugi/emdash-plugin-cloudflare-web-analytics

EmDash native plugin that shows [Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/)
for one page of the site: pageviews, visits, a daily series, top referrers and
countries. Numbers are read live from Cloudflare's
[GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/)
(dataset `rumPageloadEventsAdaptiveGroups`) each time you ask. Nothing is stored
in the site's database.

- **MCP tool** `cloudflare-web-analytics__Page_Stats`: give a URL, a path or an
  entry (collection and id) and a period, get the numbers as JSON. Claude and
  other MCP clients connected to the site can use it.
- **Admin page** "Web Analytics": type a URL or path, pick 7, 30 or 90 days.
- **Entry editor panel** "閲覧数": the numbers for the entry being edited, once it
  is published.

The site must already send Web Analytics data (the JS beacon, or automatic setup
for a proxied hostname). Counts are sampled estimates from Cloudflare, often in
steps of 10, with bots excluded and days in UTC, so a page with few visits can
show 0.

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
| Hostname (optional) | `hostname` | The host to count when you give a path without a host, e.g. `example.com`. Leave it empty to count the path on every host of the site tag. A full URL always counts its own host. |
| API token | `apiTokenEnv` (name of a Workers secret) | A Cloudflare API token that can read analytics, see below. |

```js
cloudflareWebAnalyticsPlugin({
  accountId: "0123456789abcdef0123456789abcdef",
  siteTag: "fedcba9876543210fedcba9876543210",
  hostname: "example.com",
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

## MCP tool

`cloudflare-web-analytics__Page_Stats`

| Input | |
| --- | --- |
| `url` | Full URL (`https://example.com/posts/hello`) or path (`/posts/hello`). |
| `collection`, `id` | Instead of `url`: an entry. Its public URL is used; an unpublished entry has none. |
| `days` | 1 to 90, default 30. The period ends now. |
| `top` | How many referrers and countries to return, 0 to 20, default 5. |

The answer has `pageviews`, `visits`, `daily` (one row per UTC day, 0 when
there is no data), `referrers` (`(direct)` means no referrer), `countries`,
the counted `host` and `path`, and the period. Failures come back as
`{ ok: false, error, message }`, e.g. `NOT_CONFIGURED`, `NO_PUBLIC_URL` or
`CLOUDFLARE_ERROR`.

A path is matched with and without a trailing slash.

## Notes

- The plugin needs `network:request` (only to `api.cloudflare.com`) and
  `content:read` (to find an entry's public URL).
- Cloudflare keeps Web Analytics data for about six months and answers up to
  about three months per query, hence the 90-day limit.
