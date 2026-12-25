import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Color, foregroundAnsi, mixColors, parseColor } from "@earendil-works/pi-tui";
import { LOG_PREFIX } from "./log.js";

/**
 * Elements this extension paints and the pi theme token each one uses by default. Highlights follow the theme's
 * `accent`, which `theme.ts` tints to the configured theme color (light pink by default).
 */
export const COLOR_DEFAULTS = {
	success: "success",
	error: "error",
	warning: "warning",
	running: "accent",
	title: "toolTitle",
	lead: "dim",
	summary: "muted",
	muted: "muted",
	output: "toolOutput",
	footer: "muted",
	diffAdded: "toolDiffAdded",
	diffRemoved: "toolDiffRemoved",
	diffContext: "toolDiffContext",
	spinner: "accent",
	// Unset: a lighter shade of the spinner color.
	spinnerShimmer: undefined,
	spinnerDetail: "dim",
} as const satisfies Record<string, string | undefined>;

export type ColorRole = keyof typeof COLOR_DEFAULTS;
export type Paint = (role: ColorRole, text: string) => string;

/** Primary highlight tint applied to pi's active theme. */
export type ThemeColorSetting =
	| { readonly kind: "default" }
	| { readonly kind: "off" }
	| { readonly kind: "custom"; readonly color: Color };

/** A theme token name, or a concrete color (`#RRGGBB`, `oklch(…)`, `okhsl(…)`, or a 0-255 palette index). */
type ColorSpec = { readonly token: string } | { readonly color: Color };

const TOKEN_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const INDEX_RE = /^\d{1,3}$/;
const BARE_HEX_RE = /^[0-9a-f]{6}$/i;
const DISABLED_VALUES = new Set(["none", "off", "false"]);
const FG_RESET = "\x1b[39m";
const SHIMMER_LIGHTEN = 0.5;

export function envName(role: ColorRole): string {
	return `PIUF_COLOR_${role.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
}

export function parseConcreteColor(raw: string): Color | undefined {
	const value = raw.trim();
	if (INDEX_RE.test(value)) {
		const index = Number(value);
		return index <= 255 ? parseColor(index) : undefined;
	}
	if (BARE_HEX_RE.test(value) || TOKEN_RE.test(value)) return undefined;
	try {
		return parseColor(value);
	} catch {
		return undefined;
	}
}

function parseSpec(raw: string): ColorSpec | undefined {
	const color = parseConcreteColor(raw);
	if (color !== undefined) return { color };
	const value = raw.trim();
	if (BARE_HEX_RE.test(value)) return undefined;
	if (TOKEN_RE.test(value)) return { token: value };
	return undefined;
}

function bareHexHint(raw: string): string {
	const trimmed = raw.trim();
	return BARE_HEX_RE.test(trimmed) ? ` (did you mean #${trimmed}?)` : "";
}

export function readThemeColor(): ThemeColorSetting {
	const raw = process.env.PIUF_THEME_COLOR;
	if (!raw || raw.trim() === "") return { kind: "default" };
	if (DISABLED_VALUES.has(raw.trim().toLowerCase())) return { kind: "off" };
	const color = parseConcreteColor(raw);
	if (color !== undefined) return { kind: "custom", color };
	console.warn(
		`${LOG_PREFIX} Invalid PIUF_THEME_COLOR=${raw}${bareHexHint(raw)}; using default pink.`,
	);
	return { kind: "default" };
}

export function readColorOverrides(): Partial<Record<ColorRole, ColorSpec>> {
	const overrides: Partial<Record<ColorRole, ColorSpec>> = {};
	for (const role of Object.keys(COLOR_DEFAULTS) as ColorRole[]) {
		const name = envName(role);
		const raw = process.env[name];
		if (!raw) continue;
		const spec = parseSpec(raw);
		if (spec === undefined) {
			console.warn(`${LOG_PREFIX} Invalid ${name}=${raw}${bareHexHint(raw)}; using the default.`);
		} else {
			overrides[role] = spec;
		}
	}
	return overrides;
}

type Resolved = { readonly token: ThemeColor } | { readonly color: Color } | undefined;

const DEFAULT_SPECS = Object.fromEntries(
	Object.entries(COLOR_DEFAULTS).map(([role, raw]) => [role, raw === undefined ? undefined : parseSpec(raw)]),
) as Record<ColorRole, ColorSpec | undefined>;

function isToken(theme: Theme, token: string): token is ThemeColor {
	try {
		theme.getFgAnsi(token as ThemeColor);
		return true;
	} catch {
		return false;
	}
}

export class Palette {
	private readonly badRoles = new Set<ColorRole>();

	constructor(private readonly overrides: Partial<Record<ColorRole, ColorSpec>>) {}

	/**
	 * Checks token overrides against the active theme. Run outside rendering: unknown tokens fall back to the default
	 * silently while drawing, since writing to the terminal mid-frame would corrupt the TUI.
	 */
	validate(theme: Theme): string[] {
		this.badRoles.clear();
		const problems: string[] = [];
		for (const [role, spec] of Object.entries(this.overrides) as Array<[ColorRole, ColorSpec]>) {
			if ("token" in spec && !isToken(theme, spec.token)) {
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
		const resolved = this.resolve(theme, role);
		if (resolved === undefined) return text;
		return "token" in resolved
			? theme.fg(resolved.token, text)
			: `${foregroundAnsi(resolved.color, theme.getColorMode())}${text}${FG_RESET}`;
	}

	/** Opening escape sequence of a role, for recoloring text another renderer already painted. */
	ansi(theme: Theme, role: ColorRole): string {
		const resolved = this.resolve(theme, role);
		if (resolved === undefined) return "";
		return "token" in resolved
			? theme.getFgAnsi(resolved.token)
			: foregroundAnsi(resolved.color, theme.getColorMode());
	}

	/** Concrete color of a role, for blending. */
	color(theme: Theme, role: ColorRole): Color | undefined {
		const resolved = this.resolve(theme, role);
		if (resolved === undefined) return undefined;
		return "token" in resolved ? theme.colors[resolved.token] : resolved.color;
	}

	private shimmer(theme: Theme): Resolved {
		const base = this.color(theme, "spinner");
		const light = theme.colors.text;
		return base === undefined ? undefined : { color: mixColors(base, light, SHIMMER_LIGHTEN) };
	}

	private resolve(theme: Theme, role: ColorRole): Resolved {
		const override = this.overrides[role];
		if (override !== undefined && !this.badRoles.has(role)) {
			if ("color" in override) return override;
			if (isToken(theme, override.token)) return { token: override.token };
			this.badRoles.add(role);
		}
		if (role === "spinnerShimmer") return this.shimmer(theme);
		const fallback = DEFAULT_SPECS[role];
		if (fallback === undefined) return undefined;
		if ("color" in fallback) return fallback;
		return isToken(theme, fallback.token) ? { token: fallback.token } : undefined;
	}
}
