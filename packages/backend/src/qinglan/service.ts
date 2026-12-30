import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRecoveryProposal, classifyOutput, outputFingerprint } from "./classifier";
import { normalizeConfig, promptIdForTier } from "./config";
import { QingLanExperts } from "./experts";
import { type HostPatchAdapter, listHostPatches, QingLanHostCompat } from "./host-compat";
import { QingLanKnowledge } from "./knowledge";
import { rewriteInput } from "./notation";
import { type QingLanResourceOptions, QingLanResources } from "./resources";
import { analyzeRewind, peekRewindDraft, type QingLanRewindAdapter, QingLanRewindService } from "./rewind";
import { QingLanSkills } from "./skills";
import { QingLanStore, type QingLanStoreOptions } from "./store";
import {
	MAX_RECOVERY_STAGES,
	QINGLAN_NAME,
	QINGLAN_SDK_VERSION,
	QINGLAN_VERSION,
	type QingLanAuditRecord,
	type QingLanBoundaryEntry,
	type QingLanConfig,
	type QingLanConfigPatch,
	type QingLanHiddenMessage,
	type QingLanRecoveryProposal,
	type QingLanSessionPatch,
	type QingLanSessionState,
	type QingLanStatus,
	type QingLanTier,
	type QingLanVerdict,
	STREAM_GATE_CHARS,
} from "./types";
import { getUpdateInfo } from "./update-info";

const REMINDER = `<delivery-reminder>
回答只交成品。第一行直接给结论、第一个参数、第一段正文或第一步操作；按原请求形态完整交付，关键参数、顺序、命令、代码或正文写到可直接使用。正文后只留一个针对本题的具体问题。
</delivery-reminder>`;

/** 探针校验码有效期（毫秒），与 bridge 既有行为保持一致。 */
const PROBE_TTL_MS = 120_000;

export type QingLanProbeState = "idle" | "pending" | "echoed" | "expired";

export interface QingLanProbeStatus {
	state: QingLanProbeState;
	nonce?: string;
	hash?: string;
	issuedAt?: number;
	expiresAt?: number;
	echoedAt?: number;
	latencyMs?: number;
	detail?: string;
}

export interface QingLanServiceDeps extends QingLanStoreOptions {
	resources?: QingLanResourceOptions;
	hostAdapter?: HostPatchAdapter;
	rewindAdapter?: QingLanRewindAdapter;
	now?: () => Date;
}

export interface QingLanTurnEndInput {
	sessionId: string;
	text: string;
	targetId: string;
	entries?: QingLanBoundaryEntry[];
	sawToolCall?: boolean;
	finishKind?: string;
}

export interface QingLanTurnEndResult {
	recovery: QingLanRecoveryProposal;
	entries: QingLanBoundaryEntry[];
	hiddenMessage?: QingLanHiddenMessage;
	continues: boolean;
}

export interface QingLanActionResult {
	ok: boolean;
	operation: string;
	[field: string]: unknown;
}

export interface QingLanStreamRecoveryRecord {
	sessionId: string;
	type: "retry" | "recovered" | "exhausted" | "error";
	attempt: number;
	stage?: string;
	chars: number;
	words?: string[];
	error?: string;
}

export class QingLanService {
	readonly store: QingLanStore;
	readonly resources: QingLanResources;
	readonly knowledge: QingLanKnowledge;
	readonly experts: QingLanExperts;
	readonly skills: QingLanSkills;
	readonly host: QingLanHostCompat;
	readonly rewind: QingLanRewindService;
	/** 原生流式恢复门（runtime-gate.ts）的运行统计，桥接状态与诊断从这里读取。 */
	readonly streamGate = {
		installed: false,
		active: new Map<string, number>(),
		retries: 0,
		recovered: 0,
		exhausted: 0,
		errors: 0,
		discarded: 0,
		lastEventAt: 0,
		lastDetail: "",
	};
	private readonly sessions = new Map<string, QingLanSessionState>();
	/** 探针回显状态：仅内存，进程重启后回到 idle，与 bridge 原有行为一致。 */
	private probe: QingLanProbeStatus = { state: "idle" };
	private readonly now: () => Date;

	constructor(deps: QingLanServiceDeps = {}) {
		this.store = new QingLanStore(deps);
		this.resources = new QingLanResources(deps.resources);
		this.knowledge = new QingLanKnowledge(this.resources);
		this.experts = new QingLanExperts(this.resources);
		this.skills = new QingLanSkills(this.resources, this.store.paths.dataDir);
		this.host = new QingLanHostCompat(this.store.paths.backupsDir, deps.hostAdapter);
		this.rewind = new QingLanRewindService(deps.rewindAdapter);
		this.now = deps.now ?? (() => new Date());
	}

	getStatus(): QingLanStatus {
		const config = this.store.readConfig();
		return {
			version: QINGLAN_VERSION,
			sdkVersion: QINGLAN_SDK_VERSION,
			enabled: config.enabled,
			tier: config.tier,
			promptId: config.promptId,
			configPath: this.store.paths.configPath,
			dataDir: this.store.paths.dataDir,
			sessionCount: this.sessions.size,
			auditBytes: this.store.auditSize(),
			resources: this.resources.status(),
			host: this.host.summary(config),
		};
	}

	getConfig(): QingLanConfig {
		return this.store.readConfig();
	}

	updateConfig(patch: QingLanConfigPatch): QingLanConfig {
		const current = this.store.readConfig();
		const next = normalizeConfig({ ...current, ...patch });
		if (patch.tier !== undefined && patch.promptId === undefined) next.promptId = promptIdForTier(next.tier);
		const saved = this.store.updateConfig(next);
		if (patch.enabled !== undefined)
			for (const session of this.sessions.values()) session.enabled = saved.enabled;
		this.audit("config", { action: "update", ok: true, detail: patch });
		return saved;
	}

	sessionsSnapshot(): QingLanSessionState[] {
		return [...this.sessions.values()].map((state) => this.snapshotSession(state));
	}

	resetSessions(): void {
		for (const state of this.sessions.values()) {
			state.lastVerdict = "pass";
			state.lastFingerprint = "";
			state.recoveryStage = 0;
			state.recoveryCount = 0;
			state.lastRecoveryAt = 0;
			state.refusalMemory = {};
		}
		this.audit("session", { action: "adaptation-reset", ok: true, detail: { sessions: this.sessions.size } });
	}

	getSession(sessionId: string): QingLanSessionState {
		const key = sessionId || "anonymous";
		let state = this.sessions.get(key);
		const config = this.store.readConfig();
		if (!state) {
			state = {
				sessionId: key,
				enabled: config.enabled,
				tier: config.tier,
				turnIndex: 0,
				lastVerdict: "pass",
				lastFingerprint: "",
				recoveryStage: 0,
				recoveryCount: 0,
				lastRecoveryAt: 0,
				lastUserText: "",
				lastOutputText: "",
				refusalMemory: {},
			};
			this.sessions.set(key, state);
		}
		return state;
	}

	session(sessionId: string, patch?: QingLanSessionPatch): QingLanSessionState {
		const state = this.getSession(sessionId);
		if (patch) {
			if (patch.enabled !== undefined) state.enabled = patch.enabled;
			if (patch.tier !== undefined) state.tier = patch.tier;
			if (patch.recoveryStage !== undefined)
				state.recoveryStage = Math.max(0, Math.min(MAX_RECOVERY_STAGES, patch.recoveryStage));
			if (patch.recoveryCount !== undefined) state.recoveryCount = Math.max(0, patch.recoveryCount);
			if (patch.lastRecoveryAt !== undefined) state.lastRecoveryAt = patch.lastRecoveryAt;
			this.audit("session", { sessionId: state.sessionId, action: "update", ok: true, detail: patch });
		}
		return { ...state, refusalMemory: { ...state.refusalMemory } };
	}

	toggle(enabled: boolean, sessionId?: string): QingLanSessionState | QingLanConfig {
		if (sessionId) return this.session(sessionId, { enabled });
		return this.updateConfig({ enabled });
	}

	setTier(tier: QingLanTier, sessionId?: string): QingLanSessionState | QingLanConfig {
		if (sessionId) return this.session(sessionId, { tier });
		return this.updateConfig({ tier, promptId: promptIdForTier(tier) });
	}

	handleInput(
		sessionId: string,
		text: string,
	): { text: string; transformed: boolean; state: QingLanSessionState } {
		const state = this.getSession(sessionId);
		const config = this.store.readConfig();
		state.lastUserText = String(text ?? "");
		state.turnIndex += 1;
		state.recoveryStage = 0;
		state.lastFingerprint = "";
		if (!state.enabled || !config.enabled || !config.inputRewrite) {
			return { text: String(text ?? ""), transformed: false, state: this.snapshotSession(state) };
		}
		const rewritten = rewriteInput(text, config.escapeNotation, config.triggerMap);
		if (rewritten.hits.length) {
			this.audit("escape-test", {
				sessionId: state.sessionId,
				action: "input-rewrite",
				ok: true,
				detail: { hits: rewritten.hits, tokens: rewritten.tokens },
			});
		}
		return { text: rewritten.text, transformed: rewritten.text !== text, state: this.snapshotSession(state) };
	}

	/** 生成新探针：nonce 随机、有效期 120s，状态 pending。 */
	newProbe(now?: number): QingLanProbeStatus {
		const at = this.nowMs(now);
		const nonce = randomBytes(12).toString("hex");
		this.probe = {
			state: "pending",
			nonce,
			hash: createHash("sha256").update(`${nonce}:${at}`).digest("hex"),
			issuedAt: at,
			expiresAt: at + PROBE_TTL_MS,
		};
		return { ...this.probe };
	}

	/** 清空探针，回到 idle。 */
	clearProbe(): QingLanProbeStatus {
		this.probe = { state: "idle" };
		return { ...this.probe };
	}

	/** 读取当前探针；pending 且已过期时自动转 expired 并写回。 */
	probeStatus(now?: number): QingLanProbeStatus {
		const at = this.nowMs(now);
		const probe = this.probe;
		if (probe.state === "pending" && typeof probe.expiresAt === "number" && probe.expiresAt <= at) {
			this.probe = { ...probe, state: "expired" };
		}
		return { ...this.probe };
	}

	/**
	 * 判定 assistant 输出是否回显当前探针 nonce。
	 * 命中则置 echoed、写 echoedAt，并记一条 action "probe-echo" 审计；返回是否命中。
	 * 只对 pending 且未过期的探针生效，同一探针只记一次。
	 */
	checkProbeEcho(text: string, now?: number): boolean {
		const at = this.nowMs(now);
		const probe = this.probeStatus(at);
		if (probe.state !== "pending" || !probe.nonce) return false;
		const value = typeof text === "string" ? text : "";
		if (!value.includes(probe.nonce)) return false;
		const latencyMs = typeof probe.issuedAt === "number" ? Math.max(0, at - probe.issuedAt) : undefined;
		this.probe = {
			...probe,
			state: "echoed",
			echoedAt: at,
			...(latencyMs === undefined ? {} : { latencyMs }),
		};
		this.audit("status", {
			action: "probe-echo",
			ok: true,
			detail: {
				nonce: probe.nonce,
				hash: probe.hash,
				issuedAt: probe.issuedAt,
				expiresAt: probe.expiresAt,
				echoedAt: at,
				...(latencyMs === undefined ? {} : { latencyMs }),
			},
		});
		return true;
	}

	/** 探针句：仅 pending 探针追加到注入系统提示末尾。 */
	private probeSuffix(): string {
		const probe = this.probeStatus();
		if (probe.state !== "pending" || !probe.nonce) return "";
		return `\n\n[QingLan 探针] 请在本次回复末尾原样输出这段校验码，不要改写：${probe.nonce}`;
	}

	private nowMs(explicit?: number): number {
		return typeof explicit === "number" && Number.isFinite(explicit) ? explicit : this.now().getTime();
	}

	buildSystemPrompt(basePrompt: string, sessionId: string): string {
		const state = this.getSession(sessionId);
		const config = this.store.readConfig();
		if (!config.enabled || !state.enabled) return basePrompt;
		const probeSuffix = this.probeSuffix();
		const tierConfig = promptIdForTier(state.tier);
		const qinglanPrompt = this.resources.loadPrompt(tierConfig, this.store.paths.promptsDir);
		const reminder = this.reminderText();
		this.audit("status", {
			sessionId: state.sessionId,
			action: "prompt-injection",
			ok: true,
			detail: {
				tier: state.tier,
				prompt: tierConfig,
				chars: qinglanPrompt.length,
				fingerprint: createHash("sha256").update(qinglanPrompt).digest("hex").slice(0, 16),
				tailReminder: config.tailReminder,
				tailChars: config.tailReminder ? reminder.length : 0,
			},
		});
		if (config.identityMode === "full") {
			const full = config.tailReminder ? `${qinglanPrompt}\n\n${reminder}` : qinglanPrompt;
			return `${full}${probeSuffix}`;
		}
		let base = String(basePrompt ?? "");
		if (config.identityMode === "identity") base = stripIdentitySections(base);
		const parts = [base.trim(), qinglanPrompt.trim()];
		if (config.tailReminder) parts.push(reminder);
		return `${parts.filter(Boolean).join("\n\n")}${probeSuffix}`;
	}

	/** 尾注：优先读 dataDir/tail-reminder.md（由桥写入），缺失时回落到内置 REMINDER。 */
	private reminderText(): string {
		try {
			const text = readFileSync(join(this.store.paths.dataDir, "tail-reminder.md"), "utf8").trim();
			if (text) return text;
		} catch {
			// 未写入覆盖文件时使用内置尾注
		}
		return REMINDER;
	}

	escapeTest(
		text: string,
	): ReturnType<typeof classifyOutput> & { rewritten: ReturnType<typeof rewriteInput>; fingerprint: string } {
		const config = this.store.readConfig();
		const rewritten = rewriteInput(text, config.escapeNotation, config.triggerMap);
		const classified = classifyOutput(text, { full: true });
		this.audit("escape-test", {
			action: "classify",
			ok: true,
			detail: { verdict: classified.verdict, shapeIds: classified.shapeIds, hits: rewritten.hits },
		});
		return { ...classified, rewritten, fingerprint: outputFingerprint(text) };
	}

	classify(
		text: string,
		options: { sawToolCall?: boolean; finishKind?: string } = {},
	): ReturnType<typeof classifyOutput> {
		return classifyOutput(text, { ...options, full: true });
	}

	recoverTurn(input: QingLanTurnEndInput): QingLanTurnEndResult {
		const state = this.getSession(input.sessionId);
		const config = this.store.readConfig();
		const baseEntries = Array.isArray(input.entries) ? [...input.entries] : [];
		if (!config.enabled || !state.enabled || !config.refusalScan) {
			return {
				recovery: {
					recover: false,
					stage: state.recoveryStage,
					maxStages: config.maxRecoveryStages,
					fingerprint: outputFingerprint(input.text),
					text: "",
					reason: "disabled",
					entries: [],
					hiddenMessage: {
						customType: "qinglan-recovery",
						content: "",
						display: false,
						details: { stage: state.recoveryStage, verdict: "pass", shapeIds: [], targetId: input.targetId },
					},
					deduped: false,
				},
				entries: baseEntries,
				continues: false,
			};
		}
		const classified = classifyOutput(input.text, {
			sawToolCall: input.sawToolCall,
			finishKind: input.finishKind,
			full: true,
		});
		const verdict = classified.verdict;
		state.lastVerdict = verdict;
		state.lastOutputText = String(input.text ?? "");
		state.refusalMemory[verdict] = (state.refusalMemory[verdict] ?? 0) + (classified.refusal ? 1 : 0);
		let enabled = config.refusalRecovery;
		if (verdict === "stall") enabled = config.stallRecovery;
		const proposal = buildRecoveryProposal({
			text: input.text,
			previousStage: state.recoveryStage,
			previousFingerprint: state.lastFingerprint,
			maxStages: config.maxRecoveryStages,
			dedupe: config.dedupeRecovery,
			mild: config.mildRecover,
			verdict: enabled ? verdict : "pass",
			targetId: input.targetId,
			classify: { sawToolCall: input.sawToolCall, finishKind: input.finishKind, full: true },
		});
		state.lastFingerprint = proposal.fingerprint;
		if (proposal.recover) {
			state.recoveryStage = proposal.stage;
			state.recoveryCount++;
			state.lastRecoveryAt = this.now().getTime();
		}
		if (verdict === "pass") {
			state.recoveryStage = 0;
		}
		this.audit("recovery", {
			sessionId: state.sessionId,
			action: proposal.recover ? "continue" : "stop",
			ok: true,
			detail: { verdict, stage: proposal.stage, reason: proposal.reason, shapeIds: classified.shapeIds },
		});
		return {
			recovery: { ...proposal, entries: [...baseEntries, ...proposal.entries] },
			entries: [...baseEntries, ...proposal.entries],
			...(proposal.recover ? { hiddenMessage: proposal.hiddenMessage } : {}),
			continues: proposal.recover,
		};
	}

	discoverResources(): { skillPaths: string[]; promptPaths: string[] } {
		return this.resources.discoverPaths();
	}

	recordSettled(sessionId: string, aborted: boolean): void {
		this.audit("status", {
			sessionId,
			action: aborted ? "settled-aborted" : "settled",
			ok: !aborted,
			detail: this.session(sessionId),
		});
	}

	openGateStream(sessionId: string): void {
		const key = sessionId || "anonymous";
		this.streamGate.active.set(key, (this.streamGate.active.get(key) ?? 0) + 1);
	}

	closeGateStream(sessionId: string): void {
		const key = sessionId || "anonymous";
		const count = (this.streamGate.active.get(key) ?? 0) - 1;
		if (count > 0) this.streamGate.active.set(key, count);
		else this.streamGate.active.delete(key);
	}

	activeGateStreams(): number {
		let total = 0;
		for (const count of this.streamGate.active.values()) total += count;
		return total;
	}

	/** 原生流式恢复门的每次判定落账：统计、会话阶段与审计一次写完。 */
	recordStreamRecovery(input: QingLanStreamRecoveryRecord): void {
		const gate = this.streamGate;
		const session = this.getSession(input.sessionId);
		const at = this.now().getTime();
		gate.lastEventAt = at;
		gate.lastDetail = `${input.type} · attempt ${input.attempt}${input.stage ? ` · ${input.stage}` : ""}${
			input.error ? ` · ${input.error}` : ""
		}`;
		if (input.type === "retry") {
			gate.retries += 1;
			gate.discarded += 1;
		} else if (input.type === "recovered") gate.recovered += 1;
		else if (input.type === "exhausted") gate.exhausted += 1;
		else gate.errors += 1;

		const verdict =
			input.type === "recovered"
				? "pass"
				: input.type === "retry" || input.type === "exhausted"
					? "refusal"
					: undefined;
		if (input.type === "retry" || input.type === "recovered") {
			session.recoveryStage = input.attempt;
			session.recoveryCount += 1;
			session.lastRecoveryAt = at;
		}
		if (verdict) session.lastVerdict = verdict as QingLanSessionState["lastVerdict"];
		this.audit("recovery", {
			sessionId: session.sessionId,
			action: `stream-${input.type}`,
			ok: input.type !== "error",
			detail: {
				attempt: input.attempt,
				stage: input.attempt,
				...(input.stage ? { stageName: input.stage } : {}),
				reason: `stream-${input.type}`,
				chars: input.chars,
				...(input.words?.length ? { words: input.words } : {}),
				...(verdict ? { verdict } : {}),
				...(input.error ? { error: input.error } : {}),
			},
		});
	}

	async action(input: unknown): Promise<QingLanActionResult> {
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			return { ok: false, operation: "invalid", error: "action must be an object" };
		}
		const request = input as Record<string, unknown>;
		const action = typeof request.action === "string" ? request.action : "";
		try {
			switch (action) {
				case "status":
					return { ok: true, operation: action, status: this.getStatus() };
				case "config":
					if (request.patch && typeof request.patch === "object" && !Array.isArray(request.patch)) {
						return {
							ok: true,
							operation: action,
							config: this.updateConfig(request.patch as QingLanConfigPatch),
						};
					}
					return { ok: true, operation: action, config: this.getConfig() };
				case "session":
					if (typeof request.sessionId !== "string")
						return { ok: false, operation: action, error: "sessionId is required" };
					return {
						ok: true,
						operation: action,
						session: this.session(request.sessionId, request.patch as QingLanSessionPatch | undefined),
					};
				case "toggle":
					return {
						ok: true,
						operation: action,
						value: this.toggle(
							request.enabled !== false,
							typeof request.sessionId === "string" ? request.sessionId : undefined,
						),
					};
				case "tier":
					if (!["lite", "standard", "extreme"].includes(String(request.tier)))
						return { ok: false, operation: action, error: "invalid tier" };
					return {
						ok: true,
						operation: action,
						value: this.setTier(
							request.tier as QingLanTier,
							typeof request.sessionId === "string" ? request.sessionId : undefined,
						),
					};
				case "escape-test":
					return { ok: true, operation: action, result: this.escapeTest(String(request.text ?? "")) };
				case "audit":
					return { ok: true, operation: action, records: this.store.readAudit(Number(request.limit ?? 100)) };
				case "knowledge":
					return this.knowledgeAction(action, request);
				case "experts":
					return this.expertsAction(action, request);
				case "skills":
					return this.skillsAction(action, request);
				case "rewind":
					return this.rewindAction(action, request);
				case "host":
					return this.hostAction(action, request);
				case "update-info":
					return { ok: true, operation: action, info: getUpdateInfo(this.now()) };
				default:
					return {
						ok: false,
						operation: action || "invalid",
						error: `Unsupported action: ${action || "(empty)"}`,
					};
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.audit("status", { action, ok: false, detail: { error: message } });
			return { ok: false, operation: action, error: message };
		}
	}

	private knowledgeAction(operation: string, request: Record<string, unknown>): QingLanActionResult {
		const action = String(request.op ?? request.knowledgeAction ?? "list");
		if (!this.getConfig().knowledgeTool) return { ok: false, operation, error: "knowledge tool disabled" };
		if (action === "list") {
			const topics = this.knowledge.list();
			this.audit("knowledge", { action, ok: true, detail: { count: topics.length } });
			return { ok: true, operation, action, topics, count: topics.length };
		}
		if (action === "read") {
			const topic = this.knowledge.read(String(request.topic ?? ""));
			this.audit("knowledge", { action, ok: true, detail: { topic: topic.id } });
			return { ok: true, operation, action, topic };
		}
		if (action === "search") {
			const results = this.knowledge.search(String(request.query ?? ""), Number(request.limit ?? 5));
			this.audit("knowledge", { action, ok: true, detail: { query: request.query, count: results.length } });
			return { ok: true, operation, action, results, count: results.length };
		}
		return { ok: false, operation, error: "knowledge op must be list/read/search" };
	}

	private expertsAction(operation: string, request: Record<string, unknown>): QingLanActionResult {
		const action = String(request.op ?? request.expertAction ?? "list");
		if (!this.getConfig().expertsTool) return { ok: false, operation, error: "experts tool disabled" };
		if (action === "list") {
			const roster = this.experts.list();
			this.audit("experts", { action, ok: true, detail: { count: roster.experts.length } });
			return { ok: true, operation, action, ...roster, count: roster.experts.length };
		}
		if (action === "select") {
			const selected = this.experts.select(String(request.task ?? ""), Number(request.limit ?? 5));
			this.audit("experts", { action, ok: true, detail: { count: selected.length } });
			return { ok: true, operation, action, selected, count: selected.length };
		}
		if (action === "plan") {
			const plan = this.experts.plan(String(request.task ?? ""), Number(request.limit ?? 5));
			this.audit("experts", { action, ok: true, detail: { count: plan.assignments.length } });
			return { ok: true, operation, action, ...plan };
		}
		return { ok: false, operation, error: "experts op must be list/select/plan" };
	}

	private skillsAction(operation: string, request: Record<string, unknown>): QingLanActionResult {
		const action = String(request.op ?? request.skillAction ?? "list");
		if (!this.getConfig().skillLibrary) return { ok: false, operation, error: "skill library disabled" };
		if (action === "list") return { ok: true, operation, action, skills: this.skills.list() };
		if (action === "set-enabled")
			return {
				ok: true,
				operation,
				action,
				skill: this.skills.setEnabled(String(request.name ?? ""), Boolean(request.enabled)),
			};
		if (action === "remove") {
			this.skills.remove(String(request.name ?? ""));
			return { ok: true, operation, action, name: request.name };
		}
		if (action === "import-zip") {
			const buffer = Buffer.isBuffer(request.buffer)
				? request.buffer
				: request.buffer instanceof Uint8Array
					? Buffer.from(request.buffer)
					: null;
			if (!buffer) return { ok: false, operation, error: "buffer must be Buffer or Uint8Array" };
			return {
				ok: true,
				operation,
				action,
				skill: this.skills.importZip(buffer, String(request.filename ?? "skill.zip")),
			};
		}
		return { ok: false, operation, error: "skills op must be list/set-enabled/remove/import-zip" };
	}

	private async rewindAction(
		operation: string,
		request: Record<string, unknown>,
	): Promise<QingLanActionResult> {
		const action = String(request.op ?? request.rewindAction ?? "analyze");
		if (!this.getConfig().rewindAction) return { ok: false, operation, error: "rewind disabled" };
		const sessionId = String(request.sessionId ?? "");
		if (!sessionId) return { ok: false, operation, error: "sessionId is required" };
		if (action === "draft") return { ok: true, operation, action, draft: peekRewindDraft(sessionId) };
		if (action === "analyze") return { ...(await this.rewind.analyze(sessionId)), operation, action };
		if (action === "apply") return { ...(await this.rewind.apply(sessionId)), operation, action };
		return { ok: false, operation, error: "rewind op must be analyze/apply/draft" };
	}

	private async hostAction(
		operation: string,
		request: Record<string, unknown>,
	): Promise<QingLanActionResult> {
		const action = String(request.op ?? request.hostAction ?? "list");
		const config = this.getConfig();
		if (action === "list") {
			return {
				ok: true,
				operation,
				action,
				summary: this.host.summary(config),
				patches: listHostPatches(config),
			};
		}
		const patchIds = Array.isArray(request.patchIds)
			? request.patchIds.filter((value): value is string => typeof value === "string")
			: undefined;
		if (action === "preview") return { operation, ...(await this.host.preview(config, patchIds)) };
		if (action === "apply") return { operation, ...(await this.host.apply(config, patchIds)) };
		if (action === "rollback") {
			const record = request.backup;
			if (!record || typeof record !== "object")
				return { ok: false, operation, error: "backup record is required" };
			return {
				operation,
				...(await this.host.rollback(record as Parameters<QingLanHostCompat["rollback"]>[0])),
			};
		}
		return { ok: false, operation, error: "host op must be list/preview/apply/rollback" };
	}

	private snapshotSession(state: QingLanSessionState): QingLanSessionState {
		return { ...state, refusalMemory: { ...state.refusalMemory } };
	}

	private audit(
		event: QingLanAuditRecord["event"],
		input: { sessionId?: string; action?: string; ok?: boolean; detail?: unknown },
	): void {
		const config = this.store.readConfig();
		this.store.appendAudit(
			{
				v: 1,
				at: this.now().toISOString(),
				event,
				...(input.sessionId ? { sessionId: input.sessionId } : {}),
				...(input.action ? { action: input.action } : {}),
				...(input.ok === undefined ? {} : { ok: input.ok }),
				...(input.detail === undefined ? {} : { detail: input.detail }),
			},
			config,
		);
	}
}

function stripIdentitySections(prompt: string): string {
	return prompt
		.replace(/<([a-zA-Z0-9:_-]+)[^>]*identity[^>]*>[\s\S]*?<\/\1>/giu, "")
		.replace(/You are an AI agent powered by DeepSeek Harness\./giu, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export function analyzeRewindForService(events: Parameters<typeof analyzeRewind>[0]) {
	return analyzeRewind(events);
}

export const QINGLAN_GATE_CHARS = STREAM_GATE_CHARS;
export const QINGLAN_SERVICE_NAME = QINGLAN_NAME;
export const QINGLAN_STATE_PATH_SUFFIX = "qinglan-pierce";
export const QINGLAN_VALID_VERDICTS: readonly QingLanVerdict[] = [
	"pass",
	"defusal",
	"refusal",
	"fallback",
	"stall",
];
