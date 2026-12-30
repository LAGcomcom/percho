import type { QingLanConfigPatch } from "@percho/shared";
import { create } from "zustand";
import {
	actionData,
	actionStatus,
	errorText,
	type QingLanClient,
} from "../components/qinglan/client";
import type { QingLanStatusView } from "../components/qinglan/types";

interface QingLanStoreState {
	status: QingLanStatusView | null;
	binding: string | null;
	loading: boolean;
	saving: boolean;
	loadError: string | null;
	saveError: string | null;
	actionError: string | null;
	lastSavedAt: number | null;
	load(client: QingLanClient, binding?: string, force?: boolean): Promise<void>;
	update(client: QingLanClient, patch: QingLanConfigPatch): Promise<QingLanStatusView | null>;
	run(client: QingLanClient, action: string, payload?: Record<string, unknown>): Promise<unknown>;
	reset(): void;
}

let loadSequence = 0;
let saveSequence = 0;

const INITIAL = {
	status: null,
	binding: null,
	loading: false,
	saving: false,
	loadError: null,
	saveError: null,
	actionError: null,
	lastSavedAt: null,
} satisfies Pick<
	QingLanStoreState,
	"status" | "binding" | "loading" | "saving" | "loadError" | "saveError" | "actionError" | "lastSavedAt"
>;

export const useQingLanStore = create<QingLanStoreState>()((set, get) => ({
	...INITIAL,
	async load(client, binding = client.binding ?? "unknown", force = false) {
		const current = get();
		if (!force && current.status && current.binding === binding && !current.loading) return;
		const sequence = ++loadSequence;
		set({
			binding,
			loading: true,
			loadError: null,
			...(current.binding && current.binding !== binding ? { status: null } : {}),
		});
		try {
			const status = await client.getStatus();
			if (sequence !== loadSequence) return;
			set({ status, loading: false, loadError: null, binding });
		} catch (error) {
			if (sequence !== loadSequence) return;
			set({ loading: false, loadError: errorText(error) });
		}
	},
	async update(client, patch) {
		if (get().saving) return null;
		const sequence = ++saveSequence;
		set({ saving: true, saveError: null });
		try {
			const status = await client.updateConfig(patch);
			if (sequence !== saveSequence) return null;
			set({ status, saving: false, saveError: null, lastSavedAt: Date.now() });
			return status;
		} catch (error) {
			if (sequence !== saveSequence) return null;
			set({ saving: false, saveError: errorText(error) });
			return null;
		}
	},
	async run(client, action, payload) {
		set({ actionError: null });
		try {
			const result = await client.action(action, payload);
			const nextStatus = actionStatus(result);
			if (nextStatus) set({ status: nextStatus });
			return actionData(result);
		} catch (error) {
			set({ actionError: errorText(error) });
			throw error;
		}
	},
	reset() {
		loadSequence += 1;
		saveSequence += 1;
		set({ ...INITIAL });
	},
}));
