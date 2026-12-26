import type {
	ExtensionAPI,
	SourceInfo,
	Theme,
	ToolRenderers,
	ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { Palette, Paint } from "./color.js";
import {
	collapseWhitespace,
	formatDuration,
	formatTokens,
	numberArg,
	outputLines,
	pluralize,
	sanitize,
	shortPath,
	stringArg,
	textContent,
	truncateChars,
} from "./format.js";
import type { ToolGroups } from "./groups.js";
import {
	HEADER_INDENT,
	IndentedComponent,
	Rows,
	hidden,
	resultRows,
	statusDot,
	wrapHanging,
} from "./render.js";
import {
	type Context,
	EXPANDED_LINES,
	MAX_TITLE_CHARS,
	type ResultLike,
	type RowView,
	dotState,
	errorBody,
	expandHint,
	preview,
} from "./tools.js";

const SUBAGENT_TOOLS = new Set([
	"subagent",
	"subagent_workflow",
	"subagent_agents",
	"subagent_wait",
	"subagent_status",
	"subagent_steer",
	"subagent_resume",
	"subagent_stop",
	"subagent_reply",
	"subagent_schedule",
	"subagent_mission",
	"subagent_lane",
	"subagent_worktree",
	"subagent_agent_edit",
	"subagent_refine",
	"subagent_watchdog",
	"subagent_inspector",
	"subagent_project",
	"subagent_spawn_budget",
	"subagent_child_command",
	"subagent_dismiss",
]);

const SUBAGENT_PACKAGE_RE = /(?:^|[:/\\@])pi-subagents(?:\.git)?(?:$|[@#/\\])/i;
const WAIT_PROGRESS_RE =
	/^Waiting\s+.*?\s+for\s+(\d+)\s+async run\(s\)(?:\s+and\s+(\d+)\s+provider item\(s\))?\.\s*(?:·\s*(.+))?$/;
const WAIT_ELAPSED_RE =
	/^Waited\s+(\d+(?:\.\d+)?(?:ms|s)|(?:\d+d)?(?:\d+h)?(?:\d+m)?\d+s)(?=$|[;,.]|\s)/;
const WAIT_BOILERPLATE_RE =
	/\s*(?:Relevant\s+)?[Cc]ompletion\/control events have been observed; inspect status if a notification is not visible yet\.?\s*$/;
const STATUS_HEADER_RE = /^(?:Status|Transcript) target:\s*/;
const MORE_AGENTS_RE = /^\+(\d+)\s+more\b/;
const AGENT_STOP_SECTION_RE =
	/^(?:Restricted agents\b|Invalid agent definitions:|External-job provider registry\b|Proactive skill subagent suggestions:)/;

const TASK_TITLE_MAX = 120;
const MSG_TITLE_MAX = 60;
const SUMMARY_LINE_MAX = 140;
const ACTIVITY_MAX = 100;
const PARALLEL_PREVIEW_AGENTS = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyStr(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function finiteNum(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function recordList(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isPiSubagentsSource(sourceInfo: SourceInfo): boolean {
	if (sourceInfo.source === "builtin") return false;
	return [sourceInfo.source, sourceInfo.baseDir, sourceInfo.path].some(
		(candidate) => candidate !== undefined && SUBAGENT_PACKAGE_RE.test(candidate),
	);
}

export function isPiSubagentsTool(pi: ExtensionAPI, toolName: string): boolean {
	if (!SUBAGENT_TOOLS.has(toolName)) return false;
	return pi
		.getAllTools()
		.some((tool) => tool.name === toolName && isPiSubagentsSource(tool.sourceInfo));
}

function cleanSingleLine(value: unknown, max?: number): string | undefined {
	const raw = nonEmptyStr(value);
	if (raw === undefined) return undefined;
	const cleaned = collapseWhitespace(sanitize(raw));
	if (cleaned === "") return undefined;
	return max === undefined ? cleaned : truncateChars(cleaned, max);
}

function shortId(value: unknown): string | undefined {
	const cleaned = cleanSingleLine(value);
	return cleaned === undefined ? undefined : cleaned.slice(0, 8);
}

function shortIds(value: unknown): string | undefined {
	if (!Array.isArray(value)) return undefined;
	const ids = value.map(shortId).filter((id): id is string => id !== undefined);
	return ids.length > 0 ? ids.join(", ") : undefined;
}

function compactOneLine(value: unknown, max: number): string | undefined {
	const raw = nonEmptyStr(value);
	if (raw === undefined) return undefined;
	const first = sanitize(raw)
		.split("\n")
		.map(collapseWhitespace)
		.find((line) => line !== "");
	return first === undefined ? undefined : truncateChars(first, max);
}

function namedField(args: unknown, objectKey: string, fieldKey: string): string | undefined {
	if (!isRecord(args)) return undefined;
	const nested = args[objectKey];
	return isRecord(nested) ? stringArg(nested, fieldKey) : undefined;
}

function pascalFromSubagent(toolName: string): string {
	return toolName
		.replace(/^subagent_/, "")
		.split("_")
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join("");
}

function formatSingleAgentArg(
	agent: string | undefined,
	label: string | undefined,
	task: string | undefined,
	expanded: boolean,
): string {
	const limit = expanded ? MAX_TITLE_CHARS : TASK_TITLE_MAX;
	const cleanAgent = cleanSingleLine(agent);
	let summary = compactOneLine(label ?? task, limit);
	if (cleanAgent && summary && summary.toLowerCase().startsWith(`${cleanAgent.toLowerCase()}: `)) {
		summary = summary.slice(cleanAgent.length + 2).trim() || undefined;
	}
	if (cleanAgent && summary) return `${cleanAgent}: ${summary}`;
	return cleanAgent ?? summary ?? "…";
}

function formatChainSteps(chain: readonly unknown[]): string {
	const labels = chain.map((step) => {
		if (!isRecord(step)) return "?";
		const agent = cleanSingleLine(step.agent);
		if (agent) return agent;
		if (Array.isArray(step.parallel)) return `parallel×${step.parallel.length}`;
		return "?";
	});
	return `chain: ${truncateChars(labels.join(" → "), TASK_TITLE_MAX)}`;
}

function formatSubagentLaunchArg(args: unknown, expanded: boolean): string {
	if (!isRecord(args)) return "…";
	if (Array.isArray(args.tasks) && args.tasks.length > 0) {
		if (args.tasks.length === 1 && isRecord(args.tasks[0])) {
			const only = args.tasks[0];
			return formatSingleAgentArg(
				stringArg(only, "agent"),
				stringArg(only, "label"),
				stringArg(only, "task"),
				expanded,
			);
		}
		const agents = args.tasks.map((item) =>
			isRecord(item) ? (cleanSingleLine(item.agent) ?? "?") : "?",
		);
		const shown = agents.slice(0, PARALLEL_PREVIEW_AGENTS).join(", ");
		const extra =
			agents.length > PARALLEL_PREVIEW_AGENTS
				? `, +${agents.length - PARALLEL_PREVIEW_AGENTS}`
				: "";
		return `${args.tasks.length} parallel: ${shown}${extra}`;
	}
	const options = isRecord(args.options) ? args.options : undefined;
	if (options && Array.isArray(options.chain) && options.chain.length > 0) {
		return formatChainSteps(options.chain);
	}
	return formatSingleAgentArg(
		stringArg(args, "agent"),
		stringArg(args, "label"),
		stringArg(args, "task"),
		expanded,
	);
}

function rareToolTarget(toolName: string, args: unknown, cwd: string): string | undefined {
	switch (toolName) {
		case "subagent_schedule":
			return cleanSingleLine(stringArg(args, "name")) ?? shortId(isRecord(args) ? args.id : undefined);
		case "subagent_mission":
			return cleanSingleLine(stringArg(args, "missionId") ?? namedField(args, "mission", "title"));
		case "subagent_lane":
			return cleanSingleLine(stringArg(args, "laneId"));
		case "subagent_worktree": {
			const target = stringArg(args, "repo") ?? stringArg(args, "handoffPath");
			return target ? cleanSingleLine(shortPath(cwd, target)) : undefined;
		}
		case "subagent_agent_edit":
			return cleanSingleLine(stringArg(args, "agent") ?? namedField(args, "config", "name"));
		case "subagent_refine":
			return cleanSingleLine(stringArg(args, "agent"));
		case "subagent_watchdog":
			return cleanSingleLine(stringArg(args, "model") ?? stringArg(args, "scope"));
		case "subagent_inspector":
		case "subagent_child_command":
			return shortId(isRecord(args) ? args.id : undefined);
		case "subagent_project": {
			const target = stringArg(args, "cwd");
			return target ? cleanSingleLine(shortPath(cwd, target)) : undefined;
		}
		case "subagent_spawn_budget": {
			const additional = numberArg(args, "additional");
			return additional === undefined ? undefined : `+${additional}`;
		}
		case "subagent_dismiss":
			return shortIds(isRecord(args) ? args.ids : undefined);
		default:
			return undefined;
	}
}

function subagentTitle(view: RowView, args: unknown, groups: ToolGroups): string {
	const { ctx, paint, expanded } = view;
	const name = (text: string) => view.theme.bold(paint("title", text));
	const muted = (text: string) => paint("muted", text);
	const elapsed = groups.callElapsed(ctx.toolCallId);
	const elapsedTag = elapsed === undefined ? "" : muted(` · ${formatDuration(elapsed)}`);

	switch (view.toolName) {
		case "subagent": {
			const argText = formatSubagentLaunchArg(args, expanded);
			const context = stringArg(args, "context");
			const worktree = isRecord(args) && args.worktree === true;
			const tags = [
				context === "fork" ? " · fork" : "",
				worktree ? " · worktree" : "",
			].join("");
			return `${name("Agent")}(${argText})${tags ? muted(tags) : ""}${elapsedTag}`;
		}
		case "subagent_workflow": {
			const file = stringArg(args, "file");
			const workflowName = cleanSingleLine(stringArg(args, "name"));
			const hasScript = isRecord(args) && args.script !== undefined;
			const target =
				file !== undefined
					? (cleanSingleLine(shortPath(ctx.cwd, file)) ?? "…")
					: workflowName ?? (hasScript ? "script" : ctx.argsComplete ? "reply block" : "…");
			const validate = isRecord(args) && args.validate === true ? muted(" · validate") : "";
			return `${name("Workflow")}(${target})${validate}${elapsedTag}`;
		}
		case "subagent_agents": {
			const agent = cleanSingleLine(stringArg(args, "agent"));
			const search = cleanSingleLine(stringArg(args, "search"));
			if (agent) return `${name("Agents")}(${agent})`;
			if (search) return `${name("Agents")}(search: "${search}")`;
			return name("Agents");
		}
		case "subagent_wait": {
			const id = shortId(isRecord(args) ? args.id : undefined);
			const all = isRecord(args) && args.all === true;
			const target = id ?? (all ? "all" : undefined);
			return `${target ? `${name("Wait")}(${target})` : name("Wait")}${elapsedTag}`;
		}
		case "subagent_status": {
			const id = shortId(isRecord(args) ? args.id : undefined);
			const subview = cleanSingleLine(stringArg(args, "view"));
			const parts = [id, subview].filter(Boolean);
			return parts.length > 0 ? `${name("AgentStatus")}(${parts.join(" · ")})` : name("AgentStatus");
		}
		case "subagent_steer":
		case "subagent_resume": {
			const verb = view.toolName === "subagent_steer" ? "Steer" : "Resume";
			const id = shortId(isRecord(args) ? args.id : undefined) ?? "…";
			const msg = compactOneLine(stringArg(args, "message"), MSG_TITLE_MAX);
			return `${name(verb)}(${msg ? `${id}: ${msg}` : id})`;
		}
		case "subagent_stop": {
			const verb = isRecord(args) && args.interrupt === true ? "Interrupt" : "Stop";
			const ids = shortIds(isRecord(args) ? args.ids : undefined) ?? "…";
			return `${name(verb)}(${ids})`;
		}
		case "subagent_reply": {
			const replyTo = shortId(isRecord(args) ? args.replyTo : undefined) ?? "…";
			const msg = compactOneLine(stringArg(args, "message"), MSG_TITLE_MAX);
			return `${name("Reply")}(${msg ? `${replyTo}: ${msg}` : replyTo})`;
		}
		default: {
			const label = pascalFromSubagent(view.toolName);
			const op = cleanSingleLine(stringArg(args, "op"));
			const target = rareToolTarget(view.toolName, args, ctx.cwd);
			const parts = [op, target].filter(Boolean);
			const suffix = view.toolName === "subagent_refine" ? elapsedTag : "";
			return `${parts.length > 0 ? `${name(label)}(${parts.join(" ")})` : name(label)}${suffix}`;
		}
	}
}

function progressOf(result: Record<string, unknown>): Record<string, unknown> | undefined {
	if (isRecord(result.progress)) return result.progress;
	if (isRecord(result.progressSummary)) return result.progressSummary;
	return undefined;
}

function resultTokens(result: Record<string, unknown>): number {
	const prog = progressOf(result);
	const progTokens = finiteNum(prog?.tokens);
	if (progTokens !== undefined && progTokens > 0) return progTokens;
	if (!isRecord(result.usage)) return 0;
	return (
		(finiteNum(result.usage.input) ?? 0) +
		(finiteNum(result.usage.output) ?? 0) +
		(finiteNum(result.usage.cacheRead) ?? 0) +
		(finiteNum(result.usage.cacheWrite) ?? 0)
	);
}

function formatRunStats(
	toolCount: number | undefined,
	tokens: number | undefined,
	durationMs: number | undefined,
): string {
	return [
		toolCount !== undefined && toolCount > 0
			? `${Math.round(toolCount)} ${pluralize(Math.round(toolCount), "tool use")}`
			: "",
		tokens !== undefined && tokens > 0 ? `${formatTokens(tokens)} tokens` : "",
		durationMs !== undefined && durationMs >= 1000 ? formatDuration(durationMs) : "",
	]
		.filter(Boolean)
		.join(" · ");
}

function progressActivity(progress: Record<string, unknown> | undefined, cwd: string): string {
	if (!progress) return "Working…";
	const tool = cleanSingleLine(progress.currentTool);
	if (tool) {
		const currentPath = nonEmptyStr(progress.currentPath);
		if (currentPath) {
			const displayPath = cleanSingleLine(shortPath(cwd, currentPath));
			if (displayPath) return truncateChars(`${tool} ${displayPath}`, ACTIVITY_MAX);
		}
		const arg = compactOneLine(progress.currentToolArgs, 60);
		if (arg) return truncateChars(`${tool} ${arg}`, ACTIVITY_MAX);
		return tool;
	}
	return compactOneLine(progress.progressText, ACTIVITY_MAX) ?? "Working…";
}

type ResultPhase = "running" | "pending" | "completed" | "failed" | "stopped";

function classifyResult(result: Record<string, unknown>): ResultPhase {
	const progStatus = nonEmptyStr(progressOf(result)?.status);
	const exitCode = finiteNum(result.exitCode);
	if (result.detached === true || progStatus === "detached") return "stopped";
	if (result.stopped === true || result.interrupted === true) return "stopped";
	if (result.timedOut === true || progStatus === "failed") return "failed";
	if (progStatus === "running" || exitCode === -1) return "running";
	if (progStatus === "pending") return "pending";
	if (exitCode !== undefined && exitCode !== 0) return "failed";
	return "completed";
}

function singleResultSummary(
	view: RowView,
	result: Record<string, unknown>,
	partial: boolean,
): string[] {
	const { paint, ctx } = view;
	const prog = progressOf(result);
	const stats = formatRunStats(
		finiteNum(prog?.toolCount),
		resultTokens(result),
		finiteNum(prog?.durationMs),
	);
	const phase = classifyResult(result);
	if (partial || phase === "running" || phase === "pending") {
		const activity = phase === "pending" ? "Queued…" : progressActivity(prog, ctx.cwd);
		return [paint("muted", stats ? `${activity} · ${stats}` : activity)];
	}
	let outcome: string;
	if (result.detached === true || nonEmptyStr(prog?.status) === "detached") {
		outcome = paint("warning", "Detached");
	} else if (result.stopped === true) {
		outcome = paint("warning", "Stopped");
	} else if (result.interrupted === true) {
		outcome = paint("warning", "Interrupted");
	} else if (result.timedOut === true) {
		outcome = paint("error", "Timed out");
	} else if (phase === "failed") {
		const reason = compactOneLine(result.error, 80);
		outcome = paint("error", reason ? `Failed: ${reason}` : "Failed");
	} else {
		outcome = "Done";
	}
	const statsPart = stats ? paint("muted", ` (${stats})`) : "";
	return [`${outcome}${statsPart} ${paint("muted", `(${expandHint(ctx)})`)}`];
}

function multiResultSummary(
	view: RowView,
	details: Record<string, unknown>,
	results: readonly Record<string, unknown>[],
	partial: boolean,
): string[] {
	const { paint, ctx } = view;
	let running = 0;
	let pending = 0;
	let completed = 0;
	let failed = 0;
	let stopped = 0;
	let activeHint: string | undefined;
	const summaryProg = isRecord(details.progressSummary) ? details.progressSummary : undefined;
	let toolCount = finiteNum(summaryProg?.toolCount) ?? 0;
	let tokens = finiteNum(summaryProg?.tokens) ?? 0;
	let durationMs = finiteNum(summaryProg?.durationMs) ?? 0;
	const aggregate = summaryProg === undefined;
	const isChain = details.mode === "chain";

	for (const r of results) {
		const prog = progressOf(r);
		if (aggregate) {
			toolCount += finiteNum(prog?.toolCount) ?? 0;
			tokens += resultTokens(r);
			const dur = finiteNum(prog?.durationMs) ?? 0;
			durationMs = isChain ? durationMs + dur : Math.max(durationMs, dur);
		}
		const phase = classifyResult(r);
		if (phase === "running") {
			running += 1;
			if (activeHint === undefined) {
				const act = progressActivity(prog, ctx.cwd);
				const agent = cleanSingleLine(r.agent);
				activeHint = agent ? `${agent}: ${act}` : act;
			}
		} else if (phase === "pending") {
			pending += 1;
		} else if (phase === "stopped") {
			stopped += 1;
		} else if (phase === "failed") {
			failed += 1;
		} else {
			completed += 1;
		}
	}

	const stats = formatRunStats(toolCount, tokens, durationMs);
	if (partial || running > 0) {
		const head =
			running === 1 && activeHint
				? activeHint
				: `${running || results.length}/${results.length} running`;
		return [paint("muted", stats ? `${head} · ${stats}` : head)];
	}
	const parts: string[] = [];
	if (completed === results.length) {
		parts.push(`${completed} completed`);
	} else {
		if (completed > 0) parts.push(`${completed} completed`);
		if (failed > 0) parts.push(paint("error", `${failed} failed`));
		if (stopped > 0) parts.push(paint("warning", `${stopped} stopped`));
		if (pending > 0) parts.push(paint("muted", `${pending} pending`));
	}
	const outcome = parts.join(", ") || "Done";
	const statsPart = stats ? paint("muted", ` (${stats})`) : "";
	return [`${outcome}${statsPart} ${paint("muted", `(${expandHint(ctx)})`)}`];
}

function summarizePlainText(
	view: RowView,
	text: string,
	cleanFirst?: (line: string) => string,
): string[] {
	const { paint, ctx } = view;
	const lines = outputLines(text);
	if (lines.length === 0) return [paint("muted", "(No output)")];
	const first = (cleanFirst ? cleanFirst(lines[0] ?? "") : lines[0] ?? "").trim();
	const shown = truncateChars(first || lines[0] || "(No output)", SUMMARY_LINE_MAX);
	if (lines.length === 1 && shown === first) return [paint("output", shown)];
	return [`${paint("output", shown)} ${paint("muted", `(${expandHint(ctx)})`)}`];
}

function agentsListSummary(view: RowView, text: string): string[] {
	const { theme, paint, ctx } = view;
	const lines = outputLines(text);
	if (lines.length === 0) return [paint("muted", "No agents found")];
	if (lines[0] !== "Executable agents:") return summarizePlainText(view, text);

	let count = 0;
	for (const line of lines.slice(1)) {
		if (AGENT_STOP_SECTION_RE.test(line)) break;
		const more = MORE_AGENTS_RE.exec(line);
		if (more) {
			count += Number.parseInt(more[1] ?? "0", 10);
			continue;
		}
		if (line.startsWith("- ") && line !== "- (none)") count += 1;
	}
	if (count === 0) return [paint("muted", "No agents found")];
	return [
		`Found ${theme.bold(String(count))} ${pluralize(count, "agent")} ${paint("muted", `(${expandHint(ctx)})`)}`,
	];
}

function normalizeCompletionState(state: unknown, success: unknown): string {
	const raw = cleanSingleLine(state) ?? (success === false ? "failed" : "completed");
	return raw === "complete" ? "completed" : raw;
}

function paintCompletionState(paint: Paint, state: string): string {
	if (state === "failed" || state === "partial" || state === "rejected") return paint("error", state);
	if (state === "stopped" || state === "paused") return paint("warning", state);
	return state;
}

function statusCollapsedSummary(view: RowView, text: string): string[] {
	const { theme, paint, ctx } = view;
	const lines = outputLines(text);
	if (lines.length === 0) return [paint("muted", "(No output)")];
	const first = lines[0] ?? "";
	if (stringArg(ctx.args, "view") === "transcript" || first.startsWith("Transcript target:")) {
		const count = Math.max(0, lines.length - (first.startsWith("Transcript target:") ? 1 : 0));
		return [
			`Read ${theme.bold(String(count))} ${pluralize(count, "line")} ${paint("muted", `(${expandHint(ctx)})`)}`,
		];
	}
	const bodyLines = STATUS_HEADER_RE.test(first) ? lines.slice(1) : lines;
	const meaningful = bodyLines.find((line) => line.trim() !== "");
	if (meaningful === undefined) return summarizePlainText(view, text);
	const shown = truncateChars(meaningful, SUMMARY_LINE_MAX);
	if (bodyLines.length === 1 && shown === meaningful) return [paint("output", shown)];
	return [`${paint("output", shown)} ${paint("muted", `(${expandHint(ctx)})`)}`];
}

function waitDurationSuffix(ctx: Context, firstLine: string): string {
	if (ctx.durationMs !== undefined) {
		return ctx.durationMs >= 1000 ? ` · ${formatDuration(ctx.durationMs)}` : "";
	}
	const match = WAIT_ELAPSED_RE.exec(firstLine);
	const token = match?.[1];
	return token && !token.endsWith("ms") ? ` · ${token}` : "";
}

function waitCollapsedSummary(
	view: RowView,
	text: string,
	details: Record<string, unknown> | undefined,
	partial: boolean,
): string[] {
	const { paint, ctx } = view;
	const lines = outputLines(text);
	const first = lines[0] ?? "";
	if (partial) {
		const match = WAIT_PROGRESS_RE.exec(first);
		if (match) {
			const activity = match[3]?.trim();
			if (activity) return [paint("muted", truncateChars(activity, SUMMARY_LINE_MAX))];
			const total =
				Number.parseInt(match[1] ?? "0", 10) + Number.parseInt(match[2] ?? "0", 10);
			return [paint("muted", `Waiting for ${total} ${pluralize(total, "run")}…`)];
		}
		if (first.startsWith("Waiting for detached foreground run")) {
			const detail = lines.slice(1).find((line) => line.trim() !== "");
			return [paint("muted", truncateChars(detail ?? "Waiting for detached run…", SUMMARY_LINE_MAX))];
		}
		return [paint("muted", truncateChars(first || "Waiting…", SUMMARY_LINE_MAX))];
	}

	const duration = waitDurationSuffix(ctx, first);
	const durationPart = duration ? paint("muted", duration) : "";
	const wait = isRecord(details?.wait) ? details.wait : undefined;
	if (wait?.reason === "window_elapsed") {
		const active =
			(Array.isArray(wait.activeRunIds) ? wait.activeRunIds.length : 0) +
			(Array.isArray(wait.activeProviderItems) ? wait.activeProviderItems.length : 0);
		const label = active > 0 ? `Timed out · ${active} still running` : "Timed out";
		return [`${paint("warning", label)}${durationPart} ${paint("muted", `(${expandHint(ctx)})`)}`];
	}
	if (wait?.reason === "user_input") return [paint("muted", `Yielded to user input${duration}`)];
	if (wait?.reason === "supervisor_request") {
		return [`${paint("warning", "Paused · agent needs reply")}${durationPart} ${paint("muted", `(${expandHint(ctx)})`)}`];
	}

	const completions = recordList(details?.completions);
	if (completions.length > 0) {
		if (completions.length === 1) {
			const only = completions[0]!;
			const who = cleanSingleLine(only.agent) ?? shortId(only.runId) ?? "agent";
			const state = normalizeCompletionState(only.state, only.success);
			return [
				`${who} ${paintCompletionState(paint, state)}${durationPart} ${paint("muted", `(${expandHint(ctx)})`)}`,
			];
		}
		let ok = 0;
		let failed = 0;
		let other = 0;
		for (const item of completions) {
			const state = normalizeCompletionState(item.state, item.success);
			if (state === "completed") ok += 1;
			else if (state === "failed" || state === "partial" || state === "rejected") failed += 1;
			else other += 1;
		}
		const parts = [
			ok > 0 ? `${ok} completed` : "",
			failed > 0 ? paint("error", `${failed} failed`) : "",
			other > 0 ? paint("warning", `${other} stopped`) : "",
		].filter(Boolean);
		return [`${parts.join(", ")}${durationPart} ${paint("muted", `(${expandHint(ctx)})`)}`];
	}

	return summarizePlainText(view, text, (line) => line.replace(WAIT_BOILERPLATE_RE, "").trim());
}

function collapsedBody(
	view: RowView,
	result: ResultLike,
	options: ToolRenderResultOptions,
): string[] {
	const text = textContent(result.content);
	if (view.ctx.isError) return errorBody(view, text);
	const details = isRecord(result.details) ? result.details : undefined;

	switch (view.toolName) {
		case "subagent":
		case "subagent_workflow": {
			const results = recordList(details?.results);
			if (results.length === 1 && details?.mode === "single") {
				return singleResultSummary(view, results[0]!, options.isPartial);
			}
			if (results.length > 0 && details !== undefined) {
				return multiResultSummary(view, details, results, options.isPartial);
			}
			const asyncId = shortId(details?.asyncId);
			if (asyncId !== undefined) {
				return [
					view.paint("muted", `Running in background · ${asyncId} (${expandHint(view.ctx)})`),
				];
			}
			if (options.isPartial && outputLines(text).length === 0) {
				return [view.paint("muted", "Working…")];
			}
			return summarizePlainText(view, text);
		}
		case "subagent_agents":
			return stringArg(view.ctx.args, "agent")
				? summarizePlainText(view, text)
				: agentsListSummary(view, text);
		case "subagent_wait":
			return waitCollapsedSummary(view, text, details, options.isPartial);
		case "subagent_status":
			return statusCollapsedSummary(view, text);
		default:
			return summarizePlainText(view, text);
	}
}

function shouldDelegateExpanded(details: Record<string, unknown> | undefined): boolean {
	if (!details) return false;
	if (recordList(details.results).length > 0) return true;
	if (details.mode !== "workflow") return false;
	const chatProgress = isRecord(details.chatProgress) ? details.chatProgress : undefined;
	const workflow = isRecord(details.workflow) ? details.workflow : undefined;
	return chatProgress?.mode === "live-card" && workflow?.value === undefined;
}

export function createSubagentRenderer(
	toolName: string,
	base: ToolRenderers | undefined,
	groups: ToolGroups,
	palette: Palette,
): ToolRenderers {
	return {
		renderShell: "self",
		renderCall(args: unknown, theme: Theme, ctx: Context): Component {
			groups.track(ctx.toolCallId, ctx.invalidate);
			const paint = palette.paint(theme);
			const view: RowView = { toolName, theme, paint, ctx, expanded: ctx.expanded };
			const status = groups.statusOf(ctx.toolCallId);
			const dot = statusDot(paint, dotState(ctx, status), groups.dotVisible());
			const header = `${dot} ${subagentTitle(view, args, groups)}`;
			const unavailable =
				status === "interrupted" && ctx.isPartial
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
			const paint = palette.paint(theme);
			const view: RowView = { toolName, theme, paint, ctx, expanded: options.expanded };
			const text = textContent(result.content);
			if (options.expanded) {
				if (ctx.isError) {
					const body = errorBody(view, text);
					return new Rows((width) => resultRows(paint, body, width), ctx.outputPad);
				}
				const fallback = () => {
					const lines = outputLines(text);
					return lines.length === 0
						? [paint("muted", "(No output)")]
						: preview(view, lines, EXPANDED_LINES, (line) => paint("output", line));
				};
				const details = isRecord(result.details) ? result.details : undefined;
				if (shouldDelegateExpanded(details) && base?.renderResult) {
					try {
						const innerCtx: Context = {
							...ctx,
							lastComponent:
								ctx.lastComponent instanceof IndentedComponent ? ctx.lastComponent.inner : undefined,
						};
						const delegated = base.renderResult(result as never, options, theme, innerCtx);
						if (delegated !== undefined) {
							return new IndentedComponent(delegated, paint, ctx.outputPad, fallback);
						}
					} catch {
						// Fall back to plain sanitized output below.
					}
				}
				const body = fallback();
				return new Rows((width) => resultRows(paint, body, width), ctx.outputPad);
			}
			const body = collapsedBody(view, result, options);
			return body.length === 0
				? hidden
				: new Rows((width) => resultRows(paint, body, width), ctx.outputPad);
		},
	};
}
