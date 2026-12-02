import { describe, expect, it } from 'vitest';
import { boundedDistance, isSmallTypoFix } from '../src/core/typo-guard';

describe('typo guard', () => {
	it('measures edit distance', () => {
		expect(boundedDistance('teh', 'the', 5)).toBe(2);
		expect(boundedDistance('a  b', 'a b', 5)).toBe(1);
		expect(boundedDistance('same', 'same', 5)).toBe(0);
	});

	it('gives up past the limit', () => {
		expect(boundedDistance('short', 'a much longer string', 3)).toBe(4);
		expect(boundedDistance('abcdefgh', 'zyxwvuts', 3)).toBe(4);
	});

	it('accepts real typo fixes and rejects rewrites', () => {
		expect(isSmallTypoFix([{ find: 'recieve the', replace: 'receive the' }])).toBe(true);
		expect(isSmallTypoFix([{ find: 'occured', replace: 'occurred' }])).toBe(true);
		expect(
			isSmallTypoFix([
				{ find: 'The mean is biased.', replace: 'The mean is unbiased and consistent.' },
			]),
		).toBe(false);
		expect(isSmallTypoFix([])).toBe(false);
	});
});
