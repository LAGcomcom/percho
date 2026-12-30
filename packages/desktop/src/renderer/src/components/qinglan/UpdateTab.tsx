import { memo, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import {
	DataList,
	Notice,
	PageSection,
	Rule,
	formatDateTime,
	messageOf,
	record,
	type RunAction,
} from "./shared";
import type { QingLanUpdateView } from "./types";

function updateFrom(value: unknown, currentVersion: string): QingLanUpdateView {
	const source = record(value) && record(value.data) ? value.data : value;
	const data = record(source) ? source : {};
	return {
		ok: typeof data.ok === "boolean" ? data.ok : true,
		currentVersion:
			typeof data.currentVersion === "string"
				? data.currentVersion
				: typeof data.current === "string"
					? data.current
					: currentVersion,
		...(typeof data.latestVersion === "string"
			? { latestVersion: data.latestVersion }
			: typeof data.latest === "string"
				? { latestVersion: data.latest }
				: {}),
		...(typeof data.hasUpdate === "boolean" ? { hasUpdate: data.hasUpdate } : {}),
		...(typeof data.assetName === "string" ? { assetName: data.assetName } : {}),
		...(typeof data.sha256 === "string" ? { sha256: data.sha256 } : {}),
		...(typeof data.staged === "boolean" ? { staged: data.staged } : {}),
		...(typeof data.installed === "boolean" ? { installed: data.installed } : {}),
		...(typeof data.rollbackAvailable === "boolean" ? { rollbackAvailable: data.rollbackAvailable } : {}),
		...(typeof data.checkedAt === "number" ? { checkedAt: data.checkedAt } : {}),
		...(typeof data.restartRequired === "boolean" ? { restartRequired: data.restartRequired } : {}),
		...(typeof data.error === "string" ? { error: data.error } : {}),
	};
}

export const UpdateTab = memo(function UpdateTab({
	initial,
	currentVersion,
	runAction,
	refreshStatus,
}: {
	initial?: QingLanUpdateView;
	currentVersion: string;
	runAction: RunAction;
	refreshStatus: () => void;
}) {
	const t = useT();
	const [info, setInfo] = useState<QingLanUpdateView | null>(initial ?? null);
	const [busy, setBusy] = useState("");
	const [note, setNote] = useState("");
	const [confirming, setConfirming] = useState<"install" | "rollback" | null>(null);

	const act = async (action: string, restart: boolean) => {
		setBusy(action);
		setNote("");
		try {
			const next = updateFrom(await runAction(action, action === "update-apply" || action === "update-rollback" ? { confirm: true } : undefined), currentVersion);
			setInfo((previous) => ({
				...(previous ?? { ok: true, currentVersion }),
				...next,
				...(restart ? { restartRequired: true } : {}),
			}));
			if (restart) setNote("操作已提交；关闭并重新启动 Percho 后生效。");
			refreshStatus();
		} catch (error) {
			setNote(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const runConfirmed = async () => {
		const mode = confirming;
		setConfirming(null);
		if (mode === "install") await act("update-apply", true);
		else if (mode === "rollback") await act("update-rollback", true);
	};

	const restart = info?.restartRequired === true;
	return (
		<div>
			<PageSection title="更新中心" description="检查、暂存、安装与回滚均绑定当前执行环境。">
				<Notice tone="info">
					原生嵌入环境未配置更新发布源：当前只提供本地版本检查；暂存、安装与回滚在此环境不可用。
				</Notice>
				<DataList
					items={[
						{ label: "当前版本", value: info?.currentVersion ?? currentVersion },
						{ label: "最新版本", value: info?.latestVersion ?? "未检查" },
						{ label: "更新可用", value: info?.hasUpdate ? "是" : "否或未检查" },
						{ label: "暂存状态", value: info?.staged ? "已暂存" : "未暂存" },
						{ label: "安装状态", value: info?.installed ? "已安装" : "未安装" },
						{ label: "可回滚", value: info?.rollbackAvailable ? "是" : "否" },
						{ label: "安装包", value: info?.assetName ?? "—" },
						{ label: "检查时间", value: formatDateTime(info?.checkedAt) },
					]}
				/>
				<div className="mt-3 flex flex-wrap gap-2">
					<Button variant="primary" size="sm" disabled={!!busy} onClick={() => void act("update-check", false)}>
						{busy === "update-check" ? "检查中" : "检查更新"}
					</Button>
					<Button size="sm" disabled={!!busy || !info?.hasUpdate} onClick={() => void act("update-stage", false)}>
						{busy === "update-stage" ? "暂存中" : "暂存安装包"}
					</Button>
					<Button size="sm" disabled={!!busy || !info?.hasUpdate} onClick={() => setConfirming("install")}>
						安装
					</Button>
					<Button tone="danger" size="sm" disabled={!!busy || !info?.rollbackAvailable} onClick={() => setConfirming("rollback")}>
						回滚
					</Button>
				</div>
				{info?.sha256 && <p className="mt-3 break-all font-mono text-ui-10 text-ink-faint">SHA-256 {info.sha256}</p>}
				{info?.error && <Notice tone="error">{info.error}</Notice>}
				{note && <Notice tone={restart ? "warning" : "info"}>{note}</Notice>}
			</PageSection>
			<Rule />
			<PageSection title="重启要求">
				<Notice tone={restart ? "warning" : "info"}>
					{restart
						? "更新已改变运行文件。必须重启 Percho，状态页才会显示新版本。"
						: "暂存和检查不会改变当前进程；安装或回滚后会明确标记重启需求。"}
				</Notice>
			</PageSection>
			{confirming && (
				<ConfirmDialog
					title={confirming === "install" ? "确认安装更新" : "确认回滚更新"}
					description={
						confirming === "install"
							? "安装会替换当前应用运行文件，并在完成后要求重启。"
							: "回滚会恢复上一次安装版本，并在完成后要求重启。"
					}
					confirmLabel={confirming === "install" ? "安装并重启" : "回滚并重启"}
					cancelLabel={t("common.cancel")}
					closeLabel={t("common.close")}
					danger
					onConfirm={() => void runConfirmed()}
					onCancel={() => setConfirming(null)}
				/>
			)}
		</div>
	);
});
