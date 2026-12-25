import { type ExtensionAPI, type ExtensionContext, keyText, type Theme } from "@earendil-works/pi-coding-agent";
import { foregroundAnsi, mixColors, visibleWidth } from "@earendil-works/pi-tui";
import type { Palette } from "./color.js";
import { formatDuration, pluralize } from "./format.js";

const FRAMES = ["⬩", "⬦", "⬥", "⬨", "⬧", "⬨", "⬥", "⬦", "⬩"];
const FRAME_MS = 120;
const TICK_MS = 100;
const GLIMMER_STEP_MS = 200;
const GLIMMER_PAUSE_MS = 500;
const GLIMMER_SPAN = 1;
const VERB = "Working…";
const GLOW_DELAY_MS = 3000;
const GLOW_PERIOD_MS = 2000;
const SETTLED_VISIBLE_MS = 2000;
// Indicator glyph, gaps and loader padding, plus slack for narrower embedded editors.
const BYLINE_MARGIN = 12;
const CHARS_PER_TOKEN = 4;
const FG_RESET = "\x1b[39m";

type Thinking =
	| { readonly kind: "idle" }
	| { readonly kind: "active"; readonly startedAt: number }
	| { readonly kind: "settled"; readonly durationMs: number; readonly until: number };

function formatTokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 10_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	return `${Math.round(count / 1000)}k`;
}

/** Output tokens of a streaming message: providers often report usage only at the end, so estimate from content. */
function streamedTokens(message: {
	usage: { output: number };
	content: ReadonlyArray<{ type: string; text?: string; thinking?: string; arguments?: unknown }>;
}): number {
	let chars = 0;
	for (const block of message.content) {
		if (block.type === "text") chars += block.text?.length ?? 0;
		else if (block.type === "thinking") chars += block.thinking?.length ?? 0;
		else if (block.type === "toolCall") chars += JSON.stringify(block.arguments ?? {}).length;
	}
	return Math.max(message.usage.output, Math.round(chars / CHARS_PER_TOKEN));
}

function thinkingWords(elapsedMs: number): string {
	if (elapsedMs >= 120_000) return "almost done thinking";
	if (elapsedMs >= 60_000) return "thinking some more";
	return elapsedMs >= 30_000 ? "thinking more" : "thinking";
}

/** Column under the sweeping highlight; the sweep bounces across the verb with a pause at each end. */
function glimmerColumn(elapsedMs: number, width: number): number {
	const steps = width + GLIMMER_SPAN * 2;
	const legMs = steps * GLIMMER_STEP_MS + GLIMMER_PAUSE_MS;
	const step = Math.min(steps, Math.floor((elapsedMs % legMs) / GLIMMER_STEP_MS));
	return Math.floor(elapsedMs / legMs) % 2 === 0
		? width + GLIMMER_SPAN - 1 - step
		: step - GLIMMER_SPAN;
}

/**
 * Claude Code style working row: a pulsing diamond and a shimmering `Working…`, followed by
 * `(12s · ↓ 1.2k tokens · thinking with high effort)`. Details drop off as the terminal narrows.
 */
export function registerSpinner(pi: ExtensionAPI, palette: Palette): void {
	let startedAt: number | undefined;
	let settledTokens = 0;
	let streamTokens = 0;
	let thinking: Thinking = { kind: "idle" };
	let timer: ReturnType<typeof setInterval> | undefined;
	let shown: string | undefined;
	let frames: string | undefined;

	const verbLine = (theme: Theme, elapsedMs: number): string => {
		const center = glimmerColumn(elapsedMs, visibleWidth(VERB));
		return Array.from(VERB)
			.map((char, column) =>
				palette.fg(theme, Math.abs(column - center) <= GLIMMER_SPAN ? "spinnerShimmer" : "spinner", char),
			)
			.join("");
	};

	const thinkingPart = (theme: Theme, now: number): string | undefined => {
		if (thinking.kind === "settled") {
			if (now >= thinking.until) thinking = { kind: "idle" };
			else return palette.fg(theme, "spinnerDetail", `thought for ${Math.max(1, Math.round(thinking.durationMs / 1000))}s`);
		}
		if (thinking.kind !== "active") return undefined;
		const elapsed = now - thinking.startedAt;
		const level = pi.getThinkingLevel();
		const effort = level === "off" ? "" : ` with ${level} effort`;
		const label = `${thinkingWords(elapsed)}${effort}`;
		const from = palette.color(theme, "spinnerDetail");
		const to = palette.color(theme, "spinnerShimmer");
		if (from === undefined || to === undefined) return palette.fg(theme, "spinnerDetail", label);
		// Starts at the detail color, then pulses toward the shimmer color.
		const phase = Math.max(0, elapsed - GLOW_DELAY_MS) / GLOW_PERIOD_MS;
		const weight = (1 - Math.cos(phase * Math.PI * 2)) / 2;
		return `${foregroundAnsi(mixColors(from, to, weight), theme.getColorMode())}${label}${FG_RESET}`;
	};

	const line = (theme: Theme): string => {
		const now = Date.now();
		const elapsedMs = now - (startedAt ?? now);
		const columns = process.stdout.columns || 80;
		const tokens = settledTokens + streamTokens;
		const parts = [
			formatDuration(elapsedMs),
			tokens > 0 ? `↓ ${formatTokens(tokens)} ${pluralize(tokens, "token")}` : undefined,
		].flatMap((part) => (part === undefined ? [] : [palette.fg(theme, "spinnerDetail", part)]));
		const think = thinkingPart(theme, now);
		if (think !== undefined) parts.push(think);
		const interrupt = keyText("app.interrupt");
		if (interrupt !== "") parts.push(palette.fg(theme, "spinnerDetail", `${interrupt} to interrupt`));
		// Keep as many details as fit, dropping from the end.
		let byline = "";
		for (let count = parts.length; count > 0; count--) {
			const sep = palette.fg(theme, "spinnerDetail", " · ");
			const candidate = ` ${palette.fg(theme, "spinnerDetail", "(")}${parts.slice(0, count).join(sep)}${palette.fg(theme, "spinnerDetail", ")")}`;
			if (visibleWidth(VERB) + visibleWidth(candidate) + BYLINE_MARGIN <= columns) {
				byline = candidate;
				break;
			}
		}
		return `${verbLine(theme, elapsedMs)}${byline}`;
	};

	// Setting the indicator restarts its animation, so only do it when the colors changed.
	const showFrames = (ctx: ExtensionContext) => {
		const theme = ctx.ui.theme;
		const next = FRAMES.map((glyph) => palette.fg(theme, "spinner", glyph));
		const key = next.join("\n");
		if (key === frames) return;
		frames = key;
		ctx.ui.setWorkingIndicator({ frames: next, intervalMs: FRAME_MS });
	};

	const repaint = (ctx: ExtensionContext) => {
		try {
			showFrames(ctx);
			const next = line(ctx.ui.theme);
			if (next === shown) return;
			shown = next;
			ctx.ui.setWorkingMessage(next);
		} catch {
			// The context went stale (session replaced) or the theme is mid-reload; stop until the next run.
			stop();
		}
	};

	const stop = (ctx?: ExtensionContext) => {
		if (timer !== undefined) clearInterval(timer);
		timer = undefined;
		shown = undefined;
		startedAt = undefined;
		settledTokens = 0;
		streamTokens = 0;
		thinking = { kind: "idle" };
		if (ctx?.mode === "tui") ctx.ui.setWorkingMessage();
	};

	pi.on("session_start", (_event, ctx) => {
		stop();
		frames = undefined;
		if (ctx.mode === "tui") showFrames(ctx);
	});
	pi.on("session_shutdown", () => stop());

	pi.on("agent_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// Retries and queued continuations keep the clock and token count of the run.
		startedAt ??= Date.now();
		if (timer === undefined) {
			timer = setInterval(() => repaint(ctx), TICK_MS);
			timer.unref?.();
		}
		repaint(ctx);
	});

	pi.on("message_update", (event) => {
		const update = event.assistantMessageEvent;
		if ("partial" in update) streamTokens = streamedTokens(update.partial);
		if (update.type === "thinking_start" && thinking.kind !== "active") {
			thinking = { kind: "active", startedAt: Date.now() };
		} else if (update.type === "thinking_end" && thinking.kind === "active") {
			const now = Date.now();
			thinking = { kind: "settled", durationMs: now - thinking.startedAt, until: now + SETTLED_VISIBLE_MS };
		}
	});

	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		settledTokens += streamedTokens(event.message);
		streamTokens = 0;
		if (thinking.kind === "active") {
			const now = Date.now();
			thinking = { kind: "settled", durationMs: now - thinking.startedAt, until: now + SETTLED_VISIBLE_MS };
		}
	});

	pi.on("agent_settled", (_event, ctx) => stop(ctx));
}
