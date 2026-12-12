/**
 * Line breaking for Japanese (and other CJK) titles.
 *
 * Satori breaks CJK text between any two characters, so a title can wrap in
 * the middle of a word (「話|と」). `phraseBreak` splits the title into
 * phrases (a word plus the particles and okurigana that follow it) and
 * joins them with zero-width spaces; the card then renders the title with
 * `word-break: keep-all`, so lines only break between phrases.
 */

const ZWSP = "\u200b";
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;
const HIRAGANA_ONLY = /^[\u3041-\u309f\u30fc]+$/;
/** Characters a line must not end on: an opening bracket or quote stays with what follows. */
const OPENERS = /[「『（(［[｛{〈《【〔“‘]$/;
const CLAUSE_END = /[\s、。，．,.!?！？・：:；;]$/;

interface Segment {
	segment: string;
	isWordLike?: boolean;
}

type SegmenterCtor = new (locale: string, options: { granularity: "word" }) => {
	segment(text: string): Iterable<Segment>;
};

function segmenter(locale: string) {
	const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
	return Ctor ? new Ctor(locale, { granularity: "word" }) : null;
}

/**
 * Split text into phrases for line breaking. Hiragana-only words (particles,
 * auxiliaries, okurigana) and punctuation attach to the word before them, and
 * opening brackets attach to the word after them. Returns the text as a
 * single phrase when it has no CJK characters or the runtime has no
 * `Intl.Segmenter`.
 */
export function phrases(text: string, locale = "ja"): string[] {
	if (!CJK.test(text)) return [text];
	const seg = segmenter(locale);
	if (!seg) return [text];

	const out: string[] = [];
	for (const { segment, isWordLike } of seg.segment(text)) {
		const last = out.length ? out[out.length - 1]! : null;
		if (last === null) {
			out.push(segment);
			continue;
		}
		// An opening bracket starts a phrase of its own and pulls in the next word.
		const opensPhrase = !isWordLike && OPENERS.test(segment);
		const attachToPrevious =
			!opensPhrase &&
			// Punctuation and spaces stay at the end of the phrase before them.
			(!isWordLike ||
				// Particles and okurigana follow their word, unless the previous
				// phrase already ended a clause (「、その」 starts a new phrase).
				(HIRAGANA_ONLY.test(segment) && !CLAUSE_END.test(last)) ||
				// An opening bracket never ends a line.
				OPENERS.test(last));
		if (attachToPrevious) out[out.length - 1] = last + segment;
		else out.push(segment);
	}
	return out;
}

/** The title with zero-width spaces between phrases, for `word-break: keep-all`. */
export function withPhraseBreaks(text: string, locale = "ja"): string {
	return phrases(text, locale).join(ZWSP);
}

/** Characters a font has to cover: deduplicated, so the subset URL stays short. */
export function glyphs(...texts: string[]): string {
	return [...new Set([...texts.join("")])].filter((c) => c.trim() !== "" && c !== ZWSP).join("");
}
