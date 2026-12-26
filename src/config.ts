import { readFile } from "node:fs/promises";
import { readColorOverrides, readThemeColor, type ThemeColorSetting } from "./color.js";
import { LOG_PREFIX } from "./log.js";

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const DEFAULT_BASH_PREVIEW_LINES = 3;

export interface Config {
	readonly tools: ReadonlySet<string>;
	readonly bashPreviewLines: number;
	readonly groupTools: boolean;
	readonly subagents: boolean;
	readonly turnFooter: boolean;
	readonly spinner: boolean;
	readonly themeColor: ThemeColorSetting;
	readonly colors: ReturnType<typeof readColorOverrides>;
	readonly debug: boolean;
}

function parseDotEnvValue(value: string): string {
	const trimmed = value.trim();
	const quoted =
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"));
	return quoted ? trimmed.slice(1, -1) : trimmed;
}

async function loadDotEnv(): Promise<void> {
	let content: string;
	try {
		content = await readFile(".env", "utf8");
	} catch {
		return;
	}
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) continue;
		const equalsIndex = line.indexOf("=");
		if (equalsIndex <= 0) continue;
		const key = line.slice(0, equalsIndex).trim();
		if (!key.startsWith("PIUF_") || process.env[key] !== undefined) continue;
		process.env[key] = parseDotEnvValue(line.slice(equalsIndex + 1));
	}
}

function readBoolean(name: string, fallback: boolean): boolean {
	const raw = process.env[name];
	if (!raw) return fallback;
	const value = raw.trim().toLowerCase();
	if (["1", "true", "yes", "on"].includes(value)) return true;
	if (["0", "false", "no", "off"].includes(value)) return false;
	console.warn(`${LOG_PREFIX} Invalid ${name}=${raw}; using ${fallback}.`);
	return fallback;
}

function readCount(name: string, fallback: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	console.warn(`${LOG_PREFIX} Invalid ${name}=${raw}; using ${fallback}.`);
	return fallback;
}

function readTools(): Set<string> {
	const tools = (process.env.PIUF_SUPPRESSED_TOOLS ?? "")
		.split(",")
		.map((tool) => tool.trim().toLowerCase())
		.filter(Boolean);
	return new Set(tools.length > 0 ? tools : DEFAULT_TOOLS);
}

export async function loadConfig(): Promise<Config> {
	await loadDotEnv();
	return {
		tools: readTools(),
		bashPreviewLines: readCount(
			"PIUF_BASH_PREVIEW_LINES",
			DEFAULT_BASH_PREVIEW_LINES,
		),
		groupTools: readBoolean("PIUF_GROUP_TOOLS", true),
		subagents: readBoolean("PIUF_SUBAGENTS", true),
		turnFooter: readBoolean("PIUF_TURN_FOOTER", true),
		spinner: readBoolean("PIUF_SPINNER", true),
		themeColor: readThemeColor(),
		colors: readColorOverrides(),
		debug: readBoolean("PIUF_DEBUG", false),
	};
}
