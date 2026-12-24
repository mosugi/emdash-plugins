/**
 * GitHub App として Issue を読み書きする。App を入れたリポジトリは、GitHub に聞いて決める。
 * 扱うのは、この App が作った Issue だけ。
 */
import { readReply } from "./protocol.ts";
import type { Choice } from "./protocol.ts";

const API = "https://api.github.com";
/** ワークフローの GITHUB_TOKEN が投稿するときの名前。返事として扱うのはこの投稿だけ。 */
const REPLY_AUTHOR = "github-actions[bot]";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface AppKey {
	appId: string;
	privateKey: string;
}

export type Status = "working" | "replied" | "done";

export interface Conversation {
	number: number;
	title: string;
	status: Status;
	updatedAt: string;
	/** 最後の返事が、導入の設定不足を知らせている。 */
	setup: boolean;
}

export interface Message {
	id: number;
	from: "request" | "reply" | "other";
	author: string;
	text: string;
	createdAt: string;
	/** 返事に付いた選択肢。押すと、その文言が返信になる。 */
	choices: Choice[];
}

/** 画面に出してよいエラー。鍵やトークン、GitHub の応答本文は入れない。 */
export class GitHubError extends Error {
	readonly status: number | undefined;
	constructor(message: string, status?: number) {
		super(message);
		this.status = status;
	}
}

/** 導入の途中で止まっている理由。画面は、これで次の案内を決める。 */
export type SetupStep = "app" | "install" | "repository" | "public";

export class SetupError extends Error {
	readonly step: SetupStep;
	constructor(step: SetupStep) {
		super(step);
		this.step = step;
	}
}

export interface Repository {
	/** "owner/name" */
	name: string;
	branch: string;
}

interface Session {
	token: string;
	repository: Repository;
	/** この App が投稿するときの名前（例 my-app[bot]） */
	login: string;
	/** App の URL の名前（例 my-app） */
	slug: string;
	expires: number;
}

/** 発行したトークン。isolate のメモリにだけ置く。 */
export type SessionCache = Map<string, Session>;

interface RawIssue {
	id: number;
	number: number;
	title: string;
	body: string | null;
	state: string;
	comments: number;
	created_at: string;
	updated_at: string;
	user: { login: string } | null;
	pull_request?: unknown;
}

interface RawComment {
	id: number;
	body: string | null;
	created_at: string;
	issue_url: string;
	user: { login: string } | null;
}

function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** DER の1要素（タグ、長さ、中身）。 */
function der(tag: number, body: number[]): number[] {
	const n = body.length;
	const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
	return [tag, ...length, ...body];
}

/** PEM を PKCS#8 の DER にする。GitHub が配る鍵は PKCS#1 で、WebCrypto は PKCS#8 しか読めない。 */
function pkcs8(pem: string): Uint8Array<ArrayBuffer> {
	const base64 = pem.replace(/-----[^-]+-----/g, "").replace(/\\n|\s/g, "");
	const key = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
	if (!pem.includes("BEGIN RSA PRIVATE KEY")) return key;
	const version = [0x02, 0x01, 0x00];
	const rsaEncryption = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
	return new Uint8Array(der(0x30, [...version, ...rsaEncryption, ...der(0x04, [...key])]));
}

/** App として名乗るための短命の JWT。 */
export async function appJwt(appId: string, privateKey: string, now: number): Promise<string> {
	const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
	const seconds = Math.floor(now / 1000);
	// 時計のずれに備えて発行時刻を1分前にする。有効期限は最長10分。
	const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: seconds - 60, exp: seconds + 540, iss: appId })}`;
	const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
	const key = await crypto.subtle.importKey("pkcs8", pkcs8(privateKey), algorithm, false, ["sign"]);
	const signature = await crypto.subtle.sign(algorithm.name, key, new TextEncoder().encode(unsigned));
	return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

/** GitHub に頼み、JSON を返す。App を作った直後の交換では、まだトークンがない。 */
export async function request<T>(fetch: Fetch, token: string | null, method: string, path: string, body?: unknown): Promise<T> {
	let response: Response;
	try {
		response = await fetch(`${API}${path}`, {
			method,
			headers: {
				accept: "application/vnd.github+json",
				"user-agent": "emdash-admin-actions",
				"x-github-api-version": "2022-11-28",
				...(token && { authorization: `Bearer ${token}` }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
		});
	} catch {
		throw new GitHubError("GitHub に接続できませんでした。");
	}
	if (!response.ok) throw new GitHubError(`GitHub がエラーを返しました（HTTP ${response.status}）。`, response.status);
	return (await response.json()) as T;
}

export class GitHub {
	private readonly key: AppKey;
	private readonly fetch: Fetch;
	private readonly sessions: SessionCache;

	constructor(key: AppKey, fetch: Fetch, sessions: SessionCache) {
		this.key = key;
		this.fetch = fetch;
		this.sessions = sessions;
	}

	/** App を入れたリポジトリと、そこで使うトークン。導入が終わっていなければ SetupError。 */
	async session(): Promise<Session> {
		const { appId, privateKey } = this.key;
		const cached = this.sessions.get(appId);
		if (cached && cached.expires > Date.now() + 60_000) return cached;

		let jwt: string;
		try {
			jwt = await appJwt(appId, privateKey, Date.now());
		} catch {
			throw new GitHubError("GitHub App の秘密鍵を読めませんでした。");
		}
		const [installation] = await request<{ id: number; app_slug: string }[]>(this.fetch, jwt, "GET", "/app/installations");
		if (!installation) throw new SetupError("install");
		const issued = await request<{ token: string; expires_at: string }>(
			this.fetch,
			jwt,
			"POST",
			`/app/installations/${installation.id}/access_tokens`,
			{ permissions: { issues: "write" } },
		);
		const { repositories } = await request<{ repositories: { full_name: string; default_branch: string; private: boolean }[] }>(
			this.fetch,
			issued.token,
			"GET",
			"/installation/repositories?per_page=2",
		);
		const [repository] = repositories;
		if (!repository || repositories.length > 1) throw new SetupError("repository");
		// 依頼文と依頼者の名前が Issue に残るため、公開リポジトリでは使わせない。
		if (!repository.private) throw new SetupError("public");
		const session = {
			token: issued.token,
			repository: { name: repository.full_name, branch: repository.default_branch },
			login: `${installation.app_slug}[bot]`,
			slug: installation.app_slug,
			expires: Date.parse(issued.expires_at),
		};
		this.sessions.set(appId, session);
		return session;
	}

	private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
		const { token, repository } = await this.session();
		return request<T>(this.fetch, token, method, `/repos/${repository.name}${path}`, body);
	}

	/** この App が作った Issue を取る。それ以外は番号を指定されても扱わない。 */
	private async issue(number: number): Promise<RawIssue> {
		const { login } = await this.session();
		const issue = await this.api<RawIssue>("GET", `/issues/${number}`).catch((error: unknown) => {
			if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null;
			throw error;
		});
		if (!issue || issue.pull_request || issue.user?.login !== login) throw new GitHubError("この依頼は見つかりません。");
		return issue;
	}

	/** 更新の新しい順に50件。 */
	async list(): Promise<Conversation[]> {
		const { login } = await this.session();
		const [issues, comments] = await Promise.all([
			this.api<RawIssue[]>("GET", `/issues?creator=${encodeURIComponent(login)}&state=all&sort=updated&direction=desc&per_page=50`),
			this.api<RawComment[]>("GET", "/issues/comments?sort=created&direction=desc&per_page=100"),
		]);
		return issues
			.filter((issue) => !issue.pull_request && issue.user?.login === login)
			.map((issue) => {
				const last = comments.find(
					(c) => c.issue_url.endsWith(`/issues/${issue.number}`) && (c.user?.login === login || c.user?.login === REPLY_AUTHOR),
				);
				// 直近100件のコメントに出てこない古い会話は、コメントがあれば返事済みとみなす。
				const replied = last ? last.user?.login === REPLY_AUTHOR : issue.comments > 0;
				return {
					number: issue.number,
					title: issue.title,
					status: issue.state === "closed" ? "done" : replied ? "replied" : "working",
					updatedAt: issue.updated_at,
					setup: replied && readReply(last?.body ?? "").setup === true,
				};
			});
	}

	/** 会話を古い順に返す。コメントが100件を超えたら、最後のページだけを出す。 */
	async read(number: number): Promise<{ title: string; status: Status; messages: Message[]; choices: Choice[] }> {
		const { login } = await this.session();
		const issue = await this.issue(number);
		const page = Math.max(1, Math.ceil(issue.comments / 100));
		const comments = await this.api<RawComment[]>("GET", `/issues/${number}/comments?per_page=100&page=${page}`);
		const messages = [issue, ...comments].map((item): Message => {
			const author = item.user?.login ?? "";
			const body = item.body ?? "";
			return {
				id: item.id,
				from: author === login ? "request" : author === REPLY_AUTHOR ? "reply" : "other",
				author,
				text: author === REPLY_AUTHOR ? readReply(body).text : body,
				choices: author === REPLY_AUTHOR ? readReply(body).choices : [],
				createdAt: item.created_at,
			};
		});
		const last = messages.findLast((message) => message.from !== "other");
		const status = issue.state === "closed" ? "done" : last?.from === "reply" ? "replied" : "working";
		return { title: issue.title, status, messages, choices: status === "replied" && last ? last.choices : [] };
	}

	async create(title: string, body: string): Promise<number> {
		return (await this.api<RawIssue>("POST", "/issues", { title, body })).number;
	}

	/** 返信する。完了した依頼に書いたときは、先に開き直す。 */
	async reply(number: number, body: string): Promise<void> {
		const issue = await this.issue(number);
		if (issue.state === "closed") await this.api("PATCH", `/issues/${number}`, { state: "open" });
		await this.api("POST", `/issues/${number}/comments`, { body });
	}

	async close(number: number): Promise<void> {
		await this.issue(number);
		await this.api("PATCH", `/issues/${number}`, { state: "closed" });
	}
}
