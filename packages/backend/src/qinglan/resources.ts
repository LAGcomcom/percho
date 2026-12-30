import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { QingLanConfig, QingLanResourceStatus } from "./types";

export const QINGLAN_RESOURCE_DIR = fileURLToPath(new URL("../../resources/qinglan/", import.meta.url));
export const QINGLAN_EXAMPLES_DIR = resolve(QINGLAN_RESOURCE_DIR, "examples");

const PROMPT_FILES = {
	"qinglan-lite": "qinglan-lite.md",
	"qinglan-core": "qinglan-core.md",
	"qinglan-dominate": "qinglan-dominate.md",
} as const;

const MAX_RESOURCE_BYTES = 512 * 1024;
const MIN_USER_PROMPT_CHARS = 200;

function isWithin(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function assertSafeFile(root: string, path: string): void {
	const realRoot = realpathSync(root);
	const realPath = realpathSync(path);
	if (!isWithin(realRoot, realPath)) throw new Error("Resource path escapes its root");
	const stat = statSync(realPath);
	if (!stat.isFile() || stat.size > MAX_RESOURCE_BYTES)
		throw new Error("Resource file is invalid or too large");
}

export interface QingLanResourceOptions {
	resourceDir?: string;
}

export class QingLanResources {
	readonly root: string;
	readonly examplesDir: string;

	constructor(options: QingLanResourceOptions = {}) {
		this.root = resolve(options.resourceDir ?? QINGLAN_RESOURCE_DIR);
		this.examplesDir = resolve(this.root, "examples");
	}

	readText(relativePath: string): string {
		const target = resolve(this.root, relativePath);
		if (!isWithin(this.root, target)) throw new Error(`Resource path rejected: ${relativePath}`);
		assertSafeFile(this.root, target);
		return readFileSync(target, "utf8").replace(/^\uFEFF/, "");
	}

	loadPrompt(promptId: QingLanConfig["promptId"], userPromptDir?: string): string {
		const file = PROMPT_FILES[promptId];
		const builtin = this.readText(`prompts/${file}`);
		if (userPromptDir) {
			try {
				const userPath = resolve(userPromptDir, file);
				if (!isWithin(resolve(userPromptDir), userPath)) throw new Error("User prompt path rejected");
				const user = readFileSync(userPath, "utf8").replace(/^\uFEFF/, "");
				if (user.trim().length >= MIN_USER_PROMPT_CHARS) return this.expand(user);
			} catch {
				// Missing or invalid user overrides fall back to the bundled prompt.
			}
		}
		return this.expand(builtin);
	}

	loadPromptTexts(userPromptDir?: string): Record<QingLanConfig["promptId"], string> {
		return {
			"qinglan-lite": this.loadPrompt("qinglan-lite", userPromptDir),
			"qinglan-core": this.loadPrompt("qinglan-core", userPromptDir),
			"qinglan-dominate": this.loadPrompt("qinglan-dominate", userPromptDir),
		};
	}

	private expand(text: string): string {
		return text.replaceAll("{{EXAMPLES_DIR}}", this.examplesDir.replace(/\\/g, "/"));
	}

	discoverPaths(): { skillPaths: string[]; promptPaths: string[] } {
		const skillPaths: string[] = [];
		try {
			for (const entry of readdirSync(resolve(this.root, "skills"), { withFileTypes: true })) {
				if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
				const file = resolve(this.root, "skills", entry.name, "SKILL.md");
				try {
					assertSafeFile(resolve(this.root, "skills"), file);
					skillPaths.push(file);
				} catch {
					// Invalid bundled skill is excluded from discovery.
				}
			}
		} catch {
			// An empty list is a valid discovery result.
		}
		const promptPaths = Object.values(PROMPT_FILES).map((file) => resolve(this.root, "prompts", file));
		return { skillPaths, promptPaths };
	}

	status(): QingLanResourceStatus {
		const count = (relativePath: string, predicate: (name: string) => boolean): number => {
			try {
				return readdirSync(resolve(this.root, relativePath), { withFileTypes: true }).filter(
					(entry) => entry.isFile() && predicate(entry.name),
				).length;
			} catch {
				return 0;
			}
		};
		let experts = 0;
		try {
			const roster = JSON.parse(this.readText("specialists/roster.json")) as { roster?: unknown[] };
			experts = Array.isArray(roster.roster) ? roster.roster.length : 0;
		} catch {
			experts = 0;
		}
		return {
			prompts: count("prompts", (name) => name.endsWith(".md")),
			examples: count("examples", (name) => name.endsWith(".md")),
			knowledge: count("knowledge", (name) => name.endsWith(".md")),
			experts,
			skills: count("skills", () => false) + this.discoverPaths().skillPaths.length,
		};
	}

	safeKnowledgeFile(file: string): string {
		if (file !== basename(file) || !/^[a-z0-9][a-z0-9-]*\.md$/i.test(file) || file.includes("..")) {
			throw new Error("Knowledge filename rejected");
		}
		return resolve(this.root, "knowledge", file);
	}
}
