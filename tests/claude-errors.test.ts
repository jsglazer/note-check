import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { CancelledError, friendlyError } from '../src/claude-errors';

const apiError = (status: number) =>
	Anthropic.APIError.generate(status, { error: { message: 'm' } }, 'm', new Headers());

describe('friendlyError', () => {
	it('maps status errors to short messages', () => {
		expect(friendlyError(apiError(401)).message).toMatch(/API key was rejected/);
		expect(friendlyError(apiError(403)).message).toMatch(/cannot use the selected model/);
		expect(friendlyError(apiError(404)).message).toMatch(/Model not found/);
		expect(friendlyError(apiError(429)).message).toMatch(/Rate limited/);
		expect(friendlyError(apiError(400)).message).toMatch(/^The API rejected the request/);
		expect(friendlyError(apiError(529)).message).toMatch(/^API error 529/);
	});

	it('maps a user abort to CancelledError and a timeout to a timeout message', () => {
		expect(friendlyError(new Anthropic.APIUserAbortError())).toBeInstanceOf(CancelledError);
		expect(friendlyError(new Anthropic.APIConnectionTimeoutError()).message).toMatch(/timed out/);
	});

	it('passes other errors through', () => {
		const e = new Error('boom');
		expect(friendlyError(e)).toBe(e);
		expect(friendlyError('str').message).toBe('str');
	});
});
