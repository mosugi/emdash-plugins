/** 管理ページ「依頼」（admin.jsx）が使うルート。何をするかは body の action で決まる。 */
import type { RouteContext } from "emdash";
import { definePlugin } from "emdash";
import pkg from "../package.json" with { type: "json" };
import { GitHub, GitHubError, SetupError, request } from "./github.ts";
import type { Message, SessionCache } from "./github.ts";
import { readRequest, writeRequest } from "./protocol.ts";
import type { Action } from "./protocol.ts";
import { WORKFLOW_FILE, callerWorkflow, newFileUrl } from "./workflow.ts";

type UserInfo = NonNullable<RouteContext["user"]>;
type Input = Record<string, unknown>;

const MAX_REQUEST = 20_000;
/** GitHub が App の作成を待つ時間と同じ。 */
const CONNECT_MINUTES = 60;

function present(message: Message) {
	const { name, text } =
		message.from === "request" ? readRequest(message.text) : { name: message.from === "reply" ? "返事" : message.author, text: message.text };
	return { id: message.id, author: name, text, createdAt: message.createdAt };
}

async function read(github: GitHub, number: number) {
	const { title, status, messages, choices } = await github.read(number);
	return { title, status, messages: messages.map(present), choices };
}

function issueNumber(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new GitHubError("この依頼は見つかりません。");
	return value;
}

function requestText(value: unknown): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (!text) throw new GitHubError("内容を書いてください。");
	if (text.length > MAX_REQUEST) throw new GitHubError(`${MAX_REQUEST.toLocaleString("ja-JP")}文字以内で書いてください。`);
	return text;
}

/** 誰が書いたかを残す（投稿者は GitHub App になるため）。ルートは管理者しか使えない。 */
function requestBody(user: UserInfo | undefined, text: string, action?: Action): string {
	return writeRequest({ v: 1, name: user?.name?.trim() || "名前なし", role: "admin", ...(action && { action }) }, text);
}

/** App の作成を始める。合言葉は1回だけ、始めた本人だけが使える。 */
async function connect(ctx: RouteContext) {
	try {
		// 鍵を受け取ってから保存に失敗すると、App を作り直すことになる。先に保存できるか確かめる。
		const current = await ctx.settings.get<string>("privateKey").catch(() => null);
		await ctx.settings.set("privateKey", current ?? "");
	} catch {
		throw new GitHubError(
			"秘密の値を保存できません。`emdash secrets generate` で作った値を、サイトのシークレット EMDASH_ENCRYPTION_KEY に登録してください。",
		);
	}
	const state = crypto.randomUUID();
	await ctx.kv.set("connect", { state, user: ctx.user?.id, expires: Date.now() + CONNECT_MINUTES * 60_000 });
	return { state };
}

/** GitHub から戻ったときの code を、App の ID と鍵に替えて保存する。 */
async function finish(ctx: RouteContext, http: NonNullable<RouteContext["http"]>, input: Input) {
	const pending = await ctx.kv.get<{ state: string; user?: string; expires: number }>("connect");
	await ctx.kv.delete("connect");
	const { code, state } = input;
	if (!pending || pending.state !== state || pending.user !== ctx.user?.id || pending.expires < Date.now() || typeof code !== "string") {
		throw new GitHubError("App の作成を確かめられませんでした。もう一度「GitHub とつなぐ」から始めてください。");
	}
	const app = await request<{ id: number; slug: string; pem: string }>(
		(url, init) => http.fetch(url, init),
		null,
		"POST",
		`/app-manifests/${encodeURIComponent(code)}/conversions`,
	);
	await ctx.settings.set("privateKey", app.pem);
	await ctx.settings.set("appSlug", app.slug);
	await ctx.settings.set("appId", String(app.id));
	return {};
}

async function handle(github: GitHub, input: Input, user: UserInfo | undefined) {
	switch (input.action) {
		case "list": {
			const conversations = await github.list();
			if (conversations.some((c) => c.status !== "working" && !c.setup)) return { conversations };
			// 依頼がうまくいったことがなければ、残りの設定も案内する。App の権限では、設定が済んだかは分からない。
			const { repository, slug } = await github.session();
			const workflow = callerWorkflow(slug);
			const page = `https://github.com/${repository.name}`;
			return {
				conversations,
				guide: {
					repository: repository.name,
					file: WORKFLOW_FILE,
					workflow,
					workflowUrl: newFileUrl(repository, workflow),
					secretUrl: `${page}/settings/secrets/actions/new`,
					actionsUrl: `${page}/settings/actions`,
				},
			};
		}
		case "read":
			return read(github, issueNumber(input.number));
		case "create": {
			const text = requestText(input.text);
			const title = [...text.split("\n")[0]!].slice(0, 60).join("");
			return { number: await github.create(title, requestBody(user, text)) };
		}
		case "reply": {
			const number = issueNumber(input.number);
			const action = input.choice === "merge" || input.choice === "discard" ? input.choice : undefined;
			await github.reply(number, requestBody(user, requestText(input.text), action));
			return read(github, number);
		}
		case "close":
			await github.close(issueNumber(input.number));
			return {};
		default:
			throw new GitHubError("この操作はありません。");
	}
}

export function createPlugin() {
	const sessions: SessionCache = new Map();

	/** 画面に出してよいエラーは error に、導入の途中なら setup に入れて返す。 */
	async function run(ctx: RouteContext): Promise<Record<string, unknown>> {
		const input = (ctx.input as Input | null) ?? {};
		const http = ctx.http;
		if (!http) throw new Error("network:request is not granted");
		try {
			if (input.action === "connect") return await connect(ctx);
			if (input.action === "finish") return await finish(ctx, http, input);
			const appId = await ctx.settings.get<string>("appId");
			if (!appId) return { setup: "app" };
			let privateKey: string | null;
			try {
				privateKey = await ctx.settings.get<string>("privateKey");
			} catch {
				throw new GitHubError("GitHub App の秘密鍵を読めませんでした。サイトの EMDASH_ENCRYPTION_KEY が変わっていないか確かめてください。");
			}
			if (!privateKey) return { setup: "app" };
			return await handle(new GitHub({ appId, privateKey }, (url, init) => http.fetch(url, init), sessions), input, ctx.user);
		} catch (error) {
			if (error instanceof SetupError) return { setup: error.step, app: await ctx.settings.get<string>("appSlug") };
			if (error instanceof GitHubError) return { error: error.message };
			throw error;
		}
	}

	return definePlugin({
		id: "admin-actions",
		version: pkg.version,
		capabilities: ["network:request"],
		allowedHosts: ["api.github.com"],
		admin: {
			entry: `${pkg.name}/admin`,
			pages: [{ path: "/", label: "依頼", icon: "chat" }],
			settingsSchema: {
				appId: { type: "string", label: "GitHub App の ID", description: "「依頼」の画面でつなぐと入ります。" },
				appSlug: { type: "string", label: "GitHub App の名前", description: "github.com/apps/ の後ろの部分です。" },
				privateKey: { type: "secret", label: "GitHub App の秘密鍵" },
			},
		},
		routes: {
			api: {
				methods: ["POST"],
				request: { body: "json" },
				// 管理者だけ。EmDash がルートの実行前に確かめる。
				permission: "plugins:manage",
				handler: run,
			},
		},
	});
}

export default createPlugin;
