# mermaid-diagram-to-emdash (Claude skill)

A Claude skill that adds diagrams to an EmDash site's entries. Claude reads
the article, picks the parts that are easier to follow as a diagram (steps
and branches, exchanges between people or systems, state changes, data
relations, numbers over time), writes them in Mermaid, checks the result with
the site's renderer and inserts them as code blocks in the `mermaid` language,
which the plugin draws as diagrams (as Notion does). It can also revise
diagrams already in an entry.

The diagrams are stored as ordinary code blocks and drawn by the site as SVG
in its own colours, so they can be edited later in the admin like any other
code block, and they stay readable as code if the plugin is removed.

The skill itself is written in Japanese.

## What you need

- **Your EmDash site's MCP server** (`https://<your-site>/_emdash/api/mcp`)
  connected in Claude.
- **[`@mosugi/emdash-plugin-mermaid`](../../packages/mermaid)** installed on
  the site.

## Install

Claude Code:

```sh
/plugin marketplace add mosugi/emdash-plugins
/plugin install mermaid-diagram-to-emdash@emdash-plugins
```

Claude app (claude.ai): zip the `skills/mermaid-diagram-to-emdash` folder and
upload it as a skill in Claude's settings.

## Use

Ask in your own words, for example:

- 「この記事に図解を入れて」
- 「セットアップ手順のところをフローチャートにして」
- 「認証のやり取りをシーケンス図で説明して」
- 「2つ目の図を縦向きに直して」

Changes are saved as drafts; Claude does not publish the entry.

## License

MIT
