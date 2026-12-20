---
"@mosugi/emdash-plugin-cloudflare-web-analytics": minor
---

Match the Cloudflare dashboard more closely and explain the differences that remain.

- Core Web Vitals now count bots, as the dashboard does, so LCP, INP and CLS show the same values.
- The "Cloudflare で開く" link now opens the same site (not "all sites") in the dashboard.
- New `excludePaths` setting and option. By default the site overview, widget and `Site_Stats` leave out EmDash's admin (`*/_emdash`); the admin page says which paths were left out. Enter `-` to count every path.
- When Cloudflare samples, the admin page says so next to the top pages, and both MCP tools return `sampleInterval`.
- Fixed: after changing the period, the page form kept showing the old period.
