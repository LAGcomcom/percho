import type { QingLanConfig } from "@percho/shared";
import type { ReactNode } from "react";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { ErrorCircleIcon, InfoIcon } from "../icons";

export const INPUT_CLASS =
	"min-w-0 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-ui-12 text-ink outline-none transition-colors placeholder:text-ink-faint hover:border-border-strong focus:border-border-strong disabled:cursor-not-allowed disabled:opacity-50";
export const AREA_CLASS = `${INPUT_CLASS} min-h-24 w-full resize-y leading-relaxed`;

export type RunAction = (action: string, payload?: Record<string, unknown>) => Promise<unknown>;

export function PageSection({
	title,
	description,
	action,
	children,
}: {
	title: string;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="py-5">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-ui-14 font-semibold text-ink">{title}</h2>
					{description && <p className="mt-1 text-ui-11 leading-relaxed text-ink-faint">{description}</p>}
				</div>
				{action}
			</div>
			<div className="mt-3">{children}</div>
		</section>
	);
}

export function Rule() {
	return <div className="fade-rule my-1" aria-hidden="true" />;
}

export function Notice({
	tone = "info",
	children,
	action,
}: {
	tone?: "info" | "error" | "warning" | "ok";
	children: ReactNode;
	action?: ReactNode;
}) {
	const color =
		tone === "error" ? "text-err" : tone === "warning" ? "text-warn" : tone === "ok" ? "text-ok" : "text-ink-faint";
	return (
		<div role={tone === "error" ? "alert" : "status"} className="flex flex-wrap items-start gap-2 py-2 text-ui-11">
			{tone === "info" ? <InfoIcon size={13} className={color} /> : <ErrorCircleIcon size={13} className={color} />}
			<div className={`min-w-0 flex-1 leading-relaxed ${tone === "error" ? "text-err" : "text-ink-dim"}`}>
				{children}
			</div>
			{action}
		</div>
	);
}

export function EmptyState({ children }: { children: ReactNode }) {
	return <p className="py-7 text-center text-ui-12 text-ink-faint">{children}</p>;
}

export function DataList({
	items,
	columns = 2,
}: {
	items: ReadonlyArray<{ label: string; value: ReactNode }>;
	columns?: 1 | 2 | 3;
}) {
	const grid = columns === 1 ? "sm:grid-cols-1" : columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2";
	return (
		<dl className={`grid min-w-0 grid-cols-1 gap-x-8 gap-y-2 text-ui-12 ${grid}`}>
			{items.map((item) => (
				<div key={item.label} className="flex min-w-0 items-start justify-between gap-4 py-1">
					<dt className="shrink-0 text-ink-faint">{item.label}</dt>
					<dd className="min-w-0 break-words text-right font-mono text-ui-11 text-ink-2">{item.value}</dd>
				</div>
			))}
		</dl>
	);
}

export function ToggleRow({
	title,
	hint,
	checked,
	disabled,
	onCheckedChange,
}: {
	title: string;
	hint?: string;
	checked: boolean;
	disabled?: boolean;
	onCheckedChange: (checked: boolean) => void;
}) {
	return (
		<div className="flex min-w-0 items-start justify-between gap-4 py-2">
			<div className="min-w-0">
				<h3 className="text-ui-13 font-medium text-ink">{title}</h3>
				{hint && <p className="mt-0.5 text-ui-11 leading-relaxed text-ink-faint">{hint}</p>}
			</div>
			<Switch
				aria-label={title}
				checked={checked}
				disabled={disabled}
				onCheckedChange={onCheckedChange}
				className="mt-0.5"
			/>
		</div>
	);
}

export function ActionBar({ children }: { children: ReactNode }) {
	return <div className="flex flex-wrap items-center gap-2 pt-2">{children}</div>;
}

export function RefreshButton({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
	return (
		<Button size="sm" disabled={disabled} onClick={onClick}>
			刷新
		</Button>
	);
}

export function configBoolean(
	config: QingLanConfig,
	key: string,
	fallback: boolean,
): boolean {
	const value = config[key];
	return typeof value === "boolean" ? value : fallback;
}

export function configString(config: QingLanConfig, key: string, fallback = ""): string {
	const value = config[key];
	return typeof value === "string" ? value : fallback;
}

export function configNumber(config: QingLanConfig, key: string, fallback: number): number {
	const value = config[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

export function arrayOf<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
	return Array.isArray(value) ? value.filter(guard) : [];
}

export function formatTime(value: number | null | undefined): string {
	if (!value) return "—";
	return new Intl.DateTimeFormat("zh-CN", {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	}).format(new Date(value));
}

export function formatDateTime(value: number | null | undefined): string {
	if (!value) return "—";
	return new Intl.DateTimeFormat("zh-CN", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(value));
}

export function messageOf(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	return typeof error === "string" ? error : "操作失败";
}
