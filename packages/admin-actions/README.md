# @mosugi/emdash-plugin-admin-actions（依頼）

EmDash の管理画面から、サイトのコードの変更を頼むプラグインです。Claude が GitHub Actions の中でコードを直し、プレビューを見てから、ボタンで反映します。

**試作中です。npm には公開していません。**

- 1つの依頼が GitHub の1つの Issue になります。サイトのデータベースには、会話を保存しません。
- 使えるのは管理者だけです。
- 直せるのは、決めたフォルダーの中だけです。はじめは `src` の `pages`、`layouts`、`components`、`styles`、`data` です。

## 前提

- サイトのコードが、GitHub の非公開リポジトリにある。
- Cloudflare の Workers Builds で公開していて、PR ごとにプレビューができる。プレビューを確かめられない変更には、「反映する」が付きません。
- サイトのシークレットに `EMDASH_ENCRYPTION_KEY` がある（`emdash secrets generate` で作れます）。

## 導入

```js
// astro.config.mjs
import { adminActionsConnect, adminActionsPlugin } from "@mosugi/emdash-plugin-admin-actions";

export default defineConfig({
  integrations: [
    emdash({ plugins: [adminActionsPlugin()] }),
    adminActionsConnect(),
  ],
});
```

公開したら、管理画面の「依頼」を開き、案内に沿って進めます。

1. GitHub App を作り、サイトのリポジトリに入れます。App の権限は、Issue の読み書きだけです。
2. ワークフローのファイルを追加します。
3. Claude のトークンを、リポジトリのシークレットに登録します。
4. Actions に PR の作成を許可します。

`adminActionsConnect()` は、GitHub App の設定を GitHub に送るページを `/admin-actions/connect` に足します。EmDash が管理画面から外部への送信を禁じているためです。

## サイトごとの決まり

Claude は、リポジトリの `AGENTS.md` か `CLAUDE.md` を読みます。「依頼」だけの決まりは `.github/admin-actions.md` に書きます。直せるフォルダーは、ワークフローの `with` に `folders: src/pages src/styles` のように書いて変えます。

## 開発

- 共通ワークフローは [`.github/workflows/admin-actions.yml`](../../.github/workflows/admin-actions.yml) です。変えたら、`src/workflow.ts` の `WORKFLOW_COMMIT` を、変えた後のコミットに直します。
- プラグインとワークフローの間の決まりは `src/protocol.ts` にあります。
- `pnpm test` は、偽の GitHub に対してプラグインとワークフローの処理を確かめます。
