import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Color, foregroundAnsi, parseColor } from "@earendil-works/pi-tui";
import { LOG_PREFIX } from "./log.js";

/** Elements this extension paints, with the pi theme token each one uses by default. */
export const COLOR_DEFAULTS = {
	success: "success",
	error: "error",
	warning: "warning",
	running: "dim",
	title: undefined,
	lead: "dim",
	summary: "muted",
	muted: "muted",
	output: "toolOutput",
	footer: "muted",
	diffAdded: "toolDiffAdded",
	diffRemoved: "toolDiffRemoved",
	diffContext: "toolDiffContext",
	spinner: "borderAccent",
	spinnerShimmer: "customMessageLabel",
	spinnerDetail: "dim",
} as const satisfies Record<string, ThemeColor | undefined>;

export type ColorRole = keyof typeof COLOR_DEFAULTS;
export type Paint = (role: ColorRole, text: string) => string;

/** A theme token name, or a concrete color (`#RRGGBB`, `oklch(…)`, or a 0-255 palette index). */
type ColorSpec = { readonly token: string } | { readonly color: Color };

const TOKEN_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const INDEX_RE = /^\d{1,3}$/;
const BARE_HEX_RE = /^[0-9a-f]{6}$/i;
const FG_RESET = "\x1b[39m";

export function envName(role: ColorRole): string {
	return `PIUF_COLOR_${role.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

function parseSpec(raw: string): ColorSpec | undefined {
	const value = raw.trim();
	if (INDEX_RE.test(value)) {
		const index = Number(value);
		return index <= 255 ? { color: parseColor(index) } : undefined;
	}
	if (BARE_HEX_RE.test(value)) return undefined;
	if (TOKEN_RE.test(value)) return { token: value };
	try {
		return { color: parseColor(value) };
	} catch {
		return undefined;
	}
}

export function readColorOverrides(): Partial<Record<ColorRole, ColorSpec>> {
	const overrides: Partial<Record<ColorRole, ColorSpec>> = {};
	for (const role of Object.keys(COLOR_DEFAULTS) as ColorRole[]) {
		const name = envName(role);
		const raw = process.env[name];
		if (!raw) continue;
		const spec = parseSpec(raw);
		if (spec === undefined) {
			const hint = BARE_HEX_RE.test(raw.trim()) ? ` (did you mean #${raw.trim()}?)` : "";
			console.warn(`${LOG_PREFIX} Invalid ${name}=${raw}${hint}; using the theme color.`);
		}
		else overrides[role] = spec;
	}
	return overrides;
}

export class Palette {
	private readonly badRoles = new Set<ColorRole>();

	constructor(private readonly overrides: Partial<Record<ColorRole, ColorSpec>>) {}

	/**
	 * Checks token overrides against the active theme. Run outside rendering: unknown tokens fall back to the theme
	 * color silently while drawing, since writing to the terminal mid-frame would corrupt the TUI.
	 */
	validate(theme: Theme): string[] {
		this.badRoles.clear();
		const problems: string[] = [];
		for (const [role, spec] of Object.entries(this.overrides) as Array<[ColorRole, ColorSpec]>) {
			if (!("token" in spec)) continue;
			try {
				theme.getFgAnsi(spec.token as ThemeColor);
			} catch {
				this.badRoles.add(role);
				problems.push(`${envName(role)}: unknown theme color "${spec.token}"`);
			}
		}
		return problems;
	}

	paint(theme: Theme): Paint {
		return (role, text) => this.fg(theme, role, text);
	}

	fg(theme: Theme, role: ColorRole, text: string): string {
		const spec = this.overrides[role];
		if (spec !== undefined && "color" in spec) {
			return `${foregroundAnsi(spec.color, theme.getColorMode())}${text}${FG_RESET}`;
		}
		const token = this.token(theme, role);
		return token === undefined ? text : theme.fg(token, text);
	}

	/** Opening escape sequence of a role, for recoloring text another renderer already painted. */
	ansi(theme: Theme, role: ColorRole): string {
		const spec = this.overrides[role];
		if (spec !== undefined && "color" in spec) return foregroundAnsi(spec.color, theme.getColorMode());
		const token = this.token(theme, role);
		return token === undefined ? "" : theme.getFgAnsi(token);
	}

	/** Concrete color of a role, for blending. */
	color(theme: Theme, role: ColorRole): Color | undefined {
		const spec = this.overrides[role];
		if (spec !== undefined && "color" in spec) return spec.color;
		const token = this.token(theme, role);
		return token === undefined ? undefined : theme.colors[token];
	}

	private token(theme: Theme, role: ColorRole): ThemeColor | undefined {
		const spec = this.overrides[role];
		const fallback = COLOR_DEFAULTS[role];
		if (spec === undefined || !("token" in spec) || this.badRoles.has(role)) return fallback;
		try {
			theme.getFgAnsi(spec.token as ThemeColor);
			return spec.token as ThemeColor;
		} catch {
			this.badRoles.add(role);
			return fallback;
		}
	}
}
