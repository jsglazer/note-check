import { describe, expect, it } from 'vitest';
import {
	deleteIgnored,
	deleteInMap,
	movedPath,
	renameIgnored,
	renameInMap,
} from '../src/core/path-state';

describe('path state', () => {
	it('maps file and folder renames', () => {
		expect(movedPath('a.md', 'a.md', 'b.md')).toBe('b.md');
		expect(movedPath('d/a.md', 'd', 'e')).toBe('e/a.md');
		expect(movedPath('dx/a.md', 'd', 'e')).toBeNull();
	});

	it('renames map keys', () => {
		const m = new Map([
			['d/a.md', 1],
			['other.md', 2],
		]);
		expect(renameInMap(m, 'd', 'e')).toBe(true);
		expect([...m.keys()].sort()).toEqual(['e/a.md', 'other.md']);
		expect(renameInMap(m, 'nope.md', 'x.md')).toBe(false);
	});

	it('deletes map keys under a folder', () => {
		const m = new Map([
			['d/a.md', 1],
			['d.md', 2],
		]);
		expect(deleteInMap(m, 'd')).toBe(true);
		expect([...m.keys()]).toEqual(['d.md']);
	});

	it('migrates the ignore list on rename, merging duplicates', () => {
		const ignored: Record<string, string[]> = { 'a.md': ['x', 'y'], 'b.md': ['y', 'z'] };
		expect(renameIgnored(ignored, 'a.md', 'b.md')).toBe(true);
		expect(ignored).toEqual({ 'b.md': ['y', 'z', 'x'] });
	});

	it('prunes the ignore list on delete', () => {
		const ignored: Record<string, string[]> = { 'd/a.md': ['x'], 'k.md': ['y'] };
		expect(deleteIgnored(ignored, 'd')).toBe(true);
		expect(ignored).toEqual({ 'k.md': ['y'] });
		expect(deleteIgnored(ignored, 'missing.md')).toBe(false);
	});
});
