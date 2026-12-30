import { type EnvironmentHandlers, QINGLAN_CHANNELS } from "@percho/shared";
import { registerInvokeHandlers } from "./invoke";

/** QingLan uses the same environment-bound handler table as local chats and SSH runtimes. */
export function registerQingLanIpc(execution: EnvironmentHandlers): void {
	registerInvokeHandlers(QINGLAN_CHANNELS, execution);
}
