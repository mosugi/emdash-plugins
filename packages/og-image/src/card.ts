/**
 * The card: a Satori element tree (the plain-object form of React elements),
 * drawn at 1200x630. Two layouts:
 *
 * - `card`: a rounded card on a tinted canvas (the default).
 * - `frame`: a page-like layout with two vertical hairline rails, a ruled
 *   band at the bottom and crosshairs where the rule meets the rails, as in
 *   the EmDash templates' frame.
 */
import { phrases } from "./text.ts";

export const WIDTH = 1200;
export const HEIGHT = 630;

export type FontWeight = 400 | 500 | 700;

export interface OgImageTheme {
	/** Canvas behind everything. */
	background?: string;
	/** Card fill (`card` layout). */
	surface?: string;
	/** Card outline (`card` layout). */
	border?: string;
	/** Rails and band rule (`frame` layout). */
	rule?: string;
	/** Crosshairs where the rule meets the rails (`frame` layout). */
	ruleStrong?: string;
	/** Title and site name. */
	text?: string;
	/** Host name, date and other secondary text. */
	muted?: string;
	/** Monogram fill. */
	brand?: string;
	/** Monogram letter. */
	onBrand?: string;
}

export interface OgImageShape {
	/** Card corner radius in px (`card` layout). Default 28. */
	radius?: number;
	/** Monogram corner radius in px. Default 14. */
	markRadius?: number;
	/** Soft shadow under the card (`card` layout). Default true. */
	shadow?: boolean;
	/** Distance from the image edge to the card (`card`) or to the rails (`frame`), in px. Default 40 / 72. */
	inset?: number;
}

export interface OgImageTypography {
	/** Title weight. Default 700. */
	titleWeight?: FontWeight;
	/** Site name weight. Default 700. */
	nameWeight?: FontWeight;
	/** Title line height. Default 1.35. */
	lineHeight?: number;
	/** Title letter spacing in em. Default -0.01. */
	letterSpacing?: number;
	/** Largest title size in px; long titles step down from it. Default 76. */
	maxTitleSize?: number;
	/**
	 * Break CJK titles between phrases only, never inside a word. Uses
	 * `Intl.Segmenter`; without it the title breaks as before. Default true.
	 */
	phraseBreak?: boolean;
	/** Locale for phrase breaking and the date. Default `"ja"` for breaking, the runtime's for dates. */
	locale?: string;
}

export type OgImageLayout = "card" | "frame";

export interface CardConfig {
	layout: OgImageLayout;
	theme: Required<OgImageTheme>;
	shape: Required<OgImageShape>;
	typography: Required<Omit<OgImageTypography, "locale">> & { locale?: string };
}

export interface CardContent {
	title: string;
	siteName: string;
	host: string;
	/** Already formatted, e.g. "2026年12月12日". Left out when empty. */
	date?: string;
}

export const DEFAULT_THEME: Required<OgImageTheme> = {
	background: "#f4f4f2",
	surface: "#ffffff",
	border: "#e2e2de",
	rule: "#e2e2de",
	ruleStrong: "#c8c8c4",
	text: "#18181b",
	muted: "#71717a",
	brand: "#18181b",
	onBrand: "#ffffff",
};

const DEFAULT_TYPOGRAPHY: CardConfig["typography"] = {
	titleWeight: 700,
	nameWeight: 700,
	lineHeight: 1.35,
	letterSpacing: -0.01,
	maxTitleSize: 76,
	phraseBreak: true,
};

/** Fill in the defaults for one layout. */
export function cardConfig(
	options: { layout?: OgImageLayout; theme?: OgImageTheme; shape?: OgImageShape; typography?: OgImageTypography } = {},
): CardConfig {
	const layout = options.layout ?? "card";
	const defined = <T extends object>(value: T | undefined) =>
		Object.fromEntries(Object.entries(value ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
	return {
		layout,
		theme: { ...DEFAULT_THEME, ...defined(options.theme) },
		shape: { radius: 28, markRadius: 14, shadow: true, inset: layout === "frame" ? 72 : 40, ...defined(options.shape) },
		typography: { ...DEFAULT_TYPOGRAPHY, ...defined(options.typography) },
	};
}

/** Satori element: the plain-object form of a React element. */
export interface CardNode {
	type: string;
	props: { style?: Record<string, unknown>; children?: CardNode | string | Array<CardNode | string> };
}

function h(type: string, style: Record<string, unknown>, children?: CardNode["props"]["children"]): CardNode {
	return { type, props: { style, children } };
}

/** Title size steps down as the title grows, so long titles still fit three lines. */
export function titleSize(title: string, max = 76): number {
	const length = [...title].length;
	const size = length <= 18 ? 76 : length <= 32 ? 64 : length <= 48 ? 56 : 48;
	return Math.min(size, max);
}

/** First letter of the site name, upper-cased: the monogram. */
export function monogramOf(siteName: string): string {
	return [...siteName.trim()][0]?.toUpperCase() ?? "";
}

function titleNode(content: CardContent, config: CardConfig): CardNode {
	const { typography, theme } = config;
	const size = titleSize(content.title, typography.maxTitleSize);
	const text = {
		color: theme.text,
		fontSize: size,
		fontWeight: typography.titleWeight,
		lineHeight: typography.lineHeight,
		letterSpacing: Math.round(size * typography.letterSpacing * 100) / 100,
	};
	const parts = typography.phraseBreak ? phrases(content.title, typography.locale ?? "ja") : [content.title];
	if (parts.length <= 1) return h("div", { display: "block", ...text, lineClamp: 3 }, content.title);

	// One box per phrase in a wrapping row: lines break between boxes, and a
	// box only breaks inside when it is wider than the line on its own.
	// Satori draws zero-width spaces with letter spacing, so they cannot be
	// used as break hints. Three lines at most, as with line-clamp.
	const space = Math.round(size * 0.28);
	return h(
		"div",
		{ display: "flex", flexWrap: "wrap", maxHeight: Math.ceil(size * typography.lineHeight * 3), overflow: "hidden", ...text },
		parts.map((part) => {
			const trimmed = part.replace(/\s+$/, "");
			return h("div", { display: "flex", ...(trimmed !== part && { marginRight: space }) }, trimmed);
		}),
	);
}

function dateNode(content: CardContent, config: CardConfig): CardNode | null {
	if (!content.date) return null;
	return h(
		"div",
		{ display: "flex", marginBottom: 28, color: config.theme.muted, fontSize: 26, fontWeight: config.typography.nameWeight, letterSpacing: 1 },
		content.date,
	);
}

/** Monogram and site name, or nothing when there is no site name. */
function brandNode(content: CardContent, config: CardConfig): CardNode {
	const { theme, shape, typography } = config;
	const monogram = monogramOf(content.siteName);
	return h(
		"div",
		{ display: "flex", alignItems: "center" },
		monogram
			? [
					h(
						"div",
						{
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							width: 56,
							height: 56,
							marginRight: 20,
							borderRadius: shape.markRadius,
							backgroundColor: theme.brand,
							color: theme.onBrand,
							fontSize: 30,
							fontWeight: typography.nameWeight,
						},
						monogram,
					),
					h("div", { display: "flex", color: theme.text, fontSize: 32, fontWeight: typography.nameWeight }, content.siteName),
				]
			: [],
	);
}

function hostNode(content: CardContent, config: CardConfig): CardNode {
	return h(
		"div",
		{ display: "flex", color: config.theme.muted, fontSize: 24, fontFamily: "mono", letterSpacing: "0.04em" },
		content.host,
	);
}

function footerNode(content: CardContent, config: CardConfig): CardNode {
	return h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
		brandNode(content, config),
		hostNode(content, config),
	]);
}

function headNode(content: CardContent, config: CardConfig): CardNode {
	const date = dateNode(content, config);
	return h("div", { display: "flex", flexDirection: "column" }, date ? [date, titleNode(content, config)] : [titleNode(content, config)]);
}

function cardLayout(content: CardContent, config: CardConfig): CardNode {
	const { theme, shape } = config;
	return h(
		"div",
		{ display: "flex", width: "100%", height: "100%", padding: shape.inset, backgroundColor: theme.background, fontFamily: "body" },
		h(
			"div",
			{
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				flexGrow: 1,
				padding: "64px 72px 56px",
				backgroundColor: theme.surface,
				border: `1px solid ${theme.border}`,
				borderRadius: shape.radius,
				...(shape.shadow && { boxShadow: "0 1px 2px rgba(0,0,0,0.04), 0 8px 24px rgba(0,0,0,0.04)" }),
			},
			[headNode(content, config), footerNode(content, config)],
		),
	);
}

/** Height of the ruled band at the bottom of the `frame` layout. */
const BAND = 136;
const CROSS = 17;

function frameLayout(content: CardContent, config: CardConfig): CardNode {
	const { theme, shape } = config;
	const rail = shape.inset;
	const bandTop = HEIGHT - BAND;
	const line = (style: Record<string, unknown>) => h("div", { position: "absolute", backgroundColor: theme.rule, ...style });
	const cross = (left: number) =>
		h("div", { position: "absolute", display: "flex", left: left - (CROSS - 1) / 2, top: bandTop - (CROSS - 1) / 2, width: CROSS, height: CROSS }, [
			h("div", { position: "absolute", left: (CROSS - 1) / 2, top: 0, width: 1, height: CROSS, backgroundColor: theme.ruleStrong }),
			h("div", { position: "absolute", left: 0, top: (CROSS - 1) / 2, width: CROSS, height: 1, backgroundColor: theme.ruleStrong }),
		]);
	const inner = { left: rail + 64, right: rail + 64 };

	return h(
		"div",
		{ display: "flex", position: "relative", width: "100%", height: "100%", backgroundColor: theme.background, fontFamily: "body" },
		[
			line({ left: rail, top: 0, width: 1, height: HEIGHT }),
			line({ right: rail, top: 0, width: 1, height: HEIGHT }),
			line({ left: 0, top: bandTop, width: WIDTH, height: 1 }),
			cross(rail),
			cross(WIDTH - rail - 1),
			h(
				"div",
				{ position: "absolute", display: "flex", flexDirection: "column", justifyContent: "center", top: 0, height: bandTop, ...inner },
				headNode(content, config),
			),
			h(
				"div",
				{ position: "absolute", display: "flex", flexDirection: "column", justifyContent: "center", top: bandTop + 1, height: BAND - 1, ...inner },
				footerNode(content, config),
			),
		],
	);
}

export function buildCard(content: CardContent, config: CardConfig): CardNode {
	return config.layout === "frame" ? frameLayout(content, config) : cardLayout(content, config);
}
