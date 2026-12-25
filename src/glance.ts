import {
	collapseWhitespace,
	sanitize,
	shortPath,
	stringArg,
	truncateChars,
} from "./format.js";

const MAX_HINT_CHARS = 300;
// Pi attaches image results below the row itself, so image reads cannot be folded into a group.
const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i;

export type GlanceKind = "search" | "read" | "list" | "shell";

/** What a groupable tool call contributes to its group's summary. */
export interface Glance {
	readonly kind: GlanceKind;
	/** Identity used to count distinct files for reads. */
	readonly path?: string;
	/** Latest-activity line shown under a live group. */
	readonly hint?: string;
}

export function compactCommand(command: string): string {
	return command
		.split("\n")
		.map(collapseWhitespace)
		.filter(Boolean)
		.join("\n");
}

function hint(text: string): string {
	return truncateChars(sanitize(text).replaceAll("\n", " ⏎ "), MAX_HINT_CHARS);
}

export function classify(
	toolName: string,
	args: unknown,
	cwd: string,
): Glance | undefined {
	switch (toolName) {
		case "read": {
			const path = stringArg(args, "path", "file_path");
			if (path !== undefined && IMAGE_PATH_RE.test(path)) return undefined;
			return {
				kind: "read",
				path,
				hint: path === undefined ? undefined : hint(shortPath(cwd, path)),
			};
		}
		case "grep":
		case "find": {
			const pattern = stringArg(args, "pattern");
			return {
				kind: "search",
				hint: pattern === undefined ? undefined : hint(`"${pattern}"`),
			};
		}
		case "ls": {
			const path = stringArg(args, "path");
			return { kind: "list", hint: hint(path ? shortPath(cwd, path) : ".") };
		}
		case "bash": {
			const command = stringArg(args, "command");
			return {
				kind: "shell",
				hint: command === undefined ? undefined : hint(`$ ${compactCommand(command)}`),
			};
		}
		default:
			return undefined;
	}
}
