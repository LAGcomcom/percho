import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import { inflateRawSync } from "node:zlib";
import type { QingLanSkillLimits } from "./types";

export const ZIP_HARD_LIMITS: QingLanSkillLimits = {
	maxEntries: 200,
	maxFileBytes: 2 * 1024 * 1024,
	maxTotalBytes: 12 * 1024 * 1024,
};

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

export class ZipError extends Error {
	constructor(
		message: string,
		readonly code = "ZIP_INVALID",
	) {
		super(message);
		this.name = "ZipError";
	}
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let index = 0; index < 256; index++) {
		let value = index;
		for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		table[index] = value >>> 0;
	}
	return table;
})();

export function crc32(input: Uint8Array): number {
	let crc = 0xffffffff;
	for (const value of input) crc = (CRC_TABLE[(crc ^ value) & 0xff] ?? 0) ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
	name: string;
	path: string;
	isDirectory: boolean;
	method: number;
	flags: number;
	compressedSize: number;
	uncompressedSize: number;
	size: number;
	crc32: number;
	externalAttributes: number;
	data: Buffer;
}

interface CentralEntry {
	rawName: string;
	path: string;
	isDirectory: boolean;
	flags: number;
	method: number;
	expectedCrc: number;
	compressedSize: number;
	uncompressedSize: number;
	externalAttributes: number;
	localOffset: number;
	nameBytes: Buffer;
}

function limitsFor(limits?: Partial<QingLanSkillLimits>): QingLanSkillLimits {
	return {
		maxEntries: Math.min(
			ZIP_HARD_LIMITS.maxEntries,
			Math.max(0, Math.trunc(limits?.maxEntries ?? ZIP_HARD_LIMITS.maxEntries)),
		),
		maxFileBytes: Math.min(
			ZIP_HARD_LIMITS.maxFileBytes,
			Math.max(0, Math.trunc(limits?.maxFileBytes ?? ZIP_HARD_LIMITS.maxFileBytes)),
		),
		maxTotalBytes: Math.min(
			ZIP_HARD_LIMITS.maxTotalBytes,
			Math.max(0, Math.trunc(limits?.maxTotalBytes ?? ZIP_HARD_LIMITS.maxTotalBytes)),
		),
	};
}

function findEocd(buffer: Buffer): number {
	const lower = Math.max(0, buffer.length - 22 - 0xffff);
	for (let offset = buffer.length - 22; offset >= lower; offset--) {
		if (buffer.readUInt32LE(offset) !== SIG_EOCD) continue;
		const comment = buffer.readUInt16LE(offset + 20);
		if (offset + 22 + comment === buffer.length) return offset;
	}
	throw new ZipError("ZIP EOCD not found", "ZIP_EOCD_MISSING");
}

function validatePath(raw: string): { path: string; isDirectory: boolean } {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: 有意拒绝 ZIP 路径里的 ASCII 控制字符
	if (!raw || raw.length > 512 || raw.includes("\\") || /[\u0000-\u001f\u007f]/u.test(raw)) {
		throw new ZipError("Unsafe ZIP path", "ZIP_PATH_REJECTED");
	}
	if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || raw.includes(":"))
		throw new ZipError("Absolute ZIP path", "ZIP_PATH_REJECTED");
	const isDirectory = raw.endsWith("/");
	const path = isDirectory ? raw.slice(0, -1) : raw;
	const parts = path.split("/");
	for (const part of parts) {
		if (!part || part === "." || part === ".." || part.endsWith(".") || part.endsWith(" ")) {
			throw new ZipError("ZIP path traversal", "ZIP_PATH_REJECTED");
		}
		if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
			throw new ZipError("Reserved ZIP filename", "ZIP_PATH_REJECTED");
	}
	return { path, isDirectory };
}

function decodeName(bytes: Uint8Array): string {
	try {
		return UTF8.decode(bytes);
	} catch {
		throw new ZipError("ZIP entry name is not UTF-8", "ZIP_NAME_ENCODING");
	}
}

function centralEntries(buffer: Buffer, eocd: number, limits: QingLanSkillLimits): CentralEntry[] {
	const disk = buffer.readUInt16LE(eocd + 4);
	const centralDisk = buffer.readUInt16LE(eocd + 6);
	const onDisk = buffer.readUInt16LE(eocd + 8);
	const total = buffer.readUInt16LE(eocd + 10);
	const size = buffer.readUInt32LE(eocd + 12);
	const offset = buffer.readUInt32LE(eocd + 16);
	if ([total, size, offset, onDisk].some((value) => value === 0xffff || value === 0xffffffff)) {
		throw new ZipError("ZIP64 is unsupported", "ZIP_UNSUPPORTED");
	}
	if (disk !== 0 || centralDisk !== 0 || onDisk !== total)
		throw new ZipError("Multi-disk ZIP is unsupported", "ZIP_UNSUPPORTED");
	if (total > limits.maxEntries)
		throw new ZipError(`ZIP has ${total} entries; max ${limits.maxEntries}`, "ZIP_TOO_MANY_ENTRIES");
	if (offset + size !== eocd || size < total * 46)
		throw new ZipError("Invalid ZIP central directory", "ZIP_CORRUPT");
	let cursor = offset;
	let declaredTotal = 0;
	const result: CentralEntry[] = [];
	for (let index = 0; index < total; index++) {
		if (cursor + 46 > eocd || buffer.readUInt32LE(cursor) !== SIG_CENTRAL)
			throw new ZipError("Invalid central entry", "ZIP_CORRUPT");
		const flags = buffer.readUInt16LE(cursor + 8);
		const method = buffer.readUInt16LE(cursor + 10);
		const expectedCrc = buffer.readUInt32LE(cursor + 16);
		const compressedSize = buffer.readUInt32LE(cursor + 20);
		const uncompressedSize = buffer.readUInt32LE(cursor + 24);
		const nameLength = buffer.readUInt16LE(cursor + 28);
		const extraLength = buffer.readUInt16LE(cursor + 30);
		const commentLength = buffer.readUInt16LE(cursor + 32);
		const diskStart = buffer.readUInt16LE(cursor + 34);
		const externalAttributes = buffer.readUInt32LE(cursor + 38);
		const localOffset = buffer.readUInt32LE(cursor + 42);
		const recordLength = 46 + nameLength + extraLength + commentLength;
		if (cursor + recordLength > eocd) throw new ZipError("Central entry overrun", "ZIP_CORRUPT");
		if (flags & 0x0001 || flags & 0x0040) throw new ZipError("Encrypted ZIP is unsupported", "ZIP_ENCRYPTED");
		if (diskStart !== 0 || (method !== 0 && method !== 8))
			throw new ZipError("Unsupported ZIP entry", "ZIP_UNSUPPORTED");
		if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff)
			throw new ZipError("ZIP64 entry is unsupported", "ZIP_UNSUPPORTED");
		const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
		const rawName = decodeName(nameBytes);
		const pathInfo = validatePath(rawName);
		const unixType = (externalAttributes >>> 16) & 0o170000;
		if (unixType === 0o120000) throw new ZipError("Symlink ZIP entry is forbidden", "ZIP_SYMLINK_REJECTED");
		const isDirectory = pathInfo.isDirectory || unixType === 0o040000 || (externalAttributes & 0x10) !== 0;
		if (!isDirectory) {
			if (uncompressedSize > limits.maxFileBytes)
				throw new ZipError("ZIP file exceeds per-file limit", "ZIP_FILE_TOO_LARGE");
			declaredTotal += uncompressedSize;
			if (declaredTotal > limits.maxTotalBytes)
				throw new ZipError("ZIP exceeds total extraction limit", "ZIP_TOTAL_TOO_LARGE");
		}
		if (localOffset >= eocd) throw new ZipError("ZIP local header offset is invalid", "ZIP_CORRUPT");
		result.push({
			rawName,
			path: pathInfo.path,
			isDirectory,
			flags,
			method,
			expectedCrc,
			compressedSize,
			uncompressedSize,
			externalAttributes,
			localOffset,
			nameBytes: Buffer.from(nameBytes),
		});
		cursor += recordLength;
	}
	if (cursor !== offset + size)
		throw new ZipError("ZIP central directory contains trailing data", "ZIP_CORRUPT");
	const kinds = new Map<string, string>();
	for (const entry of result) {
		const key = entry.path.toLowerCase();
		if (kinds.has(key)) throw new ZipError("Duplicate ZIP path", "ZIP_DUPLICATE_ENTRY");
		kinds.set(key, entry.isDirectory ? "dir" : "file");
	}
	for (const entry of result) {
		const parts = entry.path.toLowerCase().split("/");
		for (let index = 1; index < parts.length; index++) {
			if (kinds.get(parts.slice(0, index).join("/")) === "file")
				throw new ZipError("ZIP path crosses a file", "ZIP_PATH_CONFLICT");
		}
	}
	return result;
}

export function readZipEntries(input: Buffer | Uint8Array, limits?: Partial<QingLanSkillLimits>): ZipEntry[] {
	const buffer = Buffer.isBuffer(input)
		? input
		: Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	const bounded = limitsFor(limits);
	const eocd = findEocd(buffer);
	const entries: ZipEntry[] = [];
	let actualTotal = 0;
	for (const meta of centralEntries(buffer, eocd, bounded)) {
		const local = meta.localOffset;
		if (local + 30 > eocd || buffer.readUInt32LE(local) !== SIG_LOCAL)
			throw new ZipError("Invalid ZIP local header", "ZIP_CORRUPT");
		if (buffer.readUInt16LE(local + 6) & 0x0001)
			throw new ZipError("Encrypted ZIP is unsupported", "ZIP_ENCRYPTED");
		if (buffer.readUInt16LE(local + 8) !== meta.method)
			throw new ZipError("ZIP method mismatch", "ZIP_CORRUPT");
		const nameLength = buffer.readUInt16LE(local + 26);
		const extraLength = buffer.readUInt16LE(local + 28);
		const dataStart = local + 30 + nameLength + extraLength;
		const dataEnd = dataStart + meta.compressedSize;
		if (dataEnd > eocd) throw new ZipError("ZIP data overrun", "ZIP_CORRUPT");
		if (!buffer.subarray(local + 30, local + 30 + nameLength).equals(meta.nameBytes))
			throw new ZipError("ZIP filename mismatch", "ZIP_CORRUPT");
		const compressed = buffer.subarray(dataStart, dataEnd);
		let data: Buffer;
		if (meta.isDirectory) data = Buffer.alloc(0);
		else if (meta.method === 0) data = Buffer.from(compressed);
		else {
			try {
				data = inflateRawSync(compressed, { maxOutputLength: meta.uncompressedSize + 1 });
			} catch {
				throw new ZipError("ZIP deflate data is invalid or exceeds its declared size", "ZIP_DEFLATE_INVALID");
			}
		}
		if (data.length !== meta.uncompressedSize || data.length > bounded.maxFileBytes)
			throw new ZipError("ZIP extracted size mismatch", "ZIP_SIZE_MISMATCH");
		actualTotal += data.length;
		if (actualTotal > bounded.maxTotalBytes)
			throw new ZipError("ZIP exceeds total extraction limit", "ZIP_TOTAL_TOO_LARGE");
		if (crc32(data) !== meta.expectedCrc) throw new ZipError("ZIP CRC32 mismatch", "ZIP_CRC_MISMATCH");
		entries.push({
			name: meta.rawName,
			path: meta.path,
			isDirectory: meta.isDirectory,
			method: meta.method,
			flags: meta.flags,
			compressedSize: meta.compressedSize,
			uncompressedSize: meta.uncompressedSize,
			size: data.length,
			crc32: meta.expectedCrc,
			externalAttributes: meta.externalAttributes,
			data,
		});
	}
	return entries;
}

function assertInside(root: string, target: string): void {
	const rel = relative(root, target);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
		throw new ZipError("ZIP extraction path escapes destination", "ZIP_PATH_REJECTED");
}

function ensureDirectories(root: string, parts: string[]): void {
	let current = root;
	for (const part of parts) {
		const next = resolve(current, part);
		assertInside(root, next);
		try {
			const stat = lstatSync(next);
			if (stat.isSymbolicLink() || !stat.isDirectory())
				throw new ZipError("Unsafe ZIP extraction directory", "ZIP_UNSAFE_DEST");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			mkdirSync(next, { mode: 0o700 });
		}
		current = next;
	}
}

export function extractZipToDir(
	input: Buffer | Uint8Array,
	destination: string,
	limits?: Partial<QingLanSkillLimits>,
): {
	direntories: string[];
	files: string[];
	bytes: number;
} {
	const entries = readZipEntries(input, limits);
	const root = resolve(destination);
	mkdirSync(root, { recursive: true });
	const realRoot = realpathSync(root);
	const files: string[] = [];
	const directories: string[] = [];
	let bytes = 0;
	for (const entry of entries) {
		const parts = entry.path.split("/");
		if (entry.isDirectory) {
			ensureDirectories(realRoot, parts);
			directories.push(entry.path);
			continue;
		}
		ensureDirectories(realRoot, parts.slice(0, -1));
		const target = resolve(realRoot, ...parts);
		assertInside(realRoot, target);
		writeFileSync(target, entry.data, { flag: "wx", mode: 0o600 });
		files.push(entry.path);
		bytes += entry.data.length;
	}
	return { direntories: directories, files, bytes };
}
