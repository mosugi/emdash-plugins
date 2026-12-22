/**
 * Site renderers, merged into every `<PortableText>` by EmDash
 * (`componentsEntry`). The markers render nothing: ranges are laid out by
 * lib/PortableText.astro, and without it the text shows as plain body text.
 * This file must not import the section catalog (see lib/names.ts).
 */
import Marker from "./lib/Marker.astro";
import { REGION_END, REGION_START } from "./lib/names";

export const blockComponents: Record<string, unknown> = {
	[REGION_START]: Marker,
	[REGION_END]: Marker,
};
