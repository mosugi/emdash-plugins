/**
 * Site-side rendering for the mermaid plugin. EmDash merges `blockComponents`
 * into `<PortableText>` automatically; `Mermaid` is exported for direct use.
 */
import MermaidComponent from "./Mermaid.astro";

export { MermaidComponent as mermaid, MermaidComponent as Mermaid };

export const blockComponents = {
	mermaid: MermaidComponent,
} as const;
