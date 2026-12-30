import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { QingLanResources } from "./resources";
import type { QingLanKnowledgeResult, QingLanKnowledgeTopic } from "./types";

const TOPIC_ID = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED = new Set(["__proto__", "prototype", "constructor"]);
const MAX_READ_CHARS = 16_000;
const MAX_SNIPPET_CHARS = 240;
const MAX_QUERY_CHARS = 200;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

interface KnowledgeIndex {
	version?: number;
	topics?: Record<string, { file?: unknown; title?: unknown; summary?: unknown }>;
}

export class QingLanKnowledge {
	constructor(private readonly resources: QingLanResources) {}

	private index(): Record<string, { file: string; title: string; summary: string }> {
		const parsed = JSON.parse(this.resources.readText("knowledge/index.json"));
		const source = parsed as KnowledgeIndex;
		if (!source || typeof source !== "object" || !source.topics || typeof source.topics !== "object") {
			throw new Error("Knowledge index is missing topics");
		}
		const result: Record<string, { file: string; title: string; summary: string }> = {};
		for (const [id, raw] of Object.entries(source.topics)) {
			if (!TOPIC_ID.test(id) || RESERVED.has(id) || !raw || typeof raw !== "object") continue;
			if (typeof raw.file !== "string" || typeof raw.title !== "string" || typeof raw.summary !== "string")
				continue;
			this.resources.safeKnowledgeFile(raw.file);
			result[id] = { file: raw.file, title: raw.title.trim(), summary: raw.summary.trim() };
		}
		return result;
	}

	list(): QingLanKnowledgeTopic[] {
		return Object.entries(this.index()).map(([id, topic]) => ({ id, ...topic }));
	}

	read(id: string): QingLanKnowledgeResult {
		if (!TOPIC_ID.test(id) || RESERVED.has(id)) throw new Error("Invalid knowledge topic");
		const topic = this.index()[id];
		if (!topic) throw new Error(`Unknown knowledge topic: ${id}`);
		const safePath = this.resources.safeKnowledgeFile(topic.file);
		const realRoot = realpathSync(resolve(this.resources.root, "knowledge"));
		const realPath = realpathSync(safePath);
		if (
			!realPath.startsWith(`${realRoot}\\`) &&
			!realPath.startsWith(`${realRoot}/`) &&
			realPath !== realRoot
		) {
			throw new Error("Knowledge path rejected");
		}
		const raw = readFileSync(realPath, "utf8").replace(/^\uFEFF/, "");
		const truncated = raw.length > MAX_READ_CHARS;
		const content = truncated ? `${raw.slice(0, MAX_READ_CHARS - 1)}…` : raw;
		return {
			id,
			...topic,
			content,
			chars: content.length,
			sourceChars: raw.length,
			truncated,
		};
	}

	search(
		query: string,
		requestedLimit = DEFAULT_LIMIT,
	): Array<
		QingLanKnowledgeTopic & {
			snippet: string;
			snippetTruncated: boolean;
			score: number;
		}
	> {
		const text = String(query ?? "")
			.trim()
			.slice(0, MAX_QUERY_CHARS);
		if (!text) return [];
		const limit = Math.max(1, Math.min(MAX_LIMIT, Math.trunc(Number(requestedLimit) || DEFAULT_LIMIT)));
		const tokens = this.tokens(text);
		return Object.entries(this.index())
			.map(([id, topic], order) => {
				const content = this.read(id).content;
				const title = topic.title.toLowerCase();
				const summary = topic.summary.toLowerCase();
				const body = content.toLowerCase();
				let score = 0;
				const matched: string[] = [];
				for (const token of tokens) {
					const titleHits = count(title, token);
					const summaryHits = count(summary, token);
					const bodyHits = count(body, token);
					if (!titleHits && !summaryHits && !bodyHits) continue;
					matched.push(token);
					const weight = 4 + Math.min(8, token.length);
					score += titleHits * weight * 5 + summaryHits * weight * 2 + Math.min(6, bodyHits) * weight;
				}
				if (topic.title.toLowerCase().includes(text.toLowerCase())) score += 40;
				if (topic.summary.toLowerCase().includes(text.toLowerCase())) score += 16;
				if (!score) return null;
				const snippet = this.snippet(content, matched.length ? matched : tokens);
				return { id, ...topic, snippet, snippetTruncated: content.length > MAX_SNIPPET_CHARS, score, order };
			})
			.filter((row): row is NonNullable<typeof row> => Boolean(row))
			.sort((left, right) => right.score - left.score || left.order - right.order)
			.slice(0, limit)
			.map(({ order: _order, ...row }) => row);
	}

	private tokens(query: string): string[] {
		const lower = query.toLowerCase().replace(/\s+/g, " ").trim();
		const result = new Set<string>();
		for (const word of lower.match(/[a-z0-9][a-z0-9_.+-]{1,}/g) ?? []) result.add(word);
		for (const chunk of lower.replace(/[^\u3400-\u9fff]+/g, " ").split(" ")) {
			if (!chunk) continue;
			if (chunk.length === 1) result.add(chunk);
			else {
				if (chunk.length <= 8) result.add(chunk);
				for (let index = 0; index < chunk.length - 1; index++) result.add(chunk.slice(index, index + 2));
			}
		}
		return [...result].slice(0, 24);
	}

	private snippet(content: string, tokens: string[]): string {
		const flat = content.replace(/\s+/g, " ").trim();
		const lower = flat.toLowerCase();
		let hit = -1;
		for (const token of tokens) {
			const index = lower.indexOf(token);
			if (index >= 0 && (hit < 0 || index < hit)) hit = index;
		}
		const half = Math.floor((MAX_SNIPPET_CHARS - 2) / 2);
		const start = Math.max(0, (hit < 0 ? 0 : hit) - half);
		const end = Math.min(flat.length, start + MAX_SNIPPET_CHARS - 2);
		let snippet = flat.slice(start, end).trim();
		if (start > 0) snippet = `…${snippet}`;
		if (end < flat.length) snippet = `${snippet}…`;
		return snippet.slice(0, MAX_SNIPPET_CHARS);
	}
}

function count(haystack: string, needle: string): number {
	let total = 0;
	let cursor = 0;
	while (total < 20) {
		const found = haystack.indexOf(needle, cursor);
		if (found < 0) break;
		total++;
		cursor = found + needle.length;
	}
	return total;
}
