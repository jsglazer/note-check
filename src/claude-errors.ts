import Anthropic from '@anthropic-ai/sdk';

/** Thrown in place of the SDK's abort error, so callers can tell a cancel from a failure. */
export class CancelledError extends Error {
	constructor() {
		super('Cancelled.');
		this.name = 'CancelledError';
	}
}

/** Map SDK errors to short messages for the pane. */
export function friendlyError(e: unknown): Error {
	if (e instanceof CancelledError) return e;
	if (e instanceof Anthropic.APIUserAbortError) return new CancelledError();
	if (e instanceof Anthropic.APIConnectionTimeoutError)
		return new Error('The request timed out. Try again, or use a lower effort.');
	if (e instanceof Anthropic.AuthenticationError)
		return new Error('The API key was rejected. Check the secret in settings.');
	if (e instanceof Anthropic.PermissionDeniedError)
		return new Error('This API key cannot use the selected model.');
	if (e instanceof Anthropic.NotFoundError)
		return new Error('Model not found. Check the model in settings.');
	if (e instanceof Anthropic.RateLimitError)
		return new Error('Rate limited by the API. Try again in a minute.');
	if (e instanceof Anthropic.BadRequestError)
		return new Error(`The API rejected the request: ${e.message}`);
	if (e instanceof Anthropic.APIConnectionError)
		return new Error(`Could not reach the API: ${e.message}`);
	if (e instanceof Anthropic.APIError)
		return new Error(`API error ${String(e.status ?? '')}: ${e.message}`);
	return e instanceof Error ? e : new Error(String(e));
}
