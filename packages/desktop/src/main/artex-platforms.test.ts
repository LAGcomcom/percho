import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ dir: "" }));
vi.mock("electron", () => ({
	app: { getPath: () => env.dir },
	safeStorage: {
		isEncryptionAvailable: () => true,
		encryptString: (value: string) => Buffer.from(`enc:${value}`, "utf8"),
		decryptString: (value: Buffer) => value.toString("utf8").replace(/^enc:/, ""),
	},
}));

import { ArtexPlatformStore } from "./artex-platforms";

let root = "";
let storePath = "";
const stores: ArtexPlatformStore[] = [];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "percho-artex-"));
	env.dir = root;
	storePath = join(root, "artex-platforms.json");
});

afterAll(() => {
	for (const store of stores.splice(0)) void store;
	rmSync(root, { recursive: true, force: true });
});

function makeStore(): ArtexPlatformStore {
	const store = new ArtexPlatformStore(storePath);
	stores.push(store);
	return store;
}

describe("ARTEX 平台仓库（主进程）", () => {
	it("保存 inline 令牌后磁盘上只有密文，视图脱敏，运行时能解密", async () => {
		const store = makeStore();
		const saved = await store.save({
			platform: {
				name: "生产 ARTEX",
				baseUrl: "http://127.0.0.1:8787/",
				group: "红队",
				tags: ["prod", "内网"],
				token: { mode: "inline", value: "super-secret-token" },
			},
		});
		expect(saved.id).toBeTruthy();
		expect(saved.baseUrl).toBe("http://127.0.0.1:8787");
		expect(saved.tokenConfigured).toBe(true);
		expect(saved.tokenMode).toBe("inline");
		expect(JSON.stringify(saved)).not.toContain("super-secret-token");
		const raw = readFileSync(storePath, "utf8");
		expect(raw).not.toContain("super-secret-token");
		expect(raw).toContain(Buffer.from("enc:super-secret-token", "utf8").toString("base64"));
		const runtime = await store.runtimePlatforms();
		expect(runtime).toHaveLength(1);
		expect(runtime[0]!.token).toBe("super-secret-token");
	});

	it("名字重复（忽略大小写）被拒绝；编辑保留令牌", async () => {
		const store = makeStore();
		const saved = await store.save({
			platform: { name: "Prod", baseUrl: "http://a.test:8787", token: { mode: "inline", value: "tok-1" } },
		});
		await expect(
			store.save({
				platform: { name: "prod", baseUrl: "http://b.test:8787", token: { mode: "inline", value: "tok-2" } },
			}),
		).rejects.toThrow(/已存在/);
		const updated = await store.save({
			id: saved.id,
			platform: {
				name: "Prod 改",
				baseUrl: "http://a.test:8788",
				tags: ["x"],
				token: { mode: "keep" },
			},
		});
		expect(updated.name).toBe("Prod 改");
		expect(updated.tokenConfigured).toBe(true);
		expect((await store.runtimePlatforms())[0]!.token).toBe("tok-1");
	});

	it("文件令牌模式：运行时读取文件，删除文件后 health 失败但配置仍在", async () => {
		const store = makeStore();
		const tokenFile = join(root, "agent.token");
		writeFileSync(tokenFile, "file-token-123\n", "utf8");
		const saved = await store.save({
			platform: {
				name: "文件令牌",
				baseUrl: "http://f.test:8787",
				token: { mode: "file", path: tokenFile },
			},
		});
		expect(saved.tokenMode).toBe("file");
		expect(saved.tokenFilePath).toBe(tokenFile);
		expect((await store.runtimePlatforms())[0]!.token).toBe("file-token-123");
		const health = await store.test({ id: saved.id });
		expect(health.ok).toBe(false);
		expect(health.health.error).toBeTruthy();
	});

	it("测试连接成功时记录 lastHealth 并返回平台视图", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(JSON.stringify({ ok: true, actor: "launcher-agent", version: "0.1.2" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		vi.stubGlobal("fetch", fetchImpl);
		const store = makeStore();
		const saved = await store.save({
			platform: { name: "在线", baseUrl: "http://online.test:8787", token: { mode: "inline", value: "tok" } },
		});
		const result = await store.test({ id: saved.id });
		expect(result.ok).toBe(true);
		expect(result.health.version).toBe("0.1.2");
		expect(result.platform?.lastHealth?.ok).toBe(true);
		vi.unstubAllGlobals();
	});

	it("删除与导入（skip / overwrite）计数正确", async () => {
		const store = makeStore();
		await store.save({
			platform: { name: "已有", baseUrl: "http://a.test:8787", token: { mode: "inline", value: "t1" } },
		});
		const skipped = await store.importPlatforms({
			mode: "skip",
			platforms: [
				{ name: "已有", baseUrl: "http://changed.test:8787", token: { mode: "inline", value: "t2" } },
				{ name: "新增", baseUrl: "http://b.test:8787", token: { mode: "inline", value: "t3" } },
			],
		});
		expect(skipped).toMatchObject({ imported: 1, updated: 0, skipped: 1 });
		const overwritten = await store.importPlatforms({
			mode: "overwrite",
			platforms: [
				{ name: "已有", baseUrl: "http://changed.test:8787", token: { mode: "inline", value: "t2" } },
			],
		});
		expect(overwritten).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
		const list = await store.list();
		const updated = list.find((item) => item.name === "已有");
		expect(updated?.baseUrl).toBe("http://changed.test:8787");
		expect(await store.delete(updated!.id)).toBe(true);
		expect(await store.delete(updated!.id)).toBe(false);
	});
});
