import { create } from "zustand";
import { useQingLanStore } from "./qinglan";
import {
	claimActivation,
	currentNavigationToken,
	currentUserIntentToken,
	noteUserIntent,
	subscribeNavigation,
} from "./session-navigation";

interface QingLanNavigationState {
	open: boolean;
	openPage: () => void;
	closePage: () => void;
}

/** Tokens claimed by the current QingLan visit; any other navigation invalidates them. */
let owner = { activation: -1, intent: -1 };
const owns = () => owner.activation === currentNavigationToken() && owner.intent === currentUserIntentToken();

/** Window-local native workspace selection. Closing returns to the currently selected chat/channel. */
export const useQingLanNavigation = create<QingLanNavigationState>((set, get) => ({
	open: false,
	openPage: () => {
		noteUserIntent();
		claimActivation();
		owner = { activation: currentNavigationToken(), intent: currentUserIntentToken() };
		if (get().open) return;
		// Drop the previous read so mounting the page issues a fresh qingLanGetStatus.
		useQingLanStore.getState().reset();
		set({ open: true });
	},
	closePage: () => set({ open: false }),
}));

/** Session/新会话/计划/频道等任何其它导航都会离开 QingLan 工作区（与计划页同一套导航令牌）。 */
export function initQingLanNavigation(): () => void {
	return subscribeNavigation(() => {
		queueMicrotask(() => {
			if (!owns() && useQingLanNavigation.getState().open) useQingLanNavigation.setState({ open: false });
		});
	});
}
