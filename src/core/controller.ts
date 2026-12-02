/**
 * Review orchestration, independent of Obsidian and the SDK: every side effect (API call, note
 * read, settings save, frontmatter write, Notice, re-render) is an injected dependency, so the
 * state transitions here are unit-tested. The view only renders this state and forwards clicks.
 */
import { planEdits, planJeLine, type EditGroup, type ResolvedEdit } from './edits';
import { deleteInMap, renameInMap } from './path-state';
import {
	buildAskMessage,
	buildReviewMessage,
	buildRevisionMessage,
	buildSystemPrompt,
	DEFAULT_RULES,
	type HandledItem,
} from './prompt';
import { countOpen, fingerprint, formatStamp, passes, type ItemStatus } from './review-state';
import { parseReview, parseRevision, REVIEW_SCHEMA, REVISION_SCHEMA } from './schema';
import { isSmallTypoFix } from './typo-guard';
import type { Finding, ProposedEdit, ReviewMode, ReviewResult, Typo } from './types';

export interface ThreadEntry {
	role: 'user' | 'claude';
	text: string;
}

export interface ItemState {
	status: ItemStatus;
	checked: boolean;
	/** Edits from "Apply my version", replacing the model's original edits. */
	customEdits: ProposedEdit[] | null;
	message: string | null;
	thread: ThreadEntry[];
	draft: string;
	busy: boolean;
	/** Aborts the in-flight Ask / Apply-my-version call. */
	abort: AbortController | null;
}

/** Review state for one note, kept for the session so the pane survives note switches. */
export interface NoteReview {
	path: string;
	mode: ReviewMode;
	result: ReviewResult | null;
	items: Map<string, ItemState>;
	error: string | null;
	busy: boolean;
	/** Aborts the in-flight review call. */
	abort: AbortController | null;
	usage: string[];
	usedDefaultRules: boolean;
	stamped: string | null;
}

export interface ModelRequest {
	system: string;
	user: string;
	schema: Record<string, unknown> | null;
	signal: AbortSignal;
}

export interface ModelReply {
	text: string;
	usage: string;
}

/** The editor holding the note, for applying edits. */
export interface EditorPort {
	getValue(): string;
	apply(edits: ResolvedEdit[]): void;
}

export interface ControllerDeps {
	apiKey(): string | null;
	/** Live editor text when the note is open, else the file on disk; null if unreadable. */
	readNote(path: string): Promise<string | null>;
	/** Text of the rules note, or null to use the built-in rules. */
	readRules(): Promise<string | null>;
	call(apiKey: string, req: ModelRequest): Promise<ModelReply>;
	ignoredFor(path: string): readonly string[];
	addIgnored(path: string, fp: string): Promise<void>;
	/** Write the ClaudeCheck frontmatter field; throws on failure. */
	writeStamp(path: string, value: string): Promise<void>;
	notify(message: string): void;
	now(): Date;
	options(): { autoRecheck: boolean; autoStamp: boolean };
	/** State changed: re-render. */
	changed(): void;
}

export const NO_KEY = 'No API key found. Set the Anthropic API key secret in the plugin settings.';
export const UNREADABLE = 'The note could not be read.';
export const TYPO_TOO_BIG =
	'Bigger than a typo fix, so not pre-ticked. Check the change before ticking it.';

export function newItem(checked: boolean): ItemState {
	return {
		status: 'open',
		checked,
		customEdits: null,
		message: null,
		thread: [],
		draft: '',
		busy: false,
		abort: null,
	};
}

/** AbortSignal.throwIfAborted, which older iOS WebViews lack. */
function checkAborted(signal: AbortSignal): void {
	if (signal.aborted) throw new Error('Cancelled.');
}

function messageOf(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

export class ReviewController {
	constructor(
		readonly reviews: Map<string, NoteReview>,
		private readonly deps: ControllerDeps,
	) {}

	get(path: string | null): NoteReview | null {
		return path ? (this.reviews.get(path) ?? null) : null;
	}

	ensure(path: string): NoteReview {
		let r = this.reviews.get(path);
		if (!r) {
			r = {
				path,
				mode: 'check',
				result: null,
				items: new Map(),
				error: null,
				busy: false,
				abort: null,
				usage: [],
				usedDefaultRules: false,
				stamped: null,
			};
			this.reviews.set(path, r);
		}
		return r;
	}

	/** True while an Ask / Apply-my-version call is running on any card of this review. */
	askInFlight(review: NoteReview): boolean {
		for (const st of review.items.values()) if (st.busy) return true;
		return false;
	}

	private async rules(review: NoteReview): Promise<string> {
		const text = await this.deps.readRules();
		review.usedDefaultRules = text === null;
		return text ?? DEFAULT_RULES;
	}

	handledItems(review: NoteReview): HandledItem[] {
		const out: HandledItem[] = [];
		const seen = new Set<string>();
		const add = (quote: string, status: HandledItem['status']): void => {
			const fp = fingerprint(quote);
			if (seen.has(fp)) return;
			seen.add(fp);
			out.push({ quote, status });
		};
		const result = review.result;
		if (result) {
			for (const item of [...result.findings, ...result.typos]) {
				const st = review.items.get(item.id)?.status;
				if (st === 'ignored') add(item.quote, 'ignored');
				else if (st === 'applied') add(item.quote, 'fixed');
			}
		}
		for (const fp of this.deps.ignoredFor(review.path)) add(fp, 'ignored');
		return out;
	}

	// ---- review ------------------------------------------------------------

	async runReview(path: string, mode: ReviewMode): Promise<void> {
		const review = this.ensure(path);
		if (review.busy) return;
		if (this.askInFlight(review)) {
			this.deps.notify('Wait for the open question to finish, or cancel it.');
			return;
		}
		// Claim the review before the first await, so a second trigger is refused.
		review.busy = true;
		review.error = null;
		const abort = new AbortController();
		review.abort = abort;
		this.deps.changed();
		let ok = false;
		try {
			const key = this.deps.apiKey();
			if (!key) throw new Error(NO_KEY);
			const text = await this.deps.readNote(review.path);
			if (text === null) throw new Error(UNREADABLE);
			review.mode = mode;
			const rules = await this.rules(review);
			checkAborted(abort.signal);
			const res = await this.deps.call(key, {
				system: buildSystemPrompt(rules),
				user: buildReviewMessage(text, mode, this.handledItems(review)),
				schema: REVIEW_SCHEMA,
				signal: abort.signal,
			});
			checkAborted(abort.signal);
			review.usage.push(`Review: ${res.usage}`);
			const parsed = parseReview(res.text);
			if (!parsed.ok) throw new Error(`Claude's answer could not be read: ${parsed.error}`);
			const ignored = new Set(this.deps.ignoredFor(review.path));
			review.result = parsed.value;
			review.items = new Map();
			review.stamped = null;
			for (const f of parsed.value.findings) {
				const item = newItem(false);
				if (ignored.has(fingerprint(f.quote))) item.status = 'ignored';
				review.items.set(f.id, item);
			}
			for (const t of parsed.value.typos) {
				const small = isSmallTypoFix(t.edits);
				const item = newItem(small);
				if (!small && t.edits.length > 0) item.message = TYPO_TOO_BIG;
				review.items.set(t.id, item);
			}
			ok = true;
		} catch (e) {
			review.error = abort.signal.aborted ? 'Review cancelled.' : messageOf(e);
		} finally {
			review.busy = false;
			if (review.abort === abort) review.abort = null;
		}
		this.deps.changed();
		if (ok) await this.maybeAutoStamp(review);
	}

	// ---- cancel ------------------------------------------------------------

	/** Abort the review and every Ask on this note. */
	cancel(path: string): void {
		const review = this.reviews.get(path);
		if (!review) return;
		review.abort?.abort();
		for (const st of review.items.values()) st.abort?.abort();
	}

	cancelItem(path: string, id: string): void {
		this.reviews.get(path)?.items.get(id)?.abort?.abort();
	}

	/** Abort every in-flight call (pane closed, plugin unloaded). */
	cancelAll(): void {
		for (const path of this.reviews.keys()) this.cancel(path);
	}

	// ---- edits -------------------------------------------------------------

	private groupFor(item: Finding | Typo, state: ItemState): EditGroup {
		return { id: item.id, edits: state.customEdits ?? item.edits };
	}

	tickedCount(review: NoteReview): number {
		if (!review.result) return 0;
		return [...review.result.findings, ...review.result.typos].filter((x) => {
			const st = review.items.get(x.id);
			return st?.status === 'open' && st.checked;
		}).length;
	}

	async applySelected(path: string, editor: EditorPort | null): Promise<void> {
		const review = this.get(path);
		if (!review?.result) return;
		if (review.busy) {
			this.deps.notify('Wait for the review to finish.');
			return;
		}
		if (!editor) {
			this.deps.notify('Open the note in an editor to apply fixes.');
			return;
		}
		const groups: EditGroup[] = [];
		for (const item of [...review.result.typos, ...review.result.findings]) {
			const st = review.items.get(item.id);
			if (st && st.status === 'open' && st.checked) groups.push(this.groupFor(item, st));
		}
		if (groups.length === 0) {
			this.deps.notify('Nothing is ticked.');
			return;
		}
		const plan = planEdits(editor.getValue(), groups);
		if (plan.edits.length > 0) editor.apply(plan.edits);
		for (const id of plan.appliedGroups) {
			const st = review.items.get(id);
			if (st) {
				st.status = 'applied';
				st.checked = false;
				st.message = null;
			}
		}
		for (const r of plan.rejected) {
			const st = review.items.get(r.groupId);
			if (st) {
				st.checked = false;
				st.message = `Not applied: ${r.reason}`;
			}
		}
		const n = plan.appliedGroups.length;
		this.deps.notify(
			`Applied ${n} fix${n === 1 ? '' : 'es'}` +
				(plan.rejected.length ? `, ${plan.rejected.length} not applied` : '') +
				'.',
		);
		this.deps.changed();
		if (this.deps.options().autoRecheck && n > 0) await this.runReview(review.path, 'recheck');
		else await this.maybeAutoStamp(review);
	}

	async ignore(path: string, item: Finding | Typo): Promise<void> {
		const review = this.get(path);
		const st = review?.items.get(item.id);
		if (!review || !st) return;
		st.status = 'ignored';
		st.checked = false;
		await this.deps.addIgnored(review.path, fingerprint(item.quote));
		this.deps.changed();
		await this.maybeAutoStamp(review);
	}

	async makeJeLine(path: string, item: Finding, editor: EditorPort | null): Promise<void> {
		const st = this.get(path)?.items.get(item.id);
		if (!editor || !st) {
			this.deps.notify('Open the note in an editor first.');
			return;
		}
		const plan = planJeLine(editor.getValue(), item.quote);
		if (!plan.ok) {
			st.message = plan.reason;
			this.deps.changed();
			return;
		}
		editor.apply([plan.edit]);
		await this.ignore(path, item);
	}

	// ---- follow-ups --------------------------------------------------------

	async ask(path: string, item: Finding, kind: 'ask' | 'revise'): Promise<void> {
		const review = this.get(path);
		const st = review?.items.get(item.id);
		if (!review || !st || st.busy) return;
		if (review.busy) {
			this.deps.notify('Wait for the review to finish.');
			return;
		}
		const draft = st.draft.trim();
		if (!draft) {
			this.deps.notify(kind === 'ask' ? 'Type a question first.' : 'Describe your change first.');
			return;
		}
		// Claim the card before the first await, so a double click is refused.
		st.busy = true;
		st.message = null;
		const abort = new AbortController();
		st.abort = abort;
		const items = review.items;
		let asked = false;
		this.deps.changed();
		try {
			const key = this.deps.apiKey();
			if (!key) throw new Error(NO_KEY);
			const text = await this.deps.readNote(review.path);
			if (text === null) throw new Error(UNREADABLE);
			checkAborted(abort.signal);
			st.thread.push({ role: 'user', text: draft });
			st.draft = '';
			asked = true;
			this.deps.changed();
			const rules = await this.rules(review);
			const res = await this.deps.call(key, {
				system: buildSystemPrompt(rules),
				user:
					kind === 'ask'
						? buildAskMessage(text, item, draft)
						: buildRevisionMessage(text, item, draft),
				schema: kind === 'ask' ? null : REVISION_SCHEMA,
				signal: abort.signal,
			});
			checkAborted(abort.signal);
			// A review that replaced the cards while this ran would orphan the answer.
			if (review.items !== items)
				throw new Error('The review was re-run; this answer was dropped.');
			review.usage.push(`${kind === 'ask' ? 'Ask' : 'Revise'}: ${res.usage}`);
			if (kind === 'ask') {
				st.thread.push({ role: 'claude', text: res.text });
			} else {
				const parsed = parseRevision(res.text);
				if (!parsed.ok) throw new Error(`Claude's answer could not be read: ${parsed.error}`);
				st.customEdits = parsed.value.edits;
				st.checked = parsed.value.edits.length > 0;
				const summary = parsed.value.edits.length
					? 'Proposed edits for your version are shown above and ticked. Press **Apply selected** to apply them.'
					: 'No edit could be made from that instruction.';
				st.thread.push({
					role: 'claude',
					text: [summary, parsed.value.note].filter(Boolean).join('\n\n'),
				});
			}
		} catch (e) {
			if (abort.signal.aborted) {
				// Put the question back so it can be sent again.
				if (asked && st.thread[st.thread.length - 1]?.text === draft) st.thread.pop();
				st.draft = draft;
				st.message = 'Cancelled.';
			} else {
				st.message = messageOf(e);
			}
		} finally {
			st.busy = false;
			if (st.abort === abort) st.abort = null;
		}
		this.deps.changed();
	}

	// ---- stamp -------------------------------------------------------------

	canStamp(review: NoteReview): boolean {
		if (!review.result || review.busy) return false;
		const status = (id: string): ItemStatus => review.items.get(id)?.status ?? 'open';
		return passes(review.mode, countOpen(review.result.findings, review.result.typos, status));
	}

	async maybeAutoStamp(review: NoteReview): Promise<void> {
		if (this.deps.options().autoStamp && !review.stamped && this.canStamp(review))
			await this.stamp(review);
	}

	/** Write ClaudeCheck; a failure (e.g. malformed frontmatter) is shown, never thrown. */
	async stamp(review: NoteReview): Promise<void> {
		const value = formatStamp(this.deps.now());
		try {
			await this.deps.writeStamp(review.path, value);
		} catch (e) {
			const msg = `Could not stamp ClaudeCheck: ${messageOf(e)}`;
			review.error = msg;
			this.deps.notify(msg);
			this.deps.changed();
			return;
		}
		review.stamped = value;
		review.error = null;
		this.deps.notify(`ClaudeCheck stamped: ${value}`);
		this.deps.changed();
	}

	// ---- vault bookkeeping -------------------------------------------------

	/** A note or folder was renamed: move its reviews (including in-flight ones). */
	renamePath(oldPath: string, newPath: string): void {
		if (!renameInMap(this.reviews, oldPath, newPath)) return;
		for (const [path, review] of this.reviews) review.path = path;
	}

	/** A note or folder was deleted: abort and drop its reviews. */
	deletePath(path: string): void {
		for (const [key, review] of this.reviews) {
			if (key === path || key.startsWith(path + '/')) {
				review.abort?.abort();
				for (const st of review.items.values()) st.abort?.abort();
			}
		}
		deleteInMap(this.reviews, path);
	}
}
