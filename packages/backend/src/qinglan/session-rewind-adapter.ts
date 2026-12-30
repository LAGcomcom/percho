import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { copyFile, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { QingLanHistoryEvent, QingLanRewindAdapter, QingLanRewindPlan } from "./rewind";

/**
 * 会话回溯适配层：把 Percho / Pi 的会话条目（JSONL 行或 SessionManager 分支 entry）
 * 映射成 QingLanRewindService 能消费的 DSH 风格事件序列。
 *
 * 映射约定（mapSessionEntriesToEvents，纯函数，确定性）：
 * - 非 DSH 条目：seq = 下标 + 1；类型 "message" 且 role === "user" 的条目产生
 *   {type:"user/message", surfaceOp:"append", data:{content, source:{kind:"user"}}}，
 *   并作为该 turn 的 turn/start（seq 与 user 消息相同，turn 从 1 递增）。
 *   该 turn 的 turn/end 落在下一条 user 条目之前一条 entry 的 seq 上；最后一条 user
 *   条目的 turn/end 落在最后一条 entry 上（若 user 就是最后一条，则不闭合，视为运行中）。
 * - 其他条目（header、assistant、toolResult、custom ...）变成普通 append 节点，
 *   使 foldSurface 把它们计入 shadow 区间。
 * - 已是 DSH 形状（turn/start、turn/end、user/message 且带 data 或 surfaceOp）的条目原样透传，
 *   seq 优先取条目自带 seq，否则用下标 + 1；一旦出现透传的 turn/start 或 turn/end，
 *   不再为 Pi user 条目合成 turn 边界，避免两套 turn 语义互相覆盖。
 *
 * 注意：本模块只做“条目列表”级别的事，不判断当前分支。Percho 的会话文件是带 parentId
 * 的树，调用方应传入当前分支（SessionManager.getBranch() 或 readSessionBranchFromContent）
 * 而不是原始文件全部行，否则会包含被撤回/分叉掉的侧枝。
 */

export interface RewindSessionSource {
	getEntries(sessionId: string): Promise<ReadonlyArray<unknown>>;
	isBusy?(sessionId: string): Promise<boolean>;
	replaceEntries?(
		sessionId: string,
		nextEntries: ReadonlyArray<unknown>,
		info: { plan: QingLanRewindPlan },
	): Promise<{ replacementSeq: number | null }>;
}

export const SESSION_REWIND_ADAPTER_NAME = "percho-session";

type UnknownRecord = Record<string, unknown>;

const DSH_EVENT_TYPES: ReadonlySet<string> = new Set(["turn/start", "turn/end", "user/message"]);
const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDshEvent(entry: unknown): entry is QingLanHistoryEvent & { type: string } {
	return isRecord(entry) && typeof entry.type === "string" && DSH_EVENT_TYPES.has(entry.type);
}

function eventSeq(entry: unknown, index: number): number {
	if (isDshEvent(entry)) {
		const seq = Number(entry.seq);
		if (Number.isFinite(seq) && seq >= 1) return Math.trunc(seq);
	}
	return index + 1;
}

/** Pi 消息 content（string 或 text/image 块数组）→ 纯文本。只取 text 块，块间以换行连接。 */
function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (isRecord(block) && block.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}

/** Pi 条目形状：{type:"message", id, parentId, timestamp, message:{role, content}} */
function piUserContent(entry: unknown): { content: unknown; record: UnknownRecord } | null {
	if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) return null;
	if (entry.message.role !== "user") return null;
	return { content: entry.message.content, record: entry };
}

export function mapSessionEntriesToEvents(entries: ReadonlyArray<unknown>): QingLanHistoryEvent[] {
	const rows: ReadonlyArray<unknown> = Array.isArray(entries) ? entries : [];
	// DSH 原生事件自身带 turn 边界时，不再混入为 Pi 条目合成的 turn 边界。
	const dshOwnsTurns = rows.some(
		(entry) => isDshEvent(entry) && (entry.type === "turn/start" || entry.type === "turn/end"),
	);
	const userPositions: number[] = [];
	if (!dshOwnsTurns) {
		rows.forEach((entry, index) => {
			if (piUserContent(entry)) userPositions.push(index);
		});
	}
	const turnByPosition = new Map(userPositions.map((position, offset) => [position, offset + 1]));
	// 每个 user 条目的 turn/end seq：下一条 user 条目前一条 entry 的 seq；最后一条 user 用最后一条 entry。
	const turnEndByPosition = new Map<number, number>();
	userPositions.forEach((position, offset) => {
		const nextPosition = userPositions[offset + 1];
		const startSeq = position + 1;
		const endSeq =
			nextPosition !== undefined ? nextPosition : rows.length > position + 1 ? rows.length : undefined;
		if (endSeq !== undefined && endSeq > startSeq) turnEndByPosition.set(position, endSeq);
	});

	const events: QingLanHistoryEvent[] = [];
	for (let index = 0; index < rows.length; index++) {
		const entry = rows[index];
		const seq = eventSeq(entry, index);
		if (isDshEvent(entry)) {
			events.push({ ...entry, seq });
			continue;
		}
		const user = piUserContent(entry);
		if (user) {
			const turn = turnByPosition.get(index);
			if (turn !== undefined) events.push({ seq, type: "turn/start", data: { turn } });
			const source = user.record;
			events.push({
				seq,
				type: "user/message",
				surfaceOp: "append",
				data: {
					content: textFromContent(user.content),
					source: { kind: "user" },
					...(typeof source.id === "string" ? { entryId: source.id } : {}),
					...(typeof source.timestamp === "string" ? { timestamp: source.timestamp } : {}),
				},
			});
			continue;
		}
		events.push({
			seq,
			type: "session/entry",
			data: {
				entryType: isRecord(entry) && typeof entry.type === "string" ? entry.type : "unknown",
			},
		});
	}
	for (const [position, endSeq] of [...turnEndByPosition.entries()].sort(
		(left, right) => left[1] - right[1],
	)) {
		events.push({ seq: endSeq, type: "turn/end", data: { turn: turnByPosition.get(position) } });
	}
	return events;
}

/**
 * 按 plan 裁出重写后的条目：保留前 startSeq-1 条，丢掉 [startSeq..endSeq] 及其之后，
 * 末尾追加一条对应用户消息。seq 与条目下标一一对应（entry index + 1），因此
 * startSeq - 1 就是保留条数；plan 与实际条目对不上（过期）时抛出清晰错误。
 */
function truncateEntriesForPlan(
	entries: ReadonlyArray<unknown>,
	plan: QingLanRewindPlan,
	sessionId: string,
): unknown[] {
	const rows: ReadonlyArray<unknown> = Array.isArray(entries) ? entries : [];
	const startIndex = Math.trunc(plan.startSeq) - 1;
	const endIndex = Math.trunc(plan.endSeq);
	if (
		!Number.isFinite(startIndex) ||
		!Number.isFinite(endIndex) ||
		startIndex < 0 ||
		startIndex > rows.length ||
		endIndex < startIndex ||
		endIndex > rows.length
	) {
		throw new Error(
			`Rewind plan is stale for session ${sessionId}: range ${plan.startSeq}..${plan.endSeq} is outside ${rows.length} entries`,
		);
	}
	const usesDshEvents = rows.some(isDshEvent);
	if (!usesDshEvents) {
		const target = piUserContent(rows[startIndex]);
		if (!target || textFromContent(target.content) !== plan.text) {
			throw new Error(
				`Rewind plan is stale for session ${sessionId}: entry at seq ${plan.startSeq} is no longer the expected user message`,
			);
		}
	}
	const kept = rows.slice(0, startIndex);
	return [...kept, createRewoundUserEntry(kept, plan.text, usesDshEvents)];
}

function createRewoundUserEntry(kept: ReadonlyArray<unknown>, text: string, usesDshEvents: boolean): unknown {
	if (usesDshEvents) {
		return { type: "user/message", surfaceOp: "append", data: { content: text, source: { kind: "user" } } };
	}
	const now = Date.now();
	// 分支树里 parentId 应指向保留前缀的最后一个真实 entry（跳过 session header）。
	const parent = [...kept]
		.reverse()
		.find(
			(entry): entry is UnknownRecord =>
				isRecord(entry) && entry.type !== "session" && typeof entry.id === "string",
		);
	return {
		type: "message",
		id: randomUUID().replace(/-/g, "").slice(8, 16),
		parentId: typeof parent?.id === "string" ? parent.id : null,
		timestamp: new Date(now).toISOString(),
		message: { role: "user", content: text, timestamp: now },
	};
}

export function createSessionRewindAdapter(
	source: RewindSessionSource,
	name: string = SESSION_REWIND_ADAPTER_NAME,
): QingLanRewindAdapter {
	if (!source || typeof source.getEntries !== "function") {
		throw new Error("Rewind session source must implement getEntries(sessionId)");
	}
	return {
		name,
		async getEvents(sessionId: string) {
			return mapSessionEntriesToEvents(await source.getEntries(sessionId));
		},
		async isBusy(sessionId: string) {
			return (await source.isBusy?.(sessionId)) ?? false;
		},
		async replaceSurface(sessionId: string, plan: QingLanRewindPlan) {
			if (typeof source.replaceEntries !== "function") {
				throw new Error(
					`Rewind session source "${name}" is read-only: replaceEntries is not implemented for session ${sessionId}`,
				);
			}
			const entries = await source.getEntries(sessionId);
			const nextEntries = truncateEntriesForPlan(entries, plan, sessionId);
			const written = await source.replaceEntries(sessionId, nextEntries, { plan });
			const replacementSeq = written?.replacementSeq;
			return { replacementSeq: typeof replacementSeq === "number" ? replacementSeq : nextEntries.length };
		},
	};
}

export interface JsonlSessionSourceOptions {
	/** agentDir/sessions 目录（默认位置：getAgentDir()/sessions，见报告）。 */
	sessionsDir: string;
	/** 可选：由调用方按 cwd / 活跃会话 / 子代理目录解析 sessionId → 文件路径。 */
	resolveFile?: (sessionId: string) => string | null | undefined | Promise<string | null | undefined>;
	/** 可选：活跃会话内存态是否忙碌（SessionManager 队列/流式状态）。 */
	isBusy?: (sessionId: string) => boolean | Promise<boolean>;
	backupSuffix?: string;
}

/**
 * 基于 JSONL 会话文件的读写源：
 * - getEntries 读整个文件并解析每一行（要求有 session header 且 id 与 sessionId 一致）；
 * - replaceEntries 做 原子重写（同目录临时文件 + fsync + rename）+ 原文件备份 (.bak)，
 *   并校验重写目标仍是当前文件的前缀、期间文件没有被别人改过。
 * 仅应在会话未加载/未运行时使用；活跃会话请走 SessionManager 内存 API（见报告）。
 */
export function createJsonlSessionSource(options: JsonlSessionSourceOptions): RewindSessionSource {
	const root = resolve(options.sessionsDir);
	const backupSuffix = options.backupSuffix ?? ".bak";
	const reads = new Map<string, { file: string; entries: unknown[] }>();

	async function findSessionFile(sessionId: string): Promise<string | null> {
		if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error(`Invalid session id: ${sessionId}`);
		const matches: string[] = [];
		const walk = async (directory: string, depth: number): Promise<void> => {
			let items: Dirent[];
			try {
				items = await readdir(directory, { withFileTypes: true });
			} catch {
				return;
			}
			for (const item of items) {
				if (item.isSymbolicLink()) continue;
				const full = join(directory, item.name);
				if (item.isDirectory()) {
					if (depth < 4) await walk(full, depth + 1);
					continue;
				}
				if (!item.isFile() || !item.name.endsWith(".jsonl")) continue;
				if (item.name === `${sessionId}.jsonl` || item.name.endsWith(`_${sessionId}.jsonl`))
					matches.push(full);
			}
		};
		await walk(root, 0);
		matches.sort();
		return matches[0] ?? null;
	}

	async function resolveFileFor(sessionId: string): Promise<string> {
		const custom = options.resolveFile ? await options.resolveFile(sessionId) : undefined;
		const file = custom ? resolve(String(custom)) : await findSessionFile(sessionId);
		if (!file) throw new Error(`Session file not found for session ${sessionId} under ${root}`);
		return file;
	}

	async function readEntries(file: string): Promise<unknown[]> {
		const content = await readFile(file, "utf8");
		const lines = content.split(/\r?\n/);
		const entries: unknown[] = [];
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index] ?? "";
			if (!line.trim()) continue;
			try {
				entries.push(JSON.parse(line));
			} catch {
				throw new Error(`Session file is not valid JSONL at line ${index + 1}: ${file}`);
			}
		}
		return entries;
	}

	const source: RewindSessionSource = {
		async getEntries(sessionId: string) {
			const file = await resolveFileFor(sessionId);
			const entries = await readEntries(file);
			const header = entries[0];
			if (!isRecord(header) || header.type !== "session" || typeof header.id !== "string") {
				throw new Error(`Session file has no session header: ${file}`);
			}
			if (header.id !== sessionId) {
				throw new Error(
					`Session file identity mismatch: expected ${sessionId}, found ${header.id} (${file})`,
				);
			}
			reads.set(sessionId, { file, entries });
			return entries;
		},
		async replaceEntries(sessionId: string, nextEntries: ReadonlyArray<unknown>) {
			const file = await resolveFileFor(sessionId);
			const rows = [...nextEntries];
			const header = rows[0];
			if (!isRecord(header) || header.type !== "session" || header.id !== sessionId) {
				throw new Error(
					`Refusing to rewrite ${file}: the session header must be preserved as the first entry`,
				);
			}
			const current = await readEntries(file);
			const previous = reads.get(sessionId);
			if (previous && previous.file === file) {
				const unchanged =
					current.length === previous.entries.length &&
					current.every((entry, index) => JSON.stringify(entry) === JSON.stringify(previous.entries[index]));
				if (!unchanged) throw new Error(`Session file changed while rewind was being prepared: ${file}`);
			}
			const keptCount = rows.length - 1;
			const isPrefix =
				keptCount <= current.length &&
				rows
					.slice(0, keptCount)
					.every((entry, index) => JSON.stringify(entry) === JSON.stringify(current[index]));
			if (!isPrefix) throw new Error(`Rewind entries are not a prefix of the current session file: ${file}`);

			const serialized = `${rows.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
			await copyFile(file, `${file}${backupSuffix}`);
			const temp = join(dirname(file), `.${basename(file)}.rewind-${randomUUID()}.tmp`);
			const handle = await open(temp, "w");
			try {
				await handle.writeFile(serialized, "utf8");
				await handle.sync();
			} catch (error) {
				await handle.close().catch(() => undefined);
				await unlink(temp).catch(() => undefined);
				throw error;
			}
			await handle.close();
			try {
				await rename(temp, file);
			} catch (error) {
				await unlink(temp).catch(() => undefined);
				throw error;
			}
			reads.set(sessionId, { file, entries: rows });
			return { replacementSeq: rows.length };
		},
	};
	if (options.isBusy) {
		const busy = options.isBusy;
		source.isBusy = async (sessionId: string) => Boolean(await busy(sessionId));
	}
	return source;
}
