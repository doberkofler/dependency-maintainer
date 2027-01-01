/** Browser clipboard write helper with a legacy fallback for restricted contexts. */

export type ClipboardResult = {
	readonly ok: boolean;
	readonly message: string;
};

/** Writes text to the clipboard with a legacy fallback for restricted contexts. */
export async function writeClipboardText(text: string): Promise<ClipboardResult> {
	try {
		await navigator.clipboard.writeText(text);
		return {ok: true, message: 'Copied to clipboard.'};
	} catch {
		const fallback = document.createElement('textarea');
		fallback.value = text;
		fallback.setAttribute('readonly', '');
		fallback.style.position = 'fixed';
		fallback.style.opacity = '0';
		document.body.append(fallback);
		fallback.select();
		let copied = false;
		try {
			copied = document.execCommand('copy');
		} catch {
			copied = false;
		}
		fallback.remove();
		return copied ? {ok: true, message: 'Copied to clipboard.'} : {ok: false, message: 'Could not copy to the clipboard.'};
	}
}
