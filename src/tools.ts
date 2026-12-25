import {
	getLanguageFromPath,
	highlightCode,
	renderDiff,
	type Theme,
	type ToolDefinition,
	type ToolRenderers,
	type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { Config } from "./config.js";
import {
	formatDuration,
	numberArg,
	outputLines,
	pluralize,
	sanitize,
	shortPath,
	stringArg,
	textContent,
	truncateChars,
} from "./format.js";
import { compactCommand } from "./glance.js";
import type { ToolGroup, ToolGroups, ToolStatus } from "./groups.js";
import {
	type DotState,
	HEADER_INDENT,
	hidden,
	RESULT_INDENT,
	RESULT_LEAD,
	Rows,
	resultRows,
	statusDot,
	wrapHanging,
} from "./render.js";

export const RENDERED_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

const EXPANDED_LINES = 2000;
const LIVE_TAIL_LINES = 5;
const ERROR_PREVIEW_LINES = 3;
const DIFF_PREVIEW_LINES = 20;
const MAX_TITLE_CHARS = 300;
const EMPTY_RESULT_RE = /^(no matches found|no files found|\(empty directory\))/i;

type Context = Parameters<NonNullable<ToolDefinition["renderCall"]>>[2];

interface ResultLike {
	readonly content: ReadonlyArray<{ type: string; text?: string }>;
	readonly details?: unknown;
}

interface RowView {
	readonly toolName: string;
	readonly theme: Theme;
	readonly ctx: Context;
	readonly expanded: boolean;
}

function dotState(ctx: Context, status: ToolStatus | undefined): DotState {
	if (ctx.isError || status === "error") return "error";
	if (status === "interrupted" && ctx.isPartial) return "unknown";
	if (!ctx.isPartial) return "success";
	return ctx.executionStarted ? "busy" : "idle";
}

function expandHint(ctx: Context): string {
	return `${ctx.keyText("app.tools.expand")} to expand`;
}

function moreLines(theme: Theme, ctx: Context, count: number): string {
	return theme.fg(
		"muted",
		`… +${count} ${pluralize(count, "line")} (${expandHint(ctx)})`,
	);
}

/**
 * First `limit` lines, then a `… +N lines` hint. Expanded output keeps the last lines up to a cap, where tools put
 * exit codes and truncation notices.
 */
function preview(
	view: RowView,
	lines: readonly string[],
	limit: number,
	paint: (line: string) => string,
): string[] {
	if (view.expanded) {
		const shown = lines.slice(-EXPANDED_LINES).map(paint);
		const skipped = lines.length - shown.length;
		return skipped > 0
			? [view.theme.fg("muted", `… ${skipped} earlier ${pluralize(skipped, "line")} omitted`), ...shown]
			: shown;
	}
	const shown = lines.slice(0, limit).map(paint);
	const rest = lines.length - shown.length;
	if (rest > 0) shown.push(moreLines(view.theme, view.ctx, rest));
	return shown;
}

function pathLabel(ctx: Context, path: string | undefined): string {
	return path === undefined ? "…" : sanitize(shortPath(ctx.cwd, path));
}

function commandLabel(command: string, expanded: boolean): string {
	if (expanded) return sanitize(command);
	const lines = compactCommand(sanitize(command)).split("\n");
	const extra = lines.length > 1 ? ` … +${lines.length - 1} lines` : "";
	return truncateChars(`${lines[0] ?? ""}${extra}`, MAX_TITLE_CHARS);
}

function searchLabel(ctx: Context, args: unknown): string {
	const pattern = stringArg(args, "pattern");
	const path = stringArg(args, "path");
	const glob = stringArg(args, "glob");
	return [
		`pattern: "${sanitize(pattern ?? "…")}"`,
		path === undefined ? "" : `path: ${pathLabel(ctx, path)}`,
		glob === undefined ? "" : `glob: ${sanitize(glob)}`,
	]
		.filter(Boolean)
		.join(", ");
}

function readLabel(ctx: Context, args: unknown): string {
	const path = pathLabel(ctx, stringArg(args, "path", "file_path"));
	const offset = numberArg(args, "offset");
	const limit = numberArg(args, "limit");
	if (offset === undefined && limit === undefined) return path;
	const start = offset ?? 1;
	return `${path}:${start}${limit === undefined ? "" : `-${start + limit - 1}`}`;
}

function title(view: RowView, args: unknown, groups: ToolGroups): string {
	const { ctx, theme } = view;
	const muted = (text: string) => theme.fg("muted", text);
	switch (view.toolName) {
		case "read":
			return `${theme.bold("Read")}(${readLabel(ctx, args)})`;
		case "grep":
		case "find":
			return `${theme.bold("Search")}(${searchLabel(ctx, args)})`;
		case "ls":
			return `${theme.bold("List")}(${pathLabel(ctx, stringArg(args, "path") ?? ctx.cwd)})`;
		case "edit":
			return `${theme.bold("Edit")}(${pathLabel(ctx, stringArg(args, "path", "file_path"))})`;
		case "write":
			return `${theme.bold("Write")}(${pathLabel(ctx, stringArg(args, "path", "file_path"))})`;
		case "bash": {
			const command = stringArg(args, "command");
			const elapsed = groups.shellElapsed(ctx.toolCallId);
			const timeout = numberArg(args, "timeout");
			return [
				`${theme.bold("Bash")}(${command === undefined ? "…" : commandLabel(command, view.expanded)})`,
				elapsed === undefined ? "" : muted(` · ${formatDuration(elapsed)}`),
				timeout === undefined || timeout <= 0
					? ""
					: muted(` · timeout ${formatDuration(timeout * 1000)}`),
			].join("");
		}
		default:
			return theme.bold(view.toolName);
	}
}

function errorBody(view: RowView, text: string): string[] {
	const lines = outputLines(text);
	if (lines.length === 0) return [view.theme.fg("error", "Error")];
	return preview(view, lines, ERROR_PREVIEW_LINES, (line) =>
		view.theme.fg("error", line),
	);
}

function countBody(view: RowView, lines: readonly string[], stat: string): string[] {
	const { theme } = view;
	const only = lines.length === 1 ? lines[0] : undefined;
	if (lines.length === 0 || (only !== undefined && EMPTY_RESULT_RE.test(only))) {
		return [theme.fg("muted", only ?? "No results")];
	}
	if (view.expanded) return preview(view, lines, EXPANDED_LINES, (line) => theme.fg("toolOutput", line));
	return [`${stat} ${theme.fg("muted", `(${expandHint(view.ctx)})`)}`];
}

function bashBody(
	view: RowView,
	text: string,
	partial: boolean,
	previewLines: number,
): string[] {
	const { theme } = view;
	const lines = outputLines(text);
	if (partial) {
		if (lines.length === 0) return [theme.fg("muted", "Running…")];
		const tail = lines.slice(-LIVE_TAIL_LINES).map((line) => theme.fg("muted", line));
		const above = lines.length - tail.length;
		return above > 0
			? [theme.fg("muted", `… +${above} ${pluralize(above, "line")}`), ...tail]
			: tail;
	}
	if (lines.length === 0) return [theme.fg("muted", "(No output)")];
	return preview(view, lines, previewLines, (line) => theme.fg("toolOutput", line));
}

function writeBody(view: RowView, args: unknown): string[] {
	const { theme } = view;
	const content = typeof args === "object" && args !== null
		? (args as Record<string, unknown>).content
		: undefined;
	if (typeof content !== "string") return [];
	const total = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length;
	const stat = `Wrote ${theme.bold(String(total))} ${pluralize(total, "line")}`;
	if (!view.expanded) {
		return [total === 0 ? stat : `${stat} ${theme.fg("muted", `(${expandHint(view.ctx)})`)}`];
	}
	const path = stringArg(args, "path", "file_path");
	const lang = path === undefined ? undefined : getLanguageFromPath(path);
	return [stat, ...preview(view, highlightCode(sanitize(content), lang), EXPANDED_LINES, (l) => l)];
}

function editBody(view: RowView, result: ResultLike): string[] {
	const details = result.details as { diff?: unknown } | undefined;
	const diff = typeof details?.diff === "string" ? details.diff : "";
	if (diff === "") return [view.theme.fg("muted", sanitize(textContent(result.content)))];
	return preview(view, renderDiff(sanitize(diff)).split("\n"), DIFF_PREVIEW_LINES, (line) => line);
}

function resultBody(
	view: RowView,
	result: ResultLike,
	options: ToolRenderResultOptions,
	config: Config,
): string[] {
	const { theme, ctx } = view;
	const text = textContent(result.content);
	if (ctx.isError) return errorBody(view, text);
	const lines = outputLines(text);
	switch (view.toolName) {
		case "read": {
			if (result.content.some((part) => part.type === "image")) return ["Read image"];
			const details = result.details as { truncation?: { truncated?: boolean } } | undefined;
			const truncated = details?.truncation?.truncated === true;
			const stat = `Read ${theme.bold(String(lines.length))} ${pluralize(lines.length, "line")}${truncated ? theme.fg("warning", " (truncated)") : ""}`;
			return countBody(view, lines, stat);
		}
		case "grep":
			return countBody(view, lines, `Found ${theme.bold(String(lines.length))} ${pluralize(lines.length, "line")}`);
		case "find":
			return countBody(view, lines, `Found ${theme.bold(String(lines.length))} ${pluralize(lines.length, "file")}`);
		case "ls":
			return countBody(view, lines, `Listed ${theme.bold(String(lines.length))} ${pluralize(lines.length, "entry", "entries")}`);
		case "bash":
			return bashBody(view, text, options.isPartial, config.bashPreviewLines);
		case "edit":
			return editBody(view, result);
		case "write":
			return writeBody(view, ctx.args);
		default:
			return preview(view, lines, config.bashPreviewLines, (line) => theme.fg("toolOutput", line));
	}
}

interface Counts {
	search: number;
	read: number;
	list: number;
	shell: number;
}

const SUMMARY: Record<keyof Counts, { live: string; done: string; one: string; many: string }> = {
	search: { live: "searching for", done: "searched for", one: "pattern", many: "patterns" },
	read: { live: "reading", done: "read", one: "file", many: "files" },
	list: { live: "listing", done: "listed", one: "directory", many: "directories" },
	shell: { live: "running", done: "ran", one: "shell command", many: "shell commands" },
};

function countGroup(group: ToolGroup): Counts {
	const paths = new Set<string>();
	const counts: Counts = { search: 0, read: 0, list: 0, shell: 0 };
	for (const { glance } of group.members) {
		if (glance === undefined) continue;
		if (glance.kind === "read" && glance.path !== undefined) paths.add(glance.path);
		else counts[glance.kind] += 1;
	}
	counts.read += paths.size;
	return counts;
}

/** `Read 2 files, ran 1 shell command (1 failed)` — present tense while the group is live. */
function groupSummary(theme: Theme, group: ToolGroup): string {
	const counts = countGroup(group);
	const parts = (Object.keys(SUMMARY) as Array<keyof Counts>).flatMap((kind) => {
		const count = counts[kind];
		if (count === 0) return [];
		const words = SUMMARY[kind];
		return [`${group.live ? words.live : words.done} ${theme.bold(String(count))} ${count === 1 ? words.one : words.many}`];
	});
	const text = parts.join(", ");
	const failed = group.members.filter((m) => m.status === "error").length;
	const interrupted = group.members.filter((m) => m.status === "interrupted").length;
	const outcome = [
		failed > 0 ? `${failed} failed` : "",
		interrupted > 0 ? `${interrupted} interrupted` : "",
	]
		.filter(Boolean)
		.join(", ");
	const capped = text.charAt(0).toUpperCase() + text.slice(1);
	return outcome === "" ? capped : `${capped} (${outcome})`;
}

function groupRows(
	theme: Theme,
	ctx: Context,
	group: ToolGroup,
	groups: ToolGroups,
): (width: number) => string[] {
	const summary = groupSummary(theme, group);
	const hint = ` (${expandHint(ctx)})`;
	const lastFailed = group.members.at(-1)?.status === "error";
	const interrupted = group.members.some((m) => m.status === "interrupted");
	let header: string;
	let activity: string | undefined;
	if (group.live) {
		const dot = lastFailed
			? statusDot(theme, "error", true)
			: statusDot(theme, "busy", groups.dotVisible());
		const elapsed = groups.groupElapsed(group);
		header = `${dot} ${summary}${elapsed === undefined ? "" : theme.fg("muted", ` · ${formatDuration(elapsed)}`)}…${theme.fg("muted", hint)}`;
		const text = groups.activity(group);
		if (text !== undefined) {
			const suffix =
				text.elapsedMs === undefined
					? ""
					: text.lines > 0
						? ` (${formatDuration(text.elapsedMs)} · ${text.lines} ${pluralize(text.lines, "line")})`
						: ` (${formatDuration(text.elapsedMs)})`;
			activity = theme.fg("muted", `${RESULT_LEAD}${text.hint}${suffix}`);
		}
	} else {
		const gutter = lastFailed
			? `${statusDot(theme, "error", true)} `
			: interrupted
				? `${statusDot(theme, "unknown", true)} `
				: HEADER_INDENT;
		header = `${gutter}${theme.fg("muted", `${summary}${hint}`)}`;
	}
	return (width) => [
		...wrapHanging(header, width, HEADER_INDENT.length),
		...(activity === undefined ? [] : wrapHanging(activity, width, RESULT_INDENT.length)),
	];
}

export function createRenderers(
	groups: ToolGroups,
	config: Config,
): Map<string, ToolRenderers> {
	const renderers = new Map<string, ToolRenderers>();
	for (const toolName of RENDERED_TOOLS) {
		if (!config.tools.has(toolName)) continue;
		renderers.set(toolName, {
			renderShell: "self",
			renderCall(args: unknown, theme: Theme, ctx: Context): Component {
				groups.track(ctx.toolCallId, ctx.invalidate);
				const membership = groups.membership(ctx.toolCallId, ctx.expanded);
				if (membership !== undefined && !membership.group.expanded) {
					return membership.leader
						? new Rows(groupRows(theme, ctx, membership.group, groups), ctx.outputPad)
						: hidden;
				}
				const view = { toolName, theme, ctx, expanded: ctx.expanded };
				const dot = statusDot(theme, dotState(ctx, groups.statusOf(ctx.toolCallId)), groups.dotVisible());
				const header = `${dot} ${title(view, args, groups)}`;
				const unavailable =
					groups.statusOf(ctx.toolCallId) === "interrupted" && ctx.isPartial
						? theme.fg("warning", "Result unavailable (interrupted)")
						: undefined;
				return new Rows(
					(width) => [
						...wrapHanging(header, width, HEADER_INDENT.length),
						...(unavailable === undefined ? [] : resultRows(theme, [unavailable], width)),
					],
					ctx.outputPad,
				);
			},
			renderResult(
				result: ResultLike,
				options: ToolRenderResultOptions,
				theme: Theme,
				ctx: Context,
			): Component {
				const membership = groups.membership(ctx.toolCallId, ctx.expanded);
				if (membership !== undefined && !membership.group.expanded) return hidden;
				const view = { toolName, theme, ctx, expanded: options.expanded };
				const body = resultBody(view, result, options, config);
				return body.length === 0
					? hidden
					: new Rows((width) => resultRows(theme, body, width), ctx.outputPad);
			},
		});
	}
	return renderers;
}
