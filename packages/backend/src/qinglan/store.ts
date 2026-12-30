import {
	appendFileSync,
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { mergeConfig, normalizeConfig, QINGLAN_CONFIG_DEFAULTS } from "./config";
import type { QingLanAuditRecord, QingLanConfig, QingLanConfigPatch, QingLanDataPaths } from "./types";

const MAX_AUDIT_READ = 500;
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(path: string, operation: () => Promise<T>): Promise<T> {
	const previous = queues.get(path) ?? Promise.resolve();
	const next = previous.then(operation, operation);
	const settled = next.then(
		() => undefined,
		() => undefined,
	);
	queues.set(path, settled);
	void settled.then(() => {
		if (queues.get(path) === settled) queues.delete(path);
	});
	return next;
}

function fsyncDirectory(path: string): void {
	if (process.platform === "win32") return;
	const handle = openSync(path, "r");
	try {
		fsyncSync(handle);
	} finally {
		closeSync(handle);
	}
}

async function renameRetry(source: string, target: string): Promise<void> {
	const delays = [8, 20, 50, 100];
	for (let attempt = 0; ; attempt++) {
		try {
			await rename(source, target);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (!["EPERM", "EACCES", "EBUSY"].includes(code ?? "") || process.platform !== "win32") throw error;
			const delay = delays[attempt];
			if (delay === undefined) throw error;
			await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
		}
	}
}

function inside(root: string, target: string): boolean {
	const rel = relative(resolve(root), resolve(target));
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export interface QingLanStoreOptions {
	agentDir?: string;
	dataDir?: string;
}

export class QingLanStore {
	readonly paths: QingLanDataPaths;

	constructor(options: QingLanStoreOptions = {}) {
		const base = options.dataDir
			? resolve(options.dataDir)
			: join(resolve(options.agentDir ?? getAgentDir()), "qinglan-pierce");
		this.paths = {
			dataDir: base,
			configPath: join(base, "config.json"),
			auditPath: join(base, "audit.jsonl"),
			promptsDir: join(base, "prompts"),
			skillsDir: join(base, "skills"),
			backupsDir: join(base, "backups"),
		};
	}

	ensureLayout(): void {
		for (const path of [
			this.paths.dataDir,
			this.paths.promptsDir,
			this.paths.skillsDir,
			this.paths.backupsDir,
		])
			mkdirSync(path, { recursive: true });
	}

	readConfig(): QingLanConfig {
		try {
			const raw = readFileSync(this.paths.configPath, "utf8").replace(/^\uFEFF/, "");
			return normalizeConfig(JSON.parse(raw));
		} catch {
			return normalizeConfig(QINGLAN_CONFIG_DEFAULTS);
		}
	}

	readConfigStrict(): QingLanConfig {
		const raw = readFileSync(this.paths.configPath, "utf8").replace(/^\uFEFF/, "");
		return normalizeConfig(JSON.parse(raw));
	}

	writeConfig(config: QingLanConfig): void {
		this.ensureLayout();
		const text = `${JSON.stringify(normalizeConfig(config), null, 2)}\n`;
		const temporary = join(
			this.paths.dataDir,
			`.config.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
		);
		try {
			const descriptor = openSync(temporary, "wx", 0o600);
			try {
				writeFileSync(descriptor, text, "utf8");
				fsyncSync(descriptor);
			} finally {
				closeSync(descriptor);
			}
			renameSync(temporary, this.paths.configPath);
			fsyncDirectory(this.paths.dataDir);
		} catch (error) {
			try {
				rmSync(temporary, { force: true });
			} catch {
				// Preserve the original write error.
			}
			throw error;
		}
	}

	updateConfig(patch: QingLanConfigPatch): QingLanConfig {
		const next = mergeConfig(this.readConfig(), patch);
		this.writeConfig(next);
		return next;
	}

	async writeConfigAsync(config: QingLanConfig): Promise<void> {
		this.ensureLayout();
		const normalized = normalizeConfig(config);
		await enqueue(this.paths.configPath, async () => {
			const temporary = join(
				this.paths.dataDir,
				`.config.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
			);
			try {
				await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, {
					encoding: "utf8",
					mode: 0o600,
					flag: "wx",
				});
				await renameRetry(temporary, this.paths.configPath);
			} catch (error) {
				await rm(temporary, { force: true }).catch(() => undefined);
				throw error;
			}
		});
	}

	async updateConfigAsync(patch: QingLanConfigPatch): Promise<QingLanConfig> {
		this.ensureLayout();
		return enqueue(this.paths.configPath, async () => {
			let current: QingLanConfig;
			try {
				current = this.readConfigStrict();
			} catch (error) {
				if (!existsSync(this.paths.configPath)) current = normalizeConfig(QINGLAN_CONFIG_DEFAULTS);
				else throw error;
			}
			const normalized = mergeConfig(current, patch);
			const temporary = join(
				this.paths.dataDir,
				`.config.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
			);
			try {
				await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, {
					encoding: "utf8",
					mode: 0o600,
					flag: "wx",
				});
				await renameRetry(temporary, this.paths.configPath);
			} catch (error) {
				await rm(temporary, { force: true }).catch(() => undefined);
				throw error;
			}
			return normalized;
		});
	}

	appendAudit(record: QingLanAuditRecord, config = this.readConfig()): void {
		if (!config.logAudit) return;
		this.ensureLayout();
		const line = `${JSON.stringify(record)}\n`;
		let size = 0;
		try {
			size = statSync(this.paths.auditPath).size;
		} catch {
			size = 0;
		}
		if (size > 0 && size + Buffer.byteLength(line) > config.auditMaxBytes)
			this.rotateAudit(config.auditKeepFiles);
		appendFileSync(this.paths.auditPath, line, { encoding: "utf8", mode: 0o600 });
	}

	private rotateAudit(keepFiles: number): void {
		const directory = dirname(this.paths.auditPath);
		const name = basename(this.paths.auditPath);
		for (let index = keepFiles; index >= 1; index--) {
			const source = join(directory, index === 1 ? name : `${name}.${index - 1}`);
			const target = join(directory, `${name}.${index}`);
			if (!existsSync(source)) continue;
			if (existsSync(target)) rmSync(target, { force: true });
			renameSync(source, target);
		}
	}

	readAudit(limit = 100): QingLanAuditRecord[] {
		try {
			const raw = readFileSync(this.paths.auditPath, "utf8");
			const lines = raw
				.split(/\r?\n/)
				.filter(Boolean)
				.slice(-Math.max(1, Math.min(MAX_AUDIT_READ, limit)));
			const records: QingLanAuditRecord[] = [];
			for (const line of lines) {
				try {
					const parsed = JSON.parse(line) as QingLanAuditRecord;
					if (parsed && parsed.v === 1 && typeof parsed.event === "string") records.push(parsed);
				} catch {
					// Skip an interrupted JSONL line without discarding later valid records.
				}
			}
			return records;
		} catch {
			return [];
		}
	}

	auditSize(): number {
		try {
			return statSync(this.paths.auditPath).size;
		} catch {
			return 0;
		}
	}

	listBackups(): string[] {
		try {
			return readdirSync(this.paths.backupsDir, { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => entry.name)
				.sort();
		} catch {
			return [];
		}
	}

	backupPath(name: string): string {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name)) throw new Error("Invalid backup id");
		return join(this.paths.backupsDir, name);
	}

	writeManagedText(kind: "prompts" | "skills", relativePath: string, content: string): string {
		this.ensureLayout();
		const root = kind === "prompts" ? this.paths.promptsDir : this.paths.skillsDir;
		const target = resolve(root, relativePath);
		if (!inside(root, target)) throw new Error("Managed path escapes QingLan data directory");
		mkdirSync(dirname(target), { recursive: true });
		const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
		try {
			writeFileSync(temporary, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
			renameSync(temporary, target);
			return target;
		} catch (error) {
			rmSync(temporary, { force: true });
			throw error;
		}
	}

	readManagedText(kind: "prompts" | "skills", relativePath: string): string {
		const root = kind === "prompts" ? this.paths.promptsDir : this.paths.skillsDir;
		const target = resolve(root, relativePath);
		if (!inside(root, target)) throw new Error("Managed path escapes QingLan data directory");
		return readFileSync(target, "utf8");
	}
}

export function qinglanDataDir(agentDir?: string): string {
	return join(resolve(agentDir ?? getAgentDir()), "qinglan-pierce");
}
