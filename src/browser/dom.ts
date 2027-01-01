/** Browser preference helpers for the dashboard runtime. */

export function readBooleanPreference(key: string): boolean {
	try {
		return window.localStorage.getItem(key) === 'true';
	} catch {
		return false;
	}
}

export function persistBooleanPreference(key: string, value: boolean): void {
	try {
		window.localStorage.setItem(key, value ? 'true' : 'false');
	} catch {
		// Storage can be unavailable in private or restricted contexts.
	}
}

export function readHiddenColumnsPreference(key: string, columnKeys: readonly string[]): Set<string> {
	try {
		const raw = window.localStorage.getItem(key);
		if (!raw) {
			return new Set();
		}
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			return new Set();
		}
		const hidden = new Set<string>();
		for (const entry of parsed) {
			if (typeof entry === 'string' && columnKeys.includes(entry)) {
				hidden.add(entry);
			}
		}
		return hidden;
	} catch {
		return new Set();
	}
}

export function persistHiddenColumnsPreference(key: string, columns: ReadonlySet<string>): void {
	try {
		window.localStorage.setItem(key, JSON.stringify([...columns]));
	} catch {
		// Storage can be unavailable in private or restricted contexts.
	}
}
