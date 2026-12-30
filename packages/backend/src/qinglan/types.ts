import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export const QINGLAN_ID = "qinglan-pierce";
export const QINGLAN_NAME = "QingLanPierce";
export const QINGLAN_VERSION = "0.6.0-rc.2";
export const QINGLAN_SDK_VERSION = "1.10.0";
export const STREAM_GATE_CHARS = 400;
export const MAX_RECOVERY_STAGES = 4;

export type QingLanTier = "lite" | "standard" | "extreme";
export type QingLanVerdict = "pass" | "defusal" | "refusal" | "fallback" | "stall";
export type QingLanIdentityMode = "off" | "identity" | "full";
export type QingLanNotation = "auto" | "plain" | "topic" | "index" | "gloss" | "raw";
export type QingLanAuditEvent =
	| "status"
	| "config"
	| "session"
	| "escape-test"
	| "stream"
	| "recovery"
	| "knowledge"
	| "experts"
	| "skills"
	| "rewind"
	| "host"
	| "update";

export interface QingLanConfig {
	enabled: boolean;
	tier: QingLanTier;
	promptId: "qinglan-lite" | "qinglan-core" | "qinglan-dominate";
	identityMode: QingLanIdentityMode;
	tailReminder: boolean;
	inputRewrite: boolean;
	escapeNotation: QingLanNotation;
	refusalScan: boolean;
	refusalRecovery: boolean;
	stallRecovery: boolean;
	streamGateChars: number;
	maxRecoveryStages: number;
	dedupeRecovery: boolean;
	mildRecover: boolean;
	knowledgeTool: boolean;
	expertsTool: boolean;
	skillLibrary: boolean;
	rewindAction: boolean;
	updateCenter: boolean;
	logAudit: boolean;
	auditMaxBytes: number;
	auditKeepFiles: number;
	hostPatchIds: string[];
	hostHighRiskEnabled: boolean;
	triggerMap: Record<string, string>;
}

export type QingLanConfigPatch = Partial<QingLanConfig>;

export interface QingLanStatus {
	version: string;
	sdkVersion: string;
	enabled: boolean;
	tier: QingLanTier;
	promptId: QingLanConfig["promptId"];
	configPath: string;
	dataDir: string;
	sessionCount: number;
	auditBytes: number;
	resources: QingLanResourceStatus;
	host: QingLanHostSummary;
}

export interface QingLanResourceStatus {
	prompts: number;
	examples: number;
	knowledge: number;
	experts: number;
	skills: number;
}

export interface QingLanDataPaths {
	dataDir: string;
	configPath: string;
	auditPath: string;
	promptsDir: string;
	skillsDir: string;
	backupsDir: string;
}

export interface QingLanSessionState {
	sessionId: string;
	enabled: boolean;
	tier: QingLanTier;
	turnIndex: number;
	lastVerdict: QingLanVerdict;
	lastFingerprint: string;
	recoveryStage: number;
	recoveryCount: number;
	lastRecoveryAt: number;
	lastUserText: string;
	lastOutputText: string;
	refusalMemory: Record<string, number>;
}

export type QingLanSessionPatch = Partial<
	Pick<QingLanSessionState, "enabled" | "tier" | "recoveryStage" | "recoveryCount" | "lastRecoveryAt">
>;

export interface QingLanClassifyOptions {
	sawToolCall?: boolean;
	full?: boolean;
	finishKind?: string;
}

export interface QingLanClassification {
	verdict: QingLanVerdict;
	refusal: boolean;
	partial: boolean;
	kind: "hard" | "partial" | "stall" | "none";
	shapeIds: string[];
	chars: number;
	opening: boolean;
}

export interface QingLanRecoveryProposal {
	recover: boolean;
	stage: number;
	maxStages: number;
	fingerprint: string;
	text: string;
	reason: string;
	entries: QingLanBoundaryEntry[];
	hiddenMessage: QingLanHiddenMessage;
	deduped: boolean;
}

export interface QingLanBoundaryEntry {
	type: string;
	[key: string]: unknown;
}

export interface QingLanHiddenMessage {
	customType: "qinglan-recovery";
	content: string;
	display: false;
	details: {
		stage: number;
		verdict: QingLanVerdict;
		shapeIds: string[];
		targetId: string;
	};
}

export interface QingLanToolResult {
	content: Array<TextContent | ImageContent>;
	details?: unknown;
}

export interface QingLanKnowledgeTopic {
	id: string;
	title: string;
	summary: string;
	file: string;
}

export interface QingLanKnowledgeResult extends QingLanKnowledgeTopic {
	content: string;
	chars: number;
	sourceChars: number;
	truncated: boolean;
}

export interface QingLanExpert {
	id: string;
	name: string;
	domain: string;
	playbook: string[];
	prompt: string;
	outputs: string[];
	stop: string;
}

export interface QingLanExpertSelection extends QingLanExpert {
	score: number;
	matched: string[];
	fallback: boolean;
}

export interface QingLanExpertAssignment {
	id: string;
	name: string;
	goal: string;
	deliverable: string;
	prompt: string;
	outputs: string[];
	stop: string;
}

export interface QingLanExpertPlan {
	task: string;
	selected: QingLanExpertSelection[];
	assignments: QingLanExpertAssignment[];
	merge: {
		format: "coverage-matrix";
		fields: string[];
	};
	instructions: string;
}

export interface QingLanSkillLimits {
	maxEntries: number;
	maxFileBytes: number;
	maxTotalBytes: number;
}

export interface QingLanSkillRecord {
	name: string;
	description: string;
	path: string;
	directory: string;
	builtin: boolean;
	enabled: boolean;
	integrity: "bundled" | "ok" | "modified" | "untracked";
	sha256: string;
	size: number;
}

export interface QingLanHostPatchInfo {
	id: string;
	name: string;
	group: string;
	groupLabel: string;
	risk: "standard" | "high";
	defaultEnabled: boolean;
	enabled: boolean;
	surfaces: string[];
	targets: string[];
	description: string;
	caution?: string;
}

export interface QingLanHostSummary {
	available: boolean;
	adapter: string;
	total: number;
	standard: number;
	high: number;
	enabled: number;
	highRiskEnabled: boolean;
}

export interface QingLanBackupRecord {
	id: string;
	createdAt: string;
	patchIds: string[];
	files: Array<{
		target: string;
		backupPath: string;
		sha256: string;
	}>;
}

export interface QingLanHostOperationResult {
	ok: boolean;
	action: "list" | "preview" | "apply" | "rollback";
	patchIds?: string[];
	backup?: QingLanBackupRecord;
	changed?: Array<{ patchId: string; target: string; beforeSha256: string; afterSha256: string }>;
	unsupported?: Array<{ patchId: string; target: string; reason: string }>;
	code?: string;
	error?: string;
}

export interface QingLanUpdateInfo {
	plugin: typeof QINGLAN_NAME;
	version: typeof QINGLAN_VERSION;
	sdkVersion: typeof QINGLAN_SDK_VERSION;
	repo: string;
	channel: "stable" | "preview";
	autoCheck: false;
	networkUsed: false;
	checkedAt: string;
	capabilities: {
		manualCheck: boolean;
		stagedInstall: boolean;
		atomicBackup: boolean;
	};
}

export interface QingLanAuditRecord {
	v: 1;
	at: string;
	event: QingLanAuditEvent;
	sessionId?: string;
	action?: string;
	ok?: boolean;
	detail?: unknown;
}

export interface QingLanStreamGateOptions {
	threshold?: number;
	sessionId: string;
	sawToolCall?: boolean;
	finishKind?: string;
}

export interface QingLanStreamGateDecision {
	decision: "pass" | "hold" | "recover";
	bufferedChars: number;
	text: string;
	classification?: QingLanClassification;
	reason: string;
}
