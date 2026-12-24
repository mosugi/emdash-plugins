/**
 * 管理ページ「依頼」。導入が終わるまでは案内を、終わったら一覧を出す。
 * `?issue=番号` が付いていれば会話を、GitHub から `?code=` で戻ったら App の登録をする。
 *
 * React と `@emdash-cms/admin` は管理画面のものを使う。
 * 型の依存を増やさないため TSX にしていない（`astro check` の対象外）。
 */
import { API_BASE, apiFetch, parseApiResponse } from "@emdash-cms/admin";
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "./markdown.js";

const STATUS = { working: "作業中", replied: "返事あり", done: "完了" };
/** 作業中のまま、この時間（ミリ秒）を過ぎたら、設定の確認を案内する。 */
const SLOW = 15 * 60_000;
/** 会話を読み直す間隔（ミリ秒）。タブを見ていない間は読まない。 */
const POLL = { working: 5_000, idle: 30_000 };

const css = `
.aa { display: grid; gap: 24px; max-width: 880px; padding-block: 8px; line-height: 1.8; }
.aa h1 { margin: 0; font-size: 24px; font-weight: 700; line-height: 1.5; }
.aa a { color: var(--text-color-kumo-link); text-decoration: underline; text-underline-offset: 3px; }
.aa button { padding: 6px 16px; border-radius: 8px; border: 1px solid var(--color-kumo-line); font-size: 14px; cursor: pointer; }
.aa button:disabled { opacity: 0.6; cursor: default; }
.aa button.aa-primary { background: var(--color-kumo-brand); border-color: transparent; color: #fff; }
.aa textarea { width: 100%; min-height: 96px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--color-kumo-line); background: var(--color-kumo-base); line-height: 1.8; resize: vertical; }
.aa-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.aa-sub { font-size: 13px; color: var(--text-color-kumo-subtle); }
.aa-badge { padding: 0 10px; border-radius: 999px; border: 1px solid var(--color-kumo-line); font-size: 12px; white-space: nowrap; }
.aa-form { display: grid; gap: 8px; justify-items: start; }
.aa-list { display: grid; margin: 0; padding: 0; list-style: none; border-top: 1px solid var(--color-kumo-line); }
.aa-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 12px 0; border-bottom: 1px solid var(--color-kumo-line); }
.aa-list a { flex: 1 1 260px; overflow-wrap: anywhere; }
.aa-message { display: grid; gap: 8px; padding-top: 16px; border-top: 1px solid var(--color-kumo-line); }
.aa-error { padding: 10px 14px; border-radius: 8px; border: 1px solid var(--text-color-kumo-danger); color: var(--text-color-kumo-danger); font-size: 14px; }
.aa-spin { display: inline-block; width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--color-kumo-line); border-top-color: var(--color-kumo-brand); animation: aa-spin 0.9s linear infinite; }
@keyframes aa-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .aa-spin { animation-duration: 4s; } }
.aa input[type="text"] { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--color-kumo-line); background: var(--color-kumo-base); }
.aa-steps { display: grid; gap: 12px; margin: 0; padding-inline-start: 1.5em; list-style: decimal; }
.aa-steps pre { max-height: 240px; margin: 8px 0 0; padding: 12px; border-radius: 8px; background: var(--color-kumo-tint); overflow: auto; font-size: 12px; }
.aa-md { display: grid; gap: 12px; overflow-wrap: anywhere; }
.aa-md > * { margin: 0; min-width: 0; }
.aa-md :is(h1, h2, h3, h4, h5, h6) { margin-top: 8px; font-size: 16px; font-weight: 700; }
.aa-md :is(h1, h2) { font-size: 18px; }
.aa-md :is(ul, ol) { padding-inline-start: 1.5em; }
.aa-md ul { list-style: disc; }
.aa-md ol { list-style: decimal; }
.aa-md li + li { margin-top: 4px; }
.aa-md strong { font-weight: 700; }
.aa-md code { padding: 1px 5px; border-radius: 4px; background: var(--color-kumo-tint); font-family: ui-monospace, monospace; font-size: 0.9em; }
.aa-md pre { padding: 12px; border-radius: 8px; background: var(--color-kumo-tint); overflow-x: auto; overflow-wrap: normal; }
.aa-md pre code { padding: 0; background: none; }
.aa-md img { max-width: 100%; height: auto; border: 1px solid var(--color-kumo-line); }
.aa-md blockquote { display: grid; gap: 8px; padding-inline-start: 12px; border-inline-start: 3px solid var(--color-kumo-line); }
.aa-md table { display: block; overflow-x: auto; border-collapse: collapse; }
.aa-md :is(th, td) { padding: 6px 10px; border: 1px solid var(--color-kumo-line); text-align: start; }
`;

async function call(action, input = {}) {
	const response = await apiFetch(`${API_BASE}/plugins/admin-actions/api`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ action, ...input }),
	});
	const data = await parseApiResponse(response, "読み込めませんでした。");
	if (data.error) throw new Error(data.error);
	return data;
}

const formatDate = (iso) => new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

function issueInUrl() {
	const number = Number(new URLSearchParams(window.location.search).get("issue"));
	return Number.isSafeInteger(number) && number > 0 ? number : null;
}

const issueUrl = (number) => `${window.location.pathname}${number ? `?issue=${number}` : ""}`;

function Spinner({ label }) {
	return (
		<div className="aa-row" role="status">
			<span className="aa-spin" aria-hidden="true" />
			<span className="aa-sub">{label}</span>
		</div>
	);
}

/** 入力欄。送信に失敗したときは、書いた内容を残す。 */
function RequestForm({ label, submit, onSubmit }) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);
	const send = async (event) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await onSubmit(text.trim());
			setText("");
		} catch (cause) {
			setError(cause.message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<form className="aa-form" onSubmit={send}>
			<label htmlFor="aa-text">{label}</label>
			<textarea id="aa-text" value={text} maxLength={20_000} disabled={busy} onChange={(event) => setText(event.target.value)} />
			{error && <div className="aa-error" role="alert">{error}</div>}
			<button type="submit" className="aa-primary" disabled={busy || !text.trim()}>{busy ? "送信中…" : submit}</button>
		</form>
	);
}

const Out = ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

/** GitHub App を作る。設定は中継ページが GitHub に送る（connect.astro）。 */
function Connect() {
	const [org, setOrg] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);
	const start = async (event) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const { state } = await call("connect");
			const base = window.location.pathname.split("/_emdash/")[0];
			window.location.assign(`${base}/admin-actions/connect?${new URLSearchParams({ state, org: org.trim() })}`);
		} catch (cause) {
			setError(cause.message);
			setBusy(false);
		}
	};
	return (
		<form className="aa-form" onSubmit={start}>
			<p>サイトのコードがある GitHub とつなぎます。このサイト専用の GitHub App を作ります。App ができるのは、Issue の読み書きだけです。</p>
			<label htmlFor="aa-org">リポジトリが組織のものなら、組織の名前（個人のものなら空のまま）</label>
			<input id="aa-org" type="text" value={org} pattern="[A-Za-z0-9\-]*" maxLength={39} disabled={busy} onChange={(event) => setOrg(event.target.value)} />
			{error && <div className="aa-error" role="alert">{error}</div>}
			<button type="submit" className="aa-primary" disabled={busy}>GitHub とつなぐ</button>
		</form>
	);
}

/** 導入が途中のときの案内。step はルートが決める。 */
function Setup({ step, app, reload }) {
	if (step === "app") return <Connect />;
	const text = {
		install: "GitHub App ができました。次に、サイトのコードがあるリポジトリに入れてください。「Only select repositories」で1つだけ選びます。",
		repository: "GitHub App を入れるリポジトリは、サイトのコードがある1つだけにしてください。",
		public: "公開リポジトリでは使えません。依頼の内容と名前が、誰でも読める場所に残るためです。リポジトリを非公開にしてください。",
	}[step];
	return (
		<div className="aa-form">
			<p>{text}</p>
			<div className="aa-row">
				{step !== "public" && <Out href={`https://github.com/apps/${app}/installations/new`}>リポジトリを選ぶ</Out>}
				<button type="button" onClick={reload}>確かめる</button>
			</div>
		</div>
	);
}

/** 依頼がうまくいくまで出す、残りの設定。 */
function Guide({ guide }) {
	const [copied, setCopied] = useState(false);
	return (
		<section className="aa-form" aria-label="残りの設定">
			<p>{guide.repository} とつながりました。次の3つを済ませてから、試しに1つ頼んでください。返事が届くと、この案内は消えます。</p>
			<ol className="aa-steps">
				<li>
					<Out href={guide.workflowUrl}>ワークフローを追加</Out>を開き、そのまま「Commit changes」を押します。
					<details>
						<summary>内容が入っていないとき</summary>
						<p>{guide.file} という名前のファイルを作り、次の内容を貼り付けます。</p>
						<button type="button" onClick={() => void navigator.clipboard.writeText(guide.workflow).then(() => setCopied(true))}>{copied ? "コピーしました" : "コピー"}</button>
						<pre>{guide.workflow}</pre>
					</details>
				</li>
				<li>
					<Out href={guide.secretUrl}>Claude のトークンを登録</Out>します。名前は CLAUDE_CODE_OAUTH_TOKEN、値は手元で <code>claude setup-token</code> を実行して作ったトークンです。API キーを使うときは、名前を ANTHROPIC_API_KEY にします。
				</li>
				<li>
					<Out href={guide.actionsUrl}>Actions の設定</Out>の下のほうで「Allow GitHub Actions to create and approve pull requests」を有効にし、保存します。
				</li>
			</ol>
		</section>
	);
}

function List({ go }) {
	const [data, setData] = useState(null);
	const [error, setError] = useState(null);
	const load = useCallback(async () => {
		setData(null);
		setError(null);
		try {
			setData(await call("list"));
		} catch (cause) {
			setError(cause.message);
		}
	}, []);
	useEffect(() => void load(), [load]);

	if (data?.setup) {
		return (
			<>
				<h1>依頼</h1>
				<Setup step={data.setup} app={data.app} reload={() => void load()} />
			</>
		);
	}
	const items = data?.conversations;
	return (
		<>
			<h1>依頼</h1>
			{data?.guide && <Guide guide={data.guide} />}
			<RequestForm label="新しい依頼" submit="依頼する" onSubmit={async (text) => go((await call("create", { text })).number)} />
			<div className="aa-row">
				<button type="button" onClick={() => void load()}>更新</button>
			</div>
			{error && <div className="aa-error" role="alert">{error}</div>}
			{!data && !error && <Spinner label="読み込み中" />}
			{items?.length === 0 && <p className="aa-sub">まだ依頼はありません。</p>}
			{items?.length > 0 && (
				<ul className="aa-list">
					{items.map((item) => (
						<li key={item.number}>
							<PageLink number={item.number} go={go}>{item.title}</PageLink>
							{item.status === "working" && <span className="aa-spin" aria-hidden="true" />}
							<span className="aa-badge">{STATUS[item.status]}</span>
							<span className="aa-sub">{formatDate(item.updatedAt)}</span>
						</li>
					))}
				</ul>
			)}
		</>
	);
}

function Conversation({ number, go }) {
	const [data, setData] = useState(null);
	const [error, setError] = useState(null);
	// 送信より前に始めた読み込みが後から届いても、新しい表示を戻さないための通し番号。
	const latest = useRef(0);

	const update = useCallback(async (action, input) => {
		const turn = ++latest.current;
		const next = await call(action, input);
		if (turn === latest.current) {
			setData(next);
			setError(null);
		}
	}, []);
	const refresh = useCallback(async () => {
		const turn = latest.current + 1;
		try {
			await update("read", { number });
		} catch (cause) {
			if (turn === latest.current) setError(cause.message);
		}
	}, [number, update]);

	useEffect(() => {
		void refresh();
		return () => void latest.current++;
	}, [refresh]);

	const status = data?.status;
	useEffect(() => {
		let timer;
		const schedule = () => {
			timer = setTimeout(async () => {
				if (!document.hidden) await refresh();
				if (timer) schedule();
			}, status === "working" ? POLL.working : POLL.idle);
		};
		const onVisible = () => !document.hidden && void refresh();
		schedule();
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			clearTimeout(timer);
			timer = undefined;
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [refresh, status]);

	const [choosing, setChoosing] = useState(false);
	const choose = async ({ label, action }) => {
		setChoosing(true);
		try {
			await update("reply", { number, text: label, choice: action });
		} catch (cause) {
			setError(cause.message);
		} finally {
			setChoosing(false);
		}
	};

	const close = async () => {
		try {
			await call("close", { number });
			go(null);
		} catch (cause) {
			setError(cause.message);
		}
	};

	return (
		<>
			<div className="aa-row">
				<PageLink number={null} go={go}>一覧へ戻る</PageLink>
				{data && status !== "done" && <button type="button" onClick={() => void close()}>完了にする</button>}
			</div>
			{error && <div className="aa-error" role="alert">{error}</div>}
			{!data && !error && <Spinner label="読み込み中" />}
			{data && (
				<>
					<div className="aa-row">
						<h1>{data.title}</h1>
						<span className="aa-badge">{STATUS[status]}</span>
					</div>
					{data.messages.map((message) => (
						<article className="aa-message" key={message.id}>
							<div className="aa-sub">{message.author}・{formatDate(message.createdAt)}</div>
							<Markdown text={message.text} />
						</article>
					))}
					{status === "working" && <Spinner label="作業中です。返事が来ると、ここに表示されます。" />}
					{status === "working" && Date.now() - Date.parse(data.messages.at(-1).createdAt) > SLOW && (
						<p className="aa-sub">時間がかかっています。返事が届かないときは、GitHub の Actions の画面で実行の記録を確かめてください。</p>
					)}
					{data.choices.length > 0 && (
						<div className="aa-row" role="group" aria-label="選択肢">
							{data.choices.map((choice) => (
								<button type="button" key={choice.label} disabled={choosing} onClick={() => void choose(choice)}>
									{choice.label}
								</button>
							))}
						</div>
					)}
					<RequestForm label={data.choices.length > 0 ? "ほかの返信" : "返信"} submit="送信" onSubmit={(text) => update("reply", { number, text })} />
				</>
			)}
		</>
	);
}

/** 普通のクリックは画面内で切り替え、別タブで開く操作はブラウザーに任せる。 */
function PageLink({ number, go, children }) {
	const onClick = (event) => {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		go(number);
	};
	return <a href={issueUrl(number)} onClick={onClick}>{children}</a>;
}

/** GitHub から戻ったら、App を登録してから一覧を出す。 */
function Finish({ code, state, done }) {
	const [error, setError] = useState(null);
	const started = useRef(false);
	useEffect(() => {
		// code は1回しか使えない。
		if (started.current) return;
		started.current = true;
		call("finish", { code, state }).then(done, (cause) => setError(cause.message));
	}, [code, state, done]);
	return (
		<>
			<h1>依頼</h1>
			{error ? <div className="aa-error" role="alert">{error}</div> : <Spinner label="GitHub とつないでいます" />}
			{error && <button type="button" onClick={done}>戻る</button>}
		</>
	);
}

function RequestsPage() {
	const [returned, setReturned] = useState(() => {
		const query = new URLSearchParams(window.location.search);
		return query.has("code") ? { code: query.get("code"), state: query.get("state") } : null;
	});
	const finished = useCallback(() => {
		window.history.replaceState({}, "", issueUrl(null));
		setReturned(null);
	}, []);
	const [number, setNumber] = useState(issueInUrl);
	useEffect(() => {
		const onPopState = () => setNumber(issueInUrl());
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, []);
	const go = useCallback((next) => {
		window.history.pushState({}, "", issueUrl(next));
		setNumber(next);
		window.scrollTo(0, 0);
	}, []);
	return (
		<div className="aa">
			<style>{css}</style>
			{returned ? <Finish {...returned} done={finished} /> : number ? <Conversation key={number} number={number} go={go} /> : <List go={go} />}
		</div>
	);
}

export const pages = { "/": RequestsPage };
