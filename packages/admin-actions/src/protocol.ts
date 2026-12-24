/**
 * プラグインとワークフローの間の決まり。投稿の1行目（依頼）か最後の行（返事）に、
 * `<!-- admin-actions {JSON} -->` の形で付ける。画面の文言には意味を持たせない。
 */
export type Action = "merge" | "discard";

export interface Choice {
	label: string;
	/** 決まった操作。なければ、文言がそのまま返信になる。 */
	action?: Action;
}

/** 依頼に付ける印。 */
export interface RequestMark {
	v: 1;
	name: string;
	role: "admin";
	action?: Action;
}

/** コメントを閉じる文字が値に入っても、印の外に出ないようにする。 */
const encode = (value: unknown) => JSON.stringify(value).replace(/[<>]/g, (c) => (c === "<" ? "\\u003c" : "\\u003e"));

function decode(json: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(json);
		return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

export const writeRequest = (mark: RequestMark, text: string): string => `<!-- admin-actions ${encode(mark)} -->\n${text}`;

export function readRequest(body: string): { name: string; text: string } {
	const match = /^<!-- admin-actions (\{[^\n]*\}) -->\r?\n/.exec(body);
	const name = match && decode(match[1]!)?.name;
	return { name: typeof name === "string" && name ? name : "依頼", text: match ? body.slice(match[0].length) : body };
}

/** setup は、導入の設定が足りずに断った返事。 */
export function readReply(body: string): { text: string; choices: Choice[]; setup?: true } {
	const match = /\s*<!-- admin-actions (\{[^\n]*\}) -->\s*$/.exec(body);
	if (!match) return { text: body, choices: [] };
	const mark = decode(match[1]!);
	const choices = mark?.choices;
	return {
		text: body.slice(0, match.index),
		choices: (Array.isArray(choices) ? choices : []).flatMap((choice: { label?: unknown; action?: unknown } | null): Choice[] => {
			if (typeof choice?.label !== "string") return [];
			const { label, action } = choice;
			return [action === "merge" || action === "discard" ? { label, action } : { label }];
		}),
		...(mark?.setup === true && { setup: true }),
	};
}
