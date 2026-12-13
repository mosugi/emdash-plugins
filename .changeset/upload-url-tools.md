---
"@mosugi/emdash-plugin-external-media": minor
---

Add `Upload_Url`, `Place_Uploaded` and `Import_Uploaded`: bring in an image the caller has as a file, without base64 or a public URL. `Upload_Url` returns a one-time URL on the site's own domain; the caller POSTs the raw bytes there (`Content-Type: application/octet-stream`, at most 8 MiB), which checks the declared size and type and adds the file to the media library byte for byte (draw.io's embedded diagram survives). `Place_Uploaded` / `Import_Uploaded` then take the upload by `uploadId` and behave exactly like `Place_From_Url` / `Import_From_Url`, with which they share their code. Uploads belong to the user who requested them, work once, and are deleted when not placed within an hour. The plugin now also declares the `media:bytes:read` capability. The new tools change the plugin's MCP tool definitions: after upgrading, turn the plugin's MCP tools off and on again in the admin.
