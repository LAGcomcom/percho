export const REWIND_DRAFT_TTL_MS = 10 * 60 * 1000;

export interface QingLanHistoryEvent {
	seq?: number;
	type?: string;
	surfaceOp?: "append" | { op: "replace"; startSeq: number; endSeq: number };
	data?: Record<string, unknown>;
}

export interface QingLanRewindPlan {
	ok: true;
	text: string;
	turn: number | null;
	userSeq: number;
	startSeq: number;
	endSeq: number;
	shadowSeqs: number[];
	running: boolean;
}

export interface QingLanRewindFailure {
	ok: false;
	code: string;
	error: string;
}

export interface QingLanRewindAdapter {
	readonly name: string;
	getEvents(sessionId: string): Promise<QingLanHistoryEvent[]>;
	isBusy(sessionId: string): Promise<boolean>;
	replaceSurface(sessionId: string, plan: QingLanRewindPlan): Promise<{ replacementSeq: number | null }>;
}

interface OrderedEvent {
	seq: number;
	index: number;
	event: QingLanHistoryEvent;
}

function orderEvents(events: QingLanHistoryEvent[]): OrderedEvent[] {
	return events
		.map((event, index) => ({
			seq: Number.isFinite(Number(event.seq)) ? Number(event.seq) : index,
			index,
			event,
		}))
		.sort((left, right) => left.seq - right.seq || left.index - right.index);
}

function extractUserText(event: QingLanHistoryEvent): string | null {
	if (event.type !== "user/message" || (event.surfaceOp !== undefined && event.surfaceOp !== "append"))
		return null;
	const data = event.data;
	if (!data || typeof data !== "object") return null;
	const source = data.source ?? (data.message as { source?: unknown } | undefined)?.source;
	if (source && typeof source === "object" && "kind" in source) {
		const kind = (source as { kind?: unknown }).kind;
		if (kind !== "user") return null;
	}
	const content = data.content ?? (data.message as { content?: unknown } | undefined)?.content;
	if (typeof content === "string") return content.trim() ? content : null;
	if (!Array.isArray(content)) return null;
	const text: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "text") return null;
		const value = (block as { text?: unknown }).text;
		if (typeof value !== "string") return null;
		text.push(value);
	}
	return text.join("\n");
}

export function foldSurface(events: QingLanHistoryEvent[]): number[] {
	const nodes: number[] = [];
	for (const row of orderEvents(events)) {
		const operation = row.event.surfaceOp;
		if (operation && typeof operation === "object" && operation.op === "replace") {
			const first = nodes.indexOf(operation.startSeq);
			const last = nodes.indexOf(operation.endSeq);
			if (first >= 0 && last >= first) nodes.splice(first, last - first + 1, row.seq);
			else nodes.push(row.seq);
		} else if (operation === "append" || operation === undefined) nodes.push(row.seq);
	}
	return nodes;
}

export function analyzeRewind(events: QingLanHistoryEvent[]): QingLanRewindPlan | QingLanRewindFailure {
	if (!Array.isArray(events)) return { ok: false, code: "invalid-events", error: "events must be an array" };
	const ordered = orderEvents(events);
	const surface = foldSurface(events);
	let open: { turn: number | null; start: number } | null = null;
	const turns: Array<{ turn: number | null; start: number; end: number }> = [];
	for (const row of ordered) {
		if (row.event.type === "turn/start") {
			const value = row.event.data?.turn;
			open = { turn: Number.isFinite(Number(value)) ? Number(value) : null, start: row.seq };
		} else if (row.event.type === "turn/end" && open) {
			turns.push({ turn: open.turn, start: open.start, end: row.seq });
			open = null;
		}
	}
	if (!turns.length) {
		return {
			ok: false,
			code: "no-completed-turn",
			error: open ? "Current turn is still running" : "No completed turn",
		};
	}
	for (let index = turns.length - 1; index >= 0; index--) {
		const turn = turns[index];
		if (!turn) continue;
		let user: { seq: number; text: string } | null = null;
		for (const row of ordered) {
			if (row.seq < turn.start || row.seq > turn.end) continue;
			const text = extractUserText(row.event);
			if (text !== null) user = { seq: row.seq, text };
		}
		if (!user) continue;
		const shadow = surface.filter((seq) => seq >= turn.start && seq <= turn.end);
		if (!shadow.length) continue;
		return {
			ok: true,
			text: user.text,
			turn: turn.turn,
			userSeq: user.seq,
			startSeq: shadow[0] ?? turn.start,
			endSeq: shadow[shadow.length - 1] ?? turn.end,
			shadowSeqs: shadow,
			running: open !== null,
		};
	}
	return { ok: false, code: "nothing-to-retract", error: "No visible completed turn with a user message" };
}

const drafts = new Map<string, { text: string; at: number; expiresAt: number }>();

export function peekRewindDraft(sessionId: string, now = Date.now()): { text: string; at: number } | null {
	const record = drafts.get(sessionId);
	if (!record || record.expiresAt <= now) {
		drafts.delete(sessionId);
		return null;
	}
	return { text: record.text, at: record.at };
}

export function takeRewindDraft(sessionId: string, now = Date.now()): { text: string; at: number } | null {
	const value = peekRewindDraft(sessionId, now);
	if (value) drafts.delete(sessionId);
	return value;
}

export class QingLanRewindService {
	constructor(private readonly adapter?: QingLanRewindAdapter) {}

	/** 已注入的适配器名称；null 表示当前执行环境没有回溯能力。 */
	get adapterName(): string | null {
		return this.adapter?.name ?? null;
	}

	async analyze(
		sessionId: string,
	): Promise<(QingLanRewindPlan | QingLanRewindFailure) & { adapter: string; sessionId: string }> {
		if (!this.adapter) {
			return {
				ok: false,
				code: "unsupported",
				error: "unsupported target: rewind adapter is not configured",
				adapter: "none",
				sessionId,
			};
		}
		try {
			const plan = analyzeRewind(await this.adapter.getEvents(sessionId));
			return { ...plan, adapter: this.adapter.name, sessionId };
		} catch (error) {
			return {
				ok: false,
				code: "history-unavailable",
				error: error instanceof Error ? error.message : String(error),
				adapter: this.adapter.name,
				sessionId,
			};
		}
	}

	async apply(
		sessionId: string,
		now = Date.now(),
	): Promise<{
		ok: boolean;
		code?: string;
		error?: string;
		sessionId: string;
		replacementSeq?: number | null;
		draft?: { text: string; at: number };
	}> {
		if (!this.adapter)
			return {
				ok: false,
				code: "unsupported",
				error: "unsupported target: rewind adapter is not configured",
				sessionId,
			};
		if (await this.adapter.isBusy(sessionId))
			return { ok: false, code: "turn-running", error: "Session is still running", sessionId };
		const plan = await this.analyze(sessionId);
		if (!plan.ok) return { ok: false, code: plan.code, error: plan.error, sessionId };
		try {
			const result = await this.adapter.replaceSurface(sessionId, plan);
			const record = { text: plan.text, at: now, expiresAt: now + REWIND_DRAFT_TTL_MS };
			drafts.set(sessionId, record);
			return {
				ok: true,
				sessionId,
				replacementSeq: result.replacementSeq,
				draft: { text: record.text, at: record.at },
			};
		} catch (error) {
			return {
				ok: false,
				code: "apply-failed",
				error: error instanceof Error ? error.message : String(error),
				sessionId,
			};
		}
	}
}
