# @mosugi/emdash-plugin-external-media

EmDash native plugin that brings images from outside the site into the media
library. Images are downloaded on the server from allowed hosts (Canva export
URLs by default) and either added as new media or used to replace an entry's
image in place.

## Install

```sh
pnpm add @mosugi/emdash-plugin-external-media
```

```js
// astro.config.mjs
import emdash from "emdash/astro";
import { externalMediaPlugin } from "@mosugi/emdash-plugin-external-media";

export default defineConfig({
  integrations: [
    emdash({
      plugins: [
        externalMediaPlugin(),
        // or: externalMediaPlugin({
        //   allowedHosts: ["export-download.canva.com", "*.example.com"],
        //   collections: ["posts"], // where the editor panel shows (default: every collection)
        // })
      ],
    }),
  ],
});
```

In-place replacement calls EmDash's REST API through a self service binding
named `SELF`, so add it to `wrangler.jsonc` (without it, replacements are
added as new media instead):

```jsonc
"services": [{ "binding": "SELF", "service": "<your-worker-name>" }]
```

## MCP tools

| Tool | What it does |
| --- | --- |
| `external-media__Import_From_Url` | Download an image and add it to the media library, without changing any entry. |
| `external-media__Place_From_Url` | Put an image into an entry in one call: an image field, an image block in a Portable Text field (`blockKey`), or a new image block inserted into one (`insertAfter` a block's `_key`, or `insertAt: "start"` / `"end"`). |
| `external-media__Source_Get` / `external-media__Source_Set` | Read or record the source URL of an image (e.g. the Canva design edit URL). Stored in plugin storage, not shown on the site. `Source_Set` is only for images added without `source`. |

`Place_From_Url` in detail:

- `collection` and `id` are required. `field` may be left out when the collection has only one field of the needed type (image, or Portable Text for blocks); otherwise the call returns `AMBIGUOUS_FIELD` with `candidates`.
- An empty target gets a new image (`mode: "added"` or `"inserted"`). Published entries get a draft change.
- A target that already has an image is changed only with `overwrite: true`; otherwise the call returns `EXISTS` with the `current` image and changes nothing.
- With `overwrite`, a file of the same type (PNG, JPEG or WebP) replaces the media in place, keeping its id (`mode: "replaced"`). This cannot be undone, and every page using it, published ones included, shows the new image at once. The copies of the media metadata stored in entries are refreshed.
- A file of another type, or a site without the `SELF` binding, is added as new media and only this entry is pointed at it (`mode: "swapped"`; the old media stays in the library).

Downloads are limited to 8 MiB and PNG, JPEG, WebP, GIF and AVIF.

## Admin

- **外部メディア page**: images with a recorded source, with a link to open the source (e.g. the Canva design) and the entries using each.
- **外部メディア editor panel**: the images in the entry being edited and their sources. Set `collections` to limit where it shows.

## Using it with Claude and Canva

The Claude skill [`canva-image-to-emdash`](../../claude-plugins/canva-image-to-emdash)
drives this plugin together with Claude's Canva connector: it generates or
autofills the image in Canva, exports it and calls the tools above.

## Requirements

- `emdash` ^1.3.0, `astro` >= 6
- Cloudflare Workers runtime and the `SELF` binding for in-place replacement

## Upgrading from 1.x

`Replace_From_Url` is now `Place_From_Url`. Pass `collection` (there is no
`posts` default) and `overwrite: true` when an image is already set.

## License

MIT
