import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Palette } from "./color.js";
import { formatDuration } from "./format.js";
import { HEADER_INDENT, Rows, wrapHanging } from "./render.js";

const TURN_FOOTER_ENTRY = "piuf-turn-footer";
const MIN_REPORTED_MS = 1000;
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
	dateStyle: "short",
	timeStyle: "short",
});

interface TurnFooterData {
	readonly ms: number;
	readonly completedAt: number;
}

function doneTime(timestamp: number): string {
	const date = new Date(timestamp);
	if (!Number.isFinite(date.getTime())) return "";
	const sameDay = date.toDateString() === new Date().toDateString();
	return (sameDay ? TIME_FORMAT : DATE_TIME_FORMAT).format(date);
}

/**
 * Appends `✻ Worked for 1m 12s · done 3:41 PM` once a run settles without being aborted or failing. The clock runs
 * from the first `agent_start` to `agent_settled`, so retries and auto-compaction count; time spent waiting on
 * extension dialogs does not.
 */
export function registerTurnFooter(pi: ExtensionAPI, enabled: boolean, palette: Palette): void {
	let startedAt: number | undefined;
	let elapsed = 0;
	let running = false;
	let waiting = false;
	let completed = false;

	const stopClock = () => {
		if (startedAt !== undefined) elapsed += Math.max(0, Date.now() - startedAt);
		startedAt = undefined;
	};
	const reset = () => {
		startedAt = undefined;
		elapsed = 0;
		running = false;
		waiting = false;
		completed = false;
	};

	pi.on("session_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_shutdown", reset);
	pi.on("agent_start", () => {
		running = true;
		if (!waiting) startedAt ??= Date.now();
	});
	pi.on("ui_prompt_start", () => {
		waiting = true;
		stopClock();
	});
	pi.on("ui_prompt_end", () => {
		waiting = false;
		if (running) startedAt ??= Date.now();
	});
	pi.on("agent_end", (event) => {
		const last = event.messages.findLast((message) => message.role === "assistant");
		completed =
			last?.role === "assistant" &&
			last.stopReason !== "error" &&
			last.stopReason !== "aborted";
	});
	pi.on("agent_settled", (event) => {
		stopClock();
		if (enabled && completed && !event.aborted && elapsed >= MIN_REPORTED_MS) {
			pi.appendEntry<TurnFooterData>(TURN_FOOTER_ENTRY, {
				ms: elapsed,
				completedAt: Date.now(),
			});
		}
		reset();
	});

	pi.registerEntryRenderer<TurnFooterData>(TURN_FOOTER_ENTRY, (entry, _options, theme) => {
		const data = entry.data;
		if (!enabled || data === undefined) return undefined;
		const done = doneTime(data.completedAt);
		const text = `✻ Worked for ${formatDuration(data.ms)}${done === "" ? "" : ` · done ${done}`}`;
		const pad = pi.getSettings().outputPad === 0 ? 0 : 1;
		return new Rows(
			(width) =>
				wrapHanging(text, width, HEADER_INDENT.length).map((line) =>
					palette.fg(theme, "footer", line),
				),
			pad,
		);
	});
}
