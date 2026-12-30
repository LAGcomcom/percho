import { describe, expect, it, vi } from "vitest";
import { ArtexClient, normalizeArtexBaseUrl } from "../src/artex/client";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("ARTEX HTTP 客户端", () => {
	it("归一化 Base URL 并拒绝非法地址", () => {
		expect(normalizeArtexBaseUrl(" http://127.0.0.1:8787/ ")).toBe("http://127.0.0.1:8787");
		expect(normalizeArtexBaseUrl("https://panel.example.test/artex/?x=1#f")).toBe(
			"https://panel.example.test/artex",
		);
		expect(() => normalizeArtexBaseUrl("ftp://x")).toThrow();
		expect(() => normalizeArtexBaseUrl("")).toThrow();
	});

	it("GET 带 Bearer 令牌并拼查询串（跳过空值与数组展开）", async () => {
		const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, tasks: [] }));
		const client = new ArtexClient({
			baseUrl: "http://panel.test:8787/",
			token: "agent-token-xyz",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const result = await client.findings({
			severity: "high",
			q: undefined,
			page: 2,
			limit: 20,
			vulnclass: ["a", ""],
		});
		expect(result.ok).toBe(true);
		const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
		expect(url).toBe("http://panel.test:8787/api/agent/findings?severity=high&page=2&limit=20&vulnclass=a");
		expect(init.method).toBe("GET");
		expect((init.headers as Record<string, string>).Authorization).toBe("Bearer agent-token-xyz");
		expect((init.headers as Record<string, string>).Accept).toBe("application/json");
		expect(init.body).toBeUndefined();
	});

	it("dispatch 发送 {action,params} 并原样传 JSON", async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ ok: true, status: 200, result: { id: "12", paused: true } }),
		);
		const client = new ArtexClient({
			baseUrl: "http://panel.test:8787",
			token: "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const result = await client.dispatch("control_task", { task_id: "12", action: "pause" });
		expect(result.ok).toBe(true);
		const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
		expect(url).toBe("http://panel.test:8787/api/agent/dispatch");
		expect(init.method).toBe("POST");
		expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
		expect(JSON.parse(String(init.body))).toEqual({
			action: "control_task",
			params: { task_id: "12", action: "pause" },
		});
	});

	it("非 2xx 返回 ok:false 与 error（优先 result.error）", async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse(
				{ ok: false, status: 409, result: { error: "cannot pause a task in a terminal state" } },
				409,
			),
		);
		const client = new ArtexClient({
			baseUrl: "http://panel.test:8787",
			token: "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const result = await client.dispatch("control_task", { task_id: "12", action: "pause" });
		expect(result.ok).toBe(false);
		expect(result.status).toBe(409);
		expect(result.error).toBe("cannot pause a task in a terminal state");
	});

	it("网络错误返回 status 0 的错误信息", async () => {
		const fetchImpl = vi.fn(async () => {
			throw new Error("connect ECONNREFUSED");
		});
		const client = new ArtexClient({
			baseUrl: "http://panel.test:8787",
			token: "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const result = await client.whoami();
		expect(result.ok).toBe(false);
		expect(result.status).toBe(0);
		expect(result.error).toContain("无法连接 ARTEX");
	});

	it("report 原样返回文本（Markdown）", async () => {
		const fetchImpl = vi.fn(async () => new Response("# 报告\n内容", { status: 200 }));
		const client = new ArtexClient({
			baseUrl: "http://panel.test:8787",
			token: "tok",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const result = await client.report({ task: "12" });
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.data).toBe("# 报告\n内容");
	});
});
