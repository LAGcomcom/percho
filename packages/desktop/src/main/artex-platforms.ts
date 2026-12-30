/**
 * ARTEX 平台仓库（桌面主进程）：
 * - 平台配置落盘 `<userData>/artex-platforms.json`（JsonStore 原子写 + 串行化）
 * - inline 令牌用 Electron safeStorage 加密后以 base64 密文存盘；文件模式只存路径、运行时读取
 * - 渲染端只拿到脱敏视图（tokenConfigured / tokenMode），明文令牌只在主进程与后端内存中使用
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ArtexClient, type ArtexResponse, JsonStore, normalizeArtexBaseUrl } from "@percho/backend";
import type {
	ArtexHealth,
	ArtexImportPlatformsRequest,
	ArtexImportPlatformsResult,
	ArtexPlatform,
	ArtexPlatformDetailRequest,
	ArtexPlatformDetailResult,
	ArtexPlatformInput,
	ArtexSavePlatformRequest,
	ArtexTestPlatformRequest,
	ArtexTestResult,
	ArtexTokenInput,
} from "@percho/shared";
import { app, safeStorage } from "electron";

interface StoredTokenInline {
	mode: "inline";
	ciphertext: string;
}
interface StoredTokenFile {
	mode: "file";
	path: string;
}
type StoredToken = StoredTokenInline | StoredTokenFile;

interface StoredPlatform {
	id: string;
	name: string;
	baseUrl: string;
	group?: string;
	tags: string[];
	note?: string;
	enabled: boolean;
	token: StoredToken;
	createdAt: string;
	updatedAt: string;
	lastHealth?: ArtexHealth;
}

interface StoreFile {
	version: 1;
	platforms: StoredPlatform[];
}

export interface ArtexRuntimePlatform {
	id: string;
	name: string;
	baseUrl: string;
	group?: string;
	tags: string[];
	enabled: boolean;
	token: string;
}

function encryptToken(value: string): string {
	if (!safeStorage.isEncryptionAvailable()) {
		throw new Error("系统安全存储不可用，无法加密保存 ARTEX 令牌；请改用 agent.token 文件路径模式");
	}
	return safeStorage.encryptString(value).toString("base64");
}

function decryptToken(ciphertext: string): string {
	return safeStorage.decryptString(Buffer.from(ciphertext, "base64")).trim();
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function normalizeName(input: unknown): string {
	const name = String(input ?? "").trim();
	if (!name) throw new Error("平台名称不能为空");
	if (name.length > 80) throw new Error("平台名称不能超过 80 个字符");
	return name;
}

function normalizeTags(input: unknown): string[] {
	if (!Array.isArray(input)) return [];
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const item of input) {
		const tag = String(item ?? "").trim();
		if (!tag || seen.has(tag.toLowerCase())) continue;
		seen.add(tag.toLowerCase());
		tags.push(tag);
		if (tags.length >= 24) break;
	}
	return tags;
}

function normalizeOptionalText(input: unknown, max: number): string | undefined {
	const text = String(input ?? "").trim();
	if (!text) return undefined;
	return text.slice(0, max);
}

export class ArtexPlatformStore {
	private readonly store: JsonStore<StoreFile>;

	constructor(filePath = join(app.getPath("userData"), "artex-platforms.json")) {
		this.store = new JsonStore<StoreFile>({
			path: filePath,
			defaultValue: () => ({ version: 1, platforms: [] }),
			mode: 0o600,
		});
	}

	private async readPlatforms(): Promise<StoredPlatform[]> {
		const file = await this.store.readStrict();
		if (!file || !Array.isArray(file.platforms)) return [];
		return file.platforms.filter(
			(platform): platform is StoredPlatform =>
				Boolean(platform) &&
				typeof platform === "object" &&
				typeof platform.id === "string" &&
				typeof platform.name === "string" &&
				typeof platform.baseUrl === "string",
		);
	}

	private view(platform: StoredPlatform): ArtexPlatform {
		return {
			id: platform.id,
			name: platform.name,
			baseUrl: platform.baseUrl,
			...(platform.group ? { group: platform.group } : {}),
			tags: platform.tags ?? [],
			...(platform.note ? { note: platform.note } : {}),
			enabled: platform.enabled !== false,
			tokenMode: platform.token?.mode === "file" ? "file" : "inline",
			tokenConfigured:
				platform.token?.mode === "file" ? Boolean(platform.token.path) : Boolean(platform.token?.ciphertext),
			...(platform.token?.mode === "file" ? { tokenFilePath: platform.token.path } : {}),
			createdAt: platform.createdAt,
			updatedAt: platform.updatedAt,
			...(platform.lastHealth ? { lastHealth: platform.lastHealth } : {}),
		};
	}

	async list(): Promise<ArtexPlatform[]> {
		return (await this.readPlatforms()).map((platform) => this.view(platform));
	}

	/** 解密/读取运行时令牌；失败抛错（信息不含令牌明文）。 */
	async resolveToken(platform: StoredPlatform): Promise<string> {
		if (platform.token?.mode === "file") {
			const path = platform.token.path;
			try {
				const text = (await readFile(path, "utf8")).trim();
				if (!text) throw new Error("令牌文件为空");
				return text;
			} catch (error) {
				throw new Error(`读取 ARTEX 令牌文件失败（${path}）：${errorMessage(error)}`);
			}
		}
		if (!platform.token?.ciphertext) throw new Error("该平台未配置 ARTEX 令牌");
		try {
			return decryptToken(platform.token.ciphertext);
		} catch (error) {
			throw new Error(`解密 ARTEX 令牌失败：${errorMessage(error)}`);
		}
	}

	/** 给时 backend 的运行时平台列表（含解密后的令牌；仅进程内使用）。 */
	async runtimePlatforms(): Promise<ArtexRuntimePlatform[]> {
		const platforms = await this.readPlatforms();
		const out: ArtexRuntimePlatform[] = [];
		for (const platform of platforms) {
			let token = "";
			try {
				token = await this.resolveToken(platform);
			} catch {
				token = "";
			}
			out.push({
				id: platform.id,
				name: platform.name,
				baseUrl: platform.baseUrl,
				...(platform.group ? { group: platform.group } : {}),
				tags: platform.tags ?? [],
				enabled: platform.enabled !== false,
				token,
			});
		}
		return out;
	}

	private buildRecord(
		input: ArtexPlatformInput,
		existing: StoredPlatform | undefined,
		now: string,
	): StoredPlatform {
		const name = normalizeName(input.name);
		const baseUrl = normalizeArtexBaseUrl(String(input.baseUrl ?? ""));
		const tags = normalizeTags(input.tags);
		const group = normalizeOptionalText(input.group, 60);
		const note = normalizeOptionalText(input.note, 600);
		const tokenInput: ArtexTokenInput = input.token ?? { mode: "keep" };
		let token: StoredToken;
		if (tokenInput.mode === "keep") {
			if (!existing?.token) throw new Error("新建平台需要提供 ARTEX 令牌（粘贴或文件路径）");
			token = existing.token;
		} else if (tokenInput.mode === "inline") {
			const value = String(tokenInput.value ?? "").trim();
			if (!value) {
				if (!existing?.token) throw new Error("ARTEX 令牌不能为空");
				token = existing.token;
			} else {
				token = { mode: "inline", ciphertext: encryptToken(value) };
			}
		} else {
			const path = String(tokenInput.path ?? "").trim();
			if (!path) throw new Error("请填写 agent.token 文件路径");
			token = { mode: "file", path };
		}
		return {
			id: existing?.id ?? randomUUID(),
			name,
			baseUrl,
			...(group ? { group } : {}),
			tags,
			...(note ? { note } : {}),
			enabled: input.enabled !== false,
			token,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			...(existing?.lastHealth ? { lastHealth: existing.lastHealth } : {}),
		};
	}

	async save(request: ArtexSavePlatformRequest): Promise<ArtexPlatform> {
		const input = request.platform;
		if (!input || typeof input !== "object") throw new Error("缺少平台配置");
		const now = new Date().toISOString();
		let saved: StoredPlatform | undefined;
		await this.store.update((draft) => {
			const platforms = Array.isArray(draft.platforms) ? draft.platforms : [];
			const current = request.id ? platforms.find((item) => item.id === request.id) : undefined;
			if (request.id && !current) throw new Error("要编辑的 ARTEX 平台不存在（可能已被删除）");
			const record = this.buildRecord(input, current, now);
			const duplicate = platforms.find(
				(item) => item.id !== record.id && item.name.trim().toLowerCase() === record.name.toLowerCase(),
			);
			if (duplicate) throw new Error(`平台名称已存在：${duplicate.name}`);
			if (current) {
				const next = platforms.map((item) => (item.id === record.id ? record : item));
				saved = record;
				return { version: 1, platforms: next };
			}
			saved = record;
			return { version: 1, platforms: [...platforms, record] };
		});
		if (!saved) throw new Error("保存 ARTEX 平台失败");
		return this.view(saved);
	}

	async delete(id: string): Promise<boolean> {
		let found = false;
		await this.store.update((draft) => {
			const platforms = Array.isArray(draft.platforms) ? draft.platforms : [];
			const next = platforms.filter((item) => item.id !== id);
			found = next.length !== platforms.length;
			return { version: 1, platforms: next };
		});
		return found;
	}

	private async setHealth(id: string, health: ArtexHealth): Promise<void> {
		await this.store
			.update((draft) => {
				const platforms = Array.isArray(draft.platforms) ? draft.platforms : [];
				return {
					version: 1,
					platforms: platforms.map((item) => (item.id === id ? { ...item, lastHealth: health } : item)),
				};
			})
			.catch(() => {
				// 健康结果写盘失败不影响本次测试结果返回
			});
	}

	private async probe(baseUrl: string, token: string): Promise<ArtexHealth> {
		const checkedAt = new Date().toISOString();
		const client = new ArtexClient({ baseUrl, token });
		const startedAt = Date.now();
		try {
			const response = await client.whoami();
			if (!response.ok) {
				return {
					ok: false,
					checkedAt,
					latencyMs: Date.now() - startedAt,
					error: response.error || `HTTP ${response.status}`,
				};
			}
			const data = (response.data ?? {}) as Record<string, unknown>;
			return {
				ok: true,
				checkedAt,
				latencyMs: response.latencyMs,
				...(typeof data.version === "string" ? { version: data.version } : {}),
				...(typeof data.actor === "string" ? { actor: data.actor } : {}),
			};
		} catch (error) {
			return { ok: false, checkedAt, latencyMs: Date.now() - startedAt, error: errorMessage(error) };
		}
	}

	async test(request: ArtexTestPlatformRequest): Promise<ArtexTestResult> {
		const now = new Date().toISOString();
		let baseUrl = request.baseUrl?.trim() ?? "";
		let token = request.token?.trim() ?? "";
		const platformId = request.id;
		let stored: StoredPlatform | undefined;
		if (platformId) {
			const platforms = await this.readPlatforms();
			stored = platforms.find((item) => item.id === platformId);
			if (!stored) {
				return {
					ok: false,
					health: { ok: false, checkedAt: now, error: "ARTEX 平台不存在" },
				};
			}
			if (!baseUrl) baseUrl = stored.baseUrl;
		}
		if (!token) {
			if (request.tokenPath?.trim()) {
				try {
					token = (await readFile(request.tokenPath.trim(), "utf8")).trim();
				} catch (error) {
					return {
						ok: false,
						health: {
							ok: false,
							checkedAt: now,
							error: `读取令牌文件失败：${errorMessage(error)}`,
						},
					};
				}
			} else if (stored) {
				try {
					token = await this.resolveToken(stored);
				} catch (error) {
					return { ok: false, health: { ok: false, checkedAt: now, error: errorMessage(error) } };
				}
			}
		}
		if (!baseUrl || !token) {
			return {
				ok: false,
				health: {
					ok: false,
					checkedAt: now,
					error: !baseUrl ? "请填写平台地址" : "请填写 ARTEX 令牌或令牌文件路径",
				},
			};
		}
		let health: ArtexHealth;
		try {
			health = await this.probe(normalizeArtexBaseUrl(baseUrl), token);
		} catch (error) {
			health = { ok: false, checkedAt: now, error: errorMessage(error) };
		}
		if (platformId) {
			await this.setHealth(platformId, health);
			const platforms = await this.readPlatforms();
			const updated = platforms.find((item) => item.id === platformId);
			return {
				ok: health.ok,
				health,
				...(updated ? { platform: this.view(updated) } : {}),
			};
		}
		return { ok: health.ok, health };
	}

	async refresh(id: string): Promise<ArtexTestResult> {
		return this.test({ id });
	}

	async detail(request: ArtexPlatformDetailRequest): Promise<ArtexPlatformDetailResult> {
		const section = request.section;
		const platforms = await this.readPlatforms();
		const platform = platforms.find((item) => item.id === request.id);
		if (!platform) return { ok: false, section, error: "ARTEX 平台不存在" };
		let token: string;
		try {
			token = await this.resolveToken(platform);
		} catch (error) {
			return { ok: false, section, error: errorMessage(error) };
		}
		const client = new ArtexClient({ baseUrl: platform.baseUrl, token });
		const params = request.params ?? {};
		let response: ArtexResponse;
		if (section === "overview") response = await client.overview();
		else if (section === "approvals") response = await client.approvals();
		else if (section === "tasks") response = await client.tasks(params);
		else if (section === "findings") response = await client.findings(params);
		else response = await client.traffic(params);
		if (!response.ok) {
			return {
				ok: false,
				section,
				error: response.error || `HTTP ${response.status}`,
				status: response.status,
				latencyMs: response.latencyMs,
			};
		}
		return { ok: true, section, data: response.data, status: response.status, latencyMs: response.latencyMs };
	}

	async importPlatforms(request: ArtexImportPlatformsRequest): Promise<ArtexImportPlatformsResult> {
		const mode = request.mode === "overwrite" ? "overwrite" : "skip";
		const inputs = Array.isArray(request.platforms) ? request.platforms : [];
		const errors: string[] = [];
		let imported = 0;
		let updated = 0;
		let skipped = 0;
		const now = new Date().toISOString();
		await this.store.update((draft) => {
			let platforms = Array.isArray(draft.platforms) ? [...draft.platforms] : [];
			for (let index = 0; index < inputs.length; index++) {
				const input = inputs[index]!;
				try {
					const name = normalizeName(input.name);
					const existing = platforms.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
					if (existing && mode === "skip") {
						skipped++;
						continue;
					}
					const record = this.buildRecord(input, existing, now);
					if (existing) {
						platforms = platforms.map((item) => (item.id === existing.id ? record : item));
						updated++;
					} else {
						platforms.push(record);
						imported++;
					}
				} catch (error) {
					errors.push(
						`第 ${index + 1} 条（${String(input?.name ?? "").slice(0, 40)}）：${errorMessage(error)}`,
					);
				}
			}
			return { version: 1, platforms };
		});
		return {
			imported,
			updated,
			skipped,
			errors,
			platforms: (await this.readPlatforms()).map((platform) => this.view(platform)),
		};
	}
}
