/** Keeping per-note state keyed by vault path in step with renames and deletes. Pure. */

/** True when `key` is `path` itself or lies inside the folder `path`. */
export function isUnder(key: string, path: string): boolean {
	return key === path || key.startsWith(path + '/');
}

/** Where `key` ends up after `oldPath` is renamed to `newPath`, or null if unaffected. */
export function movedPath(key: string, oldPath: string, newPath: string): string | null {
	if (key === oldPath) return newPath;
	if (key.startsWith(oldPath + '/')) return newPath + key.slice(oldPath.length);
	return null;
}

/** Move every entry at or under `oldPath`. Returns true if anything changed. */
export function renameInMap<T>(
	map: Map<string, T>,
	oldPath: string,
	newPath: string,
	merge: (existing: T, moved: T) => T = (_e, m) => m,
): boolean {
	const moves: [string, string][] = [];
	for (const key of map.keys()) {
		const to = movedPath(key, oldPath, newPath);
		if (to !== null && to !== key) moves.push([key, to]);
	}
	for (const [from, to] of moves) {
		const value = map.get(from) as T;
		map.delete(from);
		const existing = map.get(to);
		map.set(to, existing === undefined ? value : merge(existing, value));
	}
	return moves.length > 0;
}

/** Drop every entry at or under `path`. Returns true if anything changed. */
export function deleteInMap<T>(map: Map<string, T>, path: string): boolean {
	const doomed = [...map.keys()].filter((k) => isUnder(k, path));
	for (const k of doomed) map.delete(k);
	return doomed.length > 0;
}

/** Record versions, for the JSON-backed `settings.ignored`. Mutates in place. */
export function renameIgnored(
	ignored: Record<string, string[]>,
	oldPath: string,
	newPath: string,
): boolean {
	const map = new Map(Object.entries(ignored));
	const changed = renameInMap(map, oldPath, newPath, (a, b) => [...new Set([...a, ...b])]);
	if (changed) replaceRecord(ignored, map);
	return changed;
}

export function deleteIgnored(ignored: Record<string, string[]>, path: string): boolean {
	const map = new Map(Object.entries(ignored));
	const changed = deleteInMap(map, path);
	if (changed) replaceRecord(ignored, map);
	return changed;
}

function replaceRecord(rec: Record<string, string[]>, map: Map<string, string[]>): void {
	for (const k of Object.keys(rec)) delete rec[k];
	for (const [k, v] of map) rec[k] = v;
}
