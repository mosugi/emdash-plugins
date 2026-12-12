/**
 * Read the card colours from a site's own CSS custom properties, so the
 * image follows the site's design tokens instead of a copy of them.
 *
 * Runs at build time in astro.config.mjs (read the files with `fs`), not in
 * the Worker. Only colours Satori can draw are kept: hex, rgb(), rgba(),
 * hsl(), hsla() and named colours. `light-dark()` resolves to one side and
 * `var()` is followed; anything else (color-mix(), calc()) is skipped.
 */
import type { OgImageTheme } from "./card.ts";

export type ThemeTokenMap = Partial<Record<keyof OgImageTheme, string | string[]>>;

export interface ThemeFromCssOptions {
	/** Which side of `light-dark()` to use. Default `"light"`. */
	scheme?: "light" | "dark";
	/** Custom properties to read for each theme colour, first match wins. Merged over the defaults. */
	tokens?: ThemeTokenMap;
}

/** Token names used by the EmDash templates (`src/styles/tokens.css`). */
export const DEFAULT_THEME_TOKENS: Required<ThemeTokenMap> = {
	background: ["--og-background", "--color-bg"],
	surface: ["--og-surface", "--color-surface", "--color-bg"],
	border: ["--og-border", "--color-border"],
	rule: ["--og-rule", "--color-border"],
	ruleStrong: ["--og-rule-strong", "--color-border-strong", "--color-border"],
	text: ["--og-text", "--color-text"],
	muted: ["--og-muted", "--color-text-secondary", "--color-muted"],
	brand: ["--og-brand", "--color-brand", "--color-text"],
	onBrand: ["--og-on-brand", "--color-on-brand", "--color-bg"],
};

const DECLARATION = /(--[\w-]+)\s*:\s*([^;{}]+?)\s*(?:;|(?=}))/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;
const DRAWABLE = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([^()]*\)|[a-z]+)$/i;
const KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "currentcolor", "none", "auto"]);

/** Custom properties declared in the CSS, later declarations winning (as in a cascade without selectors). */
export function customProperties(...sheets: string[]): Map<string, string> {
	const props = new Map<string, string>();
	for (const sheet of sheets) {
		for (const [, name, value] of sheet.replace(COMMENT, "").matchAll(DECLARATION)) {
			props.set(name!, value!.trim());
		}
	}
	return props;
}

/** Split a function's arguments on top-level commas. */
function args(inner: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < inner.length; i++) {
		const c = inner[i];
		if (c === "(") depth++;
		else if (c === ")") depth--;
		else if (c === "," && depth === 0) {
			out.push(inner.slice(start, i).trim());
			start = i + 1;
		}
	}
	out.push(inner.slice(start).trim());
	return out;
}

/** The argument list of a value that is exactly `name(...)`, or null. */
function call(value: string, name: string): string[] | null {
	const prefix = `${name}(`;
	if (!value.startsWith(prefix) || !value.endsWith(")")) return null;
	return args(value.slice(prefix.length, -1));
}

/** Resolve `var()` and `light-dark()` in a value. Null when it cannot be resolved. */
export function resolveValue(value: string, props: Map<string, string>, scheme: "light" | "dark", seen = new Set<string>()): string | null {
	const v = value.trim();
	const lightDark = call(v, "light-dark");
	if (lightDark) {
		const side = lightDark[scheme === "dark" ? 1 : 0];
		return side ? resolveValue(side, props, scheme, seen) : null;
	}
	const ref = call(v, "var");
	if (ref) {
		const [name, fallback] = ref;
		if (name && !seen.has(name) && props.has(name)) {
			const resolved = resolveValue(props.get(name)!, props, scheme, new Set([...seen, name]));
			if (resolved) return resolved;
		}
		return fallback ? resolveValue(fallback, props, scheme, seen) : null;
	}
	return v || null;
}

/**
 * Theme colours from CSS custom properties, e.g. the site's `tokens.css`
 * followed by its overrides. Colours that are missing or cannot be drawn are
 * left out, so the plugin's defaults fill them in.
 *
 * ```js
 * const css = ["src/styles/tokens.css", "src/styles/theme.css"].map((f) => readFileSync(f, "utf8"));
 * ogImagePlugin({ theme: themeFromCss(css) });
 * ```
 */
export function themeFromCss(sheets: string | string[], options: ThemeFromCssOptions = {}): OgImageTheme {
	const props = customProperties(...(Array.isArray(sheets) ? sheets : [sheets]));
	const scheme = options.scheme ?? "light";
	const theme: OgImageTheme = {};
	for (const key of Object.keys(DEFAULT_THEME_TOKENS) as Array<keyof OgImageTheme>) {
		const wanted = options.tokens?.[key] ?? DEFAULT_THEME_TOKENS[key];
		for (const name of Array.isArray(wanted) ? wanted : [wanted]) {
			const raw = props.get(name);
			const color = raw ? resolveValue(raw, props, scheme) : null;
			if (color && DRAWABLE.test(color) && !KEYWORDS.has(color.toLowerCase())) {
				theme[key] = color;
				break;
			}
		}
	}
	return theme;
}
