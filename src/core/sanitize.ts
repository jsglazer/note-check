/**
 * Make model-authored Markdown safe to hand to MarkdownRenderer: nothing in it may make
 * Obsidian fetch a remote resource or transclude another vault note. Images and embeds become
 * plain text; math, links and formatting are kept.
 */

/** HTML tags that load or embed content. */
const EMBED_TAGS =
	/<\s*\/?\s*(img|iframe|video|audio|source|track|embed|object|picture|link|meta|base|frame|frameset|svg|image|use|script|style)\b[^>]*>/gi;

export function safeMarkdown(md: string): string {
	return (
		md
			// ![[Note]] / ![[Note|alias]] transclusions → the plain name
			.replace(/!\[\[([^\]\n]*)\]\]/g, (_m, inner: string) => `[[${inner}]]`)
			// ![alt](url "title") inline images → alt text
			.replace(/!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, (_m, alt: string) =>
				alt ? `[image: ${alt}]` : '[image]',
			)
			// ![alt][ref] reference images → alt text
			.replace(/!\[([^\]\n]*)\]\[[^\]\n]*\]/g, (_m, alt: string) =>
				alt ? `[image: ${alt}]` : '[image]',
			)
			// Raw HTML that loads or embeds content
			.replace(EMBED_TAGS, '')
	);
}
