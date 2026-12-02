import { describe, expect, it } from 'vitest';
import {
	DEFAULT_MODEL,
	limitsFor,
	listedModels,
	MODELS,
	supportsFallback,
} from '../src/core/models';

describe('model table', () => {
	it('lists the default model and keeps ids unique', () => {
		expect(listedModels()[DEFAULT_MODEL]).toBeDefined();
		expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length);
	});

	it('gates the refusal fallback from the same table', () => {
		expect(supportsFallback('claude-opus-5-5')).toBe(true);
		expect(supportsFallback('claude-haiku-5-5')).toBe(false);
		expect(supportsFallback('some-custom-model')).toBe(false);
		for (const m of MODELS) expect(supportsFallback(m.id)).toBe(m.fallback);
	});

	it('scales max_tokens and timeout with effort', () => {
		const order = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
		const tokens = order.map((e) => limitsFor(e).maxTokens);
		expect([...tokens].sort((a, b) => a - b)).toEqual(tokens);
		expect(limitsFor('max').maxTokens).toBeGreaterThan(limitsFor('high').maxTokens);
		expect(limitsFor('max').maxTokens).toBeLessThanOrEqual(128_000);
		expect(limitsFor('xhigh').timeoutMs).toBeGreaterThan(limitsFor('low').timeoutMs);
	});
});
