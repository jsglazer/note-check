import Anthropic from '@anthropic-ai/sdk';
import { requestUrl } from 'obsidian';
import { friendlyError } from './claude-errors';
import { makeRequestFetch } from './core/fetch-adapter';
import { limitsFor, supportsFallback, type Effort } from './core/models';

export interface CallResult {
	text: string;
	usage: string;
}

export interface CallOptions {
	apiKey: string;
	model: string;
	effort: Effort;
	system: string;
	user: string;
	/** JSON schema for structured output, or null for a free-text answer. */
	schema: Record<string, unknown> | null;
	/** Aborts the call (Cancel button, pane closed); it then rejects with CancelledError. */
	signal?: AbortSignal;
}

function describeUsage(u: Anthropic.Beta.BetaUsage): string {
	const cached = u.cache_read_input_tokens ?? 0;
	return `${u.input_tokens + cached + (u.cache_creation_input_tokens ?? 0)} in (${cached} cached) · ${u.output_tokens} out`;
}

/** One Claude call over Obsidian's requestUrl (no CORS limits on mobile). */
export async function callClaude(opts: CallOptions): Promise<CallResult> {
	const limits = limitsFor(opts.effort);
	const client = new Anthropic({
		apiKey: opts.apiKey,
		dangerouslyAllowBrowser: true,
		fetch: makeRequestFetch(requestUrl),
		timeout: limits.timeoutMs,
	});
	const useFallback = supportsFallback(opts.model);
	try {
		const message = await client.beta.messages
			.stream(
				{
					model: opts.model,
					max_tokens: limits.maxTokens,
					thinking: { type: 'adaptive' },
					output_config: {
						effort: opts.effort,
						...(opts.schema ? { format: { type: 'json_schema', schema: opts.schema } } : {}),
					},
					cache_control: { type: 'ephemeral' },
					system: [{ type: 'text', text: opts.system }],
					messages: [{ role: 'user', content: opts.user }],
					...(useFallback
						? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
						: {}),
				},
				opts.signal ? { signal: opts.signal } : undefined,
			)
			.finalMessage();

		if (message.stop_reason === 'refusal') {
			const details = message.stop_details;
			const category = (details?.type === 'refusal' ? details.category : null) ?? 'unspecified';
			throw new Error(`Claude declined this request (category: ${category}).`);
		}
		if (message.stop_reason === 'max_tokens') {
			throw new Error(
				'The response was cut off (output limit reached). Try a lower effort or a shorter note.',
			);
		}
		const text = message.content
			.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
			.map((b) => b.text)
			.join('');
		return { text, usage: describeUsage(message.usage) };
	} catch (e) {
		throw friendlyError(e);
	}
}
