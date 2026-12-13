# @mosugi/emdash-plugin-external-media

EmDash native plugin that brings images from outside the site into the media
library. Images are downloaded on the server from allowed hosts (Canva export
URLs by default), or sent by the caller to a one-time upload URL, and either
added as new media or used as the new file of an existing media item, keeping
its id.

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
        //   folder: "Canva", // media folder for new images (default "外部メディア"; false = Main library)
        //   collections: ["posts"], // where the editor panel shows (default: every collection)
        // })
      ],
    }),
  ],
});
```

In-place replacement and filing new images in a media folder call EmDash's
REST API through a self service binding named `SELF`, so add it to
`wrangler.jsonc` (without it, `Replace_Media` returns `REPLACE_UNAVAILABLE`
and new images stay in the Main library, with a warning in the tool result):

```jsonc
"services": [{ "binding": "SELF", "service": "<your-worker-name>" }]
```

## MCP tools

The tools follow core `media_upload`: they add media and return it, and the
entry is changed by the caller with the core content tools.

| Tool | What it does |
| --- | --- |
| `external-media__Import_From_Url` | Download an image and add it to the media library. Returns the media item, like `media_upload`. |
| `external-media__Upload_Url` | Get a one-time URL to send a local image file to (see [Uploading a file](#uploading-a-file)). |
| `external-media__Import_Uploaded` | `Import_From_Url` for an uploaded file: takes `uploadId` instead of `url`. |
| `external-media__Replace_Media` | Give an existing media item a new file (`url` or `uploadId`), keeping its id. |
| `external-media__Place_Media` | Put a media item into a Portable Text field as an image block. |
| `external-media__Source_Get` / `external-media__Source_Set` | Read or record the source URL of an image (e.g. the Canva design edit URL). Stored in plugin storage, not shown on the site. `Source_Set` is only for images added without `source`. |

Using a new image in an entry:

- **Image field** (e.g. a featured image): core `content_update` with the
  field set to the `mediaId`. EmDash fills in the rest of the image value.
- **Portable Text body**: `Place_Media` with `mediaId`, `collection`, `id` and
  one of `insertAfter` (a block's `_key`), `insertAt` (`"start"` / `"end"`) or
  `blockKey` (an existing image block, which is pointed at this media and keeps
  its other settings). The block gets the media's URL, width, height, alt and
  caption, so the body does not have to be rewritten with `content_update`.
  `field` may be left out when the collection has one Portable Text field;
  otherwise the call returns `AMBIGUOUS_FIELD` with `candidates`. Published
  entries get a draft change.

`Replace_Media` in detail:

- Give `mediaId` and exactly one of `url` or `uploadId`. The media id can be
  read from the entry (`content_get`) or found with `Source_Get`.
- The new file must have the same type as the current one (PNG, JPEG or
  WebP). Otherwise the call returns `TYPE_MISMATCH` and changes nothing; import
  the new file and point the entry at it instead (only that entry changes, and
  the old media stays in the library). GIF and AVIF media return
  `NOT_REPLACEABLE`.
- This cannot be undone, and every page using the media, published ones
  included, shows the new image at once. The copies of the media metadata
  stored in entries (width, height, URL) are refreshed. `alt`, `caption` and
  `source` update the media item when given.

New images are filed in the media folder set by `folder` (default `外部メディア`, created when missing) instead of the Main library. Results include `folderId` and `folder`, or a `warnings` entry when the image stayed in the Main library. Filing runs with the caller's permissions: creating the folder and moving an image the plugin uploaded need `media:edit_any` (editors and admins), so for authors the image stays in the Main library with a warning.

Downloads are limited to 8 MiB and PNG, JPEG, WebP, GIF and AVIF.

## Uploading a file

For an image the caller has as a file (e.g. a PNG exported from draw.io in
Claude's sandbox) and no public URL for. The file never goes through a tool
argument: base64 in a tool call costs the model a token per few bytes and
breaks on larger files, so the tools hand out a URL and the bytes go there
directly, as with the Canva connector's upload URLs.

1. `external-media__Upload_Url` with `filename` (with extension), `contentType`
   (`image/png`, `image/jpeg` or `image/webp`) and the exact `size` in bytes.
   It returns `uploadUrl`, `uploadId`, `expiresAt` (10 minutes) and `placeBy`
   (1 hour).
2. POST the raw file to `uploadUrl`:

   ```sh
   curl -fsS -X POST -H 'Content-Type: application/octet-stream' \
     --data-binary @diagram.png "$uploadUrl"
   ```

   Only a raw body with `Content-Type: application/octet-stream` is accepted
   (no multipart, no base64). The body must be exactly `size` bytes and its
   first bytes must show the declared type. The file is then added to the
   media library exactly as sent: no re-encoding, optimisation or metadata
   stripping, so a draw.io PNG keeps its diagram (`tEXt` / `zTXt` chunks) and
   can be opened in draw.io again.
3. `external-media__Import_Uploaded` with `uploadId` (and `alt`, `caption`,
   `source`) to keep it as new media, or `external-media__Replace_Media` with
   `mediaId` and `uploadId` to make it the new file of an existing media item.
4. Use the media in the entry as above: `content_update` for an image field,
   `Place_Media` for a Portable Text body.

Rules:

- An upload URL works for one POST, until `expiresAt`. A POST that fails a
  check (size, type, `Content-Type`) spends it; call `Upload_Url` again.
- The URL carries a random 256-bit token; only its hash is stored. The upload
  route itself is public, so a client without the MCP credentials (curl in a
  sandbox) can send the file; everything else uses the MCP caller's
  credentials.
- An `uploadId` belongs to the user who called `Upload_Url`: other users get
  `UPLOAD_NOT_FOUND`. It can be imported or used for a replacement once
  (`UPLOAD_USED` afterwards), and only until `placeBy` (`UPLOAD_EXPIRED`).
- Between the POST and `Import_Uploaded` the file is a media item in the Main
  library that no entry uses yet. When imported it is filed in the external
  media folder; when it replaced another item in place, it is deleted. Files
  not used by `placeBy` are deleted, together with expired upload records,
  the next time one of the upload tools runs, unless an entry uses them (for
  example when someone picked one in the admin in the meantime).
- An upload counts as used from the moment `Import_Uploaded` or
  `Replace_Media` starts writing with it. A call that fails after that point
  cannot be retried with the same `uploadId`; call `Upload_Url` again. A call
  refused before that point (e.g. `TYPE_MISMATCH`) leaves it usable.
- The limit is 8 MiB, whatever the site's `maxUploadSize`: EmDash reads at most
  8 MiB from a plugin route's body.
- `uploadUrl` is on the site's own domain (`/_emdash/api/plugins/external-media/upload`).
  A sandbox whose network goes through an allowlist (e.g. Claude's cloud
  environment) must allow that domain.

## Admin

- **外部メディア editor panel**: the images in the entry being edited, each with a link to open its source (e.g. the Canva design). Set `collections` to limit where it shows.

The separate 外部メディア admin page was removed in 2.1.0. EmDash (as of 1.7) has no plugin extension point in the media library's detail dialog, so sources cannot be shown there yet.

## Using it with Claude and Canva

The Claude skill [`canva-image-to-emdash`](../../claude-plugins/canva-image-to-emdash)
drives this plugin together with Claude's Canva connector: it generates or
autofills the image in Canva, exports it and calls the tools above.

## Requirements

- `emdash` ^1.3.0, `astro` >= 6
- Cloudflare Workers runtime and the `SELF` binding for in-place replacement

## Upgrading

EmDash ties the approval of a plugin's MCP tools to their definitions (names, descriptions, input and output schemas). When an upgrade changes any of them, as 2.1.0 and 3.0.0 do, the tools disappear from MCP until an admin turns them off and on again under the plugin's MCP settings in the admin.

## Upgrading from 2.x

`Place_From_Url` was removed. Its jobs are split along the lines of core
`media_upload`:

| 2.x | 3.0 |
| --- | --- |
| `Place_From_Url` into an image field | `Import_From_Url`, then `content_update` with the field set to the `mediaId` |
| `Place_From_Url` with `insertAfter` / `insertAt` | `Import_From_Url`, then `Place_Media` with the same arguments |
| `Place_From_Url` with `overwrite`, same file type (`mode: "replaced"`) | `Replace_Media` with `mediaId` and `url` |
| `Place_From_Url` with `overwrite`, other file type (`mode: "swapped"`) | `Import_From_Url`, then `content_update` or `Place_Media` with `blockKey` |

There is no `overwrite` flag or `EXISTS` result any more: setting a field or
block that already has an image is the caller's decision.

## Upgrading from 1.x

`Replace_From_Url` became `Place_From_Url` in 2.0 and was removed in 3.0; see
above.

## License

MIT
