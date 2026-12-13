# @mosugi/emdash-plugin-external-media

## 3.0.0

### Major Changes

- [#14](https://github.com/mosugi/emdash-plugins/pull/14) [`94551c4`](https://github.com/mosugi/emdash-plugins/commit/94551c47ef0c50baa900b549f1bd36c6cd70780f) Thanks [@mosugi](https://github.com/mosugi)! - Rework the tools along the lines of core `media_upload`, and add file uploads.

  - **Removed `Place_From_Url`.** Import the image (`Import_From_Url` / `Import_Uploaded`), then set an image field with core `content_update` (the field set to the `mediaId`) or put it into a Portable Text body with the new `Place_Media` (`insertAfter`, `insertAt` or `blockKey`). See "Upgrading from 2.x" in the README for the mapping.
  - **New `Replace_Media`**: gives an existing media item a new file (`url` or `uploadId`) of the same type, keeping its id, and refreshes the copies of its metadata stored in entries. A different type returns `TYPE_MISMATCH` and changes nothing.
  - **New `Upload_Url` and `Import_Uploaded`**: bring in an image the caller has as a file, without base64 or a public URL. `Upload_Url` returns a one-time URL on the site's own domain; the caller POSTs the raw bytes there (`Content-Type: application/octet-stream`, at most 8 MiB), which checks the declared size and type and adds the file to the media library byte for byte (draw.io's embedded diagram survives). Uploads belong to the user who requested them, work once, and are deleted when not used within an hour.
  - The plugin now also declares the `media:bytes:read` capability.

  The MCP tool definitions changed: after upgrading, turn the plugin's MCP tools off and on again in the admin.

## 2.1.0

### Minor Changes

- [#10](https://github.com/mosugi/emdash-plugins/pull/10) [`3813a89`](https://github.com/mosugi/emdash-plugins/commit/3813a89c814089b60aea86dfe63f430de3a0dda0) Thanks [@mosugi](https://github.com/mosugi)! - File new images in a media folder instead of the Main library (`folder` option, default `外部メディア`; `false` keeps the Main library). Results report `folderId` / `folder`, or a warning when filing was not possible. Remove the separate 外部メディア admin page; the entry editor panel stays.

## 2.0.0

### Major Changes

- [#8](https://github.com/mosugi/emdash-plugins/pull/8) [`0e2a21b`](https://github.com/mosugi/emdash-plugins/commit/0e2a21b454879999bb73c66b85041733e3e14d64) Thanks [@mosugi](https://github.com/mosugi)! - Replace `Replace_From_Url` with `Place_From_Url`, which puts an image into an entry in one call:

  - Inserts a new image block into a Portable Text field (`insertAfter` a block's `_key`, or `insertAt: "start" | "end"`), so callers no longer build the block and rewrite the body with `content_update`.
  - Changing an image that is already set needs `overwrite: true`; without it the call returns `EXISTS` with the current image and changes nothing.
  - A file of another type than the current one (or a site without the `SELF` binding) no longer fails: it is added as new media and only this entry points at it (`mode: "swapped"`).
  - `collection` is required (no `posts` default). `field` may be omitted only when the collection has one field of the needed type; otherwise the call returns `AMBIGUOUS_FIELD` with the candidates. `Source_Get` resolves fields the same way.
  - New option `collections` sets where the editor panel shows; it now shows in every collection by default instead of only `posts` and `pages`.
