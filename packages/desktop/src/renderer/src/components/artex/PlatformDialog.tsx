import type { ArtexPlatform, ArtexPlatformInput, ArtexTestResult, ArtexTokenInput } from "@percho/shared";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import type { ArtexClient } from "./client";
import { errorText, Field, INPUT_CLASS, InlineError } from "./shared";

type TokenMode = "keep" | "inline" | "file";

export function PlatformDialog({
	client,
	platform,
	onClose,
	onSaved,
}: {
	client: ArtexClient;
	/** 编辑时传入；新建为 undefined */
	platform?: ArtexPlatform;
	onClose: () => void;
	onSaved: (platform: ArtexPlatform) => void;
}) {
	const editing = Boolean(platform);
	const [name, setName] = useState(platform?.name ?? "");
	const [baseUrl, setBaseUrl] = useState(platform?.baseUrl ?? "");
	const [group, setGroup] = useState(platform?.group ?? "");
	const [tags, setTags] = useState((platform?.tags ?? []).join(", "));
	const [note, setNote] = useState(platform?.note ?? "");
	const [enabled, setEnabled] = useState(platform?.enabled ?? true);
	const [tokenMode, setTokenMode] = useState<TokenMode>(editing ? "keep" : "inline");
	const [tokenValue, setTokenValue] = useState("");
	const [tokenPath, setTokenPath] = useState(platform?.tokenFilePath ?? "");
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<ArtexTestResult | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const tokenInput = (): ArtexTokenInput => {
		if (tokenMode === "keep") return { mode: "keep" };
		if (tokenMode === "inline") return { mode: "inline", value: tokenValue };
		return { mode: "file", path: tokenPath };
	};

	const testConnection = async () => {
		setError(null);
		setTesting(true);
		setTestResult(null);
		try {
			const token = tokenMode === "inline" ? tokenValue : undefined;
			const tokenPathValue = tokenMode === "file" ? tokenPath : undefined;
			const result = await client.testPlatform({
				...(platform ? { id: platform.id } : {}),
				baseUrl: baseUrl.trim(),
				...(token ? { token } : {}),
				...(tokenPathValue ? { tokenPath: tokenPathValue } : {}),
			});
			setTestResult(result);
		} catch (cause) {
			setTestResult({
				ok: false,
				health: { ok: false, checkedAt: new Date().toISOString(), error: errorText(cause) },
			});
		} finally {
			setTesting(false);
		}
	};

	const save = async () => {
		setError(null);
		if (!name.trim()) {
			setError("请填写平台名称");
			return;
		}
		if (!baseUrl.trim()) {
			setError("请填写 ARTEX 地址");
			return;
		}
		if (tokenMode === "inline" && !tokenValue.trim()) {
			setError("请粘贴 agent.token 内容，或改用文件路径/保留现有令牌");
			return;
		}
		if (tokenMode === "file" && !tokenPath.trim()) {
			setError("请填写 agent.token 文件路径");
			return;
		}
		const payload: ArtexPlatformInput = {
			name: name.trim(),
			baseUrl: baseUrl.trim(),
			...(group.trim() ? { group: group.trim() } : {}),
			tags: tags
				.split(/[,，]/u)
				.map((tag) => tag.trim())
				.filter(Boolean),
			...(note.trim() ? { note: note.trim() } : {}),
			enabled,
			token: tokenInput(),
		};
		setSaving(true);
		try {
			const saved = await client.savePlatform({
				...(platform ? { id: platform.id } : {}),
				platform: payload,
			});
			onSaved(saved);
		} catch (cause) {
			setError(errorText(cause));
		} finally {
			setSaving(false);
		}
	};

	return createPortal(
		<div
			className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4"
			role="dialog"
			aria-modal="true"
			aria-label={editing ? "编辑 ARTEX 平台" : "添加 ARTEX 平台"}
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div className="max-h-[88vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-border bg-surface p-5 shadow-xl">
				<div className="flex items-start justify-between gap-3">
					<div>
						<h2 className="text-ui-15 font-semibold text-ink">
							{editing ? "编辑 ARTEX 平台" : "添加 ARTEX 平台"}
						</h2>
						<p className="mt-1 text-ui-11 text-ink-faint">
							令牌只在 Percho 主进程保存（Electron safeStorage 加密），页面与工具结果都不会回显明文。
						</p>
					</div>
					<Button size="sm" variant="ghost" onClick={onClose}>
						关闭
					</Button>
				</div>

				<div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
					<Field label="名称">
						<input
							className={INPUT_CLASS}
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder="例如：生产 ARTEX"
							maxLength={80}
						/>
					</Field>
					<Field label="分组（可选）">
						<input
							className={INPUT_CLASS}
							value={group}
							onChange={(event) => setGroup(event.target.value)}
							placeholder="例如：红队 / 客户 A"
							maxLength={60}
						/>
					</Field>
					<Field label="ARTEX 地址（Base URL）">
						<input
							className={`${INPUT_CLASS} sm:col-span-2`}
							value={baseUrl}
							onChange={(event) => setBaseUrl(event.target.value)}
							placeholder="http://127.0.0.1:8787"
						/>
					</Field>
					<Field label="标签（逗号分隔，可选）">
						<input
							className={INPUT_CLASS}
							value={tags}
							onChange={(event) => setTags(event.target.value)}
							placeholder="内网, 测试"
						/>
					</Field>
					<Field label="备注（可选）">
						<input
							className={INPUT_CLASS}
							value={note}
							onChange={(event) => setNote(event.target.value)}
							placeholder="说明信息"
						/>
					</Field>
				</div>

				<div className="mt-4 rounded-xl border border-border bg-canvas p-3">
					<div className="flex items-center justify-between gap-3">
						<div className="text-ui-12 font-medium text-ink">agent.token 来源</div>
						<div className="flex items-center gap-2 text-ui-11 text-ink-dim">
							<span>启用</span>
							<Switch aria-label="启用平台" checked={enabled} onCheckedChange={setEnabled} />
						</div>
					</div>
					<div className="mt-3 flex flex-wrap gap-1.5">
						{(() => {
							const modes: Array<{ id: TokenMode; label: string }> = [
								...(editing ? [{ id: "keep" as const, label: "保留现有令牌" }] : []),
								{ id: "inline", label: "粘贴令牌" },
								{ id: "file", label: "文件路径" },
							];
							return modes.map((mode) => (
								<button
									key={mode.id}
									type="button"
									className={`rounded-lg px-2.5 py-1.5 text-ui-11 transition-colors ${
										tokenMode === mode.id
											? "bg-ink font-medium text-on-ink"
											: "bg-hover text-ink-dim hover:text-ink"
									}`}
									onClick={() => setTokenMode(mode.id)}
								>
									{mode.label}
								</button>
							));
						})()}
					</div>
					{tokenMode === "keep" && (
						<p className="mt-3 text-ui-11 text-ink-faint">保存时保留已存令牌，只更新平台其他配置。</p>
					)}
					{tokenMode === "inline" && (
						<textarea
							className="mt-3 min-h-20 w-full resize-y rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-ui-11 text-ink outline-none focus:border-border-strong"
							value={tokenValue}
							onChange={(event) => setTokenValue(event.target.value)}
							placeholder="粘贴 <keyDir>/agent.token 的内容"
							spellCheck={false}
						/>
					)}
					{tokenMode === "file" && (
						<input
							className={`${INPUT_CLASS} mt-3 w-full`}
							value={tokenPath}
							onChange={(event) => setTokenPath(event.target.value)}
							placeholder="例如：D:\\artex\\keys\\agent.token"
							spellCheck={false}
						/>
					)}
					<div className="mt-3 flex flex-wrap items-center gap-2">
						<Button size="sm" onClick={testConnection} disabled={testing || !baseUrl.trim()}>
							{testing ? "测试中…" : "测试连接"}
						</Button>
						{testResult && (
							<span role="status" className={`text-ui-11 ${testResult.ok ? "text-ok" : "text-err"}`}>
								{testResult.ok
									? `连接成功${testResult.health.version ? ` · v${testResult.health.version}` : ""}${testResult.health.actor ? ` · ${testResult.health.actor}` : ""}${testResult.health.latencyMs !== undefined ? ` · ${testResult.health.latencyMs}ms` : ""}`
									: `连接失败：${testResult.health.error ?? "未知错误"}`}
							</span>
						)}
					</div>
				</div>

				{error && (
					<div className="mt-3">
						<InlineError>{error}</InlineError>
					</div>
				)}

				<div className="mt-4 flex items-center justify-end gap-2">
					<Button onClick={onClose} disabled={saving}>
						取消
					</Button>
					<Button variant="primary" onClick={save} disabled={saving}>
						{saving ? "保存中…" : "保存平台"}
					</Button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
