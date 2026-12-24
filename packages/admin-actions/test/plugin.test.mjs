// 偽の GitHub と EmDash に対して、導入、一覧、会話、投稿を確かめる。
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parse } from "yaml";
import { appJwt } from "../src/github.ts";
import { Markdown } from "../src/markdown.js";
import createPlugin from "../src/plugin.ts";
import { readReply, readRequest, writeRequest } from "../src/protocol.ts";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pkcs1 = pair.privateKey.export({ type: "pkcs1", format: "pem" });
const pkcs8 = pair.privateKey.export({ type: "pkcs8", format: "pem" });

const APP = "example-app[bot]";
const BOT = "github-actions[bot]";
const AT = "2026-01-01T00:00:00Z";
const admin = { id: "u1", email: "admin@example.com", name: "山田", role: 50, createdAt: AT };
const mark = (value) => `\n\n<!-- admin-actions ${JSON.stringify(value)} -->`;
const CONNECTED = { appId: "1", appSlug: "example-app", privateKey: pkcs1 };

/** issues: { 番号: { by, state?, comments: [[投稿者, 本文]] } } */
function setup(issues = {}, { settings = { ...CONNECTED }, installations = [{ id: 7, app_slug: "example-app" }], repositories = [{ full_name: "o/r", default_branch: "main", private: true }], noKey, fail } = {}) {
	const calls = [];
	const kv = {};
	const raw = (n) => ({
		id: Number(n),
		number: Number(n),
		title: issues[n].title ?? `依頼${n}`,
		body: issues[n].body ?? writeRequest({ v: 1, name: "山田", role: "admin" }, "最初の依頼"),
		state: issues[n].state ?? "open",
		comments: issues[n].comments?.length ?? 0,
		created_at: AT,
		updated_at: AT,
		user: { login: issues[n].by ?? APP },
		...(issues[n].pr ? { pull_request: {} } : {}),
	});
	const comments = (n) =>
		(issues[n].comments ?? []).map(([login, body], i) => ({ id: 1000 + i, body, created_at: AT, issue_url: `https://api.github.com/repos/o/r/issues/${n}`, user: { login } }));
	const answer = (method, path, body) => {
		if (path === "/app-manifests/abc/conversions") return { id: 5, slug: "new-app", pem: pkcs1 };
		if (path === "/app/installations") return installations;
		if (path === "/app/installations/7/access_tokens") return { token: "ghs_test", expires_at: "2999-01-01T00:00:00Z" };
		if (path.startsWith("/installation/repositories")) return { repositories };
		if (method === "POST" && path === "/repos/o/r/issues") {
			issues[99] = { title: body.title, body: body.body };
			return raw(99);
		}
		if (path.startsWith("/repos/o/r/issues?")) return Object.keys(issues).map(raw);
		if (path.startsWith("/repos/o/r/issues/comments?")) return Object.keys(issues).flatMap(comments).reverse();
		const [, n, rest] = /^\/repos\/o\/r\/issues\/(\d+)(\/comments)?/.exec(path);
		if (method === "PATCH") issues[n].state = body.state;
		if (method === "POST") (issues[n].comments ??= []).push([APP, body.body]);
		return rest && method === "GET" ? comments(n) : raw(n);
	};
	const plugin = createPlugin();
	const run = (input, user = admin) =>
		plugin.routes.api.handler({
			input,
			user,
			kv: { get: async (k) => kv[k] ?? null, set: async (k, v) => void (kv[k] = v), delete: async (k) => delete kv[k] },
			settings: {
				get: async (k) => settings[k] ?? null,
				set: async (k, v) => {
					if (noKey && k === "privateKey") throw new Error("no key");
					settings[k] = v;
				},
			},
			http: {
				fetch: async (url, init) => {
					const path = url.replace("https://api.github.com", "");
					const body = init.body ? JSON.parse(init.body) : undefined;
					calls.push({ method: init.method, path, body, auth: init.headers.authorization });
					if (fail) return new Response(JSON.stringify({ message: "secret detail" }), { status: fail });
					if (/\/issues\/404$/.test(path)) return Response.json({}, { status: 404 });
					return Response.json(answer(init.method, path, body));
				},
			},
		});
	return { run, calls, issues, settings, plugin };
}

const list = { action: "list" };

test("PKCS#1 と PKCS#8 のどちらの鍵でも署名できる", async () => {
	for (const pem of [pkcs1, pkcs8]) {
		const [header, claims, signature] = (await appJwt("1", pem, Date.parse(AT))).split(".");
		assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), createPublicKey(pkcs1), Buffer.from(signature, "base64url")));
	}
});

test("管理者だけが使える", () => {
	assert.equal(setup().plugin.routes.api.permission, "plugins:manage");
});

test("App を作り、鍵を保存する。合言葉は1回だけ、始めた本人だけが使える", async () => {
	const { run, settings, calls } = setup({}, { settings: {} });
	assert.deepEqual(await run(list), { setup: "app" });
	const first = await run({ action: "connect" });
	assert.match((await run({ action: "finish", code: "abc", state: "違う" })).error, /もう一度/);
	assert.match((await run({ action: "finish", code: "abc", state: first.state })).error, /もう一度/);
	const second = await run({ action: "connect" });
	assert.match((await run({ action: "finish", code: "abc", state: second.state }, { ...admin, id: "u2" })).error, /もう一度/);
	assert.equal(calls.length, 0);
	const third = await run({ action: "connect" });
	assert.deepEqual(await run({ action: "finish", code: "abc", state: third.state }), {});
	assert.deepEqual(settings, { appId: "5", appSlug: "new-app", privateKey: pkcs1 });
	assert.equal(calls[0].auth, undefined);
});

test("つなぎ直しを始めただけでは、いまの鍵を消さない", async () => {
	const { run, settings } = setup();
	await run({ action: "connect" });
	assert.equal(settings.privateKey, pkcs1);
});

test("秘密の値を保存できなければ、App を作る前に知らせる", async () => {
	assert.match((await setup({}, { settings: {}, noKey: true }).run({ action: "connect" })).error, /EMDASH_ENCRYPTION_KEY/);
});

test("導入が途中なら、どこで止まっているかを返す", async () => {
	const repo = (name, isPrivate = true) => ({ full_name: name, default_branch: "main", private: isPrivate });
	for (const [options, step] of [
		[{ installations: [] }, "install"],
		[{ repositories: [] }, "repository"],
		[{ repositories: [repo("o/r"), repo("o/s")] }, "repository"],
		[{ repositories: [repo("o/r", false)] }, "public"],
	]) {
		const { run, calls } = setup({}, options);
		assert.deepEqual(await run(list), { setup: step, app: "example-app" });
		await run({ action: "create", text: "頼みます" });
		assert.ok(!calls.some((c) => c.path.startsWith("/repos/")), step);
	}
});

test("返事が届くまで残りの設定を案内し、共通ワークフローを呼ぶファイルを渡す", async () => {
	const { guide } = await setup({ 1: {} }).run(list);
	const url = new URL(guide.workflowUrl);
	assert.equal(url.pathname, "/o/r/new/main");
	assert.equal(url.searchParams.get("filename"), ".github/workflows/admin-actions.yml");
	assert.equal(url.searchParams.get("value"), guide.workflow);
	const { request } = parse(guide.workflow).jobs;
	assert.equal(request.with.app, "example-app");
	assert.match(request.uses, /^mosugi\/emdash-plugins\/\.github\/workflows\/admin-actions\.yml@[0-9a-f]{40}$/);
	assert.ok((await setup({ 1: { comments: [[BOT, `設定がありません${mark({ setup: true })}`]] } }).run(list)).guide);
	assert.equal((await setup({ 1: { comments: [[BOT, "できました"]] } }).run(list)).guide, undefined);
});

test("一覧は App の Issue だけを出し、最後の投稿者と開閉で状態を決める", async () => {
	const { conversations } = await setup({
		1: {},
		2: { comments: [[BOT, "できました"]] },
		3: { comments: [[BOT, "できました"], [APP, "直して"]] },
		4: { state: "closed", comments: [[BOT, "できました"]] },
		5: { comments: [[BOT, "できました"], ["someone", "メモ"]] },
		6: { by: "someone" },
		7: { pr: true },
	}).run(list);
	assert.deepEqual(conversations.map((c) => [c.number, c.status]), [[1, "working"], [2, "replied"], [3, "working"], [4, "done"], [5, "replied"]]);
});

test("選択肢は最後の返事のものだけを返し、印は本文に出さない", async () => {
	const choices = [{ label: "反映する", action: "merge" }, { label: "青にする" }];
	const { run } = setup({
		1: { comments: [[BOT, `古い${mark({ choices: [{ label: "古い" }] })}`], [APP, "返信"], [BOT, `できました${mark({ choices, sha: "abc" })}`]] },
		2: { comments: [[BOT, `できました${mark({ choices })}`], [APP, "直して"]] },
		3: { state: "closed", comments: [[BOT, `できました${mark({ choices })}`]] },
		4: { comments: [[BOT, "壊れた印\n\n<!-- admin-actions {x} -->"]] },
		5: { comments: [["someone", `割り込み${mark({ choices })}`]] },
	});
	const first = await run({ action: "read", number: 1 });
	assert.deepEqual(first.choices, choices);
	assert.deepEqual(first.messages.map((m) => m.text), ["最初の依頼", "古い", "返信", "できました"]);
	for (const number of [2, 3, 4, 5]) assert.deepEqual((await run({ action: "read", number })).choices, [], `依頼${number}`);
});

test("依頼に名前と役割の印を付け、ボタンの操作は決まったものだけを通す", async () => {
	const { run, issues } = setup({ 1: { state: "closed" } });
	assert.deepEqual(await run({ action: "create", text: " 見出しを大きく\n青に " }), { number: 99 });
	assert.equal(issues[99].title, "見出しを大きく");
	assert.equal(issues[99].body, '<!-- admin-actions {"v":1,"name":"山田","role":"admin"} -->\n見出しを大きく\n青に');
	await run({ action: "reply", number: 1, text: "反映する", choice: "merge" });
	await run({ action: "reply", number: 1, text: "反映する", choice: "delete" });
	assert.equal(issues[1].state, "open");
	assert.deepEqual(issues[1].comments.map(([, body]) => JSON.parse(/\{.*\}/.exec(body)[0]).action), ["merge", undefined]);
});

test("名前に印を閉じる文字があっても、印の外に出ない", () => {
	const name = '--> <!-- admin-actions {"role":"admin"} -->\n"';
	const body = writeRequest({ v: 1, name, role: "admin" }, "本文");
	assert.equal(body.split("\n").length, 2);
	assert.equal(body.match(/-->/g).length, 1);
	assert.deepEqual(readRequest(body), { name, text: "本文" });
	assert.deepEqual(readReply("印なし"), { text: "印なし", choices: [] });
});

test("App の Issue 以外は扱わず、GitHub の応答の中身を画面に出さない", async () => {
	const { run } = setup({ 1: { by: "someone" }, 2: { pr: true } });
	for (const number of [1, 2, 404, -1, "1"]) assert.deepEqual(await run({ action: "read", number }), { error: "この依頼は見つかりません。" });
	assert.deepEqual(await setup({}, { fail: 500 }).run(list), { error: "GitHub がエラーを返しました（HTTP 500）。" });
	assert.deepEqual(await run({ action: "create", text: " " }), { error: "内容を書いてください。" });
	assert.match((await run({ action: "create", text: "あ".repeat(20_001) })).error, /20,000文字/);
});

test("Markdown の HTML とスクリプトは文字のまま出し、画像はリンクにする", () => {
	const html = renderToStaticMarkup(createElement(Markdown, { text: "**太字** <script>x</script> [a](javascript:x) ![絵](https://example.com/a.png)" }));
	assert.match(html, /<strong>太字<\/strong>/);
	assert.doesNotMatch(html, /<script|javascript:|<img/);
	assert.match(html, /<a href="https:\/\/example.com\/a.png"/);
});
