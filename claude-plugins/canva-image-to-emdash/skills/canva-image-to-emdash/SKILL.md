---
name: "canva-image-to-emdash"
description: "Canvaで画像を作ってEmDashサイトの記事に入れるときに使う。本文の画像の生成・差し替えと、ブランドテンプレートからのアイキャッチ作成・作り直しを扱う。"
---

# Canva画像をEmDash記事に入れる

対象：接続中のいずれかのEmDashサイトのMCPと、そのサイトに入っている external-media プラグインのツール（`external-media__Import_From_Url`、`external-media__Replace_From_Url`、`external-media__Source_Get`、`external-media__Source_Set`）。Canvaのコネクタ（Canva MCP）。

| やりたいこと | 使う手順 |
| --- | --- |
| 本文に画像を入れる・本文の画像を差し替える | 0. 確認 → A. 本文の画像 → C. 取り込み |
| アイキャッチを作る・作り直す | 0. 確認 → B. アイキャッチ → C. 取り込み |

## 必要なもの

- **Canvaのコネクタ**：Claudeの設定で Canva を接続しておく。アイキャッチにブランドテンプレートを使う場合は、ブランドテンプレートが使えるCanvaのプラン（Pro / Teams など）が必要。
- **EmDashサイトのMCP**：サイトの `/_emdash/api/mcp` をコネクタとして接続しておく。
- **external-media プラグイン**：サイトに `@mosugi/emdash-plugin-external-media` を入れておく。差し替えには `wrangler.jsonc` の `SELF` サービスバインディングも必要（プラグインのREADMEを参照）。

どれかが欠けていたら、何が足りないかをユーザーに伝えて止める。

## 前提（なぜこの手順か）

- `generate-image` の結果と `get-assets` のサムネイルは約200pxの縮小版のみ。サムネイルURLは width/height が署名対象で、書き換えて大きい版は取れない。
- Canvaでファイルを書き出せるのは `export-design`（Dで始まるデザインID）だけ。生成画像（Mで始まるメディアID）は直接書き出せない。
- EmDashはアップロード時も公開時も画像を自動圧縮しない。テンプレートも原本URL（/_emdash/api/media/file/…）をそのまま出す。軽量化は書き出し時に済ませる。
- external-media は許可したホスト（既定は export-download.canva.com）からしか取り込まない。Canvaのことはプラグインに持たせず、Canva側の作業はこのスキルで行う。

## 0. 確認（最初に必ず）

1. **どのサイトか**：EmDashのMCPが複数つながっている場合がある。依頼の記事がどのサイトのものかを、`settings_get` のサイト名や `search` / `content_get` で記事が見つかるかで確かめる。分からなければユーザーに1行で聞く。以降はそのサイトのMCPだけを使い、`settings_get` で取ったサイト名を「サイト名」として使う。
2. **external-media があるか**：そのサイトのMCPに `external-media__*` のツールがあるか確かめる。なければ取り込みはできないので、プラグインの導入が必要だとユーザーに伝えて止める。代わりに管理画面から手で入れる前提で、書き出しURLだけ渡すことはできる。
3. **Canvaのフォルダ**：`search-folders` でサイト名のフォルダを探し、なければ `create-folder` で作る。以降に作る生成画像とデザインは、`move-item-to-folder` でこのフォルダに入れる。

## A. 本文の画像

1. **画像を生成**：`generate-image`（aspectRatio は通常 `LANDSCAPE_16_9`）。プロンプトは記事の内容から作り、ユーザーの指定があればそれに従う。複数枚は並列で開始し、`get-generate-image-job` で完了を待つ。結果のメディアID（M…）と、`get-assets` の metadata にある原寸（16:9なら 2720×1536）を控える。
2. **入れ物のデザインを用意**：`create-design` で記事ごとに1つ作る（中身は後で差し替えるので何でもよい）。デザイン名は `本文画像 - <記事タイトル>`。同じ記事の画像を足す・差し替えるときは、その記事の器デザインを再利用する。
3. **原寸ページを追加**：`read-design`（open_transaction: true）→ `edit-design` の `add_page` で、生成画像と同じ寸法（例 2720×1536）のページを画像の数だけ追加する。
4. **画像を配置**：各ページで `update_fill`（locator_id はページID、asset_id は生成画像のメディアID）。
5. **ページと同寸に合わせる**：Canvaは自動で約1.6%拡大して配置し縁が切れるため、`crop_media` で top:0, left:0, width/height をページ寸法と同じにする。
6. **保存**：サムネイルで確認してから `edit-design` の finalize: `commit`。編集トランザクションは時間が経つと消えるので、確認が済んだらすぐ保存する。
7. **書き出し**：`export-design` で幅1600pxにする。形式は画像に合わせて選ぶ。
   - 写真：`{"type":"jpg","quality":80,"width":1600,"pages":[…]}`（1枚あたり約200〜250KB）
   - 文字や線が主体の画像、透過が必要な画像：`png`（必要なら `transparent_background`）
   - 既存画像の差し替えでは、元と同じ形式にする（差し替えは形式の変更不可）
8. **C. 取り込み** へ進む。

## B. アイキャッチ

### テンプレートを決める

アイキャッチはサイトごとのCanvaブランドテンプレートに差し込んで作る。ロゴやサイト名が入っていることが多いため、別のサイトのテンプレートは使わない。

1. `search-brand-templates` をサイト名や「アイキャッチ」「OGP」などで探す。
2. 見つかったら `get-brand-template-dataset` で差し込み項目の名前と型を確かめ、どのページがアイキャッチかをサムネイルで見る。決めたテンプレートのID・差し込み項目・ページは、同じ会話の中では再利用する。
3. 見つからない、または候補が複数あって決められないときは、勝手に選ばずユーザーに確認する。テンプレートを新しく作るのは、ユーザーが求めたときだけ。

例：mosugeek では「mosugeek記事アイキャッチテンプレート」（1200×630、差し込み項目 `title` と `category`、1ページ目がアイキャッチ）を使っている。

### 手順

1. **記事を読む**：そのサイトのMCPの `content_get` で、記事ID（ULID）、タイトル、カテゴリなど差し込みに使う項目、今のアイキャッチの有無を取る。フィールド名はサイトごとに違うことがあるので、返り値で確かめる。
2. **作り直しか確認**：アイキャッチがある記事は `external-media__Source_Get`（id と field: `featured_image`）で元デザインのURLを見る。Canvaのデザインなら、そのデザインIDに差し込み直す（手順3で `brand_template_id` の代わりに `design_id` を渡す）。
3. **差し込む**：`autofill-design` に次を渡す。
   - `brand_template_id`: 上で決めたテンプレートのID
   - `data`: テンプレートの差し込み項目に合わせる。例：`{"title":{"type":"text","text":"…"},"category":{"type":"text","text":"…"}}`
   - `title`（デザイン名）: `アイキャッチ - <記事タイトル>`
   - タイトルが長くてロゴや帯に重なりそうなら、意味を保ったまま短くした表記を渡す。記事のタイトル自体は変えない。短くしたときはユーザーに表記を伝える。
   - 差し込み項目に当たる値が記事にないとき（カテゴリなしなど）は、空文字にせず内容に合う短い語（例：`開発`、`日記`）を入れ、何を入れたかユーザーに伝える。
4. **フォルダに入れる**：できたデザインを `move-item-to-folder` でサイト名のフォルダに入れる。
5. **確認**：`read-design` のサムネイルで、文字がロゴや帯に重なっていないか、はみ出していないかを見る。重なっていたら表記を短くして手順3からやり直す。
6. **書き出し**：`export-design` に `{"type":"jpg","quality":85,"width":<テンプレートの幅>,"pages":[<アイキャッチのページ>]}`。アイキャッチのページだけを書き出す。
7. **C. 取り込み** へ進む（対象は `featured_image`）。

## C. 取り込み（共通）

`source` には必ずデザインの編集URL（`https://www.canva.com/design/<デザインID>/edit`）を渡す。後で `Source_Get` から同じデザインを開き直せる。

- **本文に新しく入れる**：`external-media__Import_From_Url`（url に書き出しURL、filename、alt、source）。返ってきた mediaId と url で、Portable Text の画像ブロックを入れる。
  ```json
  {"_type":"image","_key":"…","asset":{"_ref":"<mediaId>","url":"<url>"},"alt":"…"}
  ```
  記事は `content_create` / `content_update` で下書きとして保存する（公開はユーザーの指示があるまでしない）。
- **本文の画像を差し替える**：`external-media__Replace_From_Url`（id は記事ID、field: `content`、blockKey は画像ブロックの `_key`、url、source）。メディアIDは変わらず、本文の修正は不要。
- **アイキャッチを付ける・差し替える**：`external-media__Replace_From_Url`（id は記事ID、field は省略で `featured_image`、url、alt、source）。
  - アイキャッチがなければ新しく追加して設定される（公開済みの記事は下書きの変更になる）。
  - あれば同じメディアIDのまま上書きされ、公開中のページにもすぐ反映される。元に戻せないので、差し替え前にユーザーに確認する。
  - 今のアイキャッチがJPGでない場合は形式が違うため差し替えられない。その場合は `Import_From_Url` で新しく取り込み、`content_update` で `featured_image` に設定する（下書きとして保存）。

## 注意

- 入れるのは静止画だけ。動画・アニメーションは使わない。生成は `generate-image` を使い、motion系の生成や動画素材の配置はしない。`mp4` や `gif` では書き出さない。デザインに動画やアニメーションの要素が含まれていたら削除してから書き出す。
- 図（SVG）はこの手順の対象外。SVGはメディアライブラリに入らないので、data URI で image ブロックに直接入れる。
- `@mosugi/emdash-plugin-og-image` が入っているサイトでは、アイキャッチがない記事に既定画像が自動で出る。Canvaのアイキャッチは頼まれたときだけ作る。
- この手順では、サイトのスキーマ、ブロック型、セクションは作らない。必要に見えても手を止めてユーザーに確認する。
- 作業環境からサイトのドメインに接続できないことがあるため、表示確認はユーザーにプレビューで見てもらう。
- Canvaのデザインに不要なページが残ったら、ユーザーに削除してよいか伝える。
- テンプレートの見た目を変えるときは `create-brand-template-draft` → 編集 → `publish-brand-template`。公開するとチーム全員のテンプレートが置き換わるので、ユーザーの承認を得てから行う。
