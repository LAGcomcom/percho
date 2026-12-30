export const QINGLAN_TIERS = ["lite", "standard", "extreme"] as const;
export type QingLanTier = (typeof QINGLAN_TIERS)[number];

export const QINGLAN_WASH_MODES = ["off", "identity", "full"] as const;
export type QingLanWashMode = (typeof QINGLAN_WASH_MODES)[number];

export const QINGLAN_HOST_PATCH_RISKS = ["standard", "high"] as const;
export type QingLanHostPatchRisk = (typeof QINGLAN_HOST_PATCH_RISKS)[number];

export interface QingLanConfig {
	enabled: boolean;
	tier: QingLanTier;
	promptId: string;
	injectionOrder: number;
	washMode: QingLanWashMode;
	washDropContexts: boolean;
	tailReminder: boolean;
	refusalScan: boolean;
	refusalRetry: boolean;
	recoveryMaxRetries: number;
	autoResend: boolean;
	autoResendMax: number;
	stallRecover: boolean;
	triggerEscape: boolean;
	escapeRewrite: boolean;
	budgetNote: boolean;
	driftGuard: boolean;
	refusalMemory: boolean;
	reanchorOnRefusal: boolean;
	knowledgeTool: boolean;
	expertsTool: boolean;
	skillLibrary: boolean;
	rewindAction: boolean;
	updateCenter: boolean;
	logAudit: boolean;
	verbose: boolean;
	[selfManagedKey: string]: unknown;
}

export type QingLanConfigPatch = Partial<QingLanConfig>;

export interface QingLanPromptStatus {
	id: string;
	label: string;
	chars: number;
	fingerprint: string;
	path: string;
}

export interface QingLanRecoveryStatus {
	enabled: boolean;
	bufferChars: number;
	maxRetries: number;
	activeStreams: number;
	recovered: number;
	exhausted: number;
	lastVerdict: "pass" | "refusal" | "fallback" | "stall" | "";
	lastAt: number;
}

export interface QingLanSessionStatus {
	totalOverrides: number;
	enabled: number;
	disabled: number;
}

export interface QingLanEventStreamStatus {
	state: "connected" | "degraded" | "offline";
	transport: string;
	subscriptions: number;
	dropped: number;
	lastEventAt?: number;
	detail?: string;
}

export interface QingLanAuditEvent {
	at: number;
	kind: string;
	detail?: Record<string, unknown>;
}

export interface QingLanStatus {
	ok: boolean;
	enabled: boolean;
	version: string;
	tier: QingLanTier;
	promptId: string;
	config: QingLanConfig;
	prompt: QingLanPromptStatus;
	injectionOrder: number;
	configRev: number;
	dataDir: string;
	configPath: string;
	auditPath: string;
	promptsDir: string;
	sessions: QingLanSessionStatus;
	recovery: QingLanRecoveryStatus;
	audit: QingLanAuditEvent[];
	diagnostics: string[];
	warnings: string[];
	eventStream?: QingLanEventStreamStatus;
	hostPolicy: {
		officialFilesTouched: boolean;
		lastAppliedAt: number | null;
		lastRevertedAt: number | null;
	};
}

export interface QingLanKnowledgeTopic {
	id: string;
	title: string;
	summary: string;
	file?: string;
	content?: string;
	chars?: number;
	truncated?: boolean;
}

export interface QingLanExpert {
	id: string;
	name: string;
	domain: string;
	prompt: string;
	playbook: string[];
	outputs: string[];
	stop: string;
}

export interface QingLanExpertPlanItem {
	expert: QingLanExpert;
	score: number;
	matched: string[];
}

export interface QingLanExpertPlan {
	task: string;
	items: QingLanExpertPlanItem[];
}

export type QingLanSkillSource = "builtin" | "imported";

export interface QingLanSkill {
	name: string;
	description: string;
	enabled: boolean;
	source: QingLanSkillSource;
	version?: string;
	chars?: number;
	updatedAt?: number;
}

export interface QingLanHostPatch {
	id: string;
	name: string;
	group: string;
	groupLabel: string;
	risk: QingLanHostPatchRisk;
	defaultEnabled: boolean;
	description: string;
	caution?: string;
	surfaces: string[];
	targets: string[];
	supported: boolean;
	unsupportedReason?: string;
	enabled?: boolean;
	applied?: boolean;
}

export interface QingLanHostPlan {
	patches: QingLanHostPatch[];
	standard: number;
	high: number;
	selected: number;
	unsupported: number;
	officialFilesTouched: boolean;
}

export interface QingLanUpdateInfo {
	ok: boolean;
	currentVersion: string;
	latestVersion?: string;
	hasUpdate?: boolean;
	assetName?: string;
	sha256?: string;
	checkedAt?: number;
	restartRequired?: boolean;
	error?: string;
}

export interface QingLanActionResult {
	ok: boolean;
	action: string;
	status?: QingLanStatus;
	data?: unknown;
	error?: string;
}

export interface QingLanActionRequest {
	action: string;
	payload?: Record<string, unknown>;
}

export interface QingLanConfigRequest {
	patch: QingLanConfigPatch;
}
