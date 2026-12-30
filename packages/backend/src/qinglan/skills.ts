import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { QingLanResources } from "./resources";
import type { QingLanSkillRecord } from "./types";
import { extractZipToDir, readZipEntries, ZIP_HARD_LIMITS } from "./zip-reader";

export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,40}$/;

interface SkillState {
	version: 1;
	enabled: Record<string, boolean>;
	imported: Record<
		string,
		{
			name: string;
			sha256: string;
			files: Record<string, string>;
			importedAt: string;
			filename: string;
		}
	>;
}

interface ParsedSkill {
	name: string;
	description: string;
	content: string;
}

interface InternalSkill extends QingLanSkillRecord {
	content: string;
	directory: string;
}

function sha256(value: Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function parseSkillDocument(input: Buffer | string): ParsedSkill {
	const text = (Buffer.isBuffer(input) ? input.toString("utf8") : input).replace(/^\uFEFF/, "");
	if (text.includes("\u0000")) throw new Error("SKILL.md contains NUL");
	const lines = text.split(/\r?\n/);
	if (lines[0]?.trim() !== "---") throw new Error("SKILL.md missing frontmatter");
	let end = -1;
	for (let index = 1; index < lines.length; index++) {
		if (lines[index]?.trim() === "---" || lines[index]?.trim() === "...") {
			end = index;
			break;
		}
	}
	if (end < 0) throw new Error("SKILL.md frontmatter is not closed");
	const fields: Record<string, string> = {};
	for (let index = 1; index < end; index++) {
		const line = lines[index] ?? "";
		if (!line.trim() || line.trim().startsWith("#")) continue;
		if (/^\s/u.test(line)) throw new Error("Nested skill frontmatter is unsupported");
		const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/u.exec(line);
		if (!match?.[1]) throw new Error("Invalid skill frontmatter line");
		const key = match[1];
		if (Object.hasOwn(fields, key)) throw new Error(`Duplicate skill field ${key}`);
		const raw = (match[2] ?? "").trim();
		if (raw === "|" || raw === ">" || raw === "|-" || raw === ">-")
			throw new Error("Multiline skill descriptions are unsupported");
		if (raw.startsWith('"')) {
			try {
				const value = JSON.parse(raw);
				fields[key] = typeof value === "string" ? value : "";
			} catch {
				throw new Error(`Invalid quoted field ${key}`);
			}
		} else if (raw.startsWith("'")) {
			if (!raw.endsWith("'")) throw new Error(`Unclosed field ${key}`);
			fields[key] = raw.slice(1, -1).replace(/''/g, "'");
		} else fields[key] = raw.replace(/\s+#.*$/u, "").trim();
	}
	if (!fields.name || !SKILL_NAME_PATTERN.test(fields.name)) throw new Error("Invalid skill name");
	const description = (fields.description ?? "").replace(/\s+/g, " ").trim();
	if (!description || description.length > 1000) throw new Error("Invalid skill description");
	const content = lines
		.slice(end + 1)
		.join("\n")
		.trim();
	if (!content) throw new Error("Skill body is empty");
	return { name: fields.name, description, content };
}

function defaultState(): SkillState {
	return { version: 1, enabled: {}, imported: {} };
}

function sanitizeState(raw: unknown): SkillState {
	const clean = defaultState();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
	const source = raw as Partial<SkillState>;
	for (const [name, enabled] of Object.entries(source.enabled ?? {})) {
		if (SKILL_NAME_PATTERN.test(name) && typeof enabled === "boolean") clean.enabled[name] = enabled;
	}
	for (const [name, value] of Object.entries(source.imported ?? {})) {
		if (!SKILL_NAME_PATTERN.test(name) || !value || typeof value !== "object") continue;
		if (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(value.sha256)) continue;
		const files: Record<string, string> = {};
		for (const [path, digest] of Object.entries(value.files ?? {})) {
			if (
				!path ||
				path.startsWith("/") ||
				path.includes("\\") ||
				path.split("/").some((part) => !part || part === "." || part === "..")
			)
				continue;
			if (typeof digest === "string" && /^[a-f0-9]{64}$/u.test(digest)) files[path] = digest;
		}
		clean.imported[name] = {
			name,
			sha256: value.sha256,
			files,
			importedAt: typeof value.importedAt === "string" ? value.importedAt : "",
			filename: typeof value.filename === "string" ? basename(value.filename).slice(0, 120) : "skill.zip",
		};
	}
	return clean;
}

function inspectDirectory(
	name: string,
	directory: string,
	expected?: SkillState["imported"][string],
): InternalSkill | null {
	try {
		const directoryStat = lstatSync(directory);
		const filePath = join(directory, "SKILL.md");
		const fileStat = lstatSync(filePath);
		if (
			!directoryStat.isDirectory() ||
			directoryStat.isSymbolicLink() ||
			!fileStat.isFile() ||
			fileStat.isSymbolicLink()
		)
			return null;
		const raw = readFileSync(filePath);
		const parsed = parseSkillDocument(raw);
		if (parsed.name !== name) return null;
		const digest = sha256(raw);
		let integrity: InternalSkill["integrity"] = expected
			? expected.sha256 === digest
				? "ok"
				: "modified"
			: "untracked";
		if (integrity === "ok" && expected) {
			for (const [relativePath, wanted] of Object.entries(expected.files)) {
				const file = resolve(directory, ...relativePath.split("/"));
				const stat = lstatSync(file);
				if (stat.isSymbolicLink() || !stat.isFile() || sha256(readFileSync(file)) !== wanted) {
					integrity = "modified";
					break;
				}
			}
		}
		return {
			name,
			description: parsed.description,
			path: filePath,
			directory,
			builtin: false,
			enabled: false,
			integrity,
			sha256: digest,
			size: raw.length,
			content: parsed.content,
		};
	} catch {
		return null;
	}
}

export class QingLanSkills {
	private readonly builtinDir: string;
	private readonly importedDir: string;
	private readonly statePath: string;

	constructor(
		readonly resources: QingLanResources,
		readonly dataDir: string,
	) {
		this.builtinDir = resolve(resources.root, "skills");
		this.importedDir = join(dataDir, "skills", "imported");
		this.statePath = join(dataDir, "skills.json");
	}

	private readState(): SkillState {
		try {
			return sanitizeState(JSON.parse(readFileSync(this.statePath, "utf8").replace(/^\uFEFF/, "")));
		} catch {
			return defaultState();
		}
	}

	private writeState(state: SkillState): void {
		mkdirSync(dirname(this.statePath), { recursive: true });
		const temporary = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
		try {
			writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, {
				encoding: "utf8",
				mode: 0o600,
				flag: "wx",
			});
			renameSync(temporary, this.statePath);
		} catch (error) {
			rmSync(temporary, { force: true });
			throw error;
		}
	}

	private all(): InternalSkill[] {
		const state = this.readState();
		const records: InternalSkill[] = [];
		try {
			for (const entry of readdirSync(this.builtinDir, { withFileTypes: true }).sort((left, right) =>
				left.name.localeCompare(right.name),
			)) {
				if (
					!entry.isDirectory() ||
					!SKILL_NAME_PATTERN.test(entry.name) ||
					!entry.name.startsWith("qinglan-")
				)
					continue;
				const directory = join(this.builtinDir, entry.name);
				const filePath = join(directory, "SKILL.md");
				try {
					const stat = lstatSync(filePath);
					if (!stat.isFile() || stat.isSymbolicLink()) continue;
					const raw = readFileSync(filePath);
					const parsed = parseSkillDocument(raw);
					if (parsed.name !== entry.name) continue;
					records.push({
						name: parsed.name,
						description: parsed.description,
						path: filePath,
						directory,
						builtin: true,
						enabled: state.enabled[parsed.name] === true,
						integrity: "bundled",
						sha256: sha256(raw),
						size: raw.length,
						content: parsed.content,
					});
				} catch {
					// A malformed bundled skill is isolated and omitted.
				}
			}
		} catch {
			// Missing bundled directory produces an empty list.
		}
		for (const [name, meta] of Object.entries(state.imported)) {
			if (records.some((record) => record.name === name)) continue;
			const record = inspectDirectory(name, join(this.importedDir, name), meta);
			if (!record) continue;
			record.enabled = state.enabled[name] === true && record.integrity === "ok";
			records.push(record);
		}
		return records;
	}

	list(): QingLanSkillRecord[] {
		return this.all().map(({ content: _content, ...record }) => record);
	}

	enabledSkills(): InternalSkill[] {
		return this.all().filter(
			(skill) => skill.enabled && (skill.integrity === "bundled" || skill.integrity === "ok"),
		);
	}

	setEnabled(name: string, enabled: boolean): InternalSkill {
		if (!SKILL_NAME_PATTERN.test(name)) throw new Error("Invalid skill name");
		const skill = this.all().find((record) => record.name === name);
		if (!skill) throw new Error(`Unknown skill: ${name}`);
		if (!skill.builtin && enabled && skill.integrity !== "ok")
			throw new Error(`Skill integrity check failed: ${skill.integrity}`);
		const state = this.readState();
		state.enabled[name] = Boolean(enabled);
		this.writeState(state);
		return { ...skill, enabled: Boolean(enabled) };
	}

	importZip(input: Buffer | Uint8Array, filename = "skill.zip"): QingLanSkillRecord {
		const buffer = Buffer.isBuffer(input)
			? input
			: Buffer.from(input.buffer, input.byteOffset, input.byteLength);
		const entries = readZipEntries(buffer, ZIP_HARD_LIMITS);
		const skillEntry = entries.find((entry) => !entry.isDirectory && entry.path === "SKILL.md");
		if (!skillEntry) throw new Error("ZIP root must contain SKILL.md");
		const parsed = parseSkillDocument(skillEntry.data);
		if (this.all().some((record) => record.name === parsed.name))
			throw new Error(`Skill already exists: ${parsed.name}`);
		mkdirSync(this.importedDir, { recursive: true });
		const finalDir = join(this.importedDir, parsed.name);
		if (existsSync(finalDir)) throw new Error(`Imported skill directory already exists: ${parsed.name}`);
		const staging = mkdtempSync(join(this.importedDir, ".import-"));
		let moved = false;
		try {
			extractZipToDir(buffer, staging, ZIP_HARD_LIMITS);
			const stagedSkill = readFileSync(join(staging, "SKILL.md"));
			if (sha256(stagedSkill) !== sha256(skillEntry.data)) throw new Error("Staged SKILL.md hash mismatch");
			renameSync(staging, finalDir);
			moved = true;
			const state = this.readState();
			const files: Record<string, string> = {};
			for (const entry of entries) if (!entry.isDirectory) files[entry.path] = sha256(entry.data);
			state.imported[parsed.name] = {
				name: parsed.name,
				sha256: sha256(skillEntry.data),
				files,
				importedAt: new Date().toISOString(),
				filename:
					basename(String(filename).replace(/\\/g, "/"))
						// biome-ignore lint/suspicious/noControlCharactersInRegex: 有意剔除 ZIP 来源文件名里的 ASCII 控制字符
						.replace(/[\u0000-\u001f\u007f]/gu, "")
						.slice(0, 120) || "skill.zip",
			};
			state.enabled[parsed.name] = false;
			this.writeState(state);
			const record = this.all().find((item) => item.name === parsed.name);
			if (!record) throw new Error("Imported skill could not be verified");
			const { content: _content, ...publicRecord } = record;
			return publicRecord;
		} catch (error) {
			rmSync(staging, { recursive: true, force: true });
			if (moved) rmSync(finalDir, { recursive: true, force: true });
			throw error;
		}
	}

	remove(name: string): void {
		if (!SKILL_NAME_PATTERN.test(name)) throw new Error("Invalid skill name");
		if (
			readdirSync(this.builtinDir, { withFileTypes: true }).some(
				(entry) => entry.isDirectory() && entry.name === name,
			)
		) {
			throw new Error("Bundled skills cannot be removed");
		}
		const state = this.readState();
		if (!state.imported[name]) throw new Error(`Unknown imported skill: ${name}`);
		rmSync(join(this.importedDir, name), { recursive: true, force: true });
		delete state.imported[name];
		delete state.enabled[name];
		this.writeState(state);
	}
}
