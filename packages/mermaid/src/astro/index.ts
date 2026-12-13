/**
 * Site-side rendering for the mermaid plugin. EmDash merges `blockComponents`
 * into `<PortableText>` automatically, above its own defaults: this replaces
 * the `code` component, which draws `mermaid` blocks as diagrams and passes
 * every other language to EmDash's Code component. A site that sets its own
 * `code` component wins over this one; render `Mermaid` from there instead.
 */
import MermaidComponent from "./Mermaid.astro";

export { MermaidComponent as Mermaid };

export const blockComponents = {
	code: MermaidComponent,
} as const;
