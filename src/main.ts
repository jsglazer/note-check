import { MarkdownView, Notice, Plugin, TFile, type WorkspaceLeaf } from 'obsidian';
import { callClaude } from './claude';
import { reviewHighlightExtension } from './cm-highlight';
import { ReviewController, type NoteReview } from './core/controller';
import { deleteIgnored, renameIgnored } from './core/path-state';
import { DEFAULT_SETTINGS, NoteCheckSettingTab, type NoteCheckSettings } from './settings';
import { NoteCheckView, VIEW_TYPE_NOTE_CHECK } from './view';

export default class NoteCheckPlugin extends Plugin {
	settings: NoteCheckSettings = { ...DEFAULT_SETTINGS, ignored: {} };
	/** Review state per note path, kept for the session. */
	readonly reviews = new Map<string, NoteReview>();
	readonly controller = new ReviewController(this.reviews, {
		apiKey: () => {
			const id = this.settings.apiKeySecret;
			return id ? this.app.secretStorage.getSecret(id) : null;
		},
		readNote: (path) => this.readNote(path),
		readRules: async () => {
			const f = this.app.vault.getAbstractFileByPath(this.settings.rulesPath);
			return f instanceof TFile ? this.app.vault.cachedRead(f) : null;
		},
		call: (apiKey, req) =>
			callClaude({
				apiKey,
				model: this.settings.model,
				effort: this.settings.effort,
				system: req.system,
				user: req.user,
				schema: req.schema,
				signal: req.signal,
			}),
		ignoredFor: (path) => this.settings.ignored[path] ?? [],
		addIgnored: async (path, fp) => {
			const list = this.settings.ignored[path] ?? [];
			if (!list.includes(fp)) list.push(fp);
			this.settings.ignored[path] = list;
			await this.saveSettings();
		},
		writeStamp: (path, value) => this.writeStamp(path, value),
		notify: (message) => new Notice(message),
		now: () => new Date(),
		options: () => ({ autoRecheck: this.settings.autoRecheck, autoStamp: this.settings.autoStamp }),
		changed: () => this.refreshViews(),
	});

	async onload(): Promise<void> {
		await this.loadSettings();
		this.registerEditorExtension(reviewHighlightExtension);
		this.registerView(VIEW_TYPE_NOTE_CHECK, (leaf) => new NoteCheckView(leaf, this));
		this.addRibbonIcon(
			'book-open-check',
			'Review current note',
			() => void this.reviewActiveNote(),
		);
		this.addCommand({
			id: 'review-current-note',
			name: 'Review current note',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
				if (!file) return false;
				if (!checking) void this.reviewActiveNote();
				return true;
			},
		});
		this.addCommand({
			id: 'open-review-pane',
			name: 'Open review pane',
			callback: () => void this.revealView(),
		});
		// Rename/delete bookkeeping lives here, not in the pane, so it runs while the pane is closed.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => void this.onRename(oldPath, file.path)),
		);
		this.registerEvent(this.app.vault.on('delete', (file) => void this.onDelete(file.path)));
		this.addSettingTab(new NoteCheckSettingTab(this.app, this));
	}

	onunload(): void {
		this.controller.cancelAll();
		this.reviews.clear();
	}

	private views(): NoteCheckView[] {
		return this.app.workspace
			.getLeavesOfType(VIEW_TYPE_NOTE_CHECK)
			.map((l) => l.view)
			.filter((v): v is NoteCheckView => v instanceof NoteCheckView);
	}

	private refreshViews(): void {
		for (const v of this.views()) v.render();
	}

	private async onRename(oldPath: string, newPath: string): Promise<void> {
		this.controller.renamePath(oldPath, newPath);
		for (const v of this.views()) v.pathRenamed(oldPath, newPath);
		if (renameIgnored(this.settings.ignored, oldPath, newPath)) await this.saveSettings();
	}

	private async onDelete(path: string): Promise<void> {
		this.controller.deletePath(path);
		for (const v of this.views()) v.pathDeleted(path);
		if (deleteIgnored(this.settings.ignored, path)) await this.saveSettings();
	}

	/** The Markdown view showing `path`, if any. */
	markdownViewFor(path: string | null): MarkdownView | null {
		if (!path) return null;
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const v = leaf.view;
			if (v instanceof MarkdownView && v.file?.path === path) return v;
		}
		return null;
	}

	/** Live editor text when the note is open, else the file on disk. */
	private async readNote(path: string): Promise<string | null> {
		const mv = this.markdownViewFor(path);
		if (mv) return mv.editor.getValue();
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? this.app.vault.read(f) : null;
	}

	private async writeStamp(path: string, value: string): Promise<void> {
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!(f instanceof TFile)) throw new Error('The note no longer exists.');
		// Flush unsaved editor changes so the frontmatter write can't race them.
		const mv = this.markdownViewFor(path);
		if (mv) await mv.save();
		await this.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
			fm.ClaudeCheck = value;
		});
	}

	private async revealView(): Promise<NoteCheckView | null> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_NOTE_CHECK)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_NOTE_CHECK, active: true });
		}
		await workspace.revealLeaf(leaf);
		return leaf.view instanceof NoteCheckView ? leaf.view : null;
	}

	private async reviewActiveNote(): Promise<void> {
		const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
		if (!file) {
			new Notice('Open a Markdown note first.');
			return;
		}
		const view = await this.revealView();
		if (view) await view.startReview(file.path);
	}

	async loadSettings(): Promise<void> {
		const data = ((await this.loadData()) ?? {}) as Partial<NoteCheckSettings>;
		this.settings = { ...DEFAULT_SETTINGS, ...data, ignored: { ...(data.ignored ?? {}) } };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}
