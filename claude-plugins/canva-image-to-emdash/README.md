# canva-image-to-emdash (Claude skill)

A Claude skill that makes images in Canva and puts them into an EmDash site's
entries: body images generated with Canva AI, and featured images made one of
three ways: autofilled from a Canva brand template, generated as a Canva AI
design with the title in it, or an AI image without text. Claude does the work with connectors you already
have; nothing new is registered with Canva and no API key is needed.

The skill itself is written in Japanese.

## What you need

- **Canva connector** connected in Claude. Featured images from a brand
  template need a Canva plan with brand templates (Pro, Teams, …); the other
  two ways do not.
- **Your EmDash site's MCP server** (`https://<your-site>/_emdash/api/mcp`)
  connected in Claude.
- **[`@mosugi/emdash-plugin-external-media`](../../packages/external-media)**
  3.0 or later installed on the site, with the `SELF` service binding for
  in-place replacement.
- Optional, for featured images in a fixed look: a brand template for the
  site in Canva (e.g. 1200×630 with text fields such as `title` and
  `category`). The skill finds it with Canva's brand template search by the
  site name. Without one, it asks whether to make an AI design or a text-free
  image.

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
- 「テンプレートなしで、AIでアイキャッチを作って」
- 「アイキャッチは文字なしの画像だけでいい」
- 「この記事の本文に、内容に合う画像を2枚入れて」
- 「2つ目の画像を差し替えて」

Changes are saved as drafts. Replacing the file of an image that is already
set (`Replace_Media`) keeps its media id and shows on published pages at once,
so Claude asks you first.

## License

MIT
