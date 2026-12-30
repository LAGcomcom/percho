import type { ReactNode } from "react";

export const INPUT_CLASS =
	"min-w-0 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-ui-12 text-ink outline-none transition-colors placeholder:text-ink-faint hover:border-border-strong focus:border-border-strong disabled:cursor-not-allowed disabled:opacity-50";

export const AREA_CLASS = `${INPUT_CLASS} min-h-24 w-full resize-y leading-relaxed`;

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : typeof error === "string" ? error : "操作失败";
}

export function formatTime(iso?: string): string {
	if (!iso) return "—";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "—";
	return new Intl.DateTimeFormat("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	}).format(date);
}

export function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export function asArray<T = unknown>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

export function num(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function str(value: unknown): string | undefined {
	return typeof value === "string" && value ? value : undefined;
}

export function InlineError({ children }: { children: ReactNode }) {
	return (
		<div role="alert" className="text-ui-11 leading-relaxed text-err">
			{children}
		</div>
	);
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<span className="text-ui-11 font-medium text-ink-2">{label}</span>
			{children}
			{hint && <span className="text-ui-10 leading-relaxed text-ink-faint">{hint}</span>}
		</div>
	);
}
