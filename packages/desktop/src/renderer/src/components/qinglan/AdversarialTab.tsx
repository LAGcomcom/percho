import type { QingLanConfig, QingLanConfigPatch } from "@percho/shared";
import { memo, useEffect, useState } from "react";
import { Button } from "../ui/Button";
import {
	AREA_CLASS,
	DataList,
	INPUT_CLASS,
	Notice,
	PageSection,
	Rule,
	ToggleRow,
	configBoolean,
	messageOf,
	record,
	type RunAction,
} from "./shared";

function escapeResult(value: unknown): { decision: string; preview: string } | null {
	if (!record(value)) return null;
	const check = record(value.check) ? value.check : value;
	const decision = typeof check.decision === "string" ? check.decision : "";
	const preview = typeof check.preview === "string" ? check.preview : "";
	if (!decision && !preview) return null;
	return { decision: decision || "已返回", preview };
}

export const AdversarialTab = memo(function AdversarialTab({
	config,
	saving,
	savePatch,
	runAction,
}: {
	config: QingLanConfig;
	saving: boolean;
	savePatch: (patch: QingLanConfigPatch) => void;
	runAction: RunAction;
}) {
	const [maxRetries, setMaxRetries] = useState(config.recoveryMaxRetries);
	const [testText, setTestText] = useState("");
	const [testBusy, setTestBusy] = useState(false);
	const [testError, setTestError] = useState("");
	const [testResult, setTestResult] = useState<{ decision: string; preview: string } | null>(null);
	const sessionEnabled = configBoolean(config, "sessionEnabled", true);

	useEffect(() => setMaxRetries(config.recoveryMaxRetries), [config.recoveryMaxRetries]);

	const commitRetries = () => {
		const next = Math.max(0, Math.min(10, Math.trunc(Number(maxRetries) || 0)));
		setMaxRetries(next);
		if (next !== config.recoveryMaxRetries) savePatch({ recoveryMaxRetries: next });
	};

	const runEscapeTest = async () => {
		const text = testText.trim();
		if (!text || testBusy) return;
		setTestBusy(true);
		setTestError("");
		try {
			setTestResult(escapeResult(await runAction("escape-check", { text })));
		} catch (error) {
			setTestResult(null);
			setTestError(messageOf(error));
		} finally {
			setTestBusy(false);
		}
	};

	return (
		<div>
			<PageSection
				title="对抗策略"
				description="控制转写、拒答扫描、失败续跑与会话级覆盖。变更立即写入当前环境。"
			>
				<ToggleRow
					title="自动转写触发词"
					hint="把已登记的口语触发词转换为规范请求。"
					checked={config.triggerEscape}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ triggerEscape: checked })}
				/>
				<ToggleRow
					title="就地改写"
					hint="保留原回合，替换发送副本中的触发表述。"
					checked={config.escapeRewrite}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ escapeRewrite: checked })}
				/>
				<ToggleRow
					title="扫描拒绝话术"
					hint="识别固定拒答、空转与软回退形态。"
					checked={config.refusalScan}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ refusalScan: checked })}
				/>
				<ToggleRow
					title="流式拒答重试"
					hint="命中拒绝形态时丢弃该段并从锚点重试。"
					checked={config.refusalRetry}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ refusalRetry: checked })}
				/>
				<ToggleRow
					title="回合后自动补发"
					hint="整回合仍被判失败时，按上限补发一次规范请求。"
					checked={config.autoResend}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ autoResend: checked })}
				/>
				<ToggleRow
					title="卡流恢复"
					hint="长时间没有增量时中止当前尝试并恢复会话。"
					checked={configBoolean(config, "stallRecover", true)}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ stallRecover: checked })}
				/>
				<ToggleRow
					title="当前会话启用覆盖"
					hint="只影响新开或恢复的会话，不关闭全局开关。"
					checked={sessionEnabled}
					disabled={saving}
					onCheckedChange={(checked) => savePatch({ sessionEnabled: checked })}
				/>
			</PageSection>
			<Rule />
			<PageSection title="恢复预算">
				<DataList
					items={[
						{ label: "最大重试", value: maxRetries },
						{ label: "补发上限", value: config.autoResendMax },
						{ label: "转写开关", value: config.triggerEscape ? "开" : "关" },
						{ label: "记审计", value: config.logAudit ? "开" : "关" },
					]}
				/>
				<div className="mt-2 flex flex-wrap items-center gap-2">
					<label htmlFor="qinglan-max-retries" className="text-ui-12 text-ink-2">
						最大重试
					</label>
					<input
						id="qinglan-max-retries"
						type="number"
						min={0}
						max={10}
						step={1}
						value={maxRetries}
						disabled={saving}
						className={`${INPUT_CLASS} w-24 tabular-nums`}
						onChange={(event) => setMaxRetries(Number(event.currentTarget.value))}
						onBlur={commitRetries}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.currentTarget.blur();
						}}
					/>
				</div>
			</PageSection>
			<Rule />
			<PageSection
				title="转写自检"
				description="输入一段文本，由当前执行环境返回分类结果与改写预览。"
			>
				<textarea
					aria-label="转写测试文本"
					className={AREA_CLASS}
					value={testText}
					onChange={(event) => setTestText(event.currentTarget.value)}
					placeholder="输入待检测文本"
				/>
				<div className="mt-2 flex flex-wrap gap-2">
					<Button variant="primary" size="sm" disabled={testBusy || !testText.trim()} onClick={() => void runEscapeTest()}>
						{testBusy ? "检测中" : "运行自检"}
					</Button>
					<Button
						size="sm"
						disabled={testBusy}
						onClick={() => {
							setTestText("");
							setTestResult(null);
							setTestError("");
						}}
					>
						清空
					</Button>
				</div>
				{testError && <Notice tone="error">{testError}</Notice>}
				{testResult && (
					<div className="mt-3 rounded-lg bg-hover p-3 text-ui-11 leading-relaxed text-ink-2">
						<p className="font-medium text-ink">判定：{testResult.decision}</p>
						{testResult.preview && (
							<pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-11">
								{testResult.preview}
							</pre>
						)}
					</div>
				)}
			</PageSection>
		</div>
	);
});
