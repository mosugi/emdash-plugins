---
"@mosugi/emdash-plugin-external-media": major
---

Rework the tools along the lines of core `media_upload`, and add file uploads.

- **Removed `Place_From_Url`.** Import the image (`Import_From_Url` / `Import_Uploaded`), then set an image field with core `content_update` (the field set to the `mediaId`) or put it into a Portable Text body with the new `Place_Media` (`insertAfter`, `insertAt` or `blockKey`). See "Upgrading from 2.x" in the README for the mapping.
- **New `Replace_Media`**: gives an existing media item a new file (`url` or `uploadId`) of the same type, keeping its id, and refreshes the copies of its metadata stored in entries. A different type returns `TYPE_MISMATCH` and changes nothing.
- **New `Upload_Url` and `Import_Uploaded`**: bring in an image the caller has as a file, without base64 or a public URL. `Upload_Url` returns a one-time URL on the site's own domain; the caller POSTs the raw bytes there (`Content-Type: application/octet-stream`, at most 8 MiB), which checks the declared size and type and adds the file to the media library byte for byte (draw.io's embedded diagram survives). Uploads belong to the user who requested them, work once, and are deleted when not used within an hour.
- The plugin now also declares the `media:bytes:read` capability.

The MCP tool definitions changed: after upgrading, turn the plugin's MCP tools off and on again in the admin.
