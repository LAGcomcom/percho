import type { ArtexImportPlatformsResult, ArtexPlatformInput, ArtexTokenInput } from "@percho/shared";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import type { ArtexClient } from "./client";
import { errorText, Field, InlineError } from "./shared";

function normalizeImport(raw: unknown): { inputs: ArtexPlatformInput[]; error?: string } {
	let list: unknown = raw;
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		list = (raw as { platforms?: unknown }).platforms;
	}
	if (!Array.isArray(list)) return { inputs: [], error: "JSON 需要是平台对象数组，或 { platforms: [...] }" };
	const inputs: ArtexPlatformInput[] = [];
	for (const [index, item] of list.entries()) {
		if (!item || typeof item !== "object") {
			return { inputs: [], error: `第 ${index + 1} 条不是对象` };
		}
		const record = item as Record<string, unknown>;
		const name = typeof record.name === "string" ? record.name.trim() : "";
		const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
		if (!name || !baseUrl) return { inputs: [], error: `第 ${index + 1} 条缺少 name 或 baseUrl` };
		let token: ArtexTokenInput | undefined;
		if (typeof record.token === "string" && record.token.trim()) {
			token = { mode: "inline", value: record.token.trim() };
		} else if (typeof record.tokenPath === "string" && record.tokenPath.trim()) {
			token = { mode: "file", path: record.tokenPath.trim() };
		} else if (record.token && typeof record.token === "object") {
			const tokenRecord = record.token as Record<string, unknown>;
			if (tokenRecord.mode === "inline" && typeof tokenRecord.value === "string") {
				token = { mode: "inline", value: tokenRecord.value };
			} else if (tokenRecord.mode === "file" && typeof tokenRecord.path === "string") {
				token = { mode: "file", path: tokenRecord.path };
			}
		}
		inputs.push({
			name,
			baseUrl,
			...(typeof record.group === "string" && record.group.trim() ? { group: record.group.trim() } : {}),
			...(Array.isArray(record.tags)
				? { tags: record.tags.filter((tag): tag is string => typeof tag === "string") }
				: {}),
			...(typeof record.note === "string" && record.note.trim() ? { note: record.note.trim() } : {}),
			...(typeof record.enabled === "boolean" ? { enabled: record.enabled } : {}),
			...(token ? { token } : {}),
		});
	}
	return { inputs };
}

export function ImportPlatformsDialog({
	client,
	onClose,
	onImported,
}: {
	client: ArtexClient;
	onClose: () => void;
	onImported: (result: ArtexImportPlatformsResult) => void;
}) {
	const [text, setText] = useState("");
	const [mode, setMode] = useState<"skip" | "overwrite">("skip");
	const [importing, setImporting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<ArtexImportPlatformsResult | null>(null);

	const parsed = useMemo(() => {
		const trimmed = text.trim();
		if (!trimmed) return { inputs: [] as ArtexPlatformInput[], error: undefined as string | undefined };
		try {
			return normalizeImport(JSON.parse(trimmed));
		} catch (cause) {
			return { inputs: [], error: `JSON 解析失败：${errorText(cause)}` };
		}
	}, [text]);

	const run = async () => {
		setError(null);
		if (parsed.error) {
			setError(parsed.error);
			return;
		}
		if (!parsed.inputs.length) {
			setError("请先粘贴至少一个新的平台配置");
			return;
		}
		setImporting(true);
		try {
			const imported = await client.importPlatforms({ platforms: parsed.inputs, mode });
			setResult(imported);
			onImported(imported);
		} catch (cause) {
			setError(errorText(cause));
		} finally {
			setImporting(false);
		}
	};

	return createPortal(
		<div
			className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4"
			role="dialog"
			aria-modal="true"
			aria-label="导入 ARTEX 平台"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div className="max-h-[88vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-border bg-surface p-5 shadow-xl">
				<div className="flex items-start justify-between gap-3">
					<div>
						<h2 className="text-ui-15 font-semibold text-ink">导入 ARTEX 平台</h2>
						<p className="mt-1 text-ui-11 leading-relaxed text-ink-faint">
							粘贴 JSON 数组（或 {"{ platforms: [...] }"}
							）。字段：name、baseUrl、group、tags、note、enabled，令牌可给 token（字符串）或 tokenPath。
						</p>
					</div>
					<Button size="sm" variant="ghost" onClick={onClose}>
						关闭
					</Button>
				</div>
				<div className="mt-3">
					<textarea
						className="min-h-40 w-full resize-y rounded-lg border border-border bg-canvas px-2.5 py-1.5 font-mono text-ui-11 text-ink outline-none focus:border-border-strong"
						value={text}
						onChange={(event) => setText(event.target.value)}
						spellCheck={false}
						placeholder={`[
  { "name": "生产 ARTEX", "baseUrl": "http://10.0.0.5:8787", "group": "红队", "tags": ["prod"], "tokenPath": "D:\\\\artex\\\\keys\\\\agent.token" }
]`}
					/>
				</div>
				<div className="mt-3 flex flex-wrap items-center gap-3">
					<Field label="同名平台处理">
						<Select
							value={mode}
							onChange={(value) => setMode(value as "skip" | "overwrite")}
							options={[
								{ value: "skip", label: "跳过同名平台" },
								{ value: "overwrite", label: "覆盖同名平台" },
							]}
							ariaLabel="同名平台处理"
						/>
					</Field>
					<span className="self-end pb-1 text-ui-11 text-ink-faint">
						{parsed.error ? "配置有误" : `解析到 ${parsed.inputs.length} 个平台`}
					</span>
				</div>
				{parsed.error && (
					<div className="mt-2">
						<InlineError>{parsed.error}</InlineError>
					</div>
				)}
				{result && (
					<div
						className="mt-3 rounded-lg border border-border bg-canvas p-3 text-ui-11 text-ink-dim"
						role="status"
					>
						新增 {result.imported} · 更新 {result.updated} · 跳过 {result.skipped}
						{result.errors.length > 0 && (
							<ul className="mt-2 list-disc pl-4 text-err">
								{result.errors.map((item) => (
									<li key={item}>{item}</li>
								))}
							</ul>
						)}
					</div>
				)}
				{error && (
					<div className="mt-2">
						<InlineError>{error}</InlineError>
					</div>
				)}
				<div className="mt-4 flex items-center justify-end gap-2">
					<Button onClick={onClose}>{result ? "完成" : "取消"}</Button>
					{!result && (
						<Button variant="primary" onClick={run} disabled={importing}>
							{importing ? "导入中…" : "开始导入"}
						</Button>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
