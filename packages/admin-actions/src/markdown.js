/**
 * Markdown を React の要素にする。HTML の文字列は作らないので、返事に HTML や
 * スクリプトが書かれていても文字として表示される。リンクは http(s) だけを通す。
 * 画像はリンクにする。
 */
import { lexer } from "marked";
import { createElement as h } from "react";

function inline(tokens = []) {
	return tokens.map((token, key) => {
		switch (token.type) {
			case "strong":
			case "em":
			case "del":
				return h(token.type, { key }, inline(token.tokens));
			case "codespan":
				return h("code", { key }, token.text);
			case "br":
				return h("br", { key });
			case "image":
			case "link": {
				const label = token.type === "link" ? inline(token.tokens) : token.text || token.href;
				return /^https?:\/\//i.test(token.href) ? h("a", { key, href: token.href, target: "_blank", rel: "noopener noreferrer" }, label) : label;
			}
			case "checkbox":
				return token.checked ? "☑ " : "☐ ";
			default:
				return token.tokens ? inline(token.tokens) : (token.text ?? token.raw);
		}
	});
}

function blocks(tokens = []) {
	return tokens.map((token, key) => {
		switch (token.type) {
			case "space":
			case "def":
				return null;
			case "heading":
				return h(`h${token.depth}`, { key }, inline(token.tokens));
			case "paragraph":
				return h("p", { key }, inline(token.tokens));
			case "code":
				return h("pre", { key }, h("code", null, token.text));
			case "blockquote":
				return h("blockquote", { key }, blocks(token.tokens));
			case "hr":
				return h("hr", { key });
			case "list":
				return h(
					token.ordered ? "ol" : "ul",
					{ key, ...(token.ordered ? { start: token.start || 1 } : {}) },
					token.items.map((item, i) => h("li", { key: i }, blocks(item.tokens))),
				);
			case "table": {
				const row = (cells, tag, i) => h("tr", { key: i }, cells.map((cell, j) => h(tag, { key: j }, inline(cell.tokens))));
				return h("table", { key }, h("thead", null, row(token.header, "th")), h("tbody", null, token.rows.map((cells, i) => row(cells, "td", i))));
			}
			default:
				return h("span", { key }, inline([token]));
		}
	});
}

export function Markdown({ text }) {
	return h("div", { className: "aa-md" }, blocks(lexer(text, { gfm: true, breaks: true })));
}
