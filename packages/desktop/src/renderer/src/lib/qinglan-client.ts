import type {
	EnvironmentRef,
	QingLanActionRequest,
	QingLanActionResult,
	QingLanConfigPatch,
	QingLanStatus,
} from "@percho/shared";
import { getExecutionApi } from "../environment-api";

export interface QingLanClient {
	readonly environment: EnvironmentRef;
	getStatus(): Promise<QingLanStatus>;
	updateConfig(patch: QingLanConfigPatch): Promise<QingLanStatus>;
	action(action: string, payload?: QingLanActionRequest["payload"]): Promise<QingLanActionResult>;
}

export function createQingLanClient(environment: EnvironmentRef): QingLanClient {
	const api = getExecutionApi(environment);
	return {
		environment,
		getStatus: () => api.qingLanGetStatus(),
		updateConfig: (patch) => api.qingLanUpdateConfig({ patch }),
		action: (action, payload) => api.qingLanAction(payload === undefined ? { action } : { action, payload }),
	};
}
