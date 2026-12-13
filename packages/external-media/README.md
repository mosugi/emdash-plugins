# @mosugi/emdash-plugin-external-media

EmDash native plugin that brings images from outside the site into the media
library. Images are downloaded on the server from allowed hosts (Canva export
URLs by default), or sent by the caller to a one-time upload URL, and either
added as new media or used to replace an entry's image in place.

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
`wrangler.jsonc` (without it, replacements are added as new media instead and
new images stay in the Main library, with a warning in the tool result):

```jsonc
"services": [{ "binding": "SELF", "service": "<your-worker-name>" }]
```

## MCP tools

| Tool | What it does |
| --- | --- |
| `external-media__Import_From_Url` | Download an image and add it to the media library, without changing any entry. |
| `external-media__Place_From_Url` | Put an image into an entry in one call: an image field, an image block in a Portable Text field (`blockKey`), or a new image block inserted into one (`insertAfter` a block's `_key`, or `insertAt: "start"` / `"end"`). |
| `external-media__Upload_Url` | Get a one-time URL to send a local image file to (see [Uploading a file](#uploading-a-file)). |
| `external-media__Place_Uploaded` | `Place_From_Url` for an uploaded file: takes `uploadId` instead of `url`, otherwise the same arguments and behaviour. |
| `external-media__Import_Uploaded` | `Import_From_Url` for an uploaded file: keeps it in the media library without changing any entry. |
| `external-media__Source_Get` / `external-media__Source_Set` | Read or record the source URL of an image (e.g. the Canva design edit URL). Stored in plugin storage, not shown on the site. `Source_Set` is only for images added without `source`. |

`Place_From_Url` in detail:

- `collection` and `id` are required. `field` may be left out when the collection has only one field of the needed type (image, or Portable Text for blocks); otherwise the call returns `AMBIGUOUS_FIELD` with `candidates`.
- An empty target gets a new image (`mode: "added"` or `"inserted"`). Published entries get a draft change.
- A target that already has an image is changed only with `overwrite: true`; otherwise the call returns `EXISTS` with the `current` image and changes nothing.
- With `overwrite`, a file of the same type (PNG, JPEG or WebP) replaces the media in place, keeping its id (`mode: "replaced"`). This cannot be undone, and every page using it, published ones included, shows the new image at once. The copies of the media metadata stored in entries are refreshed.
- A file of another type, or a site without the `SELF` binding, is added as new media and only this entry is pointed at it (`mode: "swapped"`; the old media stays in the library).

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
3. `external-media__Place_Uploaded` (or `Import_Uploaded`) with `uploadId` and
   the same arguments as `Place_From_Url` (`collection`, `id`, `field`,
   `blockKey` / `insertAfter` / `insertAt`, `overwrite`, `alt`, `caption`,
   `source`). `EXISTS`, in-place replacement of a file of the same type
   (same media id), `swapped` for another type, `source` and filing in the
   external media folder all work as with `Place_From_Url`. `filename` is
   accepted but not used: the name was fixed in step 1.

Rules:

- An upload URL works for one POST, until `expiresAt`. A POST that fails a
  check (size, type, `Content-Type`) spends it; call `Upload_Url` again.
- The URL carries a random 256-bit token; only its hash is stored. The upload
  route itself is public, so a client without the MCP credentials (curl in a
  sandbox) can send the file; everything else uses the MCP caller's
  credentials.
- An `uploadId` belongs to the user who called `Upload_Url`: other users get
  `UPLOAD_NOT_FOUND`. It can be placed or imported once (`UPLOAD_USED`
  afterwards), and only until `placeBy` (`UPLOAD_EXPIRED`).
- Between the POST and `Place_Uploaded` the file is a media item in the Main
  library that no entry uses yet. When placed it is filed in the external
  media folder; when it replaced another item in place, it is deleted. Files
  never placed by `placeBy` are deleted, together with expired upload records,
  the next time one of the upload tools runs, unless an entry uses them (for
  example when someone picked one in the admin in the meantime).
- An upload counts as used from the moment a Place call starts writing with
  it. A call that fails after that point cannot be retried with the same
  `uploadId`; call `Upload_Url` again.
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

EmDash ties the approval of a plugin's MCP tools to their definitions (names, descriptions, input and output schemas). When an upgrade changes any of them, as 2.1.0 does, the tools disappear from MCP until an admin turns them off and on again under the plugin's MCP settings in the admin.

## Upgrading from 1.x

`Replace_From_Url` is now `Place_From_Url`. Pass `collection` (there is no
`posts` default) and `overwrite: true` when an image is already set.

## License

MIT
