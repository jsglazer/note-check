import { describe, expect, it, vi } from 'vitest';
import {
	ReviewController,
	TYPO_TOO_BIG,
	type ControllerDeps,
	type EditorPort,
	type ModelReply,
	type ModelRequest,
	type NoteReview,
} from '../src/core/controller';
import { applyPlan } from '../src/core/edits';
import type { Finding } from '../src/core/types';

const NOTE = '# Title\n\nThe mean is teh average.\n\nVariance is the square root of SD.\n';

const finding: Finding = {
	id: 'f1',
	severity: 'High',
	heading: 'Title',
	quote: 'Variance is the square root of SD.',
	problem: 'Backwards.',
	suggestion: 'SD is the square root of variance.',
	edits: [
		{ find: 'Variance is the square root of SD.', replace: 'SD is the square root of variance.' },
	],
};

function reviewJson(extra: { typos?: unknown[]; findings?: unknown[] } = {}): string {
	return JSON.stringify({
		findings: extra.findings ?? [finding],
		typos: extra.typos ?? [
			{ id: 't1', quote: 'teh average', edits: [{ find: 'teh average', replace: 'the average' }] },
		],
		pass: false,
	});
}

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (v: T) => void;
}
function deferred<T>(): Deferred<T> {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

/** A call that resolves when told to, and rejects like the SDK when its signal fires. */
function controllableCall() {
	const calls: ModelRequest[] = [];
	const pending: Deferred<ModelReply>[] = [];
	const call = (_key: string, req: ModelRequest): Promise<ModelReply> => {
		calls.push(req);
		const d = deferred<ModelReply>();
		pending.push(d);
		return new Promise<ModelReply>((resolve, reject) => {
			req.signal.addEventListener('abort', () => reject(new Error('Cancelled.')));
			d.promise.then(resolve, reject);
		});
	};
	const reply = (i: number, text: string) => pending[i].resolve({ text, usage: 'u' });
	return { call, calls, reply };
}

function setup(over: Partial<ControllerDeps> = {}) {
	const notices: string[] = [];
	const ignored: Record<string, string[]> = {};
	const stamps: [string, string][] = [];
	const opts = { autoRecheck: false, autoStamp: false };
	const deps: ControllerDeps = {
		apiKey: () => 'key',
		readNote: () => Promise.resolve(NOTE),
		readRules: () => Promise.resolve(null),
		call: () => Promise.resolve({ text: reviewJson(), usage: 'u' }),
		ignoredFor: (p) => ignored[p] ?? [],
		addIgnored: (p, fp) => {
			(ignored[p] ??= []).push(fp);
			return Promise.resolve();
		},
		writeStamp: (p, v) => {
			stamps.push([p, v]);
			return Promise.resolve();
		},
		notify: (m) => notices.push(m),
		now: () => new Date(2026, 11, 2, 9, 5, 7),
		options: () => opts,
		changed: () => {},
		...over,
	};
	const reviews = new Map<string, NoteReview>();
	const ctrl = new ReviewController(reviews, deps);
	return { ctrl, reviews, notices, ignored, stamps, opts };
}

function memEditor(text: string): EditorPort & { text: string } {
	const ed = {
		text,
		getValue: () => ed.text,
		apply: (edits: Parameters<EditorPort['apply']>[0]) => {
			ed.text = applyPlan(ed.text, edits);
		},
	};
	return ed;
}

const P = 'n.md';

describe('ReviewController.runReview', () => {
	it('builds items: findings unticked, small typos pre-ticked', async () => {
		const { ctrl } = setup();
		await ctrl.runReview(P, 'check');
		const r = ctrl.get(P)!;
		expect(r.error).toBeNull();
		expect(r.busy).toBe(false);
		expect(r.items.get('f1')?.checked).toBe(false);
		expect(r.items.get('t1')?.checked).toBe(true);
	});

	it('does not pre-tick a "typo" that rewrites more than a few characters', async () => {
		const big = {
			id: 't2',
			quote: 'Variance is the square root of SD.',
			edits: [{ find: 'Variance is the square root of SD.', replace: 'Something else entirely.' }],
		};
		const { ctrl } = setup({
			call: () => Promise.resolve({ text: reviewJson({ typos: [big] }), usage: 'u' }),
		});
		await ctrl.runReview(P, 'check');
		const st = ctrl.get(P)!.items.get('t2')!;
		expect(st.checked).toBe(false);
		expect(st.message).toBe(TYPO_TOO_BIG);
	});

	it('marks busy before the first await, so a double trigger makes one call', async () => {
		const call = vi.fn(() => Promise.resolve({ text: reviewJson(), usage: 'u' }));
		const slowRead = deferred<string | null>();
		const { ctrl } = setup({ call, readNote: () => slowRead.promise });
		const a = ctrl.runReview(P, 'check');
		expect(ctrl.get(P)!.busy).toBe(true);
		const b = ctrl.runReview(P, 'check');
		slowRead.resolve(NOTE);
		await Promise.all([a, b]);
		expect(call).toHaveBeenCalledTimes(1);
	});

	it('reports a missing key and clears busy', async () => {
		const { ctrl } = setup({ apiKey: () => null });
		await ctrl.runReview(P, 'check');
		expect(ctrl.get(P)!.error).toMatch(/No API key/);
		expect(ctrl.get(P)!.busy).toBe(false);
	});

	it('can be cancelled mid-call, leaving the pane usable', async () => {
		const c = controllableCall();
		const { ctrl } = setup({ call: c.call });
		const run = ctrl.runReview(P, 'check');
		await vi.waitFor(() => expect(c.calls).toHaveLength(1));
		ctrl.cancel(P);
		await run;
		const r = ctrl.get(P)!;
		expect(r.busy).toBe(false);
		expect(r.abort).toBeNull();
		expect(r.error).toBe('Review cancelled.');
		expect(c.calls[0].signal.aborted).toBe(true);
	});

	it('cancelAll aborts every in-flight call', async () => {
		const c = controllableCall();
		const { ctrl } = setup({ call: c.call });
		const runs = [ctrl.runReview('a.md', 'check'), ctrl.runReview('b.md', 'check')];
		await vi.waitFor(() => expect(c.calls).toHaveLength(2));
		ctrl.cancelAll();
		await Promise.all(runs);
		expect(c.calls.every((x) => x.signal.aborted)).toBe(true);
	});
});

describe('ReviewController.ask', () => {
	it('refuses while the review is running', async () => {
		const c = controllableCall();
		const { ctrl, notices } = setup();
		await ctrl.runReview(P, 'check');
		const review = ctrl.get(P)!;
		review.items.get('f1')!.draft = 'why?';
		review.busy = true;
		await ctrl.ask(P, finding, 'ask');
		expect(notices).toContain('Wait for the review to finish.');
		expect(c.calls).toHaveLength(0);
		expect(review.items.get('f1')!.thread).toHaveLength(0);
	});

	it('blocks a re-run while a question is in flight, then answers into the live card', async () => {
		const c = controllableCall();
		const { ctrl, notices } = setup();
		await ctrl.runReview(P, 'check');
		const deps = (ctrl as unknown as { deps: ControllerDeps }).deps;
		deps.call = c.call;
		const st = ctrl.get(P)!.items.get('f1')!;
		st.draft = 'why?';
		const asking = ctrl.ask(P, finding, 'ask');
		expect(st.busy).toBe(true);
		await ctrl.runReview(P, 'recheck');
		expect(notices).toContain('Wait for the open question to finish, or cancel it.');
		await vi.waitFor(() => expect(c.calls).toHaveLength(1));
		c.reply(0, 'Because.');
		await asking;
		expect(ctrl.get(P)!.items.get('f1')).toBe(st);
		expect(st.thread.map((t) => t.text)).toEqual(['why?', 'Because.']);
		expect(st.busy).toBe(false);
	});

	it('cancel puts the question back in the draft', async () => {
		const c = controllableCall();
		const { ctrl } = setup();
		await ctrl.runReview(P, 'check');
		(ctrl as unknown as { deps: ControllerDeps }).deps.call = c.call;
		const st = ctrl.get(P)!.items.get('f1')!;
		st.draft = 'why?';
		const asking = ctrl.ask(P, finding, 'ask');
		await vi.waitFor(() => expect(c.calls).toHaveLength(1));
		ctrl.cancelItem(P, 'f1');
		await asking;
		expect(st.thread).toHaveLength(0);
		expect(st.draft).toBe('why?');
		expect(st.message).toBe('Cancelled.');
		expect(st.busy).toBe(false);
	});
});

describe('ReviewController apply / ignore / stamp', () => {
	it('applies ticked items and marks them applied', async () => {
		const { ctrl, notices } = setup();
		await ctrl.runReview(P, 'check');
		const r = ctrl.get(P)!;
		r.items.get('f1')!.checked = true;
		const ed = memEditor(NOTE);
		await ctrl.applySelected(P, ed);
		expect(ed.text).toContain('the average');
		expect(ed.text).toContain('SD is the square root of variance.');
		expect(r.items.get('f1')!.status).toBe('applied');
		expect(r.items.get('t1')!.status).toBe('applied');
		expect(notices).toContain('Applied 2 fixes.');
	});

	it('leaves a rejected edit open with a reason', async () => {
		const { ctrl } = setup();
		await ctrl.runReview(P, 'check');
		const ed = memEditor(NOTE.replace('teh average', 'the average'));
		await ctrl.applySelected(P, ed);
		const st = ctrl.get(P)!.items.get('t1')!;
		expect(st.status).toBe('open');
		expect(st.checked).toBe(false);
		expect(st.message).toMatch(/^Not applied: Text not found/);
	});

	it('asks for an editor when the note is not open', async () => {
		const { ctrl, notices } = setup();
		await ctrl.runReview(P, 'check');
		await ctrl.applySelected(P, null);
		expect(notices).toContain('Open the note in an editor to apply fixes.');
	});

	it('ignore records the fingerprint and auto-stamps once nothing is open', async () => {
		const { ctrl, ignored, stamps, opts } = setup();
		opts.autoStamp = true;
		await ctrl.runReview(P, 'check');
		await ctrl.applySelected(P, memEditor(NOTE)); // applies the pre-ticked typo
		expect(stamps).toHaveLength(0);
		await ctrl.ignore(P, finding);
		expect(ignored[P]).toEqual([finding.quote]);
		expect(stamps).toEqual([[P, '2026-12-02 09:05:07']]);
		expect(ctrl.get(P)!.stamped).toBe('2026-12-02 09:05:07');
	});

	it('a failed stamp shows a notice and does not throw', async () => {
		const { ctrl, notices } = setup({
			writeStamp: () => Promise.reject(new Error('bad YAML')),
		});
		await ctrl.runReview(P, 'check');
		const r = ctrl.get(P)!;
		await expect(ctrl.stamp(r)).resolves.toBeUndefined();
		expect(r.stamped).toBeNull();
		expect(notices).toContain('Could not stamp ClaudeCheck: bad YAML');
		expect(r.error).toBe('Could not stamp ClaudeCheck: bad YAML');
	});

	it('makeJeLine turns the line into a JE: line and ignores the finding', async () => {
		const { ctrl } = setup();
		await ctrl.runReview(P, 'check');
		const ed = memEditor(NOTE);
		await ctrl.makeJeLine(P, finding, ed);
		expect(ed.text).toContain('JE: Variance is the square root of SD.');
		expect(ctrl.get(P)!.items.get('f1')!.status).toBe('ignored');
	});
});

describe('ReviewController rename / delete', () => {
	it('moves reviews on rename, including folder renames', async () => {
		const { ctrl, reviews } = setup();
		await ctrl.runReview('dir/a.md', 'check');
		ctrl.renamePath('dir', 'new');
		expect(reviews.has('dir/a.md')).toBe(false);
		expect(ctrl.get('new/a.md')?.path).toBe('new/a.md');
	});

	it('drops and aborts reviews on delete', async () => {
		const c = controllableCall();
		const { ctrl, reviews } = setup({ call: c.call });
		const run = ctrl.runReview('a.md', 'check');
		await vi.waitFor(() => expect(c.calls).toHaveLength(1));
		ctrl.deletePath('a.md');
		await run;
		expect(c.calls[0].signal.aborted).toBe(true);
		expect(reviews.has('a.md')).toBe(false);
	});
});
