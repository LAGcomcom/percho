// @vitest-environment happy-dom
import type { ArtexPlatform } from "@percho/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initArtexNavigation, useArtexNavigation } from "../../stores/artex-navigation";
import { claimActivation } from "../../stores/session-navigation";
import { ArtexPage } from "./ArtexPage";
import type { ArtexClient } from "./client";

const PLATFORMS: ArtexPlatform[] = [
	{
		id: "p1",
		name: "生产 ARTEX",
		baseUrl: "http://prod.test:8787",
		group: "红队",
		tags: ["prod"],
		enabled: true,
		tokenMode: "inline",
		tokenConfigured: true,
		createdAt: "2026-12-28T00:00:00.000Z",
		updatedAt: "2026-12-28T00:00:00.000Z",
		lastHealth: { ok: true, checkedAt: "2026-12-28T00:00:00.000Z", version: "0.1.2", latencyMs: 12 },
	},
	{
		id: "p2",
		name: "测试 ARTEX",
		baseUrl: "http://test.test:8787",
		tags: [],
		enabled: false,
		tokenMode: "file",
		tokenConfigured: true,
		tokenFilePath: "D:\\artex\\keys\\agent.token",
		createdAt: "2026-12-28T00:00:00.000Z",
		updatedAt: "2026-12-28T00:00:00.000Z",
	},
];

function makeClient(
	platforms: ArtexPlatform[] = PLATFORMS,
): ArtexClient & { listPlatforms: ReturnType<typeof vi.fn> } {
	const listPlatforms = vi.fn(async () => platforms);
	const client: ArtexClient = {
		listPlatforms,
		savePlatform: vi.fn(),
		deletePlatform: vi.fn(),
		testPlatform: vi.fn(),
		refreshPlatform: vi.fn(),
		platformDetail: vi.fn(async (request) => ({ ok: true, section: request.section, data: {} })),
		importPlatforms: vi.fn(),
	};
	return Object.assign(client, { listPlatforms });
}

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	useArtexNavigation.setState({ open: false });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

it("打开页面即读取平台列表并渲染平台卡片", async () => {
	const client = makeClient();
	const host = document.createElement("div");
	const root = createRoot(host);
	await act(async () => root.render(<ArtexPage client={client} />));
	expect(client.listPlatforms).toHaveBeenCalledTimes(1);
	await act(async () => Promise.resolve());
	expect(host.textContent).toContain("生产 ARTEX");
	expect(host.textContent).toContain("测试 ARTEX");
	expect(host.textContent).toContain("http://prod.test:8787");
	expect(host.textContent).toContain("在线");
	expect(host.textContent).toContain("已停用");
	await act(async () => root.unmount());
});

it("空列表显示添加引导", async () => {
	const client = makeClient([]);
	const host = document.createElement("div");
	const root = createRoot(host);
	await act(async () => root.render(<ArtexPage client={client} />));
	await act(async () => Promise.resolve());
	expect(host.textContent).toContain("还没有 ARTEX 平台");
	await act(async () => root.unmount());
});

it("自己打开的页面不会被自己的令牌关掉，但别的导航会关掉它", async () => {
	const dispose = initArtexNavigation();
	try {
		await act(async () => useArtexNavigation.getState().openPage());
		await act(async () => Promise.resolve());
		expect(useArtexNavigation.getState().open).toBe(true);
		await act(async () => {
			claimActivation();
		});
		expect(useArtexNavigation.getState().open).toBe(false);
	} finally {
		dispose();
	}
});
