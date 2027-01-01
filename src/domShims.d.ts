// Minimal DOM members used by shared SSR-compatible React components when the Node TypeScript project has no DOM lib.
interface HTMLInputElement {
	checked: boolean;
	value: string;
	indeterminate: boolean;
}

interface HTMLTextAreaElement {
	value: string;
}

interface HTMLSelectElement {
	value: string;
}
