/**
 * ARTEX 外部 Agent API HTTP 客户端（见 D:\artex-定制版\docs\AGENT_API.md）。
 * 纯 fetch，不依赖 Electron，供 main 进程与 Pi 工具共用。
 */

export interface ArtexClientOptions {
	baseUrl: string;
	token: string;
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

export interface ArtexResponseOk<T = unknown> {
	ok: true;
	status: number;
	data: T;
	latencyMs: number;
}

export interface ArtexResponseErr {
	ok: false;
	status: number;
	error: string;
	data?: unknown;
	latencyMs: number;
}

export type ArtexResponse<T = unknown> = ArtexResponseOk<T> | ArtexResponseErr;

const DEFAULT_TIMEOUT_MS = 15000;

export function normalizeArtexBaseUrl(input: string): string {
	const raw = String(input ?? "").trim();
	if (!raw) throw new Error("ARTEX 平台地址不能为空");
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error("ARTEX 平台地址必须是合法的 http/https URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("ARTEX 平台地址只支持 http 或 https");
	}
	url.hash = "";
	url.search = "";
	return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/u, "")}`;
}

function buildQuery(params: Record<string, unknown> | undefined): string {
	if (!params) return "";
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item === undefined || item === null || item === "") continue;
				search.append(key, String(item));
			}
		} else {
			search.set(key, String(value));
		}
	}
	const text = search.toString();
	return text ? `?${text}` : "";
}

function extractErrorText(data: unknown, fallback: string): string {
	if (typeof data === "string" && data.trim()) return data.trim().slice(0, 4000);
	if (data && typeof data === "object") {
		const record = data as Record<string, unknown>;
		if (typeof record.error === "string" && record.error) return record.error;
		const result = record.result;
		if (result && typeof result === "object") {
			const inner = result as Record<string, unknown>;
			if (typeof inner.error === "string" && inner.error) return inner.error;
		}
	}
	return fallback;
}

export class ArtexClient {
	private readonly baseUrl: string;
	private readonly token: string;
	private readonly timeoutMs: number;
	private readonly fetchImpl: typeof fetch;

	constructor(options: ArtexClientOptions) {
		this.baseUrl = normalizeArtexBaseUrl(options.baseUrl);
		this.token = String(options.token ?? "").trim();
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	private async request<T = unknown>(
		method: "GET" | "POST",
		path: string,
		options: {
			query?: Record<string, unknown>;
			body?: unknown;
			rawText?: boolean;
			signal?: AbortSignal;
		} = {},
	): Promise<ArtexResponse<T>> {
		const startedAt = Date.now();
		const latency = () => Date.now() - startedAt;
		const url = `${this.baseUrl}${path}${buildQuery(options.query)}`;
		const headers: Record<string, string> = {
			Authorization: `Bearer ${this.token}`,
			Accept: "application/json",
		};
		if (options.body !== undefined) headers["Content-Type"] = "application/json";

		let response: Response;
		try {
			const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
			const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
			response = await this.fetchImpl(url, {
				method,
				headers,
				body: options.body === undefined ? undefined : JSON.stringify(options.body),
				signal,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const friendly = /timeout|aborted/iu.test(message)
				? `ARTEX 请求超时（${this.baseUrl}）`
				: `无法连接 ARTEX（${this.baseUrl}）：${message}`;
			return { ok: false, status: 0, error: friendly, latencyMs: latency() };
		}

		let text = "";
		try {
			text = await response.text();
		} catch (error) {
			return {
				ok: false,
				status: response.status,
				error: `读取 ARTEX 响应失败：${error instanceof Error ? error.message : String(error)}`,
				latencyMs: latency(),
			};
		}

		let data: unknown = text;
		if (!options.rawText && text) {
			try {
				data = JSON.parse(text);
			} catch {
				data = text;
			}
		}

		if (!response.ok) {
			return {
				ok: false,
				status: response.status,
				error: extractErrorText(data, `HTTP ${response.status}`),
				data,
				latencyMs: latency(),
			};
		}
		return { ok: true, status: response.status, data: data as T, latencyMs: latency() };
	}

	private get<T = unknown>(
		path: string,
		query?: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<ArtexResponse<T>> {
		return this.request<T>("GET", path, { query, signal });
	}

	whoami(): Promise<ArtexResponse> {
		return this.get("/api/agent/whoami");
	}

	overview(): Promise<ArtexResponse> {
		return this.get("/api/agent/overview");
	}

	approvals(): Promise<ArtexResponse> {
		return this.get("/api/agent/approvals");
	}

	tasks(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/tasks", query);
	}

	task(id: string): Promise<ArtexResponse> {
		return this.get(`/api/agent/tasks/${encodeURIComponent(id)}`);
	}

	findings(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/findings", query);
	}

	finding(id: string): Promise<ArtexResponse> {
		return this.get(`/api/agent/findings/${encodeURIComponent(id)}`);
	}

	evidence(id: string, query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get(`/api/agent/findings/${encodeURIComponent(id)}/evidence`, query);
	}

	traffic(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/traffic", query);
	}

	exchange(id: string, full?: boolean): Promise<ArtexResponse> {
		return this.get(`/api/agent/traffic/${encodeURIComponent(id)}`, full ? { full: 1 } : undefined);
	}

	assets(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/assets", query);
	}

	logs(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/logs", query);
	}

	activity(query?: Record<string, unknown>): Promise<ArtexResponse> {
		return this.get("/api/agent/activity", query);
	}

	report(query: Record<string, unknown>, signal?: AbortSignal): Promise<ArtexResponse<string>> {
		return this.request<string>("GET", "/api/agent/report", { query, rawText: true, signal });
	}

	dispatch(action: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<ArtexResponse> {
		return this.request("POST", "/api/agent/dispatch", { body: { action, params }, signal });
	}
}
