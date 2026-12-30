import { createHash, randomBytes } from "node:crypto";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HostPatchAdapter } from "./host-compat";
import type { QingLanBackupRecord } from "./types";

/**
 * Real filesystem adapter for the host patch surface.
 *
 * `root` is a "host AI scope" directory: the directory that holds the host
 * packages (dsh-system-prompt, dsh-tool-fs, ...). That is either a flat
 * directory with dsh-* package folders, or an npm scope directory such as
 * `<host>/node_modules/@deepseek-ai` whose children are the same `dsh-*`
 * folders.
 *
 * Logical targets from HOST_PATCHES (e.g. "dsh-system-prompt/lib/index.js")
 * are joined onto `root`; absolute targets are used verbatim. Targets that
 * escape `root` or do not resolve to an existing regular file are rejected
 * by returning `undefined`, which QingLanHostCompat reports as unsupported.
 */

export interface HostFsAdapterOptions {
	/** Host AI scope directory (holds the dsh-* packages). */
	root: string;
	/** Adapter name reported through QingLanHostSummary.adapter. */
	name?: string;
}

export interface HostFsBackupInput {
	backupDir: string;
	patchIds: string[];
	files: Array<{ target: string; text: string }>;
}

/** Default adapter name shown in QingLanHostSummary.adapter. */
export const DEFAULT_HOST_FS_ADAPTER_NAME = "host-fs";
/** Subdirectory (under backupDir) that holds host patch backups. */
export const HOST_BACKUP_SUBDIR = "host-backups";
/** Name of the manifest file written next to the backed-up contents. */
export const HOST_BACKUP_RECORD_FILE = "record.json";
/** Environment variable that points at the host AI scope directory. */
export const QINGLAN_HOST_ROOT_ENV = "QINGLAN_HOST_ROOT";

const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY", "EEXIST"]);
const RENAME_RETRY_DELAYS_MS = [8, 20, 50, 120];
const TMP_SUFFIX = "qinglan-tmp";
/** `dsh-*` folder names that mark a directory as the host scope. */
const HOST_SCOPE_ANCHORS = ["dsh-system-prompt", "dsh-tool-fs", "dsh-llm"] as const;
const MIN_HOST_SCOPE_PACKAGES = 3;

function sha256Hex(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

function hasAsarSegment(path: string): boolean {
	return resolve(path)
		.split(sep)
		.some((segment) => segment.toLowerCase().endsWith(".asar"));
}

/**
 * Lexical containment check: true only when `candidate` is strictly inside
 * `root` (same-drive, not equal, no `..` escape).
 */
function isInside(root: string, candidate: string): boolean {
	const rel = relative(resolve(root), resolve(candidate));
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function normalizeRoot(root: string): string {
	const resolved = resolve(root);
	try {
		return realpathSync(resolved);
	} catch {
		return resolved;
	}
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

function isDirectorySync(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/**
 * A symlink inside root may point outside of it; reject such targets so the
 * adapter never reads/writes through a link that leaves the host scope.
 */
async function leavesRootThroughLink(root: string, candidate: string): Promise<boolean> {
	try {
		const real = await realpath(candidate);
		return !isInside(root, real);
	} catch {
		// Missing target: no link to follow; existence is checked separately.
		return false;
	}
}

async function renameOver(source: string, target: string): Promise<void> {
	for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
		try {
			await rename(source, target);
			return;
		} catch (error) {
			const code = errorCode(error) ?? "";
			if (!TRANSIENT_RENAME_CODES.has(code) || process.platform !== "win32") throw error;
			const delay = RENAME_RETRY_DELAYS_MS[attempt];
			if (delay !== undefined) await new Promise((done) => setTimeout(done, delay));
		}
	}
	// Windows keeps refusing to rename onto an existing file in some states
	// (open handles, read-only attribute): drop the target, then rename again.
	await rm(target, { force: true });
	await rename(source, target);
}

/**
 * Write a UTF-8 file by staging a sibling temp file and renaming it over the
 * target. The temp file is always cleaned up on failure.
 */
export async function writeFileAtomic(target: string, text: string): Promise<void> {
	const directory = dirname(target);
	const tempPath = join(directory, `.${basename(target)}.${randomBytes(6).toString("hex")}.${TMP_SUFFIX}`);
	try {
		await writeFile(tempPath, text, "utf8");
		await renameOver(tempPath, target);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

function sanitizeSegment(value: string): string {
	const cleaned = value
		.replace(/[^A-Za-z0-9._-]+/g, "_")
		.replace(/^\.+/, "")
		.replace(/\.+$/g, "")
		.slice(0, 48);
	return cleaned.length > 0 ? cleaned : "target";
}

function backupFileName(index: number, target: string, sha256: string): string {
	const targetHash = createHash("sha256").update(target).digest("hex").slice(0, 12);
	const contentHash = sha256.slice(0, 8);
	const base = sanitizeSegment(basename(target));
	return `${String(index).padStart(4, "0")}-${targetHash}-${contentHash}-${base}.bak`;
}

function makeBackupId(now: Date): string {
	return `host-${now.getTime().toString(36)}-${randomBytes(4).toString("hex")}`;
}

export class HostFsAdapter implements HostPatchAdapter {
	readonly name: string;
	/** Normalized (realpath when possible) host AI scope directory. */
	readonly root: string;

	constructor(options: HostFsAdapterOptions) {
		if (typeof options.root !== "string" || options.root.trim() === "") {
			throw new Error("qinglan host fs adapter: options.root is required");
		}
		this.root = normalizeRoot(options.root);
		this.name = options.name?.trim() ? options.name : DEFAULT_HOST_FS_ADAPTER_NAME;
	}

	async resolveTarget(target: string): Promise<string | undefined> {
		if (typeof target !== "string" || target.trim() === "") return undefined;
		if (isAbsolute(target)) {
			const absolute = resolve(target);
			return (await isFile(absolute)) ? absolute : undefined;
		}
		const candidate = resolve(this.root, target);
		if (!isInside(this.root, candidate)) return undefined;
		if (!(await isFile(candidate))) return undefined;
		if (await leavesRootThroughLink(this.root, candidate)) return undefined;
		return candidate;
	}

	async readText(path: string): Promise<string> {
		return readFile(path, "utf8");
	}

	async writeTextAtomic(path: string, text: string): Promise<void> {
		await writeFileAtomic(path, text);
	}

	async createBackup(input: HostFsBackupInput): Promise<QingLanBackupRecord> {
		const now = new Date();
		const id = makeBackupId(now);
		const recordDir = join(resolve(input.backupDir), HOST_BACKUP_SUBDIR, id);
		const filesDir = join(recordDir, "files");
		await mkdir(filesDir, { recursive: true });
		const files: QingLanBackupRecord["files"] = [];
		for (const [index, file] of input.files.entries()) {
			const sha256 = sha256Hex(file.text);
			const backupPath = join(filesDir, backupFileName(index, file.target, sha256));
			await writeFileAtomic(backupPath, file.text);
			files.push({ target: file.target, backupPath, sha256 });
		}
		const record: QingLanBackupRecord = {
			id,
			createdAt: now.toISOString(),
			patchIds: [...input.patchIds],
			files,
		};
		await writeFileAtomic(join(recordDir, HOST_BACKUP_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
		return record;
	}

	async restoreBackup(record: QingLanBackupRecord): Promise<void> {
		// Validate and read every backup first: a missing/corrupt copy aborts
		// before any target is touched.
		const plans: Array<{ target: string; text: string }> = [];
		for (const file of record.files) {
			if (!file.backupPath) {
				throw new Error(
					`qinglan host restore: backup record ${record.id} has no backupPath for ${file.target}`,
				);
			}
			let text: string;
			try {
				text = await readFile(file.backupPath, "utf8");
			} catch (error) {
				throw new Error(`qinglan host restore: backup file missing for ${file.target}: ${file.backupPath}`, {
					cause: error,
				});
			}
			if (file.sha256 && sha256Hex(text) !== file.sha256) {
				throw new Error(
					`qinglan host restore: backup content sha256 mismatch for ${file.target}: ${file.backupPath}`,
				);
			}
			plans.push({ target: file.target, text });
		}
		for (const plan of plans) await writeFileAtomic(plan.target, plan.text);
	}
}

export function createHostFsAdapter(options: HostFsAdapterOptions): HostPatchAdapter {
	return new HostFsAdapter(options);
}

function isHostScope(dir: string): boolean {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return false;
	}
	const packages = entries.filter(
		(entry) => /^dsh-[a-z0-9]/i.test(entry) && isDirectorySync(join(dir, entry)),
	);
	if (packages.includes("dsh-system-prompt")) return true;
	return packages.length >= MIN_HOST_SCOPE_PACKAGES;
}

/** Probe a directory as a scope dir, `dir/node_modules`, or a `_` npm scope dir. */
function resolveHostScope(dir: string): string | undefined {
	const probes = [dir, join(dir, "node_modules"), join(dir, "node_modules", "@deepseek-ai")];
	for (const probe of probes) {
		if (isHostScope(probe)) return resolve(probe);
	}
	return undefined;
}

function derivedHostRootCandidates(): string[] {
	const out: string[] = [];
	const push = (path: string | undefined) => {
		if (path && !hasAsarSegment(path)) out.push(path);
	};
	// DSH_INSTALL_DIR = <...>/node_modules/@deepseek-ai/dsh (often inside app.asar).
	const installDir = process.env.DSH_INSTALL_DIR;
	if (installDir) {
		push(dirname(installDir));
		const segments = resolve(installDir).split(sep);
		const asarIndex = segments.indexOf("app.asar");
		if (asarIndex > 0) {
			// Electron unpacked sibling: resources/app/dsh/node_modules/@deepseek-ai
			const unpacked = [...segments.slice(0, asarIndex), "app", ...segments.slice(asarIndex + 1)];
			push(dirname(unpacked.join(sep)));
		}
	}
	const exeDir = dirname(process.execPath);
	push(join(exeDir, "resources", "app", "dsh", "node_modules", "@deepseek-ai"));
	push(join(exeDir, "node_modules", "@deepseek-ai"));
	push(join(exeDir, "..", "lib", "node_modules", "@deepseek-ai"));
	const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
	push(join(home, "host"));
	push(join(home, "host", "node_modules", "@deepseek-ai"));
	return out;
}

/**
 * Locate the host AI scope directory. Order: QINGLAN_HOST_ROOT, explicit
 * candidates, then locations derived from the running process (DSH install
 * dir / executable dir / home directory). Paths inside app.asar are skipped
 * on purpose: they are read-only archives, so patches could never be written.
 */
export function detectHostRoot(candidates: readonly string[] = []): string | undefined {
	const probes: Array<string | undefined> = [
		process.env[QINGLAN_HOST_ROOT_ENV],
		...candidates,
		...derivedHostRootCandidates(),
	];
	const seen = new Set<string>();
	for (const probe of probes) {
		if (!probe || probe.trim() === "") continue;
		const resolved = resolve(probe);
		if (seen.has(resolved) || hasAsarSegment(resolved)) continue;
		seen.add(resolved);
		const hit = resolveHostScope(resolved);
		if (hit) return hit;
	}
	return undefined;
}

/** Known host package folder names used as scope anchors (for diagnostics). */
export const HOST_SCOPE_PROBE_PACKAGES: readonly string[] = [...HOST_SCOPE_ANCHORS];
