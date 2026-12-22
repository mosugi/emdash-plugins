import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ShortCache,
	addDays,
	changeText,
	dateList,
	hashKey,
	metric,
	metricsBlock,
	parseCacheMinutes,
	parseTarget,
	pathVariants,
	periods,
	targetUrl,
} from "../dist/index.js";

test("periods: complete days ending yesterday, and the same length right before", () => {
	// 2026-12-21 01:00 in Tokyo is still 2026-12-20 in UTC.
	const now = Date.parse("2026-12-20T16:00:00Z");
	const tokyo = periods(7, now, "Asia/Tokyo");
	assert.deepEqual(tokyo.period, { start: "2026-12-14", end: "2026-12-20", days: 7, timeZone: "Asia/Tokyo" });
	assert.deepEqual(tokyo.previousPeriod, { start: "2026-12-07", end: "2026-12-13", days: 7, timeZone: "Asia/Tokyo" });
	const utc = periods(1, now, "UTC");
	assert.deepEqual(utc.period, { start: "2026-12-19", end: "2026-12-19", days: 1, timeZone: "UTC" });
	assert.equal(utc.previousPeriod.end, "2026-12-18");
});

test("periods cross month and year ends", () => {
	const { period, previousPeriod } = periods(28, Date.parse("2027-01-10T12:00:00Z"), "UTC");
	assert.equal(period.start, "2026-12-13");
	assert.equal(period.end, "2027-01-09");
	assert.equal(previousPeriod.start, "2026-11-15");
	assert.equal(previousPeriod.end, "2026-12-12");
	assert.equal(dateList(period).length, 28);
	assert.equal(dateList(period)[0], "2026-12-13");
	assert.equal(addDays("2024-02-28", 1), "2024-02-29");
});

test("metric computes the change and the change rate", () => {
	assert.deepEqual(metric("pageviews", "閲覧数", "count", 120, 100), {
		name: "pageviews",
		label: "閲覧数",
		unit: "count",
		value: 120,
		previous: 100,
		change: 20,
		changeRate: 0.2,
	});
	assert.equal(metric("x", "x", "count", 5, 0).changeRate, null);
	assert.equal(metric("x", "x", "count", 5, null).change, null);
	assert.equal(metric("x", "x", "count", null, 3).change, null);
});

test("changeText and metricsBlock show the previous period", () => {
	assert.equal(changeText(metric("v", "閲覧数", "count", 120, 100)), "前期間 100（+20.0%）");
	assert.equal(changeText(metric("c", "クリック率", "ratio", 0.05, 0.04)), "前期間 4.0%（+1.0pt）");
	assert.equal(changeText(metric("v", "閲覧数", "count", 5, 5)), "前期間 5（増減なし）");
	assert.equal(changeText(metric("v", "閲覧数", "count", 5, null)), "");
	const block = metricsBlock([metric("p", "平均掲載順位", "position", 8.2, 9.5), metric("v", "閲覧数", "count", 3, 4)]);
	assert.equal(block.type, "stats");
	// A smaller position is better.
	assert.equal(block.items[0].trend, "up");
	assert.equal(block.items[0].value, "8.2");
	assert.equal(block.items[1].trend, "down");
});

test("parseCacheMinutes clamps to 0-60 and falls back when unset", () => {
	assert.equal(parseCacheMinutes(undefined, 10), 10);
	assert.equal(parseCacheMinutes("", 10), 10);
	assert.equal(parseCacheMinutes("abc", 10), 10);
	assert.equal(parseCacheMinutes("5", 10), 5);
	assert.equal(parseCacheMinutes(0, 10), 0);
	assert.equal(parseCacheMinutes(500, 10), 60);
	assert.equal(parseCacheMinutes(-3, 10), 0);
});

test("hashKey is stable and does not contain its input", () => {
	const key = hashKey(["secret-token", "/posts/a", "28"]);
	assert.equal(key, hashKey(["secret-token", "/posts/a", "28"]));
	assert.notEqual(key, hashKey(["secret-token", "/posts/b", "28"]));
	assert.match(key, /^[0-9a-f]{16}$/);
	assert.ok(!key.includes("secret"));
});

test("ShortCache keeps successes until they expire, never failures", async () => {
	const cache = new ShortCache();
	let time = 1_000_000;
	const now = () => time;
	let calls = 0;
	const load = async () => {
		calls++;
		return { ok: true, n: calls };
	};
	const first = await cache.get("k", 10, now, load);
	assert.equal(first.cached, false);
	assert.equal(first.fetchedAt, 1_000_000);
	time += 9 * 60_000;
	const second = await cache.get("k", 10, now, load);
	assert.equal(second.cached, true);
	assert.equal(second.value.n, 1);
	assert.equal(second.fetchedAt, 1_000_000);
	time += 2 * 60_000;
	const third = await cache.get("k", 10, now, load);
	assert.equal(third.cached, false);
	assert.equal(third.value.n, 2);

	let failures = 0;
	const failing = async () => {
		failures++;
		return { ok: false };
	};
	await cache.get("f", 10, now, failing);
	await cache.get("f", 10, now, failing);
	assert.equal(failures, 2);
});

test("ShortCache with 0 minutes keeps nothing, and shares concurrent requests", async () => {
	const cache = new ShortCache();
	let calls = 0;
	const load = async () => {
		calls++;
		await new Promise((r) => setTimeout(r, 5));
		return { ok: true };
	};
	await cache.get("k", 0, Date.now, load);
	await cache.get("k", 0, Date.now, load);
	assert.equal(calls, 2);
	await Promise.all([cache.get("j", 5, Date.now, load), cache.get("j", 5, Date.now, load)]);
	assert.equal(calls, 3);
});

test("ShortCache checks a kept answer against the minutes given now", async () => {
	const cache = new ShortCache();
	let time = 1_000_000;
	const now = () => time;
	let calls = 0;
	const load = async () => {
		calls++;
		return { ok: true, n: calls };
	};
	await cache.get("k", 60, now, load);
	time += 10 * 60_000;
	const shorter = await cache.get("k", 5, now, load);
	assert.equal(shorter.cached, false);
	assert.equal(shorter.value.n, 2);
	time += 4 * 60_000;
	assert.equal((await cache.get("k", 5, now, load)).cached, true);
	assert.equal(cache.peek("k", time, 5).value.n, 2);
	assert.equal(cache.peek("k", time, 3), null);
});

test("parseTarget, pathVariants and targetUrl", () => {
	assert.deepEqual(parseTarget("https://Example.com/posts/a?x=1#y"), { host: "example.com", path: "/posts/a" });
	assert.deepEqual(parseTarget("/posts/a?x", "Example.com"), { host: "example.com", path: "/posts/a" });
	assert.equal(parseTarget("posts/a"), null);
	assert.deepEqual(pathVariants("/posts/a/"), ["/posts/a", "/posts/a/"]);
	assert.deepEqual(pathVariants("/"), ["/"]);
	assert.equal(targetUrl({ host: "example.com", path: "/a" }), "https://example.com/a");
	assert.equal(targetUrl({ host: null, path: "/a" }), null);
});
