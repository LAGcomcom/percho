import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	QingLanActionResult,
	QingLanAuditEvent,
	QingLanConfig,
	QingLanConfigPatch,
	QingLanExpert,
	QingLanHostPatch,
	QingLanKnowledgeTopic,
	QingLanPromptStatus,
	QingLanSkill,
	QingLanStatus,
} from "@percho/shared";
import { listHostPatches } from "./host-compat";
import type { QingLanProbeStatus, QingLanService } from "./service";
import {
	type QingLanConfig as NativeConfig,
	type QingLanConfigPatch as NativeConfigPatch,
	type QingLanExpert as NativeExpert,
	QINGLAN_NAME,
	QINGLAN_VERSION,
	type QingLanAuditRecord,
	type QingLanBackupRecord,
	type QingLanExpertSelection,
	type QingLanHostPatchInfo,
	type QingLanSkillRecord,
} from "./types";
import { getUpdateInfo } from "./update-info";

/**
 * Native QingLanService 与桌面端共享契约（@percho/shared）之间的桥。
 *
 * - 配置两套命名（washMode/refusalRetry/recoveryMaxRetries ↔ identityMode/refusalRecovery/maxRecoveryStages）
 *   在这里双向映射，UI 独有字段落在 sidecar 里，避免 updateConfig 把它们丢掉。
 * - 状态/动作在 original service 之上组装成渲染端期望的形状，不做第二套业务逻辑。
 * - 用户提示词（主篇/尾注）真正落到磁盘，service.buildSystemPrompt 下次组装即使用。
 */

export interface QingLanBridge {
	getStatus(): QingLanStatus;
	updateConfig(patch: QingLanConfigPatch): QingLanStatus;
	action(action: string, payload?: Record<string, unknown>): Promise<QingLanActionResult>;
}

const DEFAULT_REMINDER = `<delivery-reminder>
回答只交成品。第一行直接给结论、第一个参数、第一段正文或第一步操作；按原请求形态完整交付，关键参数、顺序、命令、代码或正文写到可直接使用。正文后只留一个针对本题的具体问题。
</delivery-reminder>`;

const PROMPT_FILES: Record<NativeConfig["promptId"], string> = {
	"qinglan-lite": "qinglan-lite.md",
	"qinglan-core": "qinglan-core.md",
	"qinglan-dominate": "qinglan-dominate.md",
};

const PROMPT_LABELS: Record<NativeConfig["promptId"], string> = {
	"qinglan-lite": "轻量 · qinglan-lite",
	"qinglan-core": "标准 · qinglan-core",
	"qinglan-dominate": "压制 · qinglan-dominate",
};

/** resources.loadPrompt 对用户覆盖主篇的最小字符数。 */
const MIN_PROMPT_CHARS = 200;
const TAIL_REMINDER_FILE = "tail-reminder.md";

/** 探针状态由 QingLanService 持有，bridge 只透传其快照。 */
type ProbeStatus = QingLanProbeStatus;

interface InjectionRecord {
	seq: number;
	at: number;
	tier: string;
	prompt: string;
	chars: number;
	fingerprint: string;
	tailReminder?: boolean;
	tailChars?: number;
}

interface RecoveryRecord {
	id?: string;
	at: number;
	kind: string;
	outcome: string;
	attempt?: number;
	stage?: string;
	chars?: number;
	detail?: string;
}

interface WashStatus {
	sessions: number;
	washed: number;
	skipped: number;
	assemblies: number;
	preview?: string;
	kept?: string[];
	dropped?: string[];
}

interface LicenseInfo {
	name: string;
	spdx: string;
	source: string;
}

interface PromptStatusExtra extends QingLanPromptStatus {
	main?: string;
	tail?: string;
	finalSystemSegment?: string;
	anchorPath?: string;
}

interface BridgeStatus extends QingLanStatus {
	prompt: PromptStatusExtra;
	probe?: ProbeStatus;
	evidence?: { injections: InjectionRecord[]; recoveries: RecoveryRecord[] };
	wash?: WashStatus;
	license?: LicenseInfo;
	eventStream?: QingLanStatus["eventStream"];
	injectionStrategy?: string;
	capabilityBaseline?: {
		knowledge?: QingLanKnowledgeTopic[];
		experts?: QingLanExpert[];
		skills?: QingLanSkill[];
	};
}

interface BridgeState {
	configRev: number;
	sidecar: Record<string, unknown>;
	lastHostAppliedAt: number | null;
	lastHostRevertedAt: number | null;
	lastHostBackup?: QingLanBackupRecord | null;
}

/** 读取最近一次成功应用的宿主补丁备份记录（内存里没有时从备份目录恢复）。 */
function latestHostBackup(backupsDir: string): QingLanBackupRecord | null {
	let ids: string[];
	try {
		ids = readdirSync(join(backupsDir, "host-backups"));
	} catch {
		return null;
	}
	let best: { record: QingLanBackupRecord; at: number } | null = null;
	for (const id of ids) {
		try {
			const raw = JSON.parse(
				readFileSync(join(backupsDir, "host-backups", id, "record.json"), "utf8"),
			) as QingLanBackupRecord;
			if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !Array.isArray(raw.files))
				continue;
			const at = Date.parse(raw.createdAt) || 0;
			if (!best || at > best.at) best = { record: raw, at };
		} catch {
			// 损坏或不完整的备份目录跳过
		}
	}
	return best?.record ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isPromptId(value: unknown): value is NativeConfig["promptId"] {
	return value === "qinglan-lite" || value === "qinglan-core" || value === "qinglan-dominate";
}

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function fingerprintOf(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function sharedConfigFromNative(raw: NativeConfig, sidecar: Record<string, unknown>): QingLanConfig {
	const washMode: QingLanConfig["washMode"] =
		raw.identityMode === "full" ? "full" : raw.identityMode === "identity" ? "identity" : "off";
	const config: QingLanConfig = {
		...raw,
		enabled: raw.enabled,
		tier: raw.tier,
		promptId: raw.promptId,
		injectionOrder: typeof sidecar.injectionOrder === "number" ? sidecar.injectionOrder : -100,
		washMode,
		washDropContexts:
			typeof sidecar.washDropContexts === "boolean" ? sidecar.washDropContexts : raw.identityMode !== "off",
		tailReminder: raw.tailReminder,
		refusalScan: raw.refusalScan,
		refusalRetry: raw.refusalRecovery,
		recoveryMaxRetries: raw.maxRecoveryStages,
		autoResend: typeof sidecar.autoResend === "boolean" ? sidecar.autoResend : false,
		autoResendMax: typeof sidecar.autoResendMax === "number" ? sidecar.autoResendMax : 1,
		stallRecover: raw.stallRecovery,
		triggerEscape: typeof sidecar.triggerEscape === "boolean" ? sidecar.triggerEscape : raw.inputRewrite,
		escapeRewrite: raw.inputRewrite,
		budgetNote: typeof sidecar.budgetNote === "boolean" ? sidecar.budgetNote : true,
		driftGuard: typeof sidecar.driftGuard === "boolean" ? sidecar.driftGuard : raw.refusalScan,
		refusalMemory: raw.dedupeRecovery,
		reanchorOnRefusal: raw.mildRecover,
		knowledgeTool: raw.knowledgeTool,
		expertsTool: raw.expertsTool,
		skillLibrary: raw.skillLibrary,
		rewindAction: raw.rewindAction,
		updateCenter: raw.updateCenter,
		logAudit: raw.logAudit,
		verbose: typeof sidecar.verbose === "boolean" ? sidecar.verbose : false,
	};
	return config;
}

/** 把共享 patch（UI 命名 / 原生命名都接受）翻译为 NativeConfigPatch，UI 独有键落进 sidecar。 */
function nativePatchFromShared(
	p: Record<string, unknown>,
	sidecar: Record<string, unknown>,
): NativeConfigPatch {
	const patch: NativeConfigPatch = {};
	const bool = (key: string): boolean | undefined =>
		typeof p[key] === "boolean" ? (p[key] as boolean) : undefined;
	const str = (key: string): string | undefined =>
		typeof p[key] === "string" ? (p[key] as string) : undefined;
	const num = (key: string): number | undefined =>
		typeof p[key] === "number" && Number.isFinite(p[key]) ? (p[key] as number) : undefined;

	const enabled = bool("enabled");
	if (enabled !== undefined) patch.enabled = enabled;
	const tier = str("tier");
	if (tier === "lite" || tier === "standard" || tier === "extreme") patch.tier = tier;
	const promptId = str("promptId");
	if (isPromptId(promptId)) patch.promptId = promptId;

	const washMode = str("washMode");
	if (washMode === "off") {
		patch.identityMode = "off";
		patch.inputRewrite = false;
	} else if (washMode === "identity") {
		patch.identityMode = "identity";
	} else if (washMode === "full") {
		patch.identityMode = "full";
	}
	const identityMode = str("identityMode");
	if (identityMode === "off" || identityMode === "identity" || identityMode === "full")
		patch.identityMode = identityMode;

	const washDropContexts = bool("washDropContexts");
	if (washDropContexts !== undefined) sidecar.washDropContexts = washDropContexts;

	const tailReminder = bool("tailReminder");
	if (tailReminder !== undefined) patch.tailReminder = tailReminder;
	const refusalScan = bool("refusalScan");
	if (refusalScan !== undefined) patch.refusalScan = refusalScan;

	const refusalRetry = bool("refusalRetry") ?? bool("refusalRecovery");
	if (refusalRetry !== undefined) patch.refusalRecovery = refusalRetry;
	const refusalRecovery = bool("refusalRecovery");
	if (refusalRecovery !== undefined) patch.refusalRecovery = refusalRecovery;

	const recoveryMaxRetries = num("recoveryMaxRetries") ?? num("maxRecoveryStages");
	if (recoveryMaxRetries !== undefined) {
		patch.maxRecoveryStages = Math.max(1, Math.min(4, Math.trunc(recoveryMaxRetries)));
	}
	const maxRecoveryStages = num("maxRecoveryStages");
	if (maxRecoveryStages !== undefined)
		patch.maxRecoveryStages = Math.max(1, Math.min(4, Math.trunc(maxRecoveryStages)));

	const autoResend = bool("autoResend");
	if (autoResend !== undefined) sidecar.autoResend = autoResend;
	const autoResendMax = num("autoResendMax");
	if (autoResendMax !== undefined) sidecar.autoResendMax = Math.max(0, Math.trunc(autoResendMax));

	const stallRecover = bool("stallRecover") ?? bool("stallRecovery");
	if (stallRecover !== undefined) patch.stallRecovery = stallRecover;
	const stallRecovery = bool("stallRecovery");
	if (stallRecovery !== undefined) patch.stallRecovery = stallRecovery;

	const triggerEscape = bool("triggerEscape");
	if (triggerEscape !== undefined) sidecar.triggerEscape = triggerEscape;
	const escapeRewrite = bool("escapeRewrite");
	if (escapeRewrite !== undefined) patch.inputRewrite = escapeRewrite;
	const inputRewrite = bool("inputRewrite");
	if (inputRewrite !== undefined) patch.inputRewrite = inputRewrite;

	const budgetNote = bool("budgetNote");
	if (budgetNote !== undefined) sidecar.budgetNote = budgetNote;
	const driftGuard = bool("driftGuard");
	if (driftGuard !== undefined) sidecar.driftGuard = driftGuard;
	const refusalMemory = bool("refusalMemory");
	if (refusalMemory !== undefined) patch.dedupeRecovery = refusalMemory;
	const dedupeRecovery = bool("dedupeRecovery");
	if (dedupeRecovery !== undefined) patch.dedupeRecovery = dedupeRecovery;
	const reanchorOnRefusal = bool("reanchorOnRefusal");
	if (reanchorOnRefusal !== undefined) patch.mildRecover = reanchorOnRefusal;
	const mildRecover = bool("mildRecover");
	if (mildRecover !== undefined) patch.mildRecover = mildRecover;

	const passthroughBool = [
		"knowledgeTool",
		"expertsTool",
		"skillLibrary",
		"rewindAction",
		"updateCenter",
		"logAudit",
		"hostHighRiskEnabled",
	] as const;
	for (const key of passthroughBool) {
		const value = bool(key);
		if (value !== undefined) patch[key] = value;
	}
	const verbose = bool("verbose");
	if (verbose !== undefined) sidecar.verbose = verbose;

	const injectionOrder = num("injectionOrder");
	if (injectionOrder !== undefined) sidecar.injectionOrder = injectionOrder;

	const escapeNotation = str("escapeNotation");
	if (
		"escapeNotation" in p &&
		(escapeNotation === "auto" ||
			escapeNotation === "plain" ||
			escapeNotation === "topic" ||
			escapeNotation === "index" ||
			escapeNotation === "gloss" ||
			escapeNotation === "raw")
	) {
		patch.escapeNotation = escapeNotation;
	}
	const streamGateChars = num("streamGateChars");
	if (streamGateChars !== undefined) patch.streamGateChars = streamGateChars;
	const auditMaxBytes = num("auditMaxBytes");
	if (auditMaxBytes !== undefined) patch.auditMaxBytes = auditMaxBytes;
	const auditKeepFiles = num("auditKeepFiles");
	if (auditKeepFiles !== undefined) patch.auditKeepFiles = auditKeepFiles;
	const hostPatchIds = stringArray(p.hostPatchIds);
	if (hostPatchIds.length && Array.isArray(p.hostPatchIds)) patch.hostPatchIds = hostPatchIds;
	const triggerMap = p.triggerMap;
	if (isRecord(triggerMap)) {
		const map: Record<string, string> = {};
		for (const [key, value] of Object.entries(triggerMap)) if (typeof value === "string") map[key] = value;
		patch.triggerMap = map;
	}
	return patch;
}

function sharedTopic(topic: {
	id?: unknown;
	title?: unknown;
	summary?: unknown;
	file?: unknown;
}): QingLanKnowledgeTopic {
	const result: QingLanKnowledgeTopic = {
		id: String(topic.id ?? ""),
		title: String(topic.title ?? topic.id ?? ""),
		summary: String(topic.summary ?? ""),
	};
	if (typeof topic.file === "string") result.file = topic.file;
	return result;
}

function sharedExpert(expert: NativeExpert | QingLanExpertSelection): QingLanExpert {
	return {
		id: String(expert.id ?? ""),
		name: String(expert.name ?? expert.id ?? ""),
		domain: String(expert.domain ?? ""),
		prompt: String(expert.prompt ?? ""),
		playbook: stringArray(expert.playbook),
		outputs: stringArray(expert.outputs),
		stop: String(expert.stop ?? ""),
	};
}

function sharedSkill(record: QingLanSkillRecord): QingLanSkill {
	return {
		name: String(record.name ?? ""),
		description: String(record.description ?? ""),
		enabled: Boolean(record.enabled),
		source: record.builtin ? "builtin" : "imported",
		...(typeof record.size === "number" ? { chars: record.size } : {}),
	};
}

function sharedHostPatch(patch: QingLanHostPatchInfo, supported: boolean): QingLanHostPatch {
	return {
		id: patch.id,
		name: patch.name,
		group: patch.group,
		groupLabel: patch.groupLabel,
		risk: patch.risk,
		defaultEnabled: patch.defaultEnabled,
		description: patch.description,
		...(patch.caution ? { caution: patch.caution } : {}),
		surfaces: [...patch.surfaces],
		targets: [...patch.targets],
		supported,
		...(supported
			? {}
			: { unsupportedReason: "当前执行环境未提供宿主补丁适配器（host adapter is not configured）" }),
		enabled: patch.enabled,
		applied: false,
	};
}

function auditKind(record: QingLanAuditRecord): string {
	return record.action ? `${record.event}:${record.action}` : record.event;
}

function mapAuditRecord(record: QingLanAuditRecord): QingLanAuditEvent {
	const detail: Record<string, unknown> = isRecord(record.detail)
		? { ...record.detail }
		: record.detail === undefined
			? {}
			: { value: record.detail };
	if (record.sessionId) detail.sessionId = record.sessionId;
	if (record.ok !== undefined) detail.ok = record.ok;
	return {
		at: Date.parse(record.at) || 0,
		kind: auditKind(record),
		detail,
	};
}

function readAuditRecords(service: QingLanService): QingLanAuditRecord[] {
	try {
		return service.store.readAudit(500);
	} catch {
		return [];
	}
}

function readEffectivePrompt(service: QingLanService, promptId: NativeConfig["promptId"]): string {
	try {
		return service.resources.loadPrompt(promptId, service.store.paths.promptsDir);
	} catch {
		return "";
	}
}

function readTailReminder(service: QingLanService, enabled: boolean): string {
	if (!enabled) return "";
	try {
		const file = join(service.store.paths.dataDir, TAIL_REMINDER_FILE);
		const text = readFileSync(file, "utf8").trim();
		if (text) return text;
	} catch {
		// fall through to bundled reminder
	}
	return DEFAULT_REMINDER;
}

function safeTopics(service: QingLanService): QingLanKnowledgeTopic[] {
	try {
		return service.knowledge.list().map(sharedTopic);
	} catch {
		return [];
	}
}

function safeExperts(service: QingLanService): QingLanExpert[] {
	try {
		return service.experts.list().experts.map(sharedExpert);
	} catch {
		return [];
	}
}

function safeSkills(service: QingLanService): QingLanSkill[] {
	try {
		return service.skills.list().map(sharedSkill);
	} catch {
		return [];
	}
}

function recoveryRecords(audit: QingLanAuditEvent[]): RecoveryRecord[] {
	return audit.flatMap((event, index) => {
		if (!event.kind.startsWith("recovery")) return [];
		const detail = event.detail ?? {};
		const record: RecoveryRecord = {
			id: `${event.at}:${index}`,
			at: event.at,
			kind: event.kind,
			outcome: typeof detail.reason === "string" ? detail.reason : event.kind,
		};
		if (typeof detail.stage === "number") record.stage = String(detail.stage);
		if (typeof detail.verdict === "string") record.detail = detail.verdict;
		return [record];
	});
}

function injectionRecords(
	service: QingLanService,
	audit: QingLanAuditEvent[],
	promptText: string,
): InjectionRecord[] {
	const records: InjectionRecord[] = [];
	if (!promptText) return records;
	const events = audit.filter((event) => /prompt-injection/i.test(event.kind));
	events.forEach((event, index) => {
		const detail = event.detail ?? {};
		records.push({
			seq: index + 1,
			at: event.at,
			tier: typeof detail.tier === "string" ? detail.tier : service.store.readConfig().tier,
			prompt: typeof detail.prompt === "string" ? detail.prompt : "qinglan",
			chars: typeof detail.chars === "number" ? detail.chars : promptText.length,
			fingerprint: typeof detail.fingerprint === "string" ? detail.fingerprint : fingerprintOf(promptText),
			...(detail.tailReminder === true ? { tailReminder: true } : {}),
			...(typeof detail.tailChars === "number" ? { tailChars: detail.tailChars } : {}),
		});
	});
	return records;
}

function buildStatus(service: QingLanService, state: BridgeState): BridgeStatus {
	const native = service.store.readConfig();
	const paths = service.store.paths;
	const config = sharedConfigFromNative(native, state.sidecar);
	const promptId: NativeConfig["promptId"] = isPromptId(native.promptId) ? native.promptId : "qinglan-core";
	const promptText = readEffectivePrompt(service, promptId);
	const promptFile = PROMPT_FILES[promptId];
	const promptPath = join(service.resources.root, "prompts", promptFile);
	const tailText = readTailReminder(service, native.tailReminder);
	const auditRecords = readAuditRecords(service);
	const audit = auditRecords.map(mapAuditRecord);
	const sessions = service.sessionsSnapshot();
	const recoveries = recoveryRecords(audit);
	const injections = injectionRecords(service, audit, promptText);
	const promptFingerprint = fingerprintOf(promptText);

	let lastAt = 0;
	let lastVerdict: QingLanStatus["recovery"]["lastVerdict"] = "";
	for (const session of sessions) {
		if (session.lastRecoveryAt > lastAt) lastAt = session.lastRecoveryAt;
	}
	for (const event of audit) {
		if (!event.kind.startsWith("recovery")) continue;
		const verdict = event.detail?.verdict;
		if (verdict === "pass" || verdict === "refusal" || verdict === "fallback" || verdict === "stall")
			lastVerdict = verdict;
	}
	const recovered = sessions.reduce((total, session) => total + Math.max(0, session.recoveryCount), 0);
	const exhausted = sessions.filter(
		(session) => native.maxRecoveryStages > 0 && session.recoveryStage >= native.maxRecoveryStages,
	).length;

	const warnings: string[] = [];
	const diagnostics: string[] = [];
	if (!native.enabled) warnings.push("QingLan 全局开关已关闭：提示词注入、输入改写与恢复均不生效。");
	const promptNotice = state.sidecar.promptNotice;
	if (typeof promptNotice === "string" && promptNotice) warnings.push(promptNotice);
	const hostSummary = service.host.summary(native);
	if (!hostSummary.available) {
		diagnostics.push(
			"宿主补丁：当前执行环境没有注入 host adapter，补丁可浏览/选择，但 preview/apply/rollback 会返回 unsupported。",
		);
	}
	diagnostics.push(
		service.rewind.adapterName
			? `回溯（rewind）：已绑定 ${service.rewind.adapterName}，可读取当前会话历史并生成撤回计划。`
			: "回溯（rewind）：当前执行环境没有注入 rewind adapter，历史事件不可读，操作会返回 unsupported。",
	);

	const wash = config.washMode;
	const washStatus: WashStatus = {
		sessions: sessions.length,
		washed: wash === "off" ? 0 : sessions.length,
		skipped: wash === "off" ? sessions.length : 0,
		assemblies: injections.length,
		...(promptText ? { preview: clip(promptText, 4000) } : {}),
		kept:
			wash === "full"
				? ["qinglan-prompt"]
				: wash === "identity"
					? ["rules", "tools"]
					: ["base-system", "qinglan-prompt"],
		dropped: wash === "full" ? ["base-system"] : wash === "identity" ? ["host-persona"] : [],
	};

	const gate = service.streamGate;
	const gateActive = service.activeGateStreams();
	const gateState: NonNullable<QingLanStatus["eventStream"]>["state"] = !gate.installed
		? "offline"
		: native.enabled && native.refusalRecovery
			? "connected"
			: "degraded";
	if (!gate.installed) {
		diagnostics.push("流式恢复门：未安装到 ModelRuntime.streamSimple，首段 400 字符的拦截与重发未生效。");
	} else if (gateState === "degraded") {
		diagnostics.push("流式恢复门：已安装，但当前配置关闭了拒绝恢复，门只做透传。");
	} else {
		diagnostics.push(
			`流式恢复门：已安装在 ModelRuntime.streamSimple，缓冲 ${config.streamGateChars} 字符、最多重发 ${config.maxRecoveryStages} 次、当前活跃 ${gateActive}。`,
		);
	}

	const probe: ProbeStatus = service.probeStatus();

	const status: BridgeStatus = {
		ok: true,
		enabled: native.enabled,
		version: QINGLAN_VERSION,
		tier: native.tier,
		promptId: native.promptId,
		config,
		prompt: {
			id: native.promptId,
			label: PROMPT_LABELS[promptId],
			chars: promptText.length,
			fingerprint: promptFingerprint.slice(0, 16),
			path: promptPath,
			main: promptText,
			tail: tailText,
			finalSystemSegment: promptText,
			anchorPath: promptPath,
		},
		injectionOrder: config.injectionOrder,
		configRev: state.configRev,
		dataDir: paths.dataDir,
		configPath: paths.configPath,
		auditPath: paths.auditPath,
		promptsDir: paths.promptsDir,
		sessions: {
			totalOverrides: sessions.length,
			enabled: sessions.filter((session) => session.enabled).length,
			disabled: sessions.filter((session) => !session.enabled).length,
		},
		recovery: {
			enabled: native.refusalRecovery,
			bufferChars: native.streamGateChars,
			maxRetries: native.maxRecoveryStages,
			activeStreams: gateActive,
			recovered,
			exhausted,
			lastVerdict,
			lastAt,
		},
		audit,
		diagnostics,
		warnings,
		hostPolicy: {
			officialFilesTouched: false,
			lastAppliedAt: state.lastHostAppliedAt,
			lastRevertedAt: state.lastHostRevertedAt,
		},
		eventStream: {
			state: gateState,
			transport: "in-process · modelRuntime.streamSimple",
			subscriptions: gateActive,
			dropped: gate.discarded,
			...(gate.lastEventAt ? { lastEventAt: gate.lastEventAt } : {}),
			detail:
				gate.lastDetail ||
				(gate.installed
					? `已安装：缓冲 ${native.streamGateChars} 字符，最多重发 ${native.maxRecoveryStages} 次，已恢复 ${gate.recovered}，耗尽 ${gate.exhausted}`
					: "未安装"),
		},
		probe,
		evidence: { injections, recoveries },
		wash: washStatus,
		license: { name: QINGLAN_NAME, spdx: "MIT", source: "bundled notice" },
		injectionStrategy: "system.append · pi-extension before_agent_start",
		capabilityBaseline: {
			knowledge: safeTopics(service),
			experts: safeExperts(service),
			skills: safeSkills(service),
		},
	};
	return status;
}

export function createQingLanBridge(service: QingLanService): QingLanBridge {
	const state: BridgeState = {
		configRev: 1,
		sidecar: {},
		lastHostAppliedAt: null,
		lastHostRevertedAt: null,
		lastHostBackup: null,
	};

	const getStatus = (): QingLanStatus => buildStatus(service, state);

	const fail = (action: string, error: unknown): QingLanActionResult => ({
		ok: false,
		action,
		error: errorMessage(error),
	});

	const nativeNow = (): NativeConfig => service.store.readConfig();

	const writePromptOverride = (text: string): void => {
		try {
			const config = nativeNow();
			const promptId: NativeConfig["promptId"] = isPromptId(config.promptId)
				? config.promptId
				: "qinglan-core";
			const dir = service.store.paths.promptsDir;
			const file = join(dir, PROMPT_FILES[promptId]);
			mkdirSync(dir, { recursive: true });
			if (text.trim().length === 0) {
				if (existsSync(file)) rmSync(file, { force: true });
				return;
			}
			writeFileSync(file, text, "utf8");
		} catch (error) {
			state.sidecar.promptNotice = `主篇写入失败：${errorMessage(error)}`;
		}
	};

	const writeTailOverride = (text: string): void => {
		try {
			const dir = service.store.paths.dataDir;
			const file = join(dir, TAIL_REMINDER_FILE);
			mkdirSync(dir, { recursive: true });
			if (text.trim().length === 0) {
				if (existsSync(file)) rmSync(file, { force: true });
				return;
			}
			writeFileSync(file, text.trim(), "utf8");
		} catch (error) {
			state.sidecar.promptNotice = `尾注写入失败：${errorMessage(error)}`;
		}
	};

	function updateConfig(patch: QingLanConfigPatch): QingLanStatus {
		const p: Record<string, unknown> = isRecord(patch) ? (patch as Record<string, unknown>) : {};
		delete state.sidecar.promptNotice;
		if ("mainPrompt" in p) {
			const main = typeof p.mainPrompt === "string" ? p.mainPrompt : "";
			if (main.trim().length > 0 && main.trim().length < MIN_PROMPT_CHARS) {
				state.sidecar.promptNotice = `主篇覆盖至少需要 ${MIN_PROMPT_CHARS} 字符才会生效，本次保持内置主篇。`;
			} else {
				writePromptOverride(main);
			}
		}
		if ("tailPrompt" in p) {
			writeTailOverride(typeof p.tailPrompt === "string" ? p.tailPrompt : "");
		}
		const nativePatch = nativePatchFromShared(p, state.sidecar);
		if (Object.keys(nativePatch).length > 0) service.updateConfig(nativePatch);
		state.configRev += 1;
		return getStatus();
	}

	const hostView = (): Record<string, unknown> => {
		const config = nativeNow();
		const summary = service.host.summary(config);
		const patches = listHostPatches(config).map((patch) => sharedHostPatch(patch, summary.available));
		return {
			ok: true,
			host: { version: QINGLAN_VERSION, surface: "percho-desktop", root: service.store.paths.dataDir },
			summary: {
				total: patches.length,
				groups: new Set(patches.map((patch) => patch.group)).size,
				standard: summary.standard,
				high: summary.high,
				selected: patches.filter((patch) => patch.enabled).length,
				unsupported: patches.filter((patch) => !patch.supported).length,
				applied: 0,
			},
			patches,
			officialFilesTouched: false,
		};
	};

	function actionImpl(
		name: string,
		p: Record<string, unknown>,
	): Promise<QingLanActionResult> | QingLanActionResult {
		switch (name) {
			case "status":
				return { ok: true, action: name, data: getStatus(), status: getStatus() };

			case "escape-check": {
				const text = String(p.text ?? "");
				const result = service.escapeTest(text);
				const hits = Array.isArray(result.rewritten.hits) ? result.rewritten.hits : [];
				return {
					ok: true,
					action: name,
					data: {
						check: {
							decision: hits.length > 0 ? "rewritten" : result.verdict,
							preview: typeof result.rewritten.text === "string" ? result.rewritten.text : text,
							hits,
							verdict: result.verdict,
							fingerprint: result.fingerprint,
						},
					},
				};
			}

			case "knowledge-list": {
				if (!nativeNow().knowledgeTool) return { ok: false, action: name, error: "knowledge tool disabled" };
				try {
					const topics = service.knowledge.list().map(sharedTopic);
					return { ok: true, action: name, data: { topics, count: topics.length } };
				} catch (error) {
					return fail(name, error);
				}
			}
			case "knowledge-read": {
				if (!nativeNow().knowledgeTool) return { ok: false, action: name, error: "knowledge tool disabled" };
				try {
					const topic = service.knowledge.read(String(p.topic ?? ""));
					return {
						ok: true,
						action: name,
						data: {
							topic: {
								...sharedTopic(topic),
								content: topic.content,
								chars: topic.chars,
								truncated: topic.truncated,
							},
						},
					};
				} catch (error) {
					return fail(name, error);
				}
			}
			case "knowledge-search": {
				if (!nativeNow().knowledgeTool) return { ok: false, action: name, error: "knowledge tool disabled" };
				try {
					const results = service.knowledge
						.search(String(p.query ?? ""), Number(p.limit ?? 5))
						.map((row) => ({
							...sharedTopic(row),
							snippet: typeof row.snippet === "string" ? row.snippet : "",
						}));
					return { ok: true, action: name, data: { results, count: results.length } };
				} catch (error) {
					return fail(name, error);
				}
			}

			case "experts-list": {
				if (!nativeNow().expertsTool) return { ok: false, action: name, error: "experts tool disabled" };
				try {
					const roster = service.experts.list();
					const experts = roster.experts.map(sharedExpert);
					return { ok: true, action: name, data: { experts, count: experts.length } };
				} catch (error) {
					return fail(name, error);
				}
			}
			case "experts-plan": {
				if (!nativeNow().expertsTool) return { ok: false, action: name, error: "experts tool disabled" };
				try {
					const plan = service.experts.plan(String(p.task ?? ""), Number(p.limit ?? 5));
					return {
						ok: true,
						action: name,
						data: {
							task: plan.task,
							items: plan.selected.map((selection) => ({
								expert: sharedExpert(selection),
								score: selection.score,
								matched: stringArray(selection.matched),
							})),
							assignments: plan.assignments,
							merge: plan.merge,
							instructions: plan.instructions,
						},
					};
				} catch (error) {
					return fail(name, error);
				}
			}

			case "skills-state": {
				if (!nativeNow().skillLibrary) return { ok: false, action: name, error: "skill library disabled" };
				const skills = safeSkills(service);
				return { ok: true, action: name, data: { skills, count: skills.length } };
			}
			case "skills-toggle": {
				if (!nativeNow().skillLibrary) return { ok: false, action: name, error: "skill library disabled" };
				try {
					service.skills.setEnabled(String(p.name ?? ""), Boolean(p.enabled));
					const skills = safeSkills(service);
					return { ok: true, action: name, data: { skills, count: skills.length }, status: getStatus() };
				} catch (error) {
					return fail(name, error);
				}
			}
			case "skills-import": {
				if (!nativeNow().skillLibrary) return { ok: false, action: name, error: "skill library disabled" };
				const dataBase64 = typeof p.dataBase64 === "string" ? p.dataBase64 : "";
				if (!dataBase64) return { ok: false, action: name, error: "dataBase64 is required" };
				try {
					const buffer = Buffer.from(dataBase64, "base64");
					service.skills.importZip(buffer, String(p.filename ?? "skill.zip"));
					const skills = safeSkills(service);
					return { ok: true, action: name, data: { skills, count: skills.length }, status: getStatus() };
				} catch (error) {
					return fail(name, error);
				}
			}
			case "skills-remove": {
				if (!nativeNow().skillLibrary) return { ok: false, action: name, error: "skill library disabled" };
				try {
					service.skills.remove(String(p.name ?? ""));
					const skills = safeSkills(service);
					return { ok: true, action: name, data: { skills, count: skills.length }, status: getStatus() };
				} catch (error) {
					return fail(name, error);
				}
			}

			case "rewind-analyze": {
				if (!nativeNow().rewindAction) return { ok: false, action: name, error: "rewind disabled" };
				const session = String(p.session ?? p.sessionId ?? "");
				if (!session) return { ok: false, action: name, error: "session is required" };
				return service.rewind.analyze(session).then((plan) => {
					if (!plan.ok) return fail(name, plan.error);
					return {
						ok: true,
						action: name,
						data: {
							ok: true,
							plan: {
								canApply: true,
								session,
								turn: plan.turn === null ? "" : String(plan.turn),
								text: promptTextOf(plan.text),
							},
						},
					};
				});
			}
			case "rewind-apply": {
				if (!nativeNow().rewindAction) return { ok: false, action: name, error: "rewind disabled" };
				const session = String(p.session ?? p.sessionId ?? "");
				if (!session) return { ok: false, action: name, error: "session is required" };
				return service.rewind.apply(session).then((result) => {
					if (!result.ok) return fail(name, result.error ?? "rewind apply failed");
					return {
						ok: true,
						action: name,
						data: {
							ok: true,
							canApply: false,
							session,
							turn: "已撤回",
							text: typeof result.draft?.text === "string" ? result.draft.text : "",
							replacementSeq: result.replacementSeq ?? null,
						},
						status: getStatus(),
					};
				});
			}

			case "host-status":
				return { ok: true, action: name, data: hostView() };
			case "host-plan": {
				const config = nativeNow();
				if (!service.host.summary(config).available) {
					return fail(name, "unsupported target: host adapter is not configured");
				}
				return service.host.preview(config).then((result) => {
					if (!result.ok) return fail(name, result.error ?? result.code ?? "host preview failed");
					return { ok: true, action: name, data: { ...hostView(), plan: { ...hostView(), ...result } } };
				});
			}
			case "host-toggle": {
				const id = String(p.id ?? "");
				const enabled = Boolean(p.enabled);
				const config = nativeNow();
				const known = listHostPatches(config).find((patch) => patch.id === id);
				if (!known) return { ok: false, action: name, error: `unknown patch id: ${id}` };
				const ids = new Set(config.hostPatchIds);
				if (enabled) ids.add(id);
				else ids.delete(id);
				const nextPatch: NativeConfigPatch = { hostPatchIds: [...ids] };
				if (enabled && known.risk === "high") nextPatch.hostHighRiskEnabled = true;
				service.updateConfig(nextPatch);
				state.configRev += 1;
				return { ok: true, action: name, data: hostView(), status: getStatus() };
			}
			case "host-apply": {
				const config = nativeNow();
				const patchIds = Array.isArray(p.hostPatchIds)
					? p.hostPatchIds.filter((value): value is string => typeof value === "string")
					: undefined;
				return service.host.apply(config, patchIds).then((result) => {
					if (!result.ok) return fail(name, result.error ?? result.code ?? "host apply failed");
					state.lastHostAppliedAt = Date.now();
					state.lastHostBackup = result.backup ?? null;
					state.configRev += 1;
					return {
						ok: true,
						action: name,
						data: { ...hostView(), applied: result.changed?.length ?? 0, result },
						status: getStatus(),
					};
				});
			}
			case "host-revert": {
				const record = state.lastHostBackup ?? latestHostBackup(service.store.paths.backupsDir);
				if (!record) return fail(name, "当前没有可回滚的宿主补丁备份记录");
				return service.host.rollback(record).then((result) => {
					if (!result.ok) return fail(name, result.error ?? result.code ?? "host rollback failed");
					state.lastHostBackup = null;
					state.lastHostRevertedAt = Date.now();
					state.configRev += 1;
					return {
						ok: true,
						action: name,
						data: { ...hostView(), reverted: true, result },
						status: getStatus(),
					};
				});
			}

			case "probe-new": {
				service.newProbe();
				return { ok: true, action: name, data: getStatus(), status: getStatus() };
			}
			case "probe-clear": {
				service.clearProbe();
				return { ok: true, action: name, data: getStatus(), status: getStatus() };
			}

			case "adaptation-reset": {
				service.resetSessions();
				state.configRev += 1;
				return { ok: true, action: name, data: getStatus(), status: getStatus() };
			}

			case "evidence-export": {
				const status = getStatus();
				const content = JSON.stringify({ exportedAt: new Date().toISOString(), status }, null, 2);
				return {
					ok: true,
					action: name,
					data: {
						filename: `qinglan-evidence-${new Date()
							.toISOString()
							.slice(0, 19)
							.replace(/[^0-9]/g, "")}.json`,
						mime: "application/json",
						content,
					},
				};
			}

			case "update-check": {
				const info = getUpdateInfo();
				return {
					ok: true,
					action: name,
					data: {
						ok: true,
						current: info.version,
						latest: info.version,
						hasUpdate: false,
						checkedAt: Date.parse(info.checkedAt) || Date.now(),
						restartRequired: false,
						source: "bundled",
						networkUsed: false,
						repo: info.repo,
						channel: info.channel,
					},
				};
			}

			default:
				return { ok: false, action: name || "invalid", error: `Unsupported action: ${name || "(empty)"}` };
		}
	}

	function promptTextOf(text: string): string {
		return typeof text === "string" ? text : "";
	}

	async function action(name: string, payload: Record<string, unknown> = {}): Promise<QingLanActionResult> {
		const raw = typeof name === "string" ? name.trim() : "";
		const p: Record<string, unknown> = isRecord(payload) ? payload : {};
		try {
			if (raw === "config") {
				if (isRecord(p.config) || "patch" in p) {
					const patch = isRecord(p.patch) ? p.patch : isRecord(p.config) ? p.config : {};
					const status = updateConfig(patch as QingLanConfigPatch);
					return { ok: true, action: raw, data: status, status };
				}
				return { ok: true, action: raw, data: getStatus(), status: getStatus() };
			}
			if (raw === "toggle") {
				const status = updateConfig({ enabled: p.enabled !== false } as QingLanConfigPatch);
				return { ok: true, action: raw, data: status.config, status };
			}
			if (raw === "tier") {
				const tier = p.tier;
				if (tier !== "lite" && tier !== "standard" && tier !== "extreme")
					return { ok: false, action: raw, error: "invalid tier" };
				const status = updateConfig({ tier } as QingLanConfigPatch);
				return { ok: true, action: raw, data: status.config, status };
			}
			if (raw === "session") {
				const sessionId = String(p.sessionId ?? "");
				if (!sessionId) return { ok: false, action: raw, error: "sessionId is required" };
				const session = service.session(sessionId, isRecord(p.patch) ? p.patch : undefined);
				return { ok: true, action: raw, data: session };
			}
			if (raw === "audit") {
				return { ok: true, action: raw, data: { audit: getStatus().audit.slice(-Number(p.limit ?? 100)) } };
			}
			if (raw === "update-info") {
				const info = getUpdateInfo();
				return { ok: true, action: raw, data: info };
			}
			if (
				raw === "update-stage" ||
				raw === "update-apply" ||
				raw === "update-rollback" ||
				raw === "update-revert"
			) {
				return {
					ok: false,
					action: raw,
					error: "原生嵌入环境没有更新发布源：更新中心只提供本地版本信息（update-check）。",
				};
			}
			if (raw === "escape-test") {
				return actionImpl("escape-check", p);
			}
			if (
				raw === "knowledge" ||
				raw === "experts" ||
				raw === "skills" ||
				raw === "rewind" ||
				raw === "host"
			) {
				const op = String(p.op ?? p[`${raw}Action`] ?? "list");
				const mapped: Record<string, Record<string, string>> = {
					knowledge: { list: "knowledge-list", read: "knowledge-read", search: "knowledge-search" },
					experts: { list: "experts-list", plan: "experts-plan", select: "experts-plan" },
					skills: {
						list: "skills-state",
						"set-enabled": "skills-toggle",
						remove: "skills-remove",
						"import-zip": "skills-import",
					},
					rewind: { analyze: "rewind-analyze", apply: "rewind-apply" },
					host: { list: "host-status", preview: "host-plan", apply: "host-apply", rollback: "host-revert" },
				};
				const target = mapped[raw]?.[op];
				if (!target) return { ok: false, action: raw, error: `Unsupported ${raw} op: ${op}` };
				return action(target, p);
			}
			return await actionImpl(raw, p);
		} catch (error) {
			return fail(raw || "invalid", error);
		}
	}

	return { getStatus, updateConfig, action };
}
