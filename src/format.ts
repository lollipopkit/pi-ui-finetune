import { homedir } from "node:os";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;
const WHITESPACE_RUN_RE = /\s+/gu;

export function formatDuration(ms: number): string {
	const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
	const total =
		safe < MS_PER_MINUTE
			? Math.floor(safe / MS_PER_SECOND)
			: Math.round(safe / MS_PER_SECOND);
	const days = Math.floor(total / 86_400);
	const hours = Math.floor((total % 86_400) / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	if (days > 0) return `${days}d ${hours}h ${minutes}m`;
	if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
	return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function formatTokens(count: number): string {
	const safe = Number.isFinite(count) ? Math.max(0, count) : 0;
	if (safe < 1000) return String(Math.round(safe));
	if (safe < 10_000) return `${(safe / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	return `${Math.round(safe / 1000)}k`;
}

export function pluralize(
	count: number,
	singular: string,
	plural = `${singular}s`,
): string {
	return count === 1 ? singular : plural;
}

/** Strips terminal control sequences so tool text cannot repaint the screen. */
export function sanitize(text: string): string {
	return stripTerminalSequences(text)
		.replaceAll("\r\n", "\n")
		.replaceAll("\t", "    ")
		.replace(CONTROL_CHARS_RE, "");
}

export function collapseWhitespace(text: string): string {
	return text.replace(WHITESPACE_RUN_RE, " ").trim();
}

export function truncateChars(text: string, max: number): string {
	const chars = Array.from(text);
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** Shows a path relative to the cwd, or to the home directory. */
export function shortPath(cwd: string, path: string): string {
	const base = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
	if (path === base) return ".";
	if (path.startsWith(`${base}/`)) return path.slice(base.length + 1);
	const home = homedir();
	if (path === home) return "~";
	if (path.startsWith(`${home}/`)) return `~/${path.slice(home.length + 1)}`;
	return path;
}

export function stringArg(args: unknown, ...keys: string[]): string | undefined {
	if (typeof args !== "object" || args === null) return undefined;
	const record = args as Record<string, unknown>;
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value !== "") return value;
	}
	return undefined;
}

export function numberArg(args: unknown, key: string): number | undefined {
	if (typeof args !== "object" || args === null) return undefined;
	const value = (args as Record<string, unknown>)[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function textContent(
	content: ReadonlyArray<{ type: string; text?: string }> | undefined,
): string {
	return (content ?? [])
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n");
}

/** Sanitized output lines without leading and trailing blank lines. */
export function outputLines(text: string): string[] {
	const lines = sanitize(text).split("\n");
	while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
	while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
	return lines;
}
