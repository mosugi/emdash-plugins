# @mosugi/emdash-plugin-external-media

## 2.0.0

### Major Changes

- [#8](https://github.com/mosugi/emdash-plugins/pull/8) [`0e2a21b`](https://github.com/mosugi/emdash-plugins/commit/0e2a21b454879999bb73c66b85041733e3e14d64) Thanks [@mosugi](https://github.com/mosugi)! - Replace `Replace_From_Url` with `Place_From_Url`, which puts an image into an entry in one call:

  - Inserts a new image block into a Portable Text field (`insertAfter` a block's `_key`, or `insertAt: "start" | "end"`), so callers no longer build the block and rewrite the body with `content_update`.
  - Changing an image that is already set needs `overwrite: true`; without it the call returns `EXISTS` with the current image and changes nothing.
  - A file of another type than the current one (or a site without the `SELF` binding) no longer fails: it is added as new media and only this entry points at it (`mode: "swapped"`).
  - `collection` is required (no `posts` default). `field` may be omitted only when the collection has one field of the needed type; otherwise the call returns `AMBIGUOUS_FIELD` with the candidates. `Source_Get` resolves fields the same way.
  - New option `collections` sets where the editor panel shows; it now shows in every collection by default instead of only `posts` and `pages`.
