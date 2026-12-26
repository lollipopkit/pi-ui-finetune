import { resolve } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { classify, type Glance } from "./glance.js";
import { outputLines, textContent } from "./format.js";

const ELAPSED_ONSET_MS = 2000;
const TICK_MS = 500;
const MAX_INDEXED_CALLS = 5000;

export type ToolStatus = "pending" | "success" | "error" | "interrupted";

export interface ToolRecord {
	readonly toolCallId: string;
	readonly toolName: string;
	glance: Glance | undefined;
	/** Set once pi starts executing the call; undefined while arguments stream and for restored calls. */
	startedAt: number | undefined;
	status: ToolStatus;
	outputLines: number;
}

/** A run of consecutive groupable calls, drawn as one summary row while collapsed. */
export interface ToolGroup {
	readonly members: ToolRecord[];
	/** Nothing has been drawn after the run yet, so new calls can still join. */
	readonly open: boolean;
	live: boolean;
	expanded: boolean;
}

export interface Membership {
	readonly group: ToolGroup;
	readonly leader: boolean;
}

export interface Activity {
	readonly hint: string;
	/** Running time and output lines of the hinted call, once it passes the onset threshold. */
	readonly elapsedMs: number | undefined;
	readonly lines: number;
}

const BREAK = Symbol("break");
type RunEntry = ToolRecord | typeof BREAK;

interface ContentBlock {
	type: string;
	text?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
}

function leaderId(group: ToolGroup): string | undefined {
	return group.members.at(-1)?.toolCallId;
}

function buildGroups(entries: readonly RunEntry[]): ToolGroup[] {
	const groups: ToolGroup[] = [];
	let run: ToolRecord[] = [];
	entries.forEach((entry, index) => {
		const groupable = entry !== BREAK && entry.glance !== undefined;
		if (groupable) {
			run.push(entry);
			if (index < entries.length - 1) return;
		}
		if (run.length === 0) return;
		groups.push({ members: run, open: groupable, live: false, expanded: false });
		run = [];
	});
	return groups;
}

function hasPending(group: ToolGroup): boolean {
	return group.members.some((member) => member.status === "pending");
}

function shownElapsed(startedAt: number | undefined): number | undefined {
	if (startedAt === undefined) return undefined;
	const elapsed = Date.now() - startedAt;
	return elapsed >= ELAPSED_ONSET_MS ? elapsed : undefined;
}

/** Visible assistant text that separates tool runs in the transcript. */
function breaksGroup(block: ContentBlock): boolean {
	return block.type === "text" && (block.text ?? "").trim() !== "";
}

function failedMessage(stopReason: string): boolean {
	return stopReason === "aborted" || stopReason === "error";
}

export class ToolGroups {
	private readonly index = new Map<string, ToolGroup>();
	/** Terminal/interrupted status of ungrouped calls restored from history or settled in earlier runs. */
	private readonly statuses = new Map<string, ToolStatus>();
	private readonly rows = new Map<string, () => void>();
	private readonly expandedSeen = new Map<string, boolean>();
	/** Rows still in their construction turn (`new ToolExecutionComponent` followed synchronously by `setExpanded`). */
	private readonly initializing = new Set<string>();
	private readonly records = new Map<string, ToolRecord>();
	private run: RunEntry[] = [];
	private liveGroups: ToolGroup[] = [];
	private agentDepth = 0;
	private animate = false;
	private ticker: ReturnType<typeof setInterval> | undefined;
	private tickOn = true;

	constructor(
		pi: ExtensionAPI,
		private readonly enabled: boolean,
		private readonly owns: (toolName: string) => boolean,
	) {
		pi.on("session_start", (_event, ctx) => {
			this.reset();
			this.animate = ctx.mode === "tui";
			if (this.enabled && ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel("");
			this.indexHistory(ctx);
		});
		pi.on("session_tree", (_event, ctx) => {
			this.reset();
			this.indexHistory(ctx);
		});
		// Compaction clears and rebuilds the transcript from the kept entries, appending a compaction summary below.
		pi.on("session_compact", (_event, ctx) => {
			this.stopTicker();
			this.index.clear();
			this.statuses.clear();
			this.rows.clear();
			this.expandedSeen.clear();
			this.initializing.clear();
			this.records.clear();
			this.run = [];
			this.liveGroups = [];
			this.indexHistory(ctx);
		});
		pi.on("session_shutdown", () => {
			this.reset();
			this.animate = false;
		});

		pi.on("agent_start", () => {
			this.agentDepth += 1;
			if (this.agentDepth === 1) this.startRun();
		});
		pi.on("agent_end", () => {
			this.agentDepth = Math.max(0, this.agentDepth - 1);
			queueMicrotask(() => {
				if (this.agentDepth === 0) this.settleRun();
			});
		});

		pi.on("message_start", (event) => {
			const message = event.message;
			if (
				message.role === "user" ||
				message.role === "bashExecution" ||
				(message.role === "custom" && message.display)
			) {
				this.breakRun();
			}
		});
		// Calls are recorded while they stream, in transcript order, so text between them splits groups the same
		// way as on reload, and a streamed call never flashes as a standalone row.
		pi.on("message_update", (event, ctx) => {
			const update = event.assistantMessageEvent;
			if (!("contentIndex" in update) || !("partial" in update)) return;
			const block: ContentBlock | undefined = update.partial.content[update.contentIndex];
			if (block === undefined) return;
			if (block.type === "toolCall" && block.id !== undefined && block.name !== undefined) {
				if (!this.records.has(block.id)) {
					this.addRecord(this.newRecord(block.id, block.name, block.arguments, ctx.cwd, "pending"));
				}
			} else if (breaksGroup(block)) {
				this.breakRun();
			}
		});
		// Pi fails the calls of an aborted or errored message without running them.
		pi.on("message_end", (event) => {
			const message = event.message;
			if (message.role !== "assistant" || !failedMessage(message.stopReason)) return;
			for (const block of message.content) {
				const record = block.type === "toolCall" ? this.records.get(block.id) : undefined;
				if (record?.status === "pending" && record.startedAt === undefined) {
					record.status = "error";
					this.invalidateGroupOf(record.toolCallId);
				}
			}
			this.refreshPhases();
		});

		pi.on("tool_execution_start", (event, ctx) => {
			if (event.parentToolCallId !== undefined) return;
			const existing = this.records.get(event.toolCallId);
			if (existing === undefined) {
				const record = this.newRecord(event.toolCallId, event.toolName, event.args, ctx.cwd, "pending");
				record.startedAt = Date.now();
				this.addRecord(record);
			} else {
				existing.glance = this.glance(event.toolName, event.args, ctx.cwd);
				existing.startedAt = Date.now();
				existing.status = "pending";
				this.rebuildRun();
			}
			this.ensureTicker();
		});
		pi.on("tool_execution_update", (event) => {
			const record = this.records.get(event.toolCallId);
			if (record?.glance?.kind !== "shell") return;
			const partial = event.partialResult as
				| {
						content?: Array<{ type: string; text?: string }>;
						details?: { truncation?: { totalLines?: number } };
				  }
				| undefined;
			// Partial bash output is a truncated tail; prefer the total line count when pi reports it.
			record.outputLines =
				partial?.details?.truncation?.totalLines ??
				outputLines(textContent(partial?.content)).length;
			this.invalidateLeader(record.toolCallId);
		});
		pi.on("tool_execution_end", (event) => {
			const record = this.records.get(event.toolCallId);
			if (record === undefined) return;
			record.status = event.isError ? "error" : "success";
			this.refreshPhases();
			this.invalidateLeader(record.toolCallId);
		});
	}

	/** Registers the redraw hook of a tool row; called on every render of that row. */
	track(toolCallId: string, invalidate: () => void): void {
		this.rows.delete(toolCallId);
		this.rows.set(toolCallId, invalidate);
		while (this.rows.size > MAX_INDEXED_CALLS) {
			const oldest = this.rows.keys().next().value;
			if (oldest === undefined) break;
			this.rows.delete(oldest);
		}
	}

	/**
	 * Group membership of a row. The trailing member renders the collapsed summary row and drives the whole group's
	 * expansion, so clicking it or toggling global expansion reveals every member.
	 */
	membership(toolCallId: string, ownExpanded: boolean): Membership | undefined {
		if (!this.enabled) return undefined;
		const group = this.index.get(toolCallId);
		if (group === undefined) return undefined;
		const leader = leaderId(group) === toolCallId;
		const previous = this.expandedSeen.get(toolCallId);
		this.expandedSeen.set(toolCallId, ownExpanded);
		if (previous === undefined) {
			this.initializing.add(toolCallId);
			queueMicrotask(() => this.initializing.delete(toolCallId));
		}
		if (leader) {
			const toggled = previous !== undefined && previous !== ownExpanded;
			const freshGroup = group.members.every((member) => this.initializing.has(member.toolCallId));
			const initSync = this.initializing.has(toolCallId) && !freshGroup && ownExpanded;
			const initExpanded = previous === undefined && ownExpanded && !group.expanded;
			if ((toggled && !initSync && group.expanded !== ownExpanded) || initExpanded) {
				group.expanded = ownExpanded;
				queueMicrotask(() => {
					for (const member of group.members) {
						if (member.toolCallId !== toolCallId) {
							this.rows.get(member.toolCallId)?.();
						}
					}
				});
			}
		}
		return { group, leader };
	}

	statusOf(toolCallId: string): ToolStatus | undefined {
		return (
			this.records.get(toolCallId)?.status ??
			this.index
				.get(toolCallId)
				?.members.find((member) => member.toolCallId === toolCallId)?.status ??
			this.statuses.get(toolCallId)
		);
	}

	/** Running time of a pending tool call once it passes the onset threshold. */
	callElapsed(toolCallId: string): number | undefined {
		const record = this.records.get(toolCallId);
		return record?.status === "pending" ? shownElapsed(record.startedAt) : undefined;
	}

	/** Running time of a shell call once it passes the onset threshold. */
	shellElapsed(toolCallId: string): number | undefined {
		const record = this.records.get(toolCallId);
		return record?.glance?.kind === "shell" ? this.callElapsed(toolCallId) : undefined;
	}

	/** Time since the oldest running call of a live group started. */
	groupElapsed(group: ToolGroup): number | undefined {
		if (!group.live) return undefined;
		const starts = group.members.flatMap((member) =>
			member.status === "pending" && member.startedAt !== undefined
				? [member.startedAt]
				: [],
		);
		return starts.length === 0 ? undefined : shownElapsed(Math.min(...starts));
	}

	/** Activity line of a live group: the newest running call, else the newest call. */
	activity(group: ToolGroup): Activity | undefined {
		if (!group.live) return undefined;
		const newest = group.members.toReversed();
		const member =
			newest.find((m) => m.status === "pending" && m.glance?.hint) ??
			newest.find((m) => m.glance?.hint);
		const hint = member?.glance?.hint;
		if (member === undefined || hint === undefined) return undefined;
		return {
			hint,
			elapsedMs: this.shellElapsed(member.toolCallId),
			lines: member.outputLines,
		};
	}

	/** Blink phase for running dots. */
	dotVisible(): boolean {
		return !this.animate || this.tickOn;
	}

	private glance(toolName: string, args: unknown, cwd: string): Glance | undefined {
		if (!this.owns(toolName)) return undefined;
		const glance = classify(toolName, args, cwd);
		// Count `src/a.ts` and `/repo/src/a.ts` as the same file.
		return glance?.path === undefined ? glance : { ...glance, path: resolve(cwd, glance.path) };
	}

	private newRecord(
		toolCallId: string,
		toolName: string,
		args: unknown,
		cwd: string,
		status: ToolStatus,
	): ToolRecord {
		return {
			toolCallId,
			toolName,
			glance: this.glance(toolName, args, cwd),
			startedAt: undefined,
			status,
			outputLines: 0,
		};
	}

	private addRecord(record: ToolRecord): void {
		this.records.set(record.toolCallId, record);
		this.run.push(record);
		this.rebuildRun();
		this.ensureTicker();
	}

	private reset(): void {
		this.stopTicker();
		this.index.clear();
		this.statuses.clear();
		this.rows.clear();
		this.expandedSeen.clear();
		this.initializing.clear();
		this.records.clear();
		this.run = [];
		this.liveGroups = [];
		this.agentDepth = 0;
	}

	private recordStatus(toolCallId: string, status: ToolStatus): void {
		this.statuses.delete(toolCallId);
		this.statuses.set(toolCallId, status);
		while (this.statuses.size > MAX_INDEXED_CALLS) {
			const oldest = this.statuses.keys().next().value;
			if (oldest === undefined) break;
			this.statuses.delete(oldest);
		}
	}

	private indexHistory(ctx: ExtensionContext): void {
		const entries: RunEntry[] = [];
		const records = new Map<string, ToolRecord>();
		for (const entry of ctx.sessionManager.buildContextEntries()) {
			this.collectEntry(entry, entries, records, ctx.cwd);
		}
		for (const group of buildGroups(entries)) this.indexGroup(group);
		for (const entry of entries) {
			if (entry !== BREAK && entry.glance === undefined) {
				this.recordStatus(entry.toolCallId, entry.status);
			}
		}
	}

	private collectEntry(
		entry: SessionEntry,
		entries: RunEntry[],
		records: Map<string, ToolRecord>,
		cwd: string,
	): void {
		if (entry.type !== "message") {
			if (
				(entry.type === "custom_message" && entry.display) ||
				entry.type === "compaction" ||
				entry.type === "branch_summary"
			) {
				entries.push(BREAK);
			}
			return;
		}
		const message = entry.message;
		if (message.role === "toolResult") {
			const record = records.get(message.toolCallId);
			if (record !== undefined) record.status = message.isError ? "error" : "success";
			return;
		}
		if (message.role !== "assistant") {
			if (message.role !== "custom" || message.display) entries.push(BREAK);
			return;
		}
		const unresolved: ToolStatus = failedMessage(message.stopReason) ? "error" : "interrupted";
		for (const block of message.content) {
			if (block.type === "toolCall") {
				const record = this.newRecord(block.id, block.name, block.arguments, cwd, unresolved);
				records.set(record.toolCallId, record);
				entries.push(record);
			} else if (breaksGroup(block)) {
				entries.push(BREAK);
			}
		}
	}

	private indexGroup(group: ToolGroup): void {
		for (const member of group.members) {
			this.index.delete(member.toolCallId);
			this.index.set(member.toolCallId, group);
		}
		// Evict whole groups, so no surviving member is left hidden behind an evicted leader.
		while (this.index.size > MAX_INDEXED_CALLS) {
			const oldest = this.index.values().next().value;
			if (oldest === undefined) break;
			for (const member of oldest.members) {
				this.index.delete(member.toolCallId);
				this.rows.delete(member.toolCallId);
				this.expandedSeen.delete(member.toolCallId);
				this.initializing.delete(member.toolCallId);
			}
		}
	}

	private startRun(): void {
		this.settleRun();
		for (const record of this.records.values()) {
			if (record.glance === undefined) this.recordStatus(record.toolCallId, record.status);
		}
		this.records.clear();
		this.run = [];
		this.liveGroups = [];
	}

	/** Ends the live run: unfinished calls become interrupted and every group stops animating. */
	private settleRun(): void {
		for (const group of this.liveGroups) {
			let changed = group.live;
			group.live = false;
			for (const member of group.members) {
				if (member.status === "pending") {
					member.status = "interrupted";
					changed = true;
				}
			}
			if (changed) this.invalidateGroup(group);
		}
		for (const record of this.records.values()) {
			if (record.status === "pending") {
				record.status = "interrupted";
				this.rows.get(record.toolCallId)?.();
			}
		}
		this.stopTicker();
	}

	private breakRun(): void {
		if (this.run.length === 0 || this.run.at(-1) === BREAK) return;
		this.run.push(BREAK);
		this.rebuildRun();
	}

	private rebuildRun(): void {
		const previous = new Map<string, ToolGroup>();
		const affected = new Set<string>();
		for (const group of this.liveGroups) {
			for (const member of group.members) {
				previous.set(member.toolCallId, group);
				affected.add(member.toolCallId);
			}
		}
		this.liveGroups = buildGroups(this.run);
		for (const record of this.run) {
			if (record !== BREAK) this.index.delete(record.toolCallId);
		}
		for (const group of this.liveGroups) {
			group.expanded = group.members.some((member) => previous.get(member.toolCallId)?.expanded === true);
			group.live = hasPending(group);
			this.indexGroup(group);
			for (const member of group.members) affected.add(member.toolCallId);
		}
		this.refreshPhases();
		const tail = this.run.at(-1);
		if (tail !== undefined && tail !== BREAK) affected.add(tail.toolCallId);
		for (const id of affected) this.rows.get(id)?.();
	}

	private refreshPhases(): void {
		const last = this.liveGroups.at(-1);
		for (const group of this.liveGroups) {
			const live =
				hasPending(group) ||
				(this.agentDepth > 0 && group === last && group.open);
			if (group.live !== live) {
				group.live = live;
				this.invalidateGroup(group);
			}
		}
	}

	private invalidateGroup(group: ToolGroup): void {
		for (const member of group.members) this.rows.get(member.toolCallId)?.();
	}

	private invalidateGroupOf(toolCallId: string): void {
		const group = this.index.get(toolCallId);
		if (group === undefined) this.rows.get(toolCallId)?.();
		else this.invalidateGroup(group);
	}

	private invalidateLeader(toolCallId: string): void {
		const group = this.index.get(toolCallId);
		const leader = group === undefined ? undefined : leaderId(group);
		this.rows.get(toolCallId)?.();
		if (leader !== undefined && leader !== toolCallId) this.rows.get(leader)?.();
	}

	/** Rows drawn right now: ungrouped calls, group leaders, and members of expanded groups. */
	private isVisible(toolCallId: string): boolean {
		if (!this.enabled) return true;
		const group = this.index.get(toolCallId);
		return group === undefined || group.expanded || leaderId(group) === toolCallId;
	}

	private ensureTicker(): void {
		if (!this.animate || this.ticker !== undefined) return;
		this.ticker = setInterval(() => this.tick(), TICK_MS);
		this.ticker.unref?.();
	}

	private tick(): void {
		this.tickOn = !this.tickOn;
		const due = new Set<string>();
		for (const group of this.liveGroups) {
			const leader = leaderId(group);
			if (group.live && leader !== undefined) due.add(leader);
		}
		for (const record of this.records.values()) {
			if (record.status === "pending" && this.isVisible(record.toolCallId)) {
				due.add(record.toolCallId);
			}
		}
		for (const id of due) this.rows.get(id)?.();
		if (due.size === 0) this.stopTicker();
	}

	private stopTicker(): void {
		if (this.ticker !== undefined) clearInterval(this.ticker);
		this.ticker = undefined;
		this.tickOn = true;
	}
}
