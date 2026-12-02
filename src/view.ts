import {
	Component,
	debounce,
	ItemView,
	MarkdownRenderer,
	MarkdownView,
	Notice,
	type Editor,
	type WorkspaceLeaf,
} from 'obsidian';
import { setReviewHighlight } from './cm-highlight';
import { quoteLocator, locateQuote } from './core/anchor';
import type { EditorPort, ItemState, NoteReview } from './core/controller';
import type { ResolvedEdit } from './core/edits';
import { movedPath } from './core/path-state';
import { lineBelow, mathBalanced, previewEdit } from './core/preview';
import { countOpen, sortByPosition, type ItemStatus } from './core/review-state';
import { safeMarkdown } from './core/sanitize';
import type { Finding, ProposedEdit, ReviewMode, Typo } from './core/types';
import type NoteCheckPlugin from './main';

export const VIEW_TYPE_NOTE_CHECK = 'note-check-view';

export class NoteCheckView extends ItemView {
	private path: string | null = null;
	private renderScope: Component | null = null;
	private readonly rerenderSoon = debounce(() => this.render(), 800, true);
	/** Scroll-sync of the note to the card at the top of the panel. */
	private readonly syncSoon = debounce(() => this.syncEditorToPanel(), 150, true);
	/** Inner wrapper rebuilt on each render (contentEl is the scroll container). */
	private body: HTMLElement | null = null;
	private renderedPath: string | null = null;
	private applyBtn: HTMLButtonElement | null = null;
	private lastSynced: string | null = null;
	/** Quote of the card under the pointer, highlighted in the note. */
	private highlighted: string | null = null;
	/** Live note text captured at render time, used for previews and anchors. */
	private liveText: string | null = null;
	/** Markdown render promises from the current render, awaited to restore scroll. */
	private pending: Promise<void>[] = [];

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: NoteCheckPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_NOTE_CHECK;
	}

	getDisplayText(): string {
		return 'Note check';
	}

	getIcon(): string {
		return 'book-open-check';
	}

	async onOpen(): Promise<void> {
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.followActive()));
		this.registerEvent(
			this.app.workspace.on('editor-change', (_editor, info) => {
				// Only cards need re-anchoring; with no result there is nothing to refresh.
				if (info.file?.path === this.path && this.review()?.result) this.rerenderSoon();
			}),
		);
		// Pointer leaving the panel clears the yellow highlight in the note.
		this.registerDomEvent(this.contentEl, 'mouseleave', () => this.highlight(null));
		this.registerDomEvent(this.contentEl, 'scroll', () => {
			if (this.plugin.settings.autoScroll) this.syncSoon();
		});
		this.followActive();
	}

	async onClose(): Promise<void> {
		// Nobody is left to see in-flight answers: abandon them.
		this.plugin.controller.cancelAll();
		this.rerenderSoon.cancel();
		this.syncSoon.cancel();
		this.highlight(null);
		if (this.renderScope) this.removeChild(this.renderScope);
		this.renderScope = null;
	}

	/** Track the active Markdown note; ignore focus moving into side panes. */
	private followActive(): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const path = view?.file?.path ?? null;
		if (path && path !== this.path) {
			this.highlight(null); // clear the box in the note we are leaving
			this.path = path;
			this.render();
		} else if (!this.path) {
			this.render();
		}
	}

	/** Called by the command: review the given note now. */
	async startReview(path: string): Promise<void> {
		this.path = path;
		const existing = this.plugin.controller.get(path);
		await this.plugin.controller.runReview(path, existing?.result ? 'recheck' : 'check');
	}

	/** The plugin saw a rename: follow the note if it (or its folder) moved. */
	pathRenamed(oldPath: string, newPath: string): void {
		const moved = this.path ? movedPath(this.path, oldPath, newPath) : null;
		if (moved) this.path = moved;
		this.render();
	}

	/** The plugin saw a delete: drop the note if it (or its folder) went. */
	pathDeleted(path: string): void {
		if (this.path && movedPath(this.path, path, path) !== null) {
			this.highlight(null);
			this.path = null;
		}
		this.render();
	}

	// ---- note access -------------------------------------------------------

	private markdownView(): MarkdownView | null {
		return this.plugin.markdownViewFor(this.path);
	}

	private editor(): Editor | null {
		return this.markdownView()?.editor ?? null;
	}

	private review(): NoteReview | null {
		return this.plugin.controller.get(this.path);
	}

	// ---- actions (state changes live in ReviewController) ------------------

	private editorPort(): EditorPort | null {
		const editor = this.editor();
		if (!editor) return null;
		return {
			getValue: () => editor.getValue(),
			apply: (edits) => this.applyToEditor(editor, edits),
		};
	}

	private applyToEditor(editor: Editor, edits: ResolvedEdit[]): void {
		if (edits.length === 0) return;
		editor.transaction({
			changes: edits.map((e) => ({
				from: editor.offsetToPos(e.range.from),
				to: editor.offsetToPos(e.range.to),
				text: e.replace,
			})),
		});
	}

	private runReview(mode: ReviewMode): void {
		if (this.path) void this.plugin.controller.runReview(this.path, mode);
	}

	private applySelected(): void {
		if (this.path) void this.plugin.controller.applySelected(this.path, this.editorPort());
	}

	private ignore(item: Finding | Typo): void {
		if (this.path) void this.plugin.controller.ignore(this.path, item);
	}

	private makeJeLine(item: Finding): void {
		if (this.path) void this.plugin.controller.makeJeLine(this.path, item, this.editorPort());
	}

	private ask(item: Finding, kind: 'ask' | 'revise'): void {
		if (this.path) void this.plugin.controller.ask(this.path, item, kind);
	}

	private jumpTo(quote: string): void {
		const mv = this.markdownView();
		if (!mv) {
			new Notice('Open the note in an editor to jump to the text.');
			return;
		}
		const loc = locateQuote(mv.editor.getValue(), quote);
		if (loc.status !== 'unique') {
			new Notice(
				loc.status === 'none'
					? 'That text is no longer in the note.'
					: 'That text appears more than once.',
			);
			return;
		}
		this.app.workspace.setActiveLeaf(mv.leaf, { focus: true });
		const from = mv.editor.offsetToPos(loc.range.from);
		const to = mv.editor.offsetToPos(loc.range.to);
		// Cursor goes on the line below the target so the target itself isn't selected or highlighted.
		mv.editor.setCursor({ line: lineBelow(mv.editor.getValue(), loc.range), ch: 0 });
		mv.editor.scrollIntoView({ from, to }, true);
	}

	/** Draw (or clear) the yellow box over the lines a card is about. */
	private highlight(quote: string | null): void {
		if (quote === this.highlighted) return;
		this.highlighted = quote;
		const editor = this.editor();
		if (!editor) return;
		if (quote === null) {
			setReviewHighlight(editor, null);
			return;
		}
		const loc = locateQuote(editor.getValue(), quote);
		setReviewHighlight(editor, loc.status === 'unique' ? loc.range : null);
	}

	/** Hover (desktop) or tap/focus (mobile) on a card highlights its lines in the note. */
	private wireHighlight(card: HTMLElement, quote: string): void {
		card.addEventListener('mouseenter', () => this.highlight(quote));
		card.addEventListener('focusin', () => this.highlight(quote));
		card.addEventListener('pointerdown', () => this.highlight(quote));
	}

	/** Scroll the note to the card at the top of the panel (no cursor or focus change). */
	private syncEditorToPanel(): void {
		if (!this.plugin.settings.autoScroll || !this.body) return;
		const mv = this.markdownView();
		if (!mv) return;
		const top = this.contentEl.getBoundingClientRect().top;
		const cards = Array.from(
			this.body.querySelectorAll<HTMLElement>('.note-check-card[data-quote]'),
		);
		const target = cards.find((c) => c.getBoundingClientRect().bottom > top + 48);
		const quote = target?.getAttribute('data-quote');
		if (!target || !quote || quote === this.lastSynced) return;
		this.lastSynced = quote;
		for (const c of cards) c.toggleClass('is-synced', c === target);
		const loc = locateQuote(mv.editor.getValue(), quote);
		if (loc.status !== 'unique') return;
		const from = mv.editor.offsetToPos(loc.range.from);
		const to = mv.editor.offsetToPos(loc.range.to);
		mv.editor.scrollIntoView({ from, to }, true);
	}

	// ---- rendering ---------------------------------------------------------

	private md(el: HTMLElement, markdown: string): void {
		if (!this.renderScope) return;
		this.pending.push(
			// Model-authored text: no remote images or transclusions (see core/sanitize).
			MarkdownRenderer.render(
				this.app,
				safeMarkdown(markdown),
				el,
				this.path ?? '',
				this.renderScope,
			),
		);
	}

	render(): void {
		if (this.renderScope) this.removeChild(this.renderScope);
		this.renderScope = this.addChild(new Component());
		const scroller = this.contentEl;
		const samePath = this.renderedPath === this.path;
		const prevTop = samePath ? scroller.scrollTop : 0;
		const prevHeight = samePath ? (this.body?.offsetHeight ?? 0) : 0;
		if (!samePath) this.lastSynced = null;
		this.renderedPath = this.path;
		this.pending = [];
		this.applyBtn = null;
		scroller.empty();
		scroller.addClass('note-check-scroller');
		const root = scroller.createDiv({ cls: 'note-check' });
		this.body = root;
		// Hold the old height until the async Markdown has rendered, so the scroll position survives.
		if (prevHeight > 0) root.setCssProps({ '--note-check-hold-height': `${prevHeight}px` });
		this.build(root);
		// Drop the highlight if its card is gone (applied, ignored, or a new review).
		const quotes = Array.from(root.querySelectorAll('.note-check-card[data-quote]')).map((c) =>
			c.getAttribute('data-quote'),
		);
		if (this.highlighted !== null && !quotes.includes(this.highlighted)) this.highlight(null);
		scroller.scrollTop = prevTop;
		const pending = this.pending;
		void Promise.allSettled(pending).then(() => {
			if (this.body !== root) return;
			scroller.scrollTop = prevTop;
			root.setCssProps({ '--note-check-hold-height': '0px' });
		});
	}

	private build(root: HTMLElement): void {
		if (!this.path) {
			root.createDiv({
				cls: 'note-check-empty',
				text: 'Open a note, then run "Review current note".',
			});
			return;
		}
		const review = this.review();
		const name = this.path.split('/').pop() ?? this.path;

		const header = root.createDiv({ cls: 'note-check-header' });
		header.createDiv({ cls: 'note-check-title', text: name.replace(/\.md$/, '') });
		const controls = header.createDiv({ cls: 'note-check-controls' });
		const modeSel = controls.createEl('select', { cls: 'dropdown' });
		modeSel.createEl('option', { value: 'check', text: 'Check' });
		modeSel.createEl('option', { value: 'recheck', text: 'Recheck' });
		modeSel.value = review?.mode ?? (review?.result ? 'recheck' : 'check');
		const runBtn = controls.createEl('button', {
			cls: 'mod-cta',
			text: review?.busy ? 'Reviewing…' : review?.result ? 'Run again' : 'Review',
		});
		runBtn.disabled = review?.busy ?? false;
		runBtn.addEventListener('click', () => this.runReview(modeSel.value as ReviewMode));
		if (review?.busy) {
			const cancelBtn = controls.createEl('button', { text: 'Cancel' });
			cancelBtn.addEventListener('click', () => {
				if (this.path) this.plugin.controller.cancel(this.path);
			});
		}

		if (!review) {
			root.createDiv({ cls: 'note-check-empty', text: 'Not reviewed yet in this session.' });
			return;
		}
		if (review.busy)
			root.createDiv({ cls: 'note-check-status', text: 'Claude is reviewing the note…' });
		if (review.error) root.createDiv({ cls: 'note-check-error', text: review.error });
		if (review.usedDefaultRules) {
			root.createDiv({
				cls: 'note-check-status',
				text: `Rules note "${this.plugin.settings.rulesPath}" not found; built-in rules were used.`,
			});
		}
		const result = review.result;
		if (!result) return;

		const status = (id: string): ItemStatus => review.items.get(id)?.status ?? 'open';
		const open = countOpen(result.findings, result.typos, status);
		const summary = root.createDiv({ cls: 'note-check-summary' });
		summary.createSpan({ cls: 'note-check-badge sev-high', text: `${open.high} high` });
		summary.createSpan({ cls: 'note-check-badge sev-med', text: `${open.med} med` });
		summary.createSpan({ cls: 'note-check-badge sev-low', text: `${open.low} low` });
		summary.createSpan({ cls: 'note-check-badge sev-typo', text: `${open.typos} typos` });

		const pass = this.plugin.controller.canStamp(review);
		const stampRow = root.createDiv({ cls: 'note-check-stamp' });
		if (review.stamped) {
			stampRow.setText(`Stamped ClaudeCheck: ${review.stamped}`);
		} else if (pass) {
			const b = stampRow.createEl('button', { cls: 'mod-cta', text: 'Stamp ClaudeCheck' });
			b.addEventListener('click', () => void this.plugin.controller.stamp(review));
		} else {
			stampRow.setText(
				review.mode === 'recheck'
					? 'Not stamped: High findings remain.'
					: 'Not stamped: items remain open.',
			);
		}

		const text = this.editor()?.getValue() ?? null;
		this.liveText = text;
		// One lookup per quote per render (sorting and the anchor tag both need it).
		const locate = text === null ? null : quoteLocator(text);
		const position = (quote: string): number | null => {
			if (locate === null) return null;
			const loc = locate(quote);
			return loc.status === 'unique' ? loc.range.from : null;
		};
		const anchorNote = (quote: string): string | null => {
			if (locate === null) return null;
			const loc = locate(quote);
			if (loc.status === 'none') return 'changed — recheck';
			if (loc.status === 'multiple') return 'ambiguous';
			return null;
		};

		const openTypos = sortByPosition(
			result.typos.filter((t) => status(t.id) === 'open'),
			(t) => position(t.quote),
		);
		if (openTypos.length) {
			const sec = root.createDiv({ cls: 'note-check-section' });
			sec.createEl('h4', { text: 'Typos' });
			for (const t of openTypos) this.renderTypo(sec, t, review, anchorNote(t.quote));
		}

		const openFindings = sortByPosition(
			result.findings.filter((f) => status(f.id) === 'open'),
			(f) => position(f.quote),
		);
		const sec = root.createDiv({ cls: 'note-check-section' });
		sec.createEl('h4', { text: openFindings.length ? 'Findings' : 'No open findings' });
		for (const f of openFindings) this.renderFinding(sec, f, review, anchorNote(f.quote));

		const handled = [...result.findings, ...result.typos].filter((x) => status(x.id) !== 'open');
		if (handled.length) {
			const det = root.createEl('details', { cls: 'note-check-handled' });
			det.createEl('summary', { text: `Handled (${handled.length})` });
			for (const h of handled) {
				const row = det.createDiv({ cls: 'note-check-handled-row' });
				row.createSpan({ cls: 'note-check-tag', text: status(h.id) });
				row.createSpan({ text: ` ${h.quote}` });
			}
		}

		const footer = root.createDiv({ cls: 'note-check-footer' });
		const apply = footer.createEl('button', { cls: 'mod-cta' });
		this.applyBtn = apply;
		this.updateApplyButton();
		apply.addEventListener('click', () => this.applySelected());
		if (review.usage.length) {
			const u = footer.createEl('details', { cls: 'note-check-usage' });
			u.createEl('summary', { text: `Token use: ${review.usage[review.usage.length - 1]}` });
			for (const line of review.usage) u.createDiv({ text: line });
		}
	}

	/** Update the Apply button's count without a full re-render (keeps scroll position). */
	private updateApplyButton(): void {
		const review = this.review();
		const btn = this.applyBtn;
		if (!btn || !review?.result) return;
		const ticked = this.plugin.controller.tickedCount(review);
		btn.setText(`Apply selected (${ticked})`);
		btn.disabled = ticked === 0 || review.busy;
	}

	private renderEdits(parent: HTMLElement, edits: ProposedEdit[]): void {
		if (!edits.length) return;
		const box = parent.createDiv({ cls: 'note-check-edits' });
		// Render both sides as Markdown so LaTeX displays as equations. Fragments that cut into an
		// equation are widened to the whole equation using the live note; the raw text is the tooltip.
		for (const e of edits) {
			const preview = this.liveText !== null ? previewEdit(this.liveText, e) : null;
			const before = preview?.before ?? e.find;
			const after = preview?.after ?? e.replace;
			const renderable = mathBalanced(before) && mathBalanced(after);
			const del = box.createDiv({ cls: 'note-check-del', attr: { title: e.find } });
			const ins = box.createDiv({ cls: 'note-check-ins', attr: { title: e.replace } });
			if (renderable) {
				this.md(del, before);
				this.md(ins, after);
			} else {
				del.addClass('is-raw');
				ins.addClass('is-raw');
				del.setText(before);
				ins.setText(after);
			}
		}
	}

	private renderCheckbox(
		parent: HTMLElement,
		label: string,
		state: ItemState,
		enabled: boolean,
	): void {
		const row = parent.createEl('label', { cls: 'note-check-tick' });
		const cb = row.createEl('input', { type: 'checkbox' });
		cb.checked = state.checked;
		cb.disabled = !enabled;
		row.appendText(` ${label}`);
		cb.addEventListener('change', () => {
			state.checked = cb.checked;
			this.updateApplyButton();
		});
	}

	private renderTypo(
		parent: HTMLElement,
		t: Typo,
		review: NoteReview,
		anchor: string | null,
	): void {
		const st = review.items.get(t.id);
		if (!st) return;
		const card = parent.createDiv({
			cls: 'note-check-card note-check-typo',
			attr: { 'data-quote': t.quote },
		});
		this.wireHighlight(card, t.quote);
		const head = card.createDiv({ cls: 'note-check-card-head' });
		this.renderCheckbox(head, '', st, t.edits.length > 0);
		const q = head.createEl('a', { cls: 'note-check-quote', text: t.quote });
		q.addEventListener('click', () => this.jumpTo(t.quote));
		if (anchor) head.createSpan({ cls: 'note-check-tag', text: anchor });
		this.renderEdits(card, t.edits);
		if (st.message) card.createDiv({ cls: 'note-check-error', text: st.message });
	}

	private renderFinding(
		parent: HTMLElement,
		f: Finding,
		review: NoteReview,
		anchor: string | null,
	): void {
		const st = review.items.get(f.id);
		if (!st) return;
		const card = parent.createDiv({ cls: 'note-check-card', attr: { 'data-quote': f.quote } });
		this.wireHighlight(card, f.quote);
		const head = card.createDiv({ cls: 'note-check-card-head' });
		head.createSpan({ cls: `note-check-badge sev-${f.severity.toLowerCase()}`, text: f.severity });
		if (f.heading) head.createSpan({ cls: 'note-check-heading', text: f.heading });
		if (anchor) head.createSpan({ cls: 'note-check-tag', text: anchor });

		const q = card.createEl('a', { cls: 'note-check-quote', text: f.quote });
		q.addEventListener('click', () => this.jumpTo(f.quote));

		this.md(card.createDiv({ cls: 'note-check-problem' }), `**Problem:** ${f.problem}`);
		this.md(card.createDiv({ cls: 'note-check-suggestion' }), `**Suggestion:** ${f.suggestion}`);
		const edits = st.customEdits ?? f.edits;
		this.renderEdits(card, edits);

		const actions = card.createDiv({ cls: 'note-check-actions' });
		this.renderCheckbox(
			actions,
			st.customEdits ? 'Apply my version' : 'Fix with recommendation',
			st,
			edits.length > 0 && !st.busy,
		);
		const ignoreBtn = actions.createEl('button', { text: 'Ignore' });
		ignoreBtn.addEventListener('click', () => this.ignore(f));
		const jeBtn = actions.createEl('button', { text: 'Make JE: line' });
		jeBtn.addEventListener('click', () => this.makeJeLine(f));

		for (const entry of st.thread) {
			const bubble = card.createDiv({ cls: `note-check-msg note-check-msg-${entry.role}` });
			if (entry.role === 'claude') this.md(bubble, entry.text);
			else bubble.setText(entry.text);
		}

		const input = card.createEl('textarea', {
			cls: 'note-check-input',
			attr: { placeholder: 'Your change, or a question…', rows: '2' },
		});
		input.value = st.draft;
		input.disabled = st.busy;
		input.addEventListener('input', () => {
			st.draft = input.value;
		});
		const row = card.createDiv({ cls: 'note-check-actions' });
		const askBtn = row.createEl('button', { text: st.busy ? 'Working…' : 'Ask' });
		askBtn.disabled = st.busy;
		askBtn.addEventListener('click', () => this.ask(f, 'ask'));
		const reviseBtn = row.createEl('button', { text: 'Apply my version' });
		reviseBtn.disabled = st.busy;
		reviseBtn.addEventListener('click', () => this.ask(f, 'revise'));
		if (st.busy) {
			const cancelBtn = row.createEl('button', { text: 'Cancel' });
			cancelBtn.addEventListener('click', () => {
				if (this.path) this.plugin.controller.cancelItem(this.path, f.id);
			});
		}

		if (st.message) card.createDiv({ cls: 'note-check-error', text: st.message });
	}
}
