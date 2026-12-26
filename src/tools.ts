import {
	getLanguageFromPath,
	highlightCode,
	renderDiff,
	type Theme,
	type ToolDefinition,
	type ToolRenderers,
	type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Palette, Paint } from "./color.js";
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

export const EXPANDED_LINES = 2000;
const LIVE_TAIL_LINES = 5;
const ERROR_PREVIEW_LINES = 3;
const DIFF_PREVIEW_LINES = 20;
export const MAX_TITLE_CHARS = 300;
const DIFF_LINE_END_RE = /\x1b\[(?:22;)?39m$/;
const EMPTY_RESULT_RE = /^(no matches found|no files found|\(empty directory\))/i;

export type Context = Parameters<NonNullable<ToolDefinition["renderCall"]>>[2];

export interface ResultLike {
	readonly content: ReadonlyArray<{ type: string; text?: string }>;
	readonly details?: unknown;
}

export interface RowView {
	readonly toolName: string;
	readonly theme: Theme;
	readonly paint: Paint;
	readonly ctx: Context;
	readonly expanded: boolean;
}

export function dotState(ctx: Context, status: ToolStatus | undefined): DotState {
	if (ctx.isError || status === "error") return "error";
	if (status === "interrupted" && ctx.isPartial) return "unknown";
	if (!ctx.isPartial) return "success";
	return ctx.executionStarted ? "busy" : "idle";
}

export function expandHint(ctx: Context): string {
	return `${ctx.keyText("app.tools.expand")} to expand`;
}

function moreLines(paint: Paint, ctx: Context, count: number): string {
	return paint(
		"muted",
		`… +${count} ${pluralize(count, "line")} (${expandHint(ctx)})`,
	);
}

/**
 * First `limit` lines, then a `… +N lines` hint. Expanded output keeps the last lines up to a cap, where tools put
 * exit codes and truncation notices.
 */
export function preview(
	view: RowView,
	lines: readonly string[],
	limit: number,
	paint: (line: string) => string,
): string[] {
	if (view.expanded) {
		const shown = lines.slice(-EXPANDED_LINES).map(paint);
		const skipped = lines.length - shown.length;
		return skipped > 0
			? [view.paint("muted", `… ${skipped} earlier ${pluralize(skipped, "line")} omitted`), ...shown]
			: shown;
	}
	const shown = lines.slice(0, limit).map(paint);
	const rest = lines.length - shown.length;
	if (rest > 0) shown.push(moreLines(view.paint, view.ctx, rest));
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
	const { ctx, paint } = view;
	const muted = (text: string) => paint("muted", text);
	const name = (text: string) => view.theme.bold(paint("title", text));
	switch (view.toolName) {
		case "read":
			return `${name("Read")}(${readLabel(ctx, args)})`;
		case "grep":
		case "find":
			return `${name("Search")}(${searchLabel(ctx, args)})`;
		case "ls":
			return `${name("List")}(${pathLabel(ctx, stringArg(args, "path") ?? ctx.cwd)})`;
		case "edit":
			return `${name("Edit")}(${pathLabel(ctx, stringArg(args, "path", "file_path"))})`;
		case "write":
			return `${name("Write")}(${pathLabel(ctx, stringArg(args, "path", "file_path"))})`;
		case "bash": {
			const command = stringArg(args, "command");
			const elapsed = groups.shellElapsed(ctx.toolCallId);
			const timeout = numberArg(args, "timeout");
			return [
				`${name("Bash")}(${command === undefined ? "…" : commandLabel(command, view.expanded)})`,
				elapsed === undefined ? "" : muted(` · ${formatDuration(elapsed)}`),
				timeout === undefined || timeout <= 0
					? ""
					: muted(` · timeout ${formatDuration(timeout * 1000)}`),
			].join("");
		}
		default:
			return name(view.toolName);
	}
}

export function errorBody(view: RowView, text: string): string[] {
	const lines = outputLines(text);
	if (lines.length === 0) return [view.paint("error", "Error")];
	return preview(view, lines, ERROR_PREVIEW_LINES, (line) =>
		view.paint("error", line),
	);
}

function countBody(view: RowView, lines: readonly string[], stat: string): string[] {
	const { theme, paint } = view;
	const only = lines.length === 1 ? lines[0] : undefined;
	if (lines.length === 0 || (only !== undefined && EMPTY_RESULT_RE.test(only))) {
		return [paint("muted", only ?? "No results")];
	}
	if (view.expanded) return preview(view, lines, EXPANDED_LINES, (line) => paint("output", line));
	return [`${stat} ${paint("muted", `(${expandHint(view.ctx)})`)}`];
}

function bashBody(
	view: RowView,
	text: string,
	partial: boolean,
	previewLines: number,
): string[] {
	const { paint } = view;
	const lines = outputLines(text);
	if (partial) {
		if (lines.length === 0) return [paint("muted", "Running…")];
		const tail = lines.slice(-LIVE_TAIL_LINES).map((line) => paint("muted", line));
		const above = lines.length - tail.length;
		return above > 0
			? [paint("muted", `… +${above} ${pluralize(above, "line")}`), ...tail]
			: tail;
	}
	if (lines.length === 0) return [paint("muted", "(No output)")];
	return preview(view, lines, previewLines, (line) => paint("output", line));
}

function writeBody(view: RowView, args: unknown): string[] {
	const { theme, paint } = view;
	const content = typeof args === "object" && args !== null
		? (args as Record<string, unknown>).content
		: undefined;
	if (typeof content !== "string") return [];
	const total = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length;
	const stat = `Wrote ${theme.bold(String(total))} ${pluralize(total, "line")}`;
	if (!view.expanded) {
		return [total === 0 ? stat : `${stat} ${paint("muted", `(${expandHint(view.ctx)})`)}`];
	}
	const path = stringArg(args, "path", "file_path");
	const lang = path === undefined ? undefined : getLanguageFromPath(path);
	return [stat, ...preview(view, highlightCode(sanitize(content), lang), EXPANDED_LINES, (l) => l)];
}

/**
 * pi's `renderDiff` paints whole lines with the theme's diff tokens; swap in overridden colors. The role comes from
 * the line's sign, since two tokens may share a color.
 */
function recolorDiff(view: RowView, palette: Palette, line: string): string {
	const sign = stripTerminalSequences(line).charAt(0);
	const [token, role] =
		sign === "+"
			? (["toolDiffAdded", "diffAdded"] as const)
			: sign === "-"
				? (["toolDiffRemoved", "diffRemoved"] as const)
				: (["toolDiffContext", "diffContext"] as const);
	const from = view.theme.getFgAnsi(token);
	const to = palette.ansi(view.theme, role);
	if (to === from || !line.startsWith(from)) return line;
	// Re-wrap so the closing sequence matches the new color (faint tokens close with SGR 22).
	const inner = line.slice(from.length).replace(DIFF_LINE_END_RE, "").replaceAll(from, to);
	return palette.fg(view.theme, role, inner);
}

function editBody(view: RowView, result: ResultLike, palette: Palette): string[] {
	const details = result.details as { diff?: unknown } | undefined;
	const diff = typeof details?.diff === "string" ? details.diff : "";
	if (diff === "") return [view.paint("muted", sanitize(textContent(result.content)))];
	return preview(view, renderDiff(sanitize(diff)).split("\n"), DIFF_PREVIEW_LINES, (line) =>
		recolorDiff(view, palette, line),
	);
}

function resultBody(
	view: RowView,
	result: ResultLike,
	options: ToolRenderResultOptions,
	config: Config,
	palette: Palette,
): string[] {
	const { theme, paint, ctx } = view;
	const text = textContent(result.content);
	if (ctx.isError) return errorBody(view, text);
	const lines = outputLines(text);
	switch (view.toolName) {
		case "read": {
			if (result.content.some((part) => part.type === "image")) return ["Read image"];
			const details = result.details as { truncation?: { truncated?: boolean } } | undefined;
			const truncated = details?.truncation?.truncated === true;
			const stat = `Read ${theme.bold(String(lines.length))} ${pluralize(lines.length, "line")}${truncated ? paint("warning", " (truncated)") : ""}`;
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
			return editBody(view, result, palette);
		case "write":
			return writeBody(view, ctx.args);
		default:
			return preview(view, lines, config.bashPreviewLines, (line) => paint("output", line));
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

/**
 * `Read 2 files, ran 1 shell command (1 failed)` — present tense while the group is live. Counts are bold; each
 * segment is painted on its own so bold's reset does not cut the color short.
 */
function groupSummary(theme: Theme, paint: (text: string) => string, group: ToolGroup): string {
	const counts = countGroup(group);
	const parts = (Object.keys(SUMMARY) as Array<keyof Counts>).flatMap((kind) => {
		const count = counts[kind];
		if (count === 0) return [];
		const words = SUMMARY[kind];
		return [{ verb: group.live ? words.live : words.done, count, noun: count === 1 ? words.one : words.many }];
	});
	const failed = group.members.filter((m) => m.status === "error").length;
	const interrupted = group.members.filter((m) => m.status === "interrupted").length;
	const outcome = [
		failed > 0 ? `${failed} failed` : "",
		interrupted > 0 ? `${interrupted} interrupted` : "",
	]
		.filter(Boolean)
		.join(", ");
	const text = parts
		.map(({ verb, count, noun }, index) => {
			const lead = index === 0 ? verb.charAt(0).toUpperCase() + verb.slice(1) : verb;
			const sep = index === 0 ? "" : ", ";
			return `${paint(`${sep}${lead} `)}${theme.bold(paint(String(count)))}${paint(` ${noun}`)}`;
		})
		.join("");
	return outcome === "" ? text : `${text}${paint(` (${outcome})`)}`;
}

function groupRows(
	theme: Theme,
	paint: Paint,
	ctx: Context,
	group: ToolGroup,
	groups: ToolGroups,
): (width: number) => string[] {
	const hint = ` (${expandHint(ctx)})`;
	const lastFailed = group.members.at(-1)?.status === "error";
	const interrupted = group.members.some((m) => m.status === "interrupted");
	let header: string;
	let activity: string | undefined;
	if (group.live) {
		const dot = lastFailed
			? statusDot(paint, "error", true)
			: statusDot(paint, "busy", groups.dotVisible());
		const elapsed = groups.groupElapsed(group);
		header = `${dot} ${groupSummary(theme, (text) => text, group)}${elapsed === undefined ? "" : paint("muted", ` · ${formatDuration(elapsed)}`)}…${paint("muted", hint)}`;
		const text = groups.activity(group);
		if (text !== undefined) {
			const suffix =
				text.elapsedMs === undefined
					? ""
					: text.lines > 0
						? ` (${formatDuration(text.elapsedMs)} · ${text.lines} ${pluralize(text.lines, "line")})`
						: ` (${formatDuration(text.elapsedMs)})`;
			activity = `${paint("lead", RESULT_LEAD)}${paint("muted", `${text.hint}${suffix}`)}`;
		}
	} else {
		const state = lastFailed ? "error" : interrupted ? "unknown" : "success";
		const summary = groupSummary(theme, (text) => paint("summary", text), group);
		header = `${statusDot(paint, state, true)} ${summary}${paint("summary", hint)}`;
	}
	return (width) => [
		...wrapHanging(header, width, HEADER_INDENT.length),
		...(activity === undefined ? [] : wrapHanging(activity, width, RESULT_INDENT.length)),
	];
}

export function createRenderers(
	groups: ToolGroups,
	config: Config,
	palette: Palette,
): Map<string, ToolRenderers> {
	const renderers = new Map<string, ToolRenderers>();
	for (const toolName of RENDERED_TOOLS) {
		if (!config.tools.has(toolName)) continue;
		renderers.set(toolName, {
			renderShell: "self",
			renderCall(args: unknown, theme: Theme, ctx: Context): Component {
				groups.track(ctx.toolCallId, ctx.invalidate);
				const paint = palette.paint(theme);
				const membership = groups.membership(ctx.toolCallId, ctx.expanded);
				if (membership !== undefined && !membership.group.expanded) {
					return membership.leader
						? new Rows(groupRows(theme, paint, ctx, membership.group, groups), ctx.outputPad)
						: hidden;
				}
				const view = { toolName, theme, paint, ctx, expanded: ctx.expanded };
				const dot = statusDot(paint, dotState(ctx, groups.statusOf(ctx.toolCallId)), groups.dotVisible());
				const header = `${dot} ${title(view, args, groups)}`;
				const unavailable =
					groups.statusOf(ctx.toolCallId) === "interrupted" && ctx.isPartial
						? paint("warning", "Result unavailable (interrupted)")
						: undefined;
				return new Rows(
					(width) => [
						...wrapHanging(header, width, HEADER_INDENT.length),
						...(unavailable === undefined ? [] : resultRows(paint, [unavailable], width)),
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
				const paint = palette.paint(theme);
				const view = { toolName, theme, paint, ctx, expanded: options.expanded };
				const body = resultBody(view, result, options, config, palette);
				return body.length === 0
					? hidden
					: new Rows((width) => resultRows(paint, body, width), ctx.outputPad);
			},
		});
	}
	return renderers;
}
