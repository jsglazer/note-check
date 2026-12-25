import { requestUrl } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callClaude, type CallOptions } from '../src/claude';

const request = vi.mocked(requestUrl as unknown as (p: { body: string }) => Promise<unknown>);

const opts: CallOptions = {
	apiKey: 'k',
	model: 'claude-sonnet-5-5',
	effort: 'low',
	system: 'sys',
	user: 'hello',
	schema: null,
};

/** A whole streamed answer, as requestUrl returns it. */
function answer(text: string, stopReason: string, extra: Record<string, unknown> = {}) {
	const events: Array<Record<string, unknown>> = [
		{
			type: 'message_start',
			message: {
				id: 'm',
				type: 'message',
				role: 'assistant',
				model: 'claude-sonnet-5-5',
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 10, output_tokens: 0 },
			},
		},
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
		{ type: 'content_block_stop', index: 0 },
		{
			type: 'message_delta',
			delta: { stop_reason: stopReason, stop_sequence: null, ...extra },
			usage: { output_tokens: 5 },
		},
		{ type: 'message_stop' },
	];
	const body = events
		.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`)
		.join('');
	return {
		status: 200,
		headers: { 'content-type': 'text/event-stream' },
		arrayBuffer: new TextEncoder().encode(body).buffer,
	};
}

beforeEach(() => {
	request.mockReset();
});

describe('callClaude', () => {
	it('returns the text and token use', async () => {
		request.mockResolvedValueOnce(answer('hi', 'end_turn'));
		expect(await callClaude(opts)).toEqual({ text: 'hi', usage: '10 in (0 cached) · 5 out' });
	});

	it('names the category of a refusal', async () => {
		request.mockResolvedValueOnce(
			answer('', 'refusal', {
				stop_details: { type: 'refusal', category: 'bio', explanation: null },
			}),
		);
		await expect(callClaude(opts)).rejects.toThrow('(category: bio)');
	});

	it('says "unspecified" when a refusal has no category', async () => {
		request.mockResolvedValueOnce(answer('', 'refusal'));
		await expect(callClaude(opts)).rejects.toThrow('(category: unspecified)');
	});

	it('reports a cut-off answer', async () => {
		request.mockResolvedValueOnce(answer('{"a', 'max_tokens'));
		await expect(callClaude(opts)).rejects.toThrow('cut off');
	});
});
