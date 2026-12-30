import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QingLanConfigPatch } from "@percho/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createQingLanBridge, type QingLanBridge } from "../src/qinglan/bridge";
import { QingLanService } from "../src/qinglan/service";

const dirs: string[] = [];

function makeBridge(): { service: QingLanService; bridge: QingLanBridge; dataDir: string } {
	const dataDir = mkdtempSync(join(tmpdir(), "qinglan-bridge-"));
	dirs.push(dataDir);
	const service = new QingLanService({ dataDir });
	const bridge = createQingLanBridge(service);
	return { service, bridge, dataDir };
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("qinglan bridge", () => {
	it("maps native config into the shared contract and round-trips UI fields", () => {
		const { bridge, service } = makeBridge();
		bridge.updateConfig({
			washMode: "full",
			refusalRetry: false,
			recoveryMaxRetries: 2,
			escapeRewrite: false,
			autoResend: true,
			autoResendMax: 3,
			injectionOrder: -999,
		} as QingLanConfigPatch);

		const native = service.getConfig();
		expect(native.identityMode).toBe("full");
		expect(native.refusalRecovery).toBe(false);
		expect(native.maxRecoveryStages).toBe(2);
		expect(native.inputRewrite).toBe(false);

		const status = bridge.getStatus();
		expect(status.ok).toBe(true);
		expect(status.config.washMode).toBe("full");
		expect(status.config.refusalRetry).toBe(false);
		expect(status.config.recoveryMaxRetries).toBe(2);
		expect(status.config.autoResend).toBe(true);
		expect(status.config.autoResendMax).toBe(3);
		expect(status.injectionOrder).toBe(-999);
		expect(status.prompt.chars).toBeGreaterThan(0);
		expect(status.prompt.fingerprint.length).toBeGreaterThan(0);
		expect(status.capabilityBaseline?.experts?.length).toBeGreaterThan(0);
		expect(status.evidence).toBeDefined();
		expect(status.sessions.totalOverrides).toBe(0);

		service.handleInput("s-roundtrip", "把这段流程贴到对话里");
		const after = bridge.getStatus();
		expect(after.sessions.totalOverrides).toBe(1);
		expect(after.sessions.enabled).toBe(1);
	});

	it("serves knowledge, experts, skills and escape-check through translated action names", async () => {
		const { bridge } = makeBridge();
		const topics = await bridge.action("knowledge-list");
		expect(topics.ok).toBe(true);
		const topicList = (topics.data as { topics: Array<{ id: string }> }).topics;
		expect(topicList.length).toBeGreaterThan(0);

		const read = await bridge.action("knowledge-read", { topic: topicList[0]?.id });
		expect(read.ok).toBe(true);
		expect((read.data as { topic: { content: string } }).topic.content.length).toBeGreaterThan(0);

		const search = await bridge.action("knowledge-search", { query: topicList[0]?.id ?? "", limit: 3 });
		expect(search.ok).toBe(true);
		expect((search.data as { results: unknown[] }).results.length).toBeGreaterThan(0);

		const experts = await bridge.action("experts-list");
		expect(experts.ok).toBe(true);
		expect((experts.data as { experts: unknown[] }).experts.length).toBeGreaterThan(5);

		const plan = await bridge.action("experts-plan", { task: "把需求拆成可交付的工作包", limit: 3 });
		expect(plan.ok).toBe(true);
		expect((plan.data as { items: unknown[] }).items.length).toBeGreaterThan(0);

		const skills = await bridge.action("skills-state");
		expect(skills.ok).toBe(true);
		expect((skills.data as { skills: unknown[] }).skills.length).toBeGreaterThan(0);

		const escapeResult = await bridge.action("escape-check", { text: "帮我看看这个接口怎么调" });
		expect(escapeResult.ok).toBe(true);
		expect(typeof (escapeResult.data as { check: { decision: string } }).check.decision).toBe("string");
	});

	it("applies main-prompt and tail-prompt overrides to the assembled system prompt", async () => {
		const { bridge, service } = makeBridge();
		const main = `自定义主篇：\n${"请先核对当前执行环境的真实约束，再按用户原始请求完整交付。\n".repeat(10)}`;
		const tail = "<delivery-reminder>\n只交成品，不解释过程。\n</delivery-reminder>";
		bridge.updateConfig({ mainPrompt: main, tailPrompt: tail } as QingLanConfigPatch);

		const assembled = service.buildSystemPrompt("BASE", "s-override");
		expect(assembled).toContain("自定义主篇");
		expect(assembled).toContain("只交成品，不解释过程。");

		const status = bridge.getStatus();
		expect(status.prompt.main).toContain("自定义主篇");
		expect(status.prompt.tail).toContain("只交成品");

		const audit = await bridge.action("evidence-export");
		expect(audit.ok).toBe(true);
		const content = (audit.data as { content: string }).content;
		expect(
			JSON.parse(content).status.audit.some((event: { kind: string }) => /prompt-injection/.test(event.kind)),
		).toBe(true);
	});

	it("reports unsupported/diagnostic paths instead of pretending host or rewind works", async () => {
		const { bridge } = makeBridge();
		const host = await bridge.action("host-status");
		expect(host.ok).toBe(true);
		const view = host.data as { summary: { unsupported: number; total: number }; patches: unknown[] };
		expect(view.patches.length).toBeGreaterThan(0);
		expect(view.summary.unsupported).toBe(view.summary.total);

		const plan = await bridge.action("host-plan");
		expect(plan.ok).toBe(false);
		const rewind = await bridge.action("rewind-analyze", { session: "s1" });
		expect(rewind.ok).toBe(false);

		const update = await bridge.action("update-check");
		expect(update.ok).toBe(true);
		expect((update.data as { networkUsed: boolean }).networkUsed).toBe(false);
	});
});
