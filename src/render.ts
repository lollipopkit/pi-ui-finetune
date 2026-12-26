import {
	type Component,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Paint } from "./color.js";

export const STATUS_DOT = process.platform === "darwin" ? "⏺" : "●";
export const RESULT_LEAD = "  ⎿  ";
export const RESULT_INDENT = " ".repeat(RESULT_LEAD.length);
export const HEADER_INDENT = "  ";

export type DotState = "idle" | "busy" | "success" | "error" | "unknown";

export const hidden: Component = {
	render: () => [],
	invalidate() {},
};

/** Lazily built rows, cached per width and padded by pi's outputPad. */
export class Rows implements Component {
	private cache: { width: number; lines: string[] } | undefined;

	constructor(
		private readonly build: (width: number) => string[],
		private readonly pad: number,
	) {}

	render(width: number): string[] {
		if (width <= 0) return [];
		if (this.cache?.width === width) return this.cache.lines;
		const pad = width > this.pad * 2 + 8 ? this.pad : 0;
		const lead = " ".repeat(pad);
		const lines = this.build(width - pad * 2).map((line) =>
			truncateToWidth(`${lead}${line}`, width, ""),
		);
		this.cache = { width, lines };
		return lines;
	}

	invalidate(): void {
		this.cache = undefined;
	}
}

/** Wraps a delegated Component under `⎿` with pi's outputPad, safely re-wrapping any over-wide lines. */
export class IndentedComponent implements Component {
	private cache: { width: number; lines: string[] } | undefined;

	constructor(
		readonly inner: Component,
		private readonly paint: Paint,
		private readonly pad: number,
		private readonly fallback?: () => string[],
	) {}

	render(width: number): string[] {
		if (width <= 0) return [];
		if (this.cache?.width === width) return this.cache.lines;
		const pad = width > this.pad * 2 + 8 ? this.pad : 0;
		const outer = width - pad * 2;
		const leadCols = outer > RESULT_INDENT.length + 1 ? RESULT_INDENT.length : 0;
		const innerWidth = Math.max(1, outer - leadCols);
		let raw: readonly string[];
		try {
			raw = this.inner.render(innerWidth);
		} catch {
			raw = [];
		}
		const lines = raw.flatMap((line) => line.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n"));
		while (lines.length > 0 && stripTerminalSequences(lines.at(-1) ?? "").trim() === "") lines.pop();
		while (lines.length > 0 && stripTerminalSequences(lines[0] ?? "").trim() === "") lines.shift();
		const margin = " ".repeat(pad);
		if (lines.length === 0) {
			const body = this.fallback?.() ?? [];
			const out =
				body.length === 0
					? []
					: resultRows(this.paint, body, outer).map((line) =>
							truncateToWidth(`${margin}${line}`, width, ""),
						);
			this.cache = { width, lines: out };
			return out;
		}
		const wrapped = lines.flatMap((line) =>
			line === "" ? [""] : visibleWidth(line) <= innerWidth ? [line] : wrapTextWithAnsi(line, innerWidth),
		);
		const lead = leadCols > 0 ? this.paint("lead", RESULT_LEAD) : "";
		const cont = leadCols > 0 ? RESULT_INDENT : "";
		const out = wrapped.map((line, index) =>
			truncateToWidth(`${margin}${index === 0 ? lead : cont}${line}`, width, ""),
		);
		this.cache = { width, lines: out };
		return out;
	}

	invalidate(): void {
		this.cache = undefined;
		this.inner.invalidate();
	}
}

/** Wraps text to `width`, indenting continuation rows by `indent` columns. */
export function wrapHanging(text: string, width: number, indent: number): string[] {
	const columns = Math.min(indent, Math.max(0, width - 1));
	const pad = " ".repeat(columns);
	const inner = Math.max(1, width - columns);
	return text.split("\n").flatMap((line, lineIndex) => {
		const chunks = line === "" ? [""] : wrapTextWithAnsi(line, inner);
		return chunks.map((chunk, chunkIndex) =>
			lineIndex === 0 && chunkIndex === 0 ? chunk : `${pad}${chunk}`,
		);
	});
}

export function statusDot(paint: Paint, state: DotState, visible: boolean): string {
	switch (state) {
		case "success":
			return paint("success", STATUS_DOT);
		case "error":
			return paint("error", STATUS_DOT);
		case "unknown":
			return paint("warning", STATUS_DOT);
		case "busy":
			return visible ? paint("running", STATUS_DOT) : " ";
		case "idle":
			return paint("running", STATUS_DOT);
	}
}

/** `⎿`-led result block; every body line is wrapped under the result column. */
export function resultRows(paint: Paint, body: readonly string[], width: number): string[] {
	if (width <= RESULT_INDENT.length + 1) return body.flatMap((line) => wrapHanging(line, width, 0));
	const inner = width - RESULT_INDENT.length;
	const lead = paint("lead", RESULT_LEAD);
	return body.flatMap((line, lineIndex) => {
		const chunks = line === "" ? [""] : wrapTextWithAnsi(line, inner);
		return chunks.map((chunk, chunkIndex) =>
			lineIndex === 0 && chunkIndex === 0 ? `${lead}${chunk}` : `${RESULT_INDENT}${chunk}`,
		);
	});
}
