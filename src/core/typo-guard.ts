import type { ProposedEdit } from './types';

/** Largest edit distance still treated as a typo fix (e.g. "teh" → "the" is 2). */
export const MAX_TYPO_DISTANCE = 3;

/** Levenshtein distance, giving up (returning limit + 1) once it must exceed `limit`. */
export function boundedDistance(a: string, b: string, limit: number): number {
	if (Math.abs(a.length - b.length) > limit) return limit + 1;
	let prev = Array.from({ length: b.length + 1 }, (_v, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		let rowMin = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
			cur.push(v);
			if (v < rowMin) rowMin = v;
		}
		if (rowMin > limit) return limit + 1;
		prev = cur;
	}
	return prev[b.length];
}

/** True when every edit changes only a few characters, so it can safely start pre-ticked. */
export function isSmallTypoFix(edits: ProposedEdit[], limit = MAX_TYPO_DISTANCE): boolean {
	if (edits.length === 0) return false;
	return edits.every((e) => boundedDistance(e.find, e.replace, limit) <= limit);
}
