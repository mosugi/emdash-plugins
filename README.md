# emdash-plugins

[EmDash](https://github.com/emdash-cms/emdash) plugins, published to npm under the `@mosugi` scope.

| Package | Description |
| --- | --- |
| [`@mosugi/emdash-plugin-external-media`](./packages/external-media) | Import images from allowed URLs (e.g. Canva exports), or files sent to a one-time upload URL (e.g. draw.io PNGs from a sandbox), into the media library, replace media files in place keeping their id, and place images in Portable Text bodies, as MCP tools. |
| [`@mosugi/emdash-plugin-og-image`](./packages/og-image) | Default Open Graph image (title and site name) for entries without one, rendered on Workers. |
| [`@mosugi/emdash-plugin-mermaid`](./packages/mermaid) | Draws `mermaid` code blocks as diagrams (like Notion): inline SVG rendered on the server in the site's colours, and MCP tools to check and place diagrams. |
| [`@mosugi/emdash-plugin-container`](./packages/container) | Lays out parts of a body as sections (cards, steps, FAQ, tabs, callouts, stats and more) between two marker blocks, rendered on the server in the site's design. Parts are imported as user sections from an admin page. |
| [`@mosugi/emdash-plugin-cloudflare-web-analytics`](./packages/cloudflare-web-analytics) | Cloudflare Web Analytics for the site's writers, gated by EmDash roles instead of Cloudflare accounts: a site overview (top pages, referrers, countries, devices, browsers, Core Web Vitals), a dashboard widget, an entry editor panel, and MCP tools for the site and for one page. Read live from Cloudflare; nothing is stored. |
| [`@mosugi/emdash-plugin-clarity`](./packages/clarity) | Microsoft Clarity for the site's writers, gated by EmDash roles instead of Clarity logins: sessions, users, scroll depth, engagement time and rage / dead click shares for the site and each page, as an admin page, a dashboard widget, an entry editor panel and MCP tools. Built around the Data Export API's limits (last 1 to 3 days, 10 requests a day): nothing is fetched until asked, one request covers every page, and answers are reused from memory, never stored. |
| [`@mosugi/emdash-plugin-search-console`](./packages/search-console) | Google Search Console for the site's writers, gated by EmDash roles instead of Google accounts: a site overview (clicks, impressions, CTR, position, top queries and pages, countries, devices), a dashboard widget, an entry editor panel with the page's queries, and MCP tools for the site and for one page. Read live with a service account; nothing is stored. |
| [`@mosugi/emdash-plugin-google-analytics`](./packages/google-analytics) | Google Analytics 4 for the site's writers, gated by EmDash roles instead of GA4 property access: a site overview (views, users, engagement, realtime users, top pages, sources, countries, devices, browsers), a dashboard widget, an entry editor panel, and MCP tools for the site and for one page, through a read-only service account. Read live from the Data API; nothing is stored. |

## Claude skills

| Skill | Description |
| --- | --- |
| [`canva-image-to-emdash`](./claude-plugins/canva-image-to-emdash) | Make images in Canva (AI-generated body images, featured images from a brand template) and put them into entries, using Claude's Canva connector, the site's MCP server and `external-media`. |
| [`mermaid-diagram-to-emdash`](./claude-plugins/mermaid-diagram-to-emdash) | Find what in an article is clearer as a diagram, write it in Mermaid, check it and insert it as a `mermaid` code block, using the site's MCP server and `mermaid`. |

Install in Claude Code with `/plugin marketplace add mosugi/emdash-plugins`, then
`/plugin install <skill>@emdash-plugins` (e.g. `canva-image-to-emdash`). Skills are not npm
packages and are not released with Changesets.

## Development

```sh
pnpm install
pnpm typecheck
pnpm build
```

Packages live in `packages/<name>` and are named `@mosugi/emdash-plugin-<name>`.
In the workspace, `exports` point at `src/*.ts`; the published package uses
`publishConfig.exports`, which points at the built `dist/`.

## Releasing

Releases use [Changesets](https://github.com/changesets/changesets) and npm
Trusted Publishing (OIDC), so no npm token is stored in the repository.
Publishing runs `pnpm -r publish` directly (not `changeset publish`) so the
OIDC and publish output shows up in the workflow log, then `changeset tag`
creates the tags and GitHub releases.

1. Add a changeset with your change: `pnpm changeset`.
2. Merge to `main`. The Release workflow opens a "Version Packages" PR.
3. Merge that PR. The workflow builds and publishes the bumped packages to npm with provenance.

### Adding a package

1. Create `packages/<name>` with `"name": "@mosugi/emdash-plugin-<name>"`, the same `scripts` / `publishConfig` shape as `packages/external-media`, and a README.
2. npm only lets you configure a trusted publisher on a package that already exists, so publish a placeholder once by hand (e.g. a `0.0.0` package.json with only `name` and `version`).
3. On npmjs.com, open the package's Settings → Trusted Publisher and add GitHub Actions with repository `mosugi/emdash-plugins` and workflow `release.yml`.
4. Merge to `main` (or run the Release workflow by hand). It publishes every package version not yet on npm.
