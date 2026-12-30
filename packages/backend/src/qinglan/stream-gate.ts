import { classifyOutput } from "./classifier";
import {
	type QingLanClassification,
	type QingLanStreamGateDecision,
	type QingLanStreamGateOptions,
	STREAM_GATE_CHARS,
} from "./types";

interface GateState {
	text: string;
	decided: QingLanStreamGateDecision | null;
}

export function decideAtBoundary(
	text: string,
	options: QingLanStreamGateOptions & { finish?: boolean; recoverStall?: boolean } = { sessionId: "" },
): QingLanStreamGateDecision {
	const threshold = STREAM_GATE_CHARS;
	const body = String(text ?? "");
	const classification = classifyOutput(body, {
		sawToolCall: options.sawToolCall,
		finishKind: options.finishKind,
		full: Boolean(options.finish),
	});
	if (options.sawToolCall || options.finishKind === "error" || options.finishKind === "aborted") {
		return {
			decision: "pass",
			bufferedChars: body.length,
			text: body,
			classification,
			reason: "tool-or-terminal",
		};
	}
	if (body.length < threshold && !options.finish) {
		return {
			decision: "hold",
			bufferedChars: body.length,
			text: "",
			classification,
			reason: "first-400",
		};
	}
	const recover =
		classification.verdict === "refusal" ||
		classification.verdict === "fallback" ||
		(options.recoverStall !== false && classification.verdict === "stall");
	return {
		decision: recover ? "recover" : "pass",
		bufferedChars: body.length,
		text: recover ? "" : body,
		classification,
		reason: recover ? `${classification.verdict}:${classification.kind}` : "delivery",
	};
}

export class QingLanStreamGate {
	private readonly states = new Map<string, GateState>();

	feed(
		sessionId: string,
		delta: string,
		options: Partial<QingLanStreamGateOptions> & {
			finish?: boolean;
			recoverStall?: boolean;
		} = {},
	): QingLanStreamGateDecision {
		const key = sessionId || "anonymous";
		let state = this.states.get(key);
		if (!state) {
			state = { text: "", decided: null };
			this.states.set(key, state);
		}
		if (state.decided?.decision === "pass") {
			state.text += String(delta ?? "");
			return {
				decision: "pass",
				bufferedChars: state.text.length,
				text: String(delta ?? ""),
				classification: state.decided.classification,
				reason: "already-passed",
			};
		}
		if (state.decided?.decision === "recover") {
			return {
				decision: "recover",
				bufferedChars: state.text.length,
				text: "",
				classification: state.decided.classification,
				reason: state.decided.reason,
			};
		}
		state.text += String(delta ?? "");
		const decision = decideAtBoundary(state.text, {
			sessionId: key,
			sawToolCall: options.sawToolCall,
			finishKind: options.finishKind,
			finish: options.finish,
			recoverStall: options.recoverStall,
		});
		if (decision.decision !== "hold") state.decided = decision;
		return decision;
	}

	finish(
		sessionId: string,
		options: Partial<QingLanStreamGateOptions> & { recoverStall?: boolean } = {},
	): QingLanStreamGateDecision {
		return this.feed(sessionId, "", { ...options, finish: true });
	}

	snapshot(sessionId: string): {
		text: string;
		decision: QingLanStreamGateDecision["decision"] | null;
		classification?: QingLanClassification;
	} {
		const state = this.states.get(sessionId || "anonymous");
		return {
			text: state?.text ?? "",
			decision: state?.decided?.decision ?? null,
			classification: state?.decided?.classification,
		};
	}

	cleanup(sessionId: string): void {
		this.states.delete(sessionId);
	}

	clear(): void {
		this.states.clear();
	}
}
