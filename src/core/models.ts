/**
 * The one model table: the settings dropdown and the refusal-fallback gate both read it, so
 * a model added here gets both or neither. Pure (no obsidian / SDK imports) so it is testable.
 */

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelInfo {
	id: string;
	label: string;
	/** Accepts the server-side refusal fallback (`fallbacks: "default"`). */
	fallback: boolean;
	/** Offered in the settings dropdown. Unlisted entries still keep their API flags. */
	listed: boolean;
}

export const MODELS: readonly ModelInfo[] = [
	{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (default)', fallback: true, listed: true },
	{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', fallback: true, listed: true },
	{ id: 'claude-fable-5-1', label: 'Claude Fable 5.1', fallback: true, listed: true },
	{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', fallback: false, listed: true },
	{ id: 'claude-opus-5', label: 'Claude Opus 5', fallback: true, listed: false },
];

export const DEFAULT_MODEL = 'claude-opus-5-5';

/** Models shown in the settings dropdown, id → label. */
export function listedModels(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of MODELS) if (m.listed) out[m.id] = m.label;
	return out;
}

export function supportsFallback(model: string): boolean {
	return MODELS.some((m) => m.id === model && m.fallback);
}

export interface RequestLimits {
	/** Output budget; adaptive thinking spends from it too, so it grows with effort. */
	maxTokens: number;
	/** Client timeout. requestUrl buffers the whole response, so long answers need longer. */
	timeoutMs: number;
}

const MINUTE = 60_000;

const LIMITS: Record<Effort, RequestLimits> = {
	low: { maxTokens: 16_000, timeoutMs: 10 * MINUTE },
	medium: { maxTokens: 32_000, timeoutMs: 10 * MINUTE },
	high: { maxTokens: 64_000, timeoutMs: 20 * MINUTE },
	xhigh: { maxTokens: 96_000, timeoutMs: 30 * MINUTE },
	max: { maxTokens: 128_000, timeoutMs: 30 * MINUTE },
};

export function limitsFor(effort: Effort): RequestLimits {
	return LIMITS[effort] ?? LIMITS.high;
}
