/**
 * Admin page 「パーツ一覧」 (`/_emdash/admin/plugins/parts`).
 *
 * Lists every part with its description and preview image, and imports the
 * ones you pick as user sections. It runs in the browser as the signed-in
 * admin and uses the admin's own API helpers from `@emdash-cms/admin`
 * (`uploadMedia`, `fetchSection(s)`, `createSection`, `updateSection`), which
 * EmDash aliases for plugin admin code, so no dependency is added.
 *
 * Plain JSX, not TSX: React comes with the admin, and this keeps the site
 * free of a React type dependency. Not type-checked by `astro check`.
 */
import { createSection, fetchSection, fetchSections, updateSection, uploadMedia } from "@emdash-cms/admin";
import { useCallback, useEffect, useState } from "react";
import { SECTIONS, userSectionSlug } from "./sections";

// Preview images (sections/previews/<id>.png) as URLs.
const previews = import.meta.glob("./sections/previews/*.png", { eager: true, query: "?url", import: "default" });
const previewUrl = (id) => previews[`./sections/previews/${id}.png`];

/** Slugs of the parts already imported (`parts-<id>`). */
async function importedSlugs() {
	const slugs = new Set();
	let cursor;
	for (let i = 0; i < 10; i++) {
		const page = await fetchSections({ limit: 100, cursor });
		for (const s of page?.items ?? []) if (s.slug.startsWith("parts-")) slugs.add(s.slug);
		cursor = page?.nextCursor;
		if (!cursor) break;
	}
	return slugs;
}

/** Uploads a part's preview to the media library (deduplicated); returns its id. */
async function uploadPreview(section) {
	const url = previewUrl(section.id);
	if (!url) return undefined;
	const res = await fetch(url);
	if (!res.ok) return undefined;
	const file = new File([await res.blob()], `${userSectionSlug(section.id)}.png`, { type: "image/png" });
	const media = await uploadMedia(file, { deduplicate: true });
	return media?.id;
}

/**
 * Creates or updates the user section `parts-<id>`. Whether it exists is
 * checked at the time of the click, not taken from the list shown on the
 * page, so a failed or stale list never turns an update into a duplicate.
 * Returns whether it was an update.
 */
async function importPart(section) {
	const slug = userSectionSlug(section.id);
	let exists = true;
	try {
		await fetchSection(slug);
	} catch (error) {
		if (error?.status !== 404) throw error;
		exists = false;
	}
	const previewMediaId = await uploadPreview(section).catch(() => undefined);
	const fields = {
		title: section.name,
		description: section.description,
		keywords: ["パーツ", section.name],
		content: section.template,
		...(previewMediaId ? { previewMediaId } : {}),
	};
	if (exists) await updateSection(slug, fields);
	// `source` is not in createSection's typed input, but the API accepts it
	// and the helper sends the object as is.
	else await createSection({ slug, source: "import", ...fields });
	return exists;
}

const line = "1px solid color-mix(in srgb, currentColor 15%, transparent)";
const muted = { opacity: 0.7 };

function PartItem({ section, imported, busy, disabled, onImport }) {
	const url = previewUrl(section.id);
	return (
		<article style={{ display: "grid", gap: 12 }}>
			<div style={{ display: "flex", gap: 16, justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap" }}>
				<div style={{ display: "grid", gap: 4, flex: "1 1 260px" }}>
					<h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
						{section.name}
						{imported && <span style={{ marginInlineStart: 8, fontSize: 13, fontWeight: 400, ...muted }}>取り込み済み</span>}
					</h2>
					<p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, ...muted }}>{section.description}</p>
				</div>
				<button
					type="button"
					disabled={disabled}
					onClick={onImport}
					style={{
						padding: "8px 16px",
						borderRadius: 8,
						border: imported ? line : "1px solid transparent",
						background: imported ? "transparent" : "#2563eb",
						color: imported ? "inherit" : "#fff",
						font: "inherit",
						fontSize: 14,
						cursor: disabled ? "default" : "pointer",
						opacity: disabled ? 0.6 : 1,
					}}
				>
					{busy ? "送信中…" : imported ? "最新の雛形で更新" : "取り込む"}
				</button>
			</div>
			{url && (
				<img
					src={url}
					alt={`${section.name}の見本`}
					style={{ width: "100%", height: "auto", borderRadius: 12, border: line, background: "#fff" }}
				/>
			)}
		</article>
	);
}

function PartsPage() {
	const [imported, setImported] = useState(new Set());
	const [busy, setBusy] = useState(null);
	const [message, setMessage] = useState(null);

	// `quiet`: after an import, a failed re-check must not replace its message.
	const refresh = useCallback(async ({ quiet = false } = {}) => {
		try {
			setImported(await importedSlugs());
		} catch (error) {
			if (!quiet) setMessage({ type: "error", text: `取り込み状況を確認できませんでした（${error.message}）。取り込みと更新はできます。` });
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	// One import at a time: every button is disabled while one runs.
	const onImport = async (section) => {
		if (busy) return;
		setBusy(section.id);
		setMessage(null);
		try {
			const exists = await importPart(section);
			setImported((prev) => new Set(prev).add(userSectionSlug(section.id)));
			setMessage({ type: "ok", text: `「${section.name}」を${exists ? "最新の雛形で更新し" : "取り込み"}ました。編集画面の「/」→「Section」から挿入できます。` });
			await refresh({ quiet: true });
		} catch (error) {
			setMessage({ type: "error", text: `「${section.name}」を取り込めませんでした（${error.message}）。` });
		} finally {
			setBusy(null);
		}
	};

	return (
		<div style={{ display: "grid", gap: 32, maxWidth: 880, paddingBlock: 8 }}>
			<header style={{ display: "grid", gap: 8 }}>
				<h1 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>パーツ一覧</h1>
				<p style={{ margin: 0, fontSize: 14, lineHeight: 1.8, ...muted }}>
					本文に入れられるパーツの一覧です。使うものを「取り込む」と管理画面の「セクション」に追加され、編集画面の「/」→「Section」から雛形ごと挿入できます。取り込んだ後に「最新の雛形で更新」を押すと、セクションを今の雛形で上書きします（すでにページに挿入した分は変わりません）。
				</p>
			</header>
			{message && (
				<div
					role="status"
					style={{
						padding: "12px 16px",
						borderRadius: 10,
						fontSize: 14,
						border: message.type === "error" ? "1px solid #dc2626" : line,
						color: message.type === "error" ? "#dc2626" : "inherit",
					}}
				>
					{message.text}
				</div>
			)}
			{SECTIONS.map((section) => (
				<PartItem
					key={section.id}
					section={section}
					imported={imported.has(userSectionSlug(section.id))}
					busy={busy === section.id}
					disabled={busy !== null}
					onImport={() => void onImport(section)}
				/>
			))}
		</div>
	);
}

export const pages = {
	"/": PartsPage,
};
