---
"@mosugi/emdash-plugin-clarity": minor
---

The admin page, the widget and the entry editor panel now pick up to five recordings worth watching (sessions with rage clicks, errors and so on, then the longest) and link to each. They come from the endpoint of Microsoft's Clarity MCP server, with the same API token, so the plugin now also connects to `clarity.microsoft.com`. When it can't be used, the numbers still show, with a link to Clarity's list of recordings.

The screens are readable on a phone: recordings come first with a button that opens the top one, numbers are folded into a two-column grid instead of one row of narrow cards, only the events that happened are listed, and notes and breakdowns are folded.
