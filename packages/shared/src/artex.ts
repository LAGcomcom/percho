export const ARTEX_TOKEN_MODES = ["inline", "file"] as const;
export type ArtexTokenMode = (typeof ARTEX_TOKEN_MODES)[number];

export const ARTEX_DETAIL_SECTIONS = ["overview", "approvals", "tasks", "findings", "traffic"] as const;
export type ArtexDetailSection = (typeof ARTEX_DETAIL_SECTIONS)[number];

/** 连接测试与最近一次 whoami 的结果。 */
export interface ArtexHealth {
	ok: boolean;
	version?: string;
	actor?: string;
	latencyMs?: number;
	checkedAt: string;
	error?: string;
}

/** 渲染端可见的平台记录；token 只暴露来源形态，不返回明文。 */
export interface ArtexPlatform {
	id: string;
	name: string;
	baseUrl: string;
	group?: string;
	tags: string[];
	note?: string;
	enabled: boolean;
	tokenMode: ArtexTokenMode;
	tokenConfigured: boolean;
	tokenFilePath?: string;
	createdAt: string;
	updatedAt: string;
	lastHealth?: ArtexHealth;
}

/** 写入时的 token 来源；keep 保留已有凭据（编辑留空时的默认语义）。 */
export type ArtexTokenInput =
	| { mode: "inline"; value: string }
	| { mode: "file"; path: string }
	| { mode: "keep" };

export interface ArtexPlatformInput {
	name: string;
	baseUrl: string;
	group?: string;
	tags?: string[];
	note?: string;
	enabled?: boolean;
	token?: ArtexTokenInput;
}

/** GET /api/agent/overview 的常用字段；其余字段原样透传。 */
export interface ArtexOverview {
	generated_at?: string;
	version?: string;
	engine_ready?: boolean;
	tasks?: {
		total?: number;
		by_status?: Record<string, number>;
		active?: string;
	};
	findings?: {
		total?: number;
		pending?: number;
		submitted?: number;
		accepted?: number;
		critical?: number;
		high?: number;
		medium?: number;
		low?: number;
		vulnclasses?: string[];
	};
	pending_approvals?: number;
	traffic_exchanges?: number;
	traffic_enabled?: boolean;
	traffic_proxy?: string;
	token_file?: string;
	[key: string]: unknown;
}

export interface ArtexTaskSummary {
	id?: string;
	name?: string;
	description?: string;
	status?: string;
	paused?: boolean;
	queued?: boolean;
	goals_total?: number;
	goals_met?: number;
	in_flight?: number;
	findings?: Record<string, number>;
	[key: string]: unknown;
}

export interface ArtexFindingSummary {
	id?: string;
	finding_id?: string;
	name?: string;
	vulnclass?: string;
	severity?: string;
	status?: string;
	report_state?: string;
	summary?: string;
	task_id?: string;
	[key: string]: unknown;
}

export interface ArtexApprovalItem {
	id?: number;
	task_id?: string | null;
	agent_name?: string;
	tool_name?: string;
	status?: string;
	created_at?: string;
	[key: string]: unknown;
}

export interface ArtexApprovalsResponse {
	pending?: ArtexApprovalItem[];
	count?: number;
}

export interface ArtexTaskListResponse {
	tasks?: ArtexTaskSummary[];
	active?: string;
}

export interface ArtexPlatformDetailRequest {
	id: string;
	section: ArtexDetailSection;
	params?: Record<string, unknown>;
}

export interface ArtexPlatformDetailResult {
	ok: boolean;
	section: ArtexDetailSection;
	data?: unknown;
	error?: string;
	status?: number;
	latencyMs?: number;
}

export interface ArtexTestResult {
	ok: boolean;
	health: ArtexHealth;
	platform?: ArtexPlatform;
}

export interface ArtexSavePlatformRequest {
	id?: string;
	platform: ArtexPlatformInput;
}

export interface ArtexTestPlatformRequest {
	id?: string;
	baseUrl?: string;
	token?: string;
	tokenPath?: string;
}

export interface ArtexImportPlatformsRequest {
	platforms: ArtexPlatformInput[];
	mode: "overwrite" | "skip";
}

export interface ArtexImportPlatformsResult {
	imported: number;
	updated: number;
	skipped: number;
	errors: string[];
	platforms: ArtexPlatform[];
}
