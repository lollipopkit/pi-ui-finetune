import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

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

export function statusDot(theme: Theme, state: DotState, visible: boolean): string {
	switch (state) {
		case "success":
			return theme.fg("success", STATUS_DOT);
		case "error":
			return theme.fg("error", STATUS_DOT);
		case "unknown":
			return theme.fg("warning", STATUS_DOT);
		case "busy":
			return visible ? theme.fg("dim", STATUS_DOT) : " ";
		case "idle":
			return theme.fg("dim", STATUS_DOT);
	}
}

/** `⎿`-led result block; every body line is wrapped under the result column. */
export function resultRows(theme: Theme, body: readonly string[], width: number): string[] {
	if (width <= RESULT_INDENT.length + 1) return body.flatMap((line) => wrapHanging(line, width, 0));
	const inner = width - RESULT_INDENT.length;
	const lead = theme.fg("dim", RESULT_LEAD);
	return body.flatMap((line, lineIndex) => {
		const chunks = line === "" ? [""] : wrapTextWithAnsi(line, inner);
		return chunks.map((chunk, chunkIndex) =>
			lineIndex === 0 && chunkIndex === 0 ? `${lead}${chunk}` : `${RESULT_INDENT}${chunk}`,
		);
	});
}
