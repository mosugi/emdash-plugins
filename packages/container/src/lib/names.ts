/**
 * Marker block types. Kept free of imports: components.ts is loaded by
 * EmDash's PortableText, and pulling section components in from there makes
 * a module cycle that leaves renderers missing in builds.
 *
 * `part-start` carries the part's id in `section` (e.g. "cards"); `part-end`
 * closes the range. Both are stored in content; never rename the types, the
 * field or a section id.
 */
export const REGION_START = "part-start";
export const REGION_END = "part-end";
/** Field on the start marker naming the part (a section id). */
export const SECTION_FIELD = "section";
/** Fixed value of the end marker's one field. */
export const END_VALUE = "end";
