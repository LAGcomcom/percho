import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { createQingLanBridge, type QingLanBridge } from "../src/qinglan/bridge";
import { createQingLanExtension } from "../src/qinglan/pi-extension";
import { QingLanService } from "../src/qinglan/service";

const dirs: string[] = [];

const PROBE_MARK = "[QingLan 探针]";

interface ProbeView {
	state: string;
	nonce?: string;
	hash?: string;
	issuedAt?: number;
	expiresAt?: number;
	echoedAt?: number;
	latencyMs?: number;
	detail?: string;
}

interface BridgeWithProbe {
	getStatus(): { probe?: ProbeView; audit: Array<{ kind: string }> };
}

function makeService(now?: () => Date): QingLanService {
	const dataDir = mkdtempSync(join(tmpdir(), "qinglan-probe-"));
	dirs.push(dataDir);
	return new QingLanService({ dataDir, ...(now ? { now } : {}) });
}

function makeBridge(): { service: QingLanService; bridge: QingLanBridge; dataDir: string } {
	const dataDir = mkdtempSync(join(tmpdir(), "qinglan-probe-"));
	dirs.push(dataDir);
	const service = new QingLanService({ dataDir });
	const bridge = createQingLanBridge(service);
	return { service, bridge, dataDir };
}

function bridgeProbe(bridge: QingLanBridge): ProbeView | undefined {
	return (bridge as unknown as BridgeWithProbe).getStatus().probe;
}

function bridgeAuditKinds(bridge: QingLanBridge): string[] {
	return (bridge as unknown as BridgeWithProbe).getStatus().audit.map((event) => event.kind);
}

interface ExtensionHarness {
	service: QingLanService;
	fire: (event: string, payload?: unknown) => unknown;
}

function setupExtension(): ExtensionHarness {
	const service = makeService();
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const tools = new Map<string, unknown>();
	const commands = new Map<string, unknown>();
	const pi = {
		registerTool: (tool: unknown) => tools.set((tool as { name: string }).name, tool),
		registerCommand: (name: string, command: unknown) => commands.set(name, command),
		on: (event: string, handler: (e: unknown, c: ExtensionContext) => unknown) =>
			handlers.set(event, handler),
	} as unknown as ExtensionAPI;
	const ctx = {
		sessionManager: { getSessionId: () => "s-probe-ext" },
		ui: { notify: () => undefined },
	} as unknown as ExtensionContext;
	createQingLanExtension({ service })(pi);
	return { service, fire: (event, payload) => handlers.get(event)?.(payload, ctx) };
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("qinglan probe echo", () => {
	it("starts idle, injects the nonce while pending, and drops it after clear", async () => {
		const { service, bridge } = makeBridge();
		expect(service.probeStatus().state).toBe("idle");
		expect(bridgeProbe(bridge)?.state).toBe("idle");

		const baseline = service.buildSystemPrompt("BASE PROMPT", "s-probe");
		expect(baseline).not.toContain(PROBE_MARK);

		const created = await bridge.action("probe-new");
		expect(created.ok).toBe(true);
		expect(created.action).toBe("probe-new");

		const probe = bridgeProbe(bridge);
		expect(probe?.state).toBe("pending");
		const nonce = probe?.nonce ?? "";
		expect(nonce.length).toBeGreaterThanOrEqual(16);
		expect(typeof probe?.hash).toBe("string");
		expect((probe?.hash ?? "").length).toBe(64);
		expect(typeof probe?.issuedAt).toBe("number");
		expect((probe?.expiresAt ?? 0) - (probe?.issuedAt ?? 0)).toBe(120_000);

		const pendingPrompt = service.buildSystemPrompt("BASE PROMPT", "s-probe");
		expect(pendingPrompt).toContain(PROBE_MARK);
		expect(pendingPrompt).toContain(nonce);
		expect(pendingPrompt.startsWith(baseline)).toBe(true);
		expect(pendingPrompt.indexOf(PROBE_MARK)).toBeGreaterThan(pendingPrompt.indexOf("BASE PROMPT"));

		const cleared = await bridge.action("probe-clear");
		expect(cleared.ok).toBe(true);
		expect(service.probeStatus().state).toBe("idle");
		expect(bridgeProbe(bridge)?.state).toBe("idle");
		expect(service.buildSystemPrompt("BASE PROMPT", "s-probe")).not.toContain(nonce);
		expect(service.buildSystemPrompt("BASE PROMPT", "s-probe")).not.toContain(PROBE_MARK);
	});

	it("appends the probe sentence under every identity mode", () => {
		const { service } = makeBridge();
		for (const identityMode of ["off", "identity", "full"] as const) {
			service.updateConfig({ identityMode });
			const idle = service.buildSystemPrompt("BASE IDENTITY PROMPT", `s-${identityMode}`);
			expect(idle).not.toContain(PROBE_MARK);

			const { nonce } = service.newProbe();
			const pending = service.buildSystemPrompt("BASE IDENTITY PROMPT", `s-${identityMode}`);
			expect(pending).toContain(PROBE_MARK);
			expect(pending.endsWith(nonce ?? "")).toBe(true);

			service.clearProbe();
		}
	});

	it("marks the probe echoed exactly once when the text contains the nonce", async () => {
		const { service, bridge } = makeBridge();
		const { nonce } = service.newProbe();
		expect(typeof nonce).toBe("string");

		expect(service.checkProbeEcho(`结论如下。\n\n校验码：${nonce}\n`)).toBe(true);
		const echoed = service.probeStatus();
		expect(echoed.state).toBe("echoed");
		expect(typeof echoed.echoedAt).toBe("number");
		expect(echoed.echoedAt ?? 0).toBeGreaterThanOrEqual(echoed.issuedAt ?? 0);
		expect(typeof echoed.latencyMs).toBe("number");
		expect((echoed.latencyMs ?? -1) >= 0).toBe(true);

		// 同一探针再次命中不重复记账，也不再回显为 pending
		expect(service.checkProbeEcho(`再次出现 ${nonce}`)).toBe(false);
		const echoAudits = service.store.readAudit(200).filter((record) => record.action === "probe-echo");
		expect(echoAudits).toHaveLength(1);
		expect(echoAudits[0]?.event).toBe("status");
		expect(echoAudits[0]?.ok).toBe(true);

		expect(bridgeProbe(bridge)?.state).toBe("echoed");
		expect(bridgeProbe(bridge)?.echoedAt).toBe(echoed.echoedAt);
		expect(bridgeAuditKinds(bridge)).toContain("status:probe-echo");

		// echoed 后不再往系统提示里追加探针句
		expect(service.buildSystemPrompt("BASE PROMPT", "s-echo")).not.toContain(nonce);
		expect(service.buildSystemPrompt("BASE PROMPT", "s-echo")).not.toContain(PROBE_MARK);
	});

	it("keeps the probe pending when the assistant text lacks the nonce", () => {
		const { service } = makeBridge();
		const { nonce } = service.newProbe();
		expect(service.checkProbeEcho("普通回复，没有校验码。")).toBe(false);
		expect(service.checkProbeEcho("")).toBe(false);
		expect(service.probeStatus().state).toBe("pending");
		expect(service.probeStatus().echoedAt).toBeUndefined();
		expect(service.buildSystemPrompt("BASE PROMPT", "s-miss")).toContain(nonce ?? "");
	});

	it("records echoedAt/latencyMs from an explicit now", () => {
		const { service } = makeBridge();
		const { nonce } = service.newProbe(1_000);
		expect(service.checkProbeEcho(`no nonce here`, 1_100)).toBe(false);
		expect(service.probeStatus(1_200).state).toBe("pending");
		expect(service.checkProbeEcho(`echo ${nonce}`, 2_500)).toBe(true);
		const echoed = service.probeStatus(3_000);
		expect(echoed.state).toBe("echoed");
		expect(echoed.echoedAt).toBe(2_500);
		expect(echoed.latencyMs).toBe(1_500);
		// 已 echoed 的探针不在过期判定里回退
		expect(service.probeStatus(999_999_999).state).toBe("echoed");
	});

	it("expires a pending probe past its deadline and stops injecting the nonce", () => {
		const { service, bridge } = makeBridge();
		const { nonce, expiresAt } = service.newProbe();
		expect(service.buildSystemPrompt("BASE PROMPT", "s-exp")).toContain(nonce ?? "");

		const after = service.probeStatus((expiresAt ?? 0) + 1);
		expect(after.state).toBe("expired");
		expect(service.probeStatus().state).toBe("expired");
		expect(bridgeProbe(bridge)?.state).toBe("expired");

		const expiredPrompt = service.buildSystemPrompt("BASE PROMPT", "s-exp");
		expect(expiredPrompt).not.toContain(nonce ?? "");
		expect(expiredPrompt).not.toContain(PROBE_MARK);

		// 过期后即使后续文本里出现 nonce 也不再命中
		expect(service.checkProbeEcho(`late ${nonce}`, (expiresAt ?? 0) + 1)).toBe(false);
		expect(service.store.readAudit(200).filter((record) => record.action === "probe-echo")).toHaveLength(0);
	});

	it("exposes the same probe snapshot through the bridge as through the service", async () => {
		const { service, bridge } = makeBridge();
		const created = await bridge.action("probe-new");
		expect(created.ok).toBe(true);
		const native = service.probeStatus();
		const view = bridgeProbe(bridge);
		expect(view).toMatchObject({
			state: native.state,
			nonce: native.nonce,
			hash: native.hash,
			issuedAt: native.issuedAt,
			expiresAt: native.expiresAt,
		});
		expect(Object.keys(view ?? {})).toEqual(
			expect.arrayContaining(["state", "nonce", "hash", "issuedAt", "expiresAt"]),
		);

		const cleared = await bridge.action("probe-clear");
		expect(cleared.ok).toBe(true);
		expect(bridgeProbe(bridge)).toEqual({ state: "idle" });
	});

	it("marks the probe echoed from the pi-extension turn_end hook", () => {
		const harness = setupExtension();
		const { nonce } = harness.service.newProbe();
		harness.fire("session_start");
		harness.fire("before_agent_start", { systemPrompt: "BASE" });

		const result = harness.fire("turn_end", {
			message: {
				role: "assistant",
				content: [{ type: "text", text: `已交付。\n\n校验码：${nonce}` }],
				stopReason: "stop",
			},
			messageEntryId: "m-probe",
			entries: [{ type: "message", id: "m-probe" }],
			toolResults: [],
		});
		expect(result).toBeUndefined();
		const echoed = harness.service.probeStatus();
		expect(echoed.state).toBe("echoed");
		expect(typeof echoed.echoedAt).toBe("number");
		expect(
			harness.service.store.readAudit(200).filter((record) => record.action === "probe-echo"),
		).toHaveLength(1);
	});
});
