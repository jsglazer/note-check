import { describe, expect, it } from 'vitest';
import { safeMarkdown } from '../src/core/sanitize';

describe('safeMarkdown', () => {
	it('turns remote images into text', () => {
		expect(safeMarkdown('see ![x](https://evil.test/?q=secret) here')).toBe('see [image: x] here');
		expect(safeMarkdown('![](http://h/a.png "t")')).toBe('[image]');
		expect(safeMarkdown('![a][ref]\n\n[ref]: https://h/x.png')).toContain('[image: a]');
	});

	it('turns transclusions into plain links', () => {
		expect(safeMarkdown('![[Secret note]] and ![[Other|alias]]')).toBe(
			'[[Secret note]] and [[Other|alias]]',
		);
	});

	it('strips HTML that loads content', () => {
		expect(safeMarkdown('a <img src="https://h/x"> b <iframe src="x"></iframe>')).toBe('a  b ');
	});

	it('keeps math, links and formatting', () => {
		const md = '**Problem:** $E(u \\mid x) = 0$ — see [docs](https://x.test) and [[Note]].';
		expect(safeMarkdown(md)).toBe(md);
	});
});
