/**
 * The section catalog. A section is one .astro file in this folder (markup
 * and styles; `component` is its file name) plus one entry here: its name,
 * a one-line description, and the template it is imported with.
 *
 * - A range starts with `part-start` (its `section` is the entry's `id`)
 *   and ends with `part-end`. Editors normally get both, with sample text,
 *   by importing the entry from the admin page 「パーツ一覧」
 *   (`/_emdash/admin/plugins/parts`) as a user section.
 * - Variations are separate entries sharing a component (media / media-end,
 *   note / warning), so a marker only ever says which section it is.
 * - A component receives `blocks` (the range), `pt` (the page's
 *   PortableText props; pass them to lib/Blocks.astro) and the entry's
 *   `props`; nothing else.
 *
 * This file must not import .astro files (see lib/names.ts); lib/Region.astro
 * finds components by file name. `id` is stored in content (the start
 * marker's `section`) and names the imported user section (`parts-<id>`);
 * never rename it.
 */
import { bullets, button, h3, image, p, template } from "../lib/template";

export interface SectionDefinition {
	id: string;
	/** Short name: the user section's title, the marker's option and edit-mode label. */
	name: string;
	/** One line on what it looks like; shown in the parts list. */
	description: string;
	/** File name of the component in this folder, without `.astro`. */
	component: string;
	props?: Record<string, unknown>;
	/** Sample blocks, from start marker to end marker (lib/template.ts). */
	template: ReturnType<typeof template>;
}

export const SECTIONS: SectionDefinition[] = [
	{
		id: "cards",
		name: "カード",
		description: "見出しごとに1枚のカードを横に並べます（2枚・4枚は2列、ほかは3列）",
		component: "Cards",
		template: template("cards", [
			h3("特徴1"),
			p("1〜2行の説明を書きます。"),
			h3("特徴2"),
			p("1〜2行の説明を書きます。"),
			h3("特徴3"),
			p("1〜2行の説明を書きます。"),
		]),
	},
	{
		id: "steps",
		name: "手順",
		description: "見出しごとに番号を付け、上から順に並べます",
		component: "Steps",
		template: template("steps", [
			h3("お問い合わせ"),
			p("フォームから内容をお送りください。"),
			h3("お打ち合わせ"),
			p("目的と予算を伺い、進め方をご提案します。"),
			h3("制作・公開"),
			p("確認を重ねながら仕上げます。"),
		]),
	},
	{
		id: "faq",
		name: "よくある質問",
		description: "見出しが質問になり、その下の文章が開閉式の回答になります",
		component: "Faq",
		template: template("faq", [
			h3("費用はどのくらいかかりますか？"),
			p("内容によって変わります。まずはご相談ください。"),
			h3("期間はどのくらいですか？"),
			p("目安を書きます。"),
		]),
	},
	{
		id: "media",
		name: "画像と文章（画像が左）",
		description: "最初の画像を左に、残りの文章を右に置きます",
		component: "Media",
		props: { side: "start" },
		template: template("media", [image(), h3("見出し"), p("画像の内容を補う文章を書きます。")]),
	},
	{
		id: "media-end",
		name: "画像と文章（画像が右）",
		description: "最初の画像を右に、残りの文章を左に置きます",
		component: "Media",
		props: { side: "end" },
		template: template("media-end", [image(), h3("見出し"), p("画像の内容を補う文章を書きます。")]),
	},
	{
		id: "note",
		name: "補足の囲み",
		description: "全体を枠で囲みます",
		component: "Callout",
		props: { tone: "note" },
		template: template("note", [h3("ポイント"), p("ここに補足を書きます。")]),
	},
	{
		id: "warning",
		name: "注意の囲み",
		description: "全体を赤い線の枠で囲みます",
		component: "Callout",
		props: { tone: "warning" },
		template: template("warning", [h3("ご注意"), p("ここに注意事項を書きます。"), bullets("1つめ", "2つめ")]),
	},
	{
		id: "cta",
		name: "誘導ボックス",
		description: "全体を中央寄せの枠に入れます。短い文とボタン向けです",
		component: "Cta",
		template: template("cta", [
			h3("ご相談はお気軽に"),
			p("内容が固まっていなくても大丈夫です。"),
			button("相談する", "/contact"),
		]),
	},
	{
		id: "tabs",
		name: "タブ",
		description: "見出しがタブになり、押すとその下の文章に切り替わります",
		component: "Tabs",
		template: template("tabs", [
			h3("個人の方"),
			p("個人の方向けの説明を書きます。"),
			h3("法人の方"),
			p("法人の方向けの説明を書きます。"),
		]),
	},
	{
		id: "badges",
		name: "バッジ",
		description: "箇条書きの項目を、小さなラベルとして横に並べます",
		component: "Badges",
		template: template("badges", [p("対応できること"), bullets("ホームページ制作", "ブログ", "予約システム", "保守・運用")]),
	},
	{
		id: "profile",
		name: "プロフィール",
		description: "最初の画像を丸いアイコンにして、名前と紹介文の横に置きます",
		component: "Profile",
		template: template("profile", [image("顔写真を差し替えてください"), h3("名前"), p("何をしている人かを1〜2文で書きます。")]),
	},
	{
		id: "quote",
		name: "お客様の声",
		description: "引用の囲みにします。最後の段落が、話した人の名前になります",
		component: "Quote",
		template: template("quote", [p("ここにいただいた感想を書きます。"), p("○○株式会社　山田様")]),
	},
	{
		id: "stats",
		name: "数字で見せる",
		description: "見出しを大きな数字、その下の文章を説明として横に並べます",
		component: "Stats",
		template: template("stats", [
			h3("120件"),
			p("制作実績"),
			h3("98%"),
			p("継続率"),
			h3("10年"),
			p("運用経験"),
		]),
	},
];

/** A start marker without `section` gets the editor's default (the first entry). */
export const DEFAULT_SECTION = SECTIONS[0].id;
/** A `section` that is unknown (e.g. not deployed yet) renders as this. */
export const FALLBACK_SECTION = "note";

export function findSection(id: unknown): SectionDefinition {
	const wanted = id === undefined || id === null || id === "" ? DEFAULT_SECTION : id;
	return SECTIONS.find((s) => s.id === wanted) ?? SECTIONS.find((s) => s.id === FALLBACK_SECTION)!;
}

/** Slug of the user section a catalog entry is imported as. */
export const userSectionSlug = (id: string) => `parts-${id}`;
