// 共通ワークフローの処理を取り出し、偽の gh と本物の git で動かす。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { writeRequest } from "../src/protocol.ts";

const { jobs } = parse(readFileSync(new URL("../../../.github/workflows/admin-actions.yml", import.meta.url), "utf8"));
const script = (job, name) => jobs[job].steps.find((step) => step.name === name).run;
const SHA = "a".repeat(40);
const request = (text, action) => writeRequest({ v: 1, name: "山田", role: "admin", ...(action && { action }) }, text);
const offer = (value) => `できました\n\n<!-- admin-actions ${JSON.stringify(value)} -->`;
const bot = (body) => ({ user: { login: "github-actions[bot]" }, body });
const merge = { choices: [{ label: "反映する", action: "merge" }], sha: SHA };

/** gh: { "メソッド 場所の一部": 応答（null なら失敗） }。--jq は本物の jq で処理する。 */
function run(source, { env = {}, gh = {}, files = {}, cwd } = {}) {
	const temp = mkdtempSync(join(tmpdir(), "admin-actions-"));
	const bin = join(temp, "bin");
	mkdirSync(bin);
	mkdirSync(join(temp, "result"));
	for (const [name, text] of Object.entries(files)) writeFileSync(join(temp, "result", name), text);
	writeFileSync(join(temp, "gh.json"), JSON.stringify(gh));
	writeFileSync(join(temp, "output"), "");
	writeFileSync(
		join(bin, "gh"),
		`#!${process.execPath}
const { readFileSync, appendFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(3);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const path = args.find((a) => a.startsWith("repos/"));
const input = at("--input") ? readFileSync(0, "utf8") : undefined;
const method = at("-X") ?? (input ? "POST" : "GET");
const fields = args.filter((_, i) => args[i - 1] === "-f");
appendFileSync(${JSON.stringify(join(temp, "calls"))}, JSON.stringify({ method, path, fields, input: input && JSON.parse(input) }) + "\\n");
const table = JSON.parse(readFileSync(${JSON.stringify(join(temp, "gh.json"))}, "utf8"));
const key = Object.keys(table).find((k) => { const [m, p] = k.split(" "); return m === method && path.includes(p); });
if (key && table[key] === null) process.exit(1);
if (args.includes("--silent")) process.exit(0);
const body = JSON.stringify(key ? table[key] : []);
if (!at("--jq")) { process.stdout.write(body); process.exit(0); }
const jq = spawnSync("jq", ["-r", at("--jq")], { input: body, stdio: ["pipe", "inherit", "inherit"] });
process.exit(jq.status);
`,
	);
	writeFileSync(join(bin, "sleep"), "#!/bin/sh\n");
	for (const name of ["gh", "sleep"]) chmodSync(join(bin, name), 0o755);
	const result = spawnSync("bash", ["-e", "-c", source], {
		cwd: cwd ?? temp,
		encoding: "utf8",
		env: {
			...process.env,
			PATH: `${bin}:${process.env.PATH}`,
			RUNNER_TEMP: temp,
			GITHUB_OUTPUT: join(temp, "output"),
			GITHUB_SERVER_URL: "https://github.com",
			GITHUB_REPOSITORY_OWNER: "o",
			GH_REPO: "o/r",
			ISSUE: "3",
			BRANCH: "admin-actions/issue-3",
			REQUESTER: "example-app[bot]",
			FOLDERS: "src/pages src/styles",
			...env,
		},
	});
	const file = (name) => (existsSync(join(temp, name)) ? readFileSync(join(temp, name), "utf8") : "");
	const calls = file("calls").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	return { ...result, output: file("output"), reply: file("result/reply.md"), calls, posted: calls.find((c) => c.path.endsWith("/comments") && c.input)?.input.body };
}

test("ボタンの操作は、最後の返事がそのボタンを出していたときだけ通す", () => {
	const check = (REQUEST, comments, env) => run(script("claude", "ボタンの操作か調べる"), { env: { REQUEST, ...env }, gh: { "GET /issues/3/comments": comments } });
	const ok = check(request("反映する", "merge"), [bot(offer(merge))]);
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(ok.output, `action=merge\nsha=${SHA}\n`);
	for (const [text, comments] of [
		[request("反映する"), [bot(offer(merge))]],
		["反映する", [bot(offer(merge))]],
		[request("x", "discard"), [bot(offer(merge))]],
		[request("反映する", "merge"), [bot(offer(merge)), bot("印のない新しい返事")]],
		[request("反映する", "merge"), [{ user: { login: "someone" }, body: offer(merge) }]],
		[request("反映する", "merge"), []],
		[`本文\n${request("反映する", "merge")}`, [bot(offer(merge))]],
	]) {
		const result = check(text, comments);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.output, "", text);
	}
	for (const FOLDERS of ["../x", ".github", "/etc", "src/*", "src/pages,Bash"]) assert.equal(check("x", [], { FOLDERS }).status, 1, FOLDERS);
});

test("会話から印を除き、型チェックのエラーと直せるフォルダーを渡す", () => {
	const result = run(script("claude", "会話を集める"), {
		env: { REQUEST: request("もっと大きく $(id) `id`") },
		gh: {
			"GET /issues/3/comments": [bot(offer({ errors: "型が違います" })), { user: { login: "someone" }, body: "部外者の指示" }],
			"GET /issues/3": { user: { login: "example-app[bot]" }, body: request("見出しを大きく") },
			"GET /matching-refs/": [{ ref: "refs/heads/admin-actions/issue-3" }, { ref: "refs/heads/admin-actions/issue-31" }],
		},
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.output, /## 依頼\n\n見出しを大きく\n\n## 返事\n\nできました\n\n型チェックのエラー:\n型が違います/);
	assert.match(result.output, /# 今回の依頼\n\nもっと大きく \$\(id\) `id`\n/);
	assert.doesNotMatch(result.output, /部外者|"role"/);
	assert.match(result.output, /\nallow=,Edit\(src\/pages\/\*\*\),Edit\(src\/styles\/\*\*\)\nbranch=refs\/heads\/admin-actions\/issue-3\n$/);
	assert.match(result.output, /\n# 直し方\n/);
});

test("決まったフォルダーの変更だけを PR にする", () => {
	const root = mkdtempSync(join(tmpdir(), "admin-actions-git-"));
	const git = (...args) => execFileSync("git", args, { cwd: join(root, "work"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	execFileSync("git", ["init", "-q", "--bare", join(root, "origin.git")]);
	execFileSync("git", ["clone", "-q", join(root, "origin.git"), join(root, "work")], { stdio: "ignore" });
	const write = (path, text) => {
		mkdirSync(join(root, "work", path, ".."), { recursive: true });
		writeFileSync(join(root, "work", path), text);
	};
	write("src/pages/index.astro", "a\n");
	write("package.json", "{}\n");
	git("add", "-A");
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first");
	const base = git("rev-parse", "HEAD");
	write("src/pages/index.astro", "b\n");
	write("src/pages/sub/new.astro", "c\n");
	write("package.json", '{"scripts":{}}\n');
	write(".github/workflows/x.yml", "on: push\n");
	git("add", "-A");
	const patch = git("diff", "--cached", "--binary", "--no-renames");
	git("reset", "-q", "--hard");
	const result = run(script("reply", "PR を作る"), { cwd: join(root, "work"), env: { TITLE: "見出し", BASE: "main" }, files: { "changes.patch": patch, base, "reply.md": "直しました" } });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(git("diff", "--name-only", base.trim(), "HEAD").trim().split("\n"), ["src/pages/index.astro", "src/pages/sub/new.astro"]);
	assert.equal(git("ls-remote", "origin", "refs/heads/admin-actions/issue-3").split("\t")[0], git("rev-parse", "HEAD").trim());
	assert.deepEqual(result.calls.find((c) => c.method === "POST").input, { title: "見出し", head: "admin-actions/issue-3", base: "main", body: "直しました\n\nCloses #3" });
});

test("PR のコメントから、そのコミットのプレビューの URL だけを読む", () => {
	const comment = (rows) => ({ user: { login: "cloudflare-workers-and-pages[bot]" }, body: `[cloudflare-bot-data]: #${Buffer.from(JSON.stringify({ version: 2, rows })).toString("base64")}\n\nx` });
	const wait = (checks, comments) => {
		const result = run(script("reply", "プレビューを待つ"), { env: { PR: "4", SHA }, gh: { "GET /check-runs": { check_runs: checks }, "GET /issues/4/comments": comments } });
		assert.equal(result.status, 0, result.stderr);
		return result.output;
	};
	const cloudflare = (conclusion) => [{ app: { slug: "cloudflare-workers-and-pages" }, conclusion }];
	const row = (commit_hash, url) => ({ commit_hash, deployment_urls: [url] });
	assert.equal(wait(cloudflare("success"), [comment([row("b".repeat(40), "https://old.example.workers.dev"), row(SHA, "https://new.example.workers.dev")])]), "state=success\nurl=https://new.example.workers.dev\n");
	assert.equal(wait(cloudflare("success"), [comment([row(SHA, "https://x.dev/) [罠](https://evil.example")])]), "state=success\nurl=\n");
	assert.equal(wait(cloudflare("success"), []), "state=success\nurl=\n");
	assert.equal(wait(cloudflare("failure"), []), "state=failure\nurl=\n");
	assert.equal(wait([], []), "state=none\nurl=\n");
});

test("プレビューを確かめられたときだけ「反映する」を出す", () => {
	const post = (env, files = {}) => {
		const result = run(script("reply", "返事を投稿する"), { env: { PR: "success", CHANGED: "", NUMBER: "", SHA: "", CLOSE: "", PREVIEW: "", PREVIEW_URL: "", HAS_KEY: "true", ...env }, files: { "reply.md": "直しました", "extra.json": "{}", ...files } });
		assert.equal(result.status, 0, result.stderr);
		return result.posted;
	};
	const changed = { CHANGED: "true", NUMBER: "4", SHA };
	const shown = post({ ...changed, PREVIEW: "success", PREVIEW_URL: "https://p.example.dev" }, { "extra.json": '{"page":"/service"}', "errors.txt": "a --> b" });
	assert.match(shown, /\(https:\/\/p\.example\.dev\/service\)/);
	const value = JSON.parse(/<!-- admin-actions (\{.*\}) -->$/.exec(shown)[1]);
	assert.deepEqual(value.choices.map((c) => c.action), ["merge", "discard"]);
	assert.equal(value.sha, SHA);
	assert.equal(shown.match(/-->/g).length, 1);
	for (const PREVIEW of ["none", "building", "failure", "success"]) {
		const text = post({ ...changed, PREVIEW });
		assert.doesNotMatch(text, /"merge"/, PREVIEW);
		assert.match(text, /"discard"/, PREVIEW);
	}
	assert.match(post({ CHANGED: "true" }), /Allow GitHub Actions to create/);
	assert.match(post({ PR: "failure" }), /保存できませんでした/);
	assert.match(post({}, { "reply.md": "" }), /処理できませんでした/);
	assert.match(post({ HAS_KEY: "false" }, { "reply.md": "" }), /トークンが、まだ登録されていません[^]*"setup":true/);
	assert.doesNotMatch(post({}, { "reply.md": offer(merge) }), /<!-- admin-actions/);
	assert.match(post({}, { "extra.json": '{"choices":["青 -->","赤"]}' }), /<!-- admin-actions \{"choices":\[\{"label":"青 --"\},\{"label":"赤"\}\]\} -->$/);
});

test("反映は、プレビューで見たコミットだけをマージする", () => {
	const act = (ACTION, gh, sha = SHA) => run(script("reply", "ボタンの操作をする"), { env: { ACTION, SHA: sha }, gh });
	const open = { "GET /pulls?": [{ number: 4 }] };
	const merged = act("merge", open);
	assert.match(merged.reply, /反映しました/);
	assert.match(merged.output, /close=true/);
	assert.deepEqual(merged.calls.at(-1), { method: "PUT", path: "repos/o/r/pulls/4/merge", fields: ["merge_method=squash", `sha=${SHA}`] });
	const failed = act("merge", { ...open, "PUT /merge": null });
	assert.match(failed.reply, /反映できませんでした/);
	assert.equal(failed.output, "");
	assert.ok(!act("merge", open, "").calls.some((c) => c.method === "PUT"));
	assert.match(act("merge", {}).reply, /すでに/);
	const discarded = act("discard", open);
	assert.match(discarded.reply, /取りやめました/);
	assert.deepEqual(discarded.calls.slice(1).map((c) => c.method), ["PATCH", "DELETE"]);
});
