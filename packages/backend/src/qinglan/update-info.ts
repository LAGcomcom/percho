import { QINGLAN_NAME, QINGLAN_SDK_VERSION, QINGLAN_VERSION, type QingLanUpdateInfo } from "./types";

export const QINGLAN_REPOSITORY = "QinglanSFR/dsh-QingLanPierce";

export function getUpdateInfo(now = new Date()): QingLanUpdateInfo {
	return {
		plugin: QINGLAN_NAME,
		version: QINGLAN_VERSION,
		sdkVersion: QINGLAN_SDK_VERSION,
		repo: QINGLAN_REPOSITORY,
		channel: "preview",
		autoCheck: false,
		networkUsed: false,
		checkedAt: now.toISOString(),
		capabilities: {
			manualCheck: true,
			stagedInstall: false,
			atomicBackup: false,
		},
	};
}
