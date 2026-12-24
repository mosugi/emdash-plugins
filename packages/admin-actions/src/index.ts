/**
 * admin-actions（依頼）: 管理画面からサイトの変更を頼み、プレビューを見て反映する。
 *
 * 1 Issue が1つの会話。プラグインがするのは導入の案内、一覧、表示、投稿だけで、
 * 会話は GitHub に置く。変更は GitHub Actions の共通ワークフロー
 * （.github/workflows/admin-actions.yml）がする。
 *
 * astro.config.mjs から読めるように、ここでは型以外を import しない。
 */
import type { AstroIntegration } from "astro";
import type { PluginDescriptor } from "emdash";
import pkg from "../package.json" with { type: "json" };

export const PLUGIN_ID = "admin-actions";
/** GitHub App の作成画面へ送る中継ページ（connect.astro）。 */
export const CONNECT_PATH = "/admin-actions/connect";

export function adminActionsPlugin(): PluginDescriptor {
	return {
		id: PLUGIN_ID,
		version: pkg.version,
		format: "native",
		entrypoint: `${pkg.name}/plugin`,
		adminEntry: `${pkg.name}/admin`,
		adminPages: [{ path: "/", label: "依頼", icon: "chat" }],
	};
}

/**
 * 中継ページを足す。EmDash は管理画面（/_emdash）から外部へのフォーム送信を禁じているため、
 * GitHub App の設定は、その外にあるページから送る。
 */
export function adminActionsConnect(): AstroIntegration {
	return {
		name: PLUGIN_ID,
		hooks: {
			"astro:config:setup": ({ injectRoute }) => {
				injectRoute({ pattern: CONNECT_PATH, entrypoint: `${pkg.name}/connect.astro`, prerender: false });
			},
		},
	};
}
