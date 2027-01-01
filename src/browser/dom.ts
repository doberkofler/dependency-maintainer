/** DOM access, focus preservation, and preference helpers for the dashboard runtime. */

export type FocusSnapshot = {
	readonly tag: string;
	readonly id: string;
	readonly className: string;
	readonly action: string;
	readonly repository: string;
	readonly findingId: string;
	readonly target: string;
	readonly job: string;
	readonly path: string;
	readonly sort: string;
	readonly detailKey: string;
	readonly type: string;
};

export function requireElement<T extends Element>(selector: string): T {
	const element = document.querySelector<T>(selector);
	if (!element) {
		throw new Error(`Missing dashboard element: ${selector}`);
	}
	return element;
}

export function optionalElement<T extends Element>(selector: string): T | null {
	return document.querySelector<T>(selector);
}

export function detachedInput(value: string): HTMLInputElement {
	const input = document.createElement('input');
	input.value = value;
	return input;
}

export function detachedSelect(value: string): HTMLSelectElement {
	const select = document.createElement('select');
	const option = document.createElement('option');
	option.value = value;
	select.append(option);
	select.value = value;
	return select;
}

export function detachedCheckbox(checked: boolean): HTMLInputElement {
	const input = document.createElement('input');
	input.type = 'checkbox';
	input.checked = checked;
	return input;
}

export function detachedSection(): HTMLElement {
	return document.createElement('section');
}

export function datasetValue(element: Element, key: string): string {
	return (element as HTMLElement).dataset?.[key] ?? '';
}

export function escapeAttribute(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function captureOpenDetails(container: Element | null): Set<string> {
	const open = new Set<string>();
	if (!container || typeof container.querySelectorAll !== 'function') {
		return open;
	}
	for (const item of container.querySelectorAll<HTMLDetailsElement>('details[data-detail-key]')) {
		if (item.open && item.dataset['detailKey']) {
			open.add(item.dataset['detailKey']);
		}
	}
	return open;
}

export function restoreOpenDetails(container: Element | null, open: ReadonlySet<string>): void {
	if (!container || open.size === 0 || typeof container.querySelectorAll !== 'function') {
		return;
	}
	for (const item of container.querySelectorAll<HTMLDetailsElement>('details[data-detail-key]')) {
		const key = item.dataset['detailKey'];
		if (key && open.has(key)) {
			item.open = true;
		}
	}
}

function focusSnapshot(element: Element): FocusSnapshot {
	return {
		tag: element.tagName,
		id: element.id,
		className: typeof element.className === 'string' ? element.className : '',
		action: datasetValue(element, 'action'),
		repository: datasetValue(element, 'repository'),
		findingId: datasetValue(element, 'id'),
		target: datasetValue(element, 'target'),
		job: datasetValue(element, 'job'),
		path: datasetValue(element, 'path'),
		sort: datasetValue(element, 'sort'),
		detailKey: datasetValue(element, 'detailKey'),
		type:
			'type' in element && typeof (element as {readonly type?: unknown}).type === 'string' ? (element as {readonly type: string}).type : '',
	};
}

export function captureFocus(container: HTMLElement | null): FocusSnapshot | null {
	if (!container || typeof container.contains !== 'function') {
		return null;
	}
	const active = document.activeElement;
	if (!active || !container.contains(active)) {
		return null;
	}
	return focusSnapshot(active);
}

export function restoreFocus(container: HTMLElement | null, snapshot: FocusSnapshot | null): void {
	if (!snapshot || !container || typeof container.querySelectorAll !== 'function') {
		return;
	}
	const candidates = [...container.querySelectorAll<Element>(snapshot.tag)];
	const target = candidates.find((candidate) => {
		if (candidate.tagName !== snapshot.tag) {
			return false;
		}
		if (snapshot.id && candidate.id !== snapshot.id) {
			return false;
		}
		if (snapshot.className && candidate.className !== snapshot.className) {
			return false;
		}
		return (
			datasetValue(candidate, 'action') === snapshot.action &&
			datasetValue(candidate, 'repository') === snapshot.repository &&
			datasetValue(candidate, 'id') === snapshot.findingId &&
			datasetValue(candidate, 'target') === snapshot.target &&
			datasetValue(candidate, 'job') === snapshot.job &&
			datasetValue(candidate, 'path') === snapshot.path &&
			datasetValue(candidate, 'sort') === snapshot.sort &&
			datasetValue(candidate, 'detailKey') === snapshot.detailKey &&
			('type' in candidate && typeof (candidate as {readonly type?: unknown}).type === 'string'
				? (candidate as {readonly type: string}).type
				: '') === snapshot.type
		);
	});
	if (target && 'focus' in target && typeof (target as HTMLElement).focus === 'function') {
		const focusable = target as HTMLElement;
		try {
			focusable.focus({preventScroll: true});
		} catch {
			focusable.focus();
		}
	}
}

export function replaceContainerHtml(container: HTMLElement, html: string): void {
	if (container.innerHTML === html) {
		return;
	}
	const openDetails = captureOpenDetails(container);
	const focus = captureFocus(container);
	const scrollTop = container.scrollTop || 0;
	container.innerHTML = html;
	restoreOpenDetails(container, openDetails);
	if (scrollTop) {
		container.scrollTop = scrollTop;
	}
	restoreFocus(container, focus);
}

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

export function formatElapsed(milliseconds: number): string {
	const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return (minutes > 0 ? `${minutes}m ` : '') + `${seconds}s`;
}

export function formatEta(elapsed: number, completed: number, total: number): string {
	if (completed <= 0 || total <= 0) {
		return 'calculating…';
	}
	const remaining = Math.max(0, total - completed);
	const remainingMilliseconds = Math.ceil((Math.max(0, elapsed) * remaining) / completed / 1000) * 1000;
	return formatElapsed(remainingMilliseconds);
}
