# canva-image-to-emdash (Claude skill)

A Claude skill that makes images in Canva and puts them into an EmDash site's
entries: body images generated with Canva AI, and featured images autofilled
from a Canva brand template. Claude does the work with connectors you already
have; nothing new is registered with Canva and no API key is needed.

The skill itself is written in Japanese.

## What you need

- **Canva connector** connected in Claude. Featured images use a Canva brand
  template, which needs a Canva plan with brand templates (Pro, Teams, …).
- **Your EmDash site's MCP server** (`https://<your-site>/_emdash/api/mcp`)
  connected in Claude.
- **[`@mosugi/emdash-plugin-external-media`](../../packages/external-media)**
  installed on the site, with the `SELF` service binding for in-place
  replacement.
- For featured images: a brand template for the site in Canva (e.g. 1200×630
  with text fields such as `title` and `category`). The skill finds it with
  Canva's brand template search by the site name, or asks you.

## Install

Claude Code:

```sh
/plugin marketplace add mosugi/emdash-plugins
/plugin install canva-image-to-emdash@emdash-plugins
```

Claude app (claude.ai): zip the `skills/canva-image-to-emdash` folder and
upload it as a skill in Claude's settings.

## Use

Ask in your own words, for example:

- 「この記事のアイキャッチを作って」
- 「この記事の本文に、内容に合う画像を2枚入れて」
- 「2つ目の画像を差し替えて」

Changes are saved as drafts. Replacing an existing featured image overwrites
the published file, so Claude asks before doing it.

## License

MIT
