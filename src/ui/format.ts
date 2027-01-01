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
