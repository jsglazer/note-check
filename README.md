# Note Check

[![GitHub release](https://img.shields.io/github/v/release/jsglazer/note-check?logo=github)](https://github.com/jsglazer/note-check/releases)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/jsglazer/note-check/blob/main/LICENSE)
[![Made with Claude](https://img.shields.io/badge/Made_with-Claude-D97756?logo=anthropic)](https://claude.ai)
[![Gemini Flash Antigravity](https://img.shields.io/badge/Gemini%20Flash-Antigravity-4f86f7?logo=google-gemini&logoColor=white)](https://github.com/google-gemini)
[![CI](https://github.com/jsglazer/note-check/actions/workflows/ci.yml/badge.svg)](https://github.com/jsglazer/note-check/actions/workflows/ci.yml)
[![CodeQL](https://github.com/jsglazer/note-check/actions/workflows/codeql.yml/badge.svg)](https://github.com/jsglazer/note-check/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/jsglazer/note-check/badge)](https://securityscorecards.dev/viewer/?uri=github.com/jsglazer/note-check)

An Obsidian plugin that reviews a study note for technical errors with Claude and shows the results in a right-sidebar pane, on desktop and iOS.

## What it does

- **Review current note** (command or ribbon icon) sends the note and your review rules to Claude and lists findings by severity (High / Med / Low), plus a separate group of typo fixes.
- Findings render as Markdown, so equations and callouts display properly. Claude's text is rendered without remote images, `![[embeds]]` or embedding HTML, so nothing in an answer can fetch a URL or pull in another note.
- Each finding is tied to the exact text it quotes, not a line number. Click the quote to jump to it in the editor. If you change that text, the card is marked "changed — recheck".
- Tick **Fix with recommendation**, then **Apply selected**. Typo fixes start ticked only when they change three characters or fewer; a larger "typo" edit starts unticked with a note to check it. The plugin applies the edits itself in one undoable change. Claude never rewrites the file.
- Edits are refused if they would touch the frontmatter, a `JE: ` line, or anything below a `DO NOT EDIT` heading, or if their target text is missing or appears more than once.
- Per finding: **Ignore**, **Make JE: line**, **Ask** (a question, answered in the card), and **Apply my version** (Claude turns your instruction into edits for you to approve).
- **Cancel** appears beside "Reviewing…" and on a card while its question is running. A cancelled question goes back into the text box. Closing the pane abandons any calls still running, and every call times out after 10–30 minutes depending on effort. A review and a question on the same note never run at once, and double-clicking Run makes one call.
- Ignored findings are remembered per note. The list follows the note when it or its folder is renamed and is removed when the note is deleted, even while the pane is closed.
- **Check** mode passes when nothing is left open; **Recheck** mode passes when no High findings remain. Then **Stamp ClaudeCheck** writes `ClaudeCheck: YYYY-MM-DD HH:MM:SS` to the frontmatter. If the write fails (for example, malformed frontmatter), a notice says why.

## Settings

- **Anthropic API key**: stored in Obsidian's keychain (SecretStorage). Only the secret's name is saved in the plugin's `data.json`.
- **Model**: Claude Opus 5.5 by default; Sonnet 5.5, Fable 5.1 or Haiku 5.5 can be selected.
- **Effort**: thinking effort (default High). The output limit grows with it: 16k tokens at Low, 32k at Medium, 64k at High, 96k at Extra high and 128k at Max.
- **Rules note**: vault path of the review rules (default `Classes/Note Review Rules.md`); built-in rules are used if it is missing.
- **Recheck after applying** and **Stamp automatically**: both off by default.

## Development

```bash
npm install
npm test        # Vitest, headless core tests
npm run lint
npm run build   # typecheck + esbuild → main.js
```

Pure logic lives in `src/core/` and imports nothing from `obsidian` or the Anthropic SDK: quote anchoring, protected regions, edit planning, response parsing, prompts, the pass rule, the model table, Markdown sanitising, the fetch adapter (with abort support), and `ReviewController`, which runs reviews, questions, apply, ignore and stamp through injected dependencies so their state changes are unit-tested. The sidebar view only renders that state. All network calls go through Obsidian's `requestUrl`.

## License

MIT
