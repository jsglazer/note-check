/**
 * Adapts an Obsidian-style `requestUrl` function into a WHATWG `fetch` so the
 * Anthropic SDK can run on desktop and mobile without CORS limits. The
 * requestUrl function is injected, so this module imports nothing from obsidian.
 */

export interface RequestLikeParam {
	url: string;
	method?: string;
	contentType?: string;
	body?: string | ArrayBuffer;
	headers?: Record<string, string>;
	throw?: boolean;
}

export interface RequestLikeResponse {
	status: number;
	headers: Record<string, string>;
	arrayBuffer: ArrayBuffer;
}

export type RequestLike = (param: RequestLikeParam) => Promise<RequestLikeResponse>;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function toHeaderRecord(h: HeadersInit | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!h) return out;
	new Headers(h).forEach((value, key) => {
		out[key] = value;
	});
	return out;
}

async function toBody(
	body: BodyInit | null | undefined,
): Promise<string | ArrayBuffer | undefined> {
	if (body === null || body === undefined) return undefined;
	if (typeof body === 'string') return body;
	if (body instanceof ArrayBuffer) return body;
	if (ArrayBuffer.isView(body)) {
		const copy = new Uint8Array(body.byteLength);
		copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
		return copy.buffer;
	}
	// Blob, URLSearchParams, FormData, streams: let Response serialise them.
	return new Response(body).arrayBuffer();
}

/** Statuses that must not carry a body when building a Response. */
const NULL_BODY = new Set([101, 204, 205, 304]);

/** The error a spec-compliant fetch rejects with when its signal fires. */
export function abortError(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	if (reason instanceof Error && reason.name === 'AbortError') return reason;
	const err = new Error('The request was aborted.');
	err.name = 'AbortError';
	return err;
}

/**
 * Settle with `work`, or reject with an AbortError as soon as `signal` fires.
 * requestUrl itself cannot be cancelled, so an aborted request keeps running in the
 * background, but its result is dropped and the caller is released at once.
 */
export function raceSignal<T>(
	work: Promise<T>,
	signal: AbortSignal | null | undefined,
): Promise<T> {
	if (!signal) return work;
	if (signal.aborted) return Promise.reject(abortError(signal));
	return new Promise<T>((resolve, reject) => {
		const onAbort = (): void => reject(abortError(signal));
		signal.addEventListener('abort', onAbort, { once: true });
		work.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(err: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}

export function makeRequestFetch(request: RequestLike): FetchLike {
	return async (input, init) => {
		const signal = init?.signal ?? null;
		if (signal?.aborted) throw abortError(signal);
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const headers = toHeaderRecord(init?.headers);
		const body = await toBody(init?.body);
		const res = await raceSignal(
			request({
				url,
				method: init?.method ?? 'GET',
				headers,
				body,
				contentType: headers['content-type'],
				throw: false,
			}),
			signal,
		);
		return new Response(NULL_BODY.has(res.status) ? null : res.arrayBuffer, {
			status: res.status,
			headers: res.headers,
		});
	};
}
