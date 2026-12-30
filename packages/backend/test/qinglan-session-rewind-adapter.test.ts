import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeRewind, QingLanRewindService } from "../src/qinglan/rewind";
import {
	createJsonlSessionSource,
	createSessionRewindAdapter,
	mapSessionEntriesToEvents,
	type RewindSessionSource,
} from "../src/qinglan/session-rewind-adapter";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HEADER = {
	type: "session",
	version: 3,
	id: "01abc",
	timestamp: "2026-12-01T00:00:00.000Z",
	cwd: "C:/work",
};

function userEntry(id: string, text: string, parentId: string | null = null) {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-12-01T00:00:00.000Z",
		message: { role: "user", content: text, timestamp: 1 },
	};
}

function assistantEntry(id: string, text: string, parentId: string | null = null) {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-12-01T00:00:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			stopReason: "stop",
			timestamp: 2,
		},
	};
}

/** 典型两轮会话：seq = 1..6（header, model_change, 用户1, 助手1, 用户2, 助手2）。 */
function typicalSession(): unknown[] {
	return [
		HEADER,
		{
			type: "model_change",
			id: "m1",
			parentId: null,
			timestamp: "2026-12-01T00:00:00.000Z",
			provider: "p",
			modelId: "m",
		},
		userEntry("u1", "first question", "m1"),
		assistantEntry("a1", "first answer", "u1"),
		userEntry("u2", "second question", "a1"),
		assistantEntry("a2", "second answer", "u2"),
	];
}

function memorySource(initial: unknown[], busy = false) {
	let entries = [...initial];
	let busyFlag = busy;
	const replaceCalls: Array<{ sessionId: string; next: ReadonlyArray<unknown> }> = [];
	const source: RewindSessionSource = {
		getEntries: async () => entries,
		isBusy: async () => busyFlag,
		replaceEntries: async (sessionId, nextEntries) => {
			entries = [...nextEntries];
			replaceCalls.push({ sessionId, next: nextEntries });
			return { replacementSeq: nextEntries.length };
		},
	};
	return {
		source,
		replaceCalls,
		current: () => entries,
		setBusy: (value: boolean) => {
			busyFlag = value;
		},
	};
}

function jsonlSource(entries: unknown[], sessionId: string) {
	const root = mkdtempSync(join(tmpdir(), "qinglan-rewind-"));
	dirs.push(root);
	const sessionsDir = join(root, "sessions");
	const projectDir = join(sessionsDir, "--C-work--");
	mkdirSync(projectDir, { recursive: true });
	const file = join(projectDir, `2026-12-01T00-00-00-000Z_${sessionId}.jsonl`);
	const rows = entries.map((entry, index) =>
		index === 0 && entry && typeof entry === "object" && (entry as { type?: string }).type === "session"
			? { ...(entry as Record<string, unknown>), id: sessionId }
			: entry,
	);
	writeFileSync(file, `${rows.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
	return { root, sessionsDir, file, sessionId };
}

function readJsonl(file: string): unknown[] {
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line));
}

describe("qinglan session rewind adapter", () => {
	it("maps typical Pi message entries into DSH-shaped events that analyzeRewind accepts", () => {
		const events = mapSessionEntriesToEvents(typicalSession());

		// 结构断言：每条 user 产生 turn/start + user/message，其余条目是普通 append 节点。
		const users = events.filter((event) => event.type === "user/message");
		expect(users).toHaveLength(2);
		for (const event of users) {
			expect(event.surfaceOp).toBe("append");
			expect(event.data?.source).toEqual({ kind: "user" });
			expect(typeof event.data?.content).toBe("string");
		}
		expect(events.filter((event) => event.type === "turn/start").map((event) => event.data?.turn)).toEqual([
			1, 2,
		]);
		expect(events.filter((event) => event.type === "turn/end")).toHaveLength(2);
		expect(events.find((event) => event.seq === 4)?.type).toBe("session/entry");
		expect(events.find((event) => event.seq === 5 && event.type === "user/message")?.data?.content).toBe(
			"second question",
		);

		const plan = analyzeRewind(events);
		expect(plan.ok).toBe(true);
		if (!plan.ok) return;
		expect(plan.text).toBe("second question");
		expect(plan.turn).toBe(2);
		expect(plan.userSeq).toBe(5);
		expect(plan.startSeq).toBe(5);
		expect(plan.endSeq).toBe(6);
		expect(plan.running).toBe(false);
		// shadow 覆盖整个最后一个 turn，且不包含更早的 model_change / 第一轮。
		expect(new Set(plan.shadowSeqs)).toEqual(new Set([5, 6]));
		expect(plan.shadowSeqs).not.toContain(2);
	});

	it("extracts text from a text-block array and passes DSH events through with their own seq", () => {
		const entries = [
			HEADER,
			{
				type: "message",
				id: "u1",
				message: {
					role: "user",
					content: [
						{ type: "text", text: "line a" },
						{ type: "text", text: "line b" },
					],
				},
			},
			assistantEntry("a1", "answer"),
		];
		const plan = analyzeRewind(mapSessionEntriesToEvents(entries));
		expect(plan.ok).toBe(true);
		if (plan.ok) expect(plan.text).toBe("line a\nline b");

		const passthrough = mapSessionEntriesToEvents([
			{ type: "turn/start", seq: 10, data: { turn: 7 } },
			{
				type: "user/message",
				seq: 11,
				surfaceOp: "append",
				data: { content: "hi", source: { kind: "user" } },
			},
			{ type: "turn/end", seq: 12 },
		]);
		expect(passthrough.map((event) => event.seq)).toEqual([10, 11, 12]);
		expect(passthrough[0]?.seq).toBe(10);
		const dshPlan = analyzeRewind(passthrough);
		expect(dshPlan.ok).toBe(true);
		if (dshPlan.ok) expect(dshPlan.turn).toBe(7);
	});

	it("analyzes end-to-end through the adapter and refuses apply while the session is busy", async () => {
		const memory = memorySource(typicalSession(), true);
		const adapter = createSessionRewindAdapter(memory.source, "fake-memory");
		expect(adapter.name).toBe("fake-memory");

		const events = await adapter.getEvents("s-busy");
		const plan = analyzeRewind(events);
		expect(plan.ok).toBe(true);
		if (!plan.ok) return;
		expect(plan.text).toBe("second question");

		const service = new QingLanRewindService(adapter);
		const busyApply = await service.apply("s-busy");
		expect(busyApply.ok).toBe(false);
		expect(busyApply.code).toBe("turn-running");
		expect(memory.replaceCalls).toHaveLength(0);
		expect(await adapter.isBusy("s-busy")).toBe(true);

		memory.setBusy(false);
		expect(await adapter.isBusy("s-busy")).toBe(false);
		const applied = await service.apply("s-busy");
		expect(applied.ok).toBe(true);
		expect(applied.replacementSeq).toBe(5);
		expect(applied.draft?.text).toBe("second question");
		expect(memory.replaceCalls).toHaveLength(1);
	});

	it("truncates entries on replaceSurface and a second analyze only sees the earlier turn", async () => {
		const memory = memorySource(typicalSession());
		const adapter = createSessionRewindAdapter(memory.source);
		const service = new QingLanRewindService(adapter);

		const first = await service.apply("s-truncate");
		expect(first.ok).toBe(true);
		const entries = memory.current();
		// 原 6 条：保留 header, model_change, u1, a1（startSeq=5 → 前 4 条），追加新的 user 消息。
		expect(entries).toHaveLength(5);
		expect(entries[0]).toEqual(HEADER);
		expect((entries[2] as { id: string }).id).toBe("u1");
		expect((entries[3] as { id: string }).id).toBe("a1");
		const appended = entries[4] as {
			type: string;
			parentId: string;
			id: string;
			message: { role: string; content: string };
		};
		expect(appended.type).toBe("message");
		expect(appended.parentId).toBe("a1");
		expect(appended.id).not.toBe("u2");
		expect(appended.message).toMatchObject({ role: "user", content: "second question" });

		const secondPlan = analyzeRewind(await adapter.getEvents("s-truncate"));
		expect(secondPlan.ok).toBe(true);
		if (!secondPlan.ok) return;
		expect(secondPlan.text).toBe("first question");
		expect(secondPlan.turn).toBe(1);
		expect(secondPlan.startSeq).toBe(3);
		expect(secondPlan.endSeq).toBe(4);

		// 再回溯一次：只剩 header + model_change + 追加的 user 消息，没有完整 turn。
		const second = await service.apply("s-truncate");
		expect(second.ok).toBe(true);
		const after = memory.current();
		expect(after).toHaveLength(3);
		expect(after[0]).toEqual(HEADER);
		expect((after[2] as { message: { content: string } }).message.content).toBe("first question");
		const thirdPlan = analyzeRewind(await adapter.getEvents("s-truncate"));
		expect(thirdPlan.ok).toBe(false);
		if (!thirdPlan.ok) expect(thirdPlan.code).toBe("no-completed-turn");
	});

	it("rejects apply on a read-only source with a clear error", async () => {
		const entries = typicalSession();
		const readOnly: RewindSessionSource = { getEntries: async () => entries };
		const adapter = createSessionRewindAdapter(readOnly, "read-only");
		const plan = analyzeRewind(await adapter.getEvents("s-ro"));
		expect(plan.ok).toBe(true);
		if (!plan.ok) return;
		await expect(adapter.replaceSurface("s-ro", plan)).rejects.toThrow(/read-only.*replaceEntries/);
		const service = new QingLanRewindService(adapter);
		const failed = await service.apply("s-ro");
		expect(failed.ok).toBe(false);
		expect(failed.code).toBe("apply-failed");
	});

	it("returns no-completed-turn for empty, user-less, dangling and shuffled histories", () => {
		const empty = analyzeRewind(mapSessionEntriesToEvents([]));
		expect(empty.ok).toBe(false);
		if (!empty.ok) expect(empty.code).toBe("no-completed-turn");

		const noUser = analyzeRewind(mapSessionEntriesToEvents([HEADER, assistantEntry("a1", "orphan answer")]));
		expect(noUser.ok).toBe(false);
		if (!noUser.ok) expect(noUser.code).toBe("no-completed-turn");

		const danglingUser = analyzeRewind(
			mapSessionEntriesToEvents([HEADER, userEntry("u1", "never answered")]),
		);
		expect(danglingUser.ok).toBe(false);
		if (!danglingUser.ok) expect(danglingUser.code).toBe("no-completed-turn");

		const shuffled = analyzeRewind(
			mapSessionEntriesToEvents([
				{ type: "turn/end", seq: 1 },
				{ type: "turn/start", seq: 2, data: { turn: 1 } },
				{
					type: "user/message",
					seq: 3,
					surfaceOp: "append",
					data: { content: "hi", source: { kind: "user" } },
				},
			]),
		);
		expect(shuffled.ok).toBe(false);
		if (!shuffled.ok) expect(shuffled.code).toBe("no-completed-turn");
	});

	it("returns nothing-to-retract when a completed turn has no retractable user text", () => {
		const entries = [
			HEADER,
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-12-01T00:00:00.000Z",
				message: {
					role: "user",
					content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }],
					timestamp: 1,
				},
			},
			assistantEntry("a1", "image answer", "u1"),
		];
		const events = mapSessionEntriesToEvents(entries);
		// 空字符串同样不可回溯。
		const result = analyzeRewind(events);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe("nothing-to-retract");
	});

	it("rewrites a real JSONL session file atomically with a .bak backup", async () => {
		const sessionId = "sess-jsonl";
		const fixture = jsonlSource(typicalSession(), sessionId);
		const original = readFileSync(fixture.file, "utf8");
		const source = createJsonlSessionSource({ sessionsDir: fixture.sessionsDir });
		const adapter = createSessionRewindAdapter(source, "percho-jsonl");
		const service = new QingLanRewindService(adapter);

		const analysis = await adapter.getEvents(sessionId);
		const plan = analyzeRewind(analysis);
		expect(plan.ok).toBe(true);
		if (!plan.ok) return;
		expect(plan.text).toBe("second question");

		const applied = await service.apply(sessionId);
		expect(applied.ok).toBe(true);
		expect(applied.replacementSeq).toBe(5);

		// 备份保留原始文件；主文件被截断为 header + 前 3 条 + 新 user 消息。
		const backup = `${fixture.file}.bak`;
		expect(existsSync(backup)).toBe(true);
		expect(readFileSync(backup, "utf8")).toBe(original);
		const rows = readJsonl(fixture.file);
		expect(rows).toHaveLength(5);
		expect(rows[0]).toEqual({ ...HEADER, id: sessionId });
		expect((rows[4] as { message: { role: string; content: string } }).message).toMatchObject({
			role: "user",
			content: "second question",
		});
		expect(readFileSync(fixture.file, "utf8").endsWith("\n")).toBe(true);

		const nextPlan = analyzeRewind(await adapter.getEvents(sessionId));
		expect(nextPlan.ok).toBe(true);
		if (nextPlan.ok) {
			expect(nextPlan.text).toBe("first question");
			expect(nextPlan.turn).toBe(1);
		}
	});

	it("jsonl source reports missing sessions and identity mismatches clearly", async () => {
		const sessionId = "sess-x";
		const fixture = jsonlSource(typicalSession(), sessionId);
		const source = createJsonlSessionSource({ sessionsDir: fixture.sessionsDir });
		await expect(source.getEntries("does-not-exist")).rejects.toThrow(/not found/);

		// 文件头 id 与请求的 sessionId 不一致时拒绝（避免误写别的会话）。
		const mismatched = createJsonlSessionSource({
			sessionsDir: fixture.sessionsDir,
			resolveFile: () => fixture.file,
		});
		await expect(mismatched.getEntries("other-id")).rejects.toThrow(/identity mismatch/);
	});
});
