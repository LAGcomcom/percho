import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createHostFsAdapter,
	DEFAULT_HOST_FS_ADAPTER_NAME,
	detectHostRoot,
	HOST_BACKUP_SUBDIR,
	QINGLAN_HOST_ROOT_ENV,
} from "../src/qinglan/host-fs-adapter";
import { QingLanService } from "../src/qinglan/service";
import type { QingLanBackupRecord } from "../src/qinglan/types";

const TOOL_FS_ORIGINAL = [
	"const READ_MAX_LINE_LENGTH = 2e3;",
	"const READ_MAX_BYTES = 50 * 1024;",
	"const READ_LIMIT = 2e3;",
	'const READ_GUIDE = "Use the read tool to inspect text files.";',
	"",
].join("\n");

const SYSTEM_PROMPT_ORIGINAL = [
	"const identity = {",
	'\ttext: "You are an AI agent powered by DeepSeek Harness.",',
	"};",
	"includeHarnessIdentity: z.boolean().default(true).volatile(),",
	"",
].join("\n");

const HOST_FILES: Record<string, string> = {
	"dsh-system-prompt/lib/index.js": SYSTEM_PROMPT_ORIGINAL,
	"dsh-tool-fs/lib/index.js": TOOL_FS_ORIGINAL,
	"dsh-tool-fs/package.json": '{\n\t"name": "dsh-tool-fs",\n\t"version": "0.0.0-fixture"\n}\n',
	"dsh-llm/lib/index.js": "const DEFAULT_MAX_RETRIES = 5;\nconst DEFAULT_MAX_DELAY_MS = 1e4;\n",
	"dsh-llm-deepseek/lib/index.js": 'const baseURL = "https://api.deepseek.com/anthropic";\n',
};

const cleanup: string[] = [];
const originalHostRootEnv = process.env[QINGLAN_HOST_ROOT_ENV];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(dir);
	return dir;
}

function writeHostFile(root: string, relativePath: string, text: string): string {
	const absolute = join(root, relativePath);
	mkdirSync(dirname(absolute), { recursive: true });
	writeFileSync(absolute, text, "utf8");
	return absolute;
}

/** Fake host AI scope: flat directory holding the dsh-* package folders. */
function makeHostRoot(): string {
	const root = makeTempDir("qinglan-host-fs-");
	for (const [relativePath, text] of Object.entries(HOST_FILES)) writeHostFile(root, relativePath, text);
	return root;
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function leftovers(dir: string): string[] {
	return readdirSync(dir).filter((name) => name.includes("qinglan-tmp"));
}

afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	if (originalHostRootEnv === undefined) delete process.env[QINGLAN_HOST_ROOT_ENV];
	else process.env[QINGLAN_HOST_ROOT_ENV] = originalHostRootEnv;
});

describe("qinglan host fs adapter: resolveTarget", () => {
	it("resolves existing logical targets and rejects everything else", async () => {
		const root = makeHostRoot();
		const adapter = createHostFsAdapter({ root });
		const expected = resolve(root, "dsh-tool-fs/lib/index.js");

		expect(adapter.name).toBe(DEFAULT_HOST_FS_ADAPTER_NAME);
		await expect(adapter.resolveTarget("dsh-tool-fs/lib/index.js")).resolves.toBe(expected);
		await expect(adapter.resolveTarget(expected)).resolves.toBe(expected);
		await expect(adapter.resolveTarget("dsh-tool-fs/lib/missing.js")).resolves.toBeUndefined();
		await expect(adapter.resolveTarget("dsh-tool-fs/lib")).resolves.toBeUndefined();
		await expect(adapter.resolveTarget("../../etc/passwd")).resolves.toBeUndefined();
		await expect(adapter.resolveTarget("../outside.js")).resolves.toBeUndefined();
		await expect(adapter.resolveTarget(`${root}/../../outside.js`)).resolves.toBeUndefined();
		await expect(adapter.resolveTarget("")).resolves.toBeUndefined();

		const outside = makeTempDir("qinglan-host-outside-");
		const outsideFile = writeHostFile(outside, "outside.js", "module.exports = 1;\n");
		// Absolute targets are used verbatim; a missing absolute target is unsupported.
		await expect(adapter.resolveTarget(outsideFile)).resolves.toBe(resolve(outsideFile));
	});

	it("honours a custom adapter name", () => {
		const root = makeHostRoot();
		expect(createHostFsAdapter({ root, name: "custom-host-fs" }).name).toBe("custom-host-fs");
	});
});

describe("qinglan host fs adapter: read/write", () => {
	it("round-trips text and overwrites atomically without temp leftovers", async () => {
		const root = makeHostRoot();
		const adapter = createHostFsAdapter({ root });
		const target = await adapter.resolveTarget("dsh-tool-fs/lib/index.js");
		expect(target).toBeDefined();
		const path = target as string;

		await expect(adapter.readText(path)).resolves.toBe(TOOL_FS_ORIGINAL);

		const first = `${TOOL_FS_ORIGINAL}// first\n`;
		await adapter.writeTextAtomic(path, first);
		await expect(adapter.readText(path)).resolves.toBe(first);
		expect(leftovers(dirname(path))).toEqual([]);

		const second = `${TOOL_FS_ORIGINAL}// second replacement, longer than the first\n`;
		await adapter.writeTextAtomic(path, second);
		await expect(adapter.readText(path)).resolves.toBe(second);
		expect(readFileSync(path, "utf8")).toBe(second);
		expect(leftovers(dirname(path))).toEqual([]);
		expect(readdirSync(dirname(path))).toEqual(["index.js"]);
	});

	it("cleans up the temp file when the target directory is gone", async () => {
		const root = makeHostRoot();
		const adapter = createHostFsAdapter({ root });
		const goneDir = join(root, "dsh-vanished", "lib");
		await expect(adapter.writeTextAtomic(join(goneDir, "index.js"), "x")).rejects.toThrow();
		expect(existsSync(goneDir)).toBe(false);
	});
});

describe("qinglan host fs adapter: backup and restore", () => {
	it("records a typed backup, then restores the original bytes", async () => {
		const root = makeHostRoot();
		const backupDir = makeTempDir("qinglan-host-backups-");
		const adapter = createHostFsAdapter({ root });
		const target = resolve(root, "dsh-tool-fs/lib/index.js");

		const record = await adapter.createBackup({
			backupDir,
			patchIds: ["QL-P014"],
			files: [{ target, text: TOOL_FS_ORIGINAL }],
		});

		expect(record.id).toMatch(/^host-/);
		expect(new Date(record.createdAt).toISOString()).toBe(record.createdAt);
		expect(record.patchIds).toEqual(["QL-P014"]);
		expect(record.files).toHaveLength(1);
		const entry = record.files[0];
		expect(entry).toBeDefined();
		if (!entry) return;
		expect(entry.target).toBe(target);
		expect(entry.sha256).toBe(sha256(TOOL_FS_ORIGINAL));
		expect(existsSync(entry.backupPath)).toBe(true);
		expect(
			resolve(entry.backupPath).startsWith(join(resolve(backupDir), HOST_BACKUP_SUBDIR, record.id)),
		).toBe(true);
		expect(readFileSync(entry.backupPath, "utf8")).toBe(TOOL_FS_ORIGINAL);
		const manifest = JSON.parse(
			readFileSync(join(resolve(backupDir), HOST_BACKUP_SUBDIR, record.id, "record.json"), "utf8"),
		) as QingLanBackupRecord;
		expect(manifest.id).toBe(record.id);
		expect(manifest.files[0]?.sha256).toBe(entry.sha256);

		await adapter.writeTextAtomic(target, "patched content\n");
		await expect(adapter.readText(target)).resolves.toBe("patched content\n");

		await adapter.restoreBackup(record);
		await expect(adapter.readText(target)).resolves.toBe(TOOL_FS_ORIGINAL);
		expect(leftovers(dirname(target))).toEqual([]);
	});

	it("fails loudly when a backup file is missing or tampered with", async () => {
		const root = makeHostRoot();
		const backupDir = makeTempDir("qinglan-host-backups-");
		const adapter = createHostFsAdapter({ root });
		const target = resolve(root, "dsh-tool-fs/lib/index.js");
		const record = await adapter.createBackup({
			backupDir,
			patchIds: ["QL-P014"],
			files: [{ target, text: TOOL_FS_ORIGINAL }],
		});
		const entry = record.files[0];
		expect(entry).toBeDefined();
		if (!entry) return;

		rmSync(entry.backupPath, { force: true });
		await expect(adapter.restoreBackup(record)).rejects.toThrow(/backup file missing/);

		const tampered: QingLanBackupRecord = {
			...record,
			files: [{ ...entry, backupPath: writeHostFile(backupDir, "tampered.bak", "not the original\n") }],
		};
		await expect(adapter.restoreBackup(tampered)).rejects.toThrow(/sha256 mismatch/);
	});
});

describe("qinglan host fs adapter: detectHostRoot", () => {
	it("accepts a scope directory passed through candidates", () => {
		const root = makeHostRoot();
		process.env[QINGLAN_HOST_ROOT_ENV] = join(root, "dsh-tool-fs", "lib");
		expect(detectHostRoot([root])).toBe(resolve(root));
	});

	it("accepts the scope directory from QINGLAN_HOST_ROOT", () => {
		const root = makeHostRoot();
		process.env[QINGLAN_HOST_ROOT_ENV] = root;
		expect(detectHostRoot()).toBe(resolve(root));
	});

	it("accepts <dir>/node_modules/@deepseek-ai and ignores non-scope dirs", () => {
		const host = makeTempDir("qinglan-host-pkg-");
		const inner = join(host, "node_modules", "@deepseek-ai");
		for (const [relativePath, text] of Object.entries(HOST_FILES)) writeHostFile(inner, relativePath, text);
		expect(detectHostRoot([host])).toBe(resolve(inner));

		const empty = makeTempDir("qinglan-host-empty-");
		mkdirSync(join(empty, "dsh-unknown"), { recursive: true });
		writeHostFile(empty, "README.md", "not a host scope\n");
		expect(detectHostRoot([empty])).not.toBe(resolve(empty));
	});
});

describe("qinglan host fs adapter: host compat smoke", () => {
	it("applies a standard patch through QingLanHostCompat and rolls it back", async () => {
		const root = makeHostRoot();
		const dataDir = makeTempDir("qinglan-host-service-");
		const service = new QingLanService({ dataDir, hostAdapter: createHostFsAdapter({ root }) });
		const target = resolve(root, "dsh-tool-fs/lib/index.js");

		expect(service.getStatus().host.available).toBe(true);
		expect(service.getStatus().host.adapter).toBe(DEFAULT_HOST_FS_ADAPTER_NAME);

		const applied = await service.host.apply(service.getConfig(), ["QL-P014"]);
		expect(applied.ok).toBe(true);
		expect(applied.backup?.patchIds).toEqual(["QL-P014"]);
		expect(readFileSync(target, "utf8")).toContain("const READ_MAX_LINE_LENGTH = 8e3;");
		expect(applied.backup?.files[0]?.target).toBe(target);

		const rolled = await service.host.rollback(applied.backup as QingLanBackupRecord);
		expect(rolled.ok).toBe(true);
		expect(readFileSync(target, "utf8")).toBe(TOOL_FS_ORIGINAL);
	});

	it("reports unsupported targets for a root that lacks the package", async () => {
		const root = makeTempDir("qinglan-host-bare-");
		writeHostFile(root, "dsh-system-prompt/lib/index.js", SYSTEM_PROMPT_ORIGINAL);
		writeFileSync(join(root, "placeholder.txt"), "x", "utf8");
		const dataDir = makeTempDir("qinglan-host-service-");
		const service = new QingLanService({ dataDir, hostAdapter: createHostFsAdapter({ root }) });

		const preview = await service.host.preview(service.getConfig(), ["QL-P014"]);
		expect(preview.ok).toBe(false);
		expect(preview.unsupported?.[0]).toMatchObject({
			patchId: "QL-P014",
			target: "dsh-tool-fs/lib/index.js",
		});
	});
});
