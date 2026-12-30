import {styleText} from 'node:util';

import {supportsTerminalControls, useTerminalColor} from './environment.js';
import {type FleetEvent} from './fleet.js';
import {formatElapsed} from './fleetSummary.js';
import {terminalLabel} from './terminal.js';

/** Owns the live stderr rows for one interactive fleet check. Always stop it before printing results. */
export class FleetProgress {
	private readonly start: number;
	private readonly live = supportsTerminalControls();
	private readonly color = useTerminalColor();
	private readonly running = new Map<string, string>();
	private timer: NodeJS.Timeout | undefined;
	private rows = 0;
	private total = 0;
	private completed = 0;

	public constructor(start: number) {
		this.start = start;
	}

	public readonly update = (event: FleetEvent): void => {
		if (event.type === 'inventory') {
			this.total = event.active;
			if (event.active > 0 && this.live) {
				this.timer = setInterval(() => this.draw(), 1000);
			}
			return;
		}
		if (event.type === 'done') {
			this.running.delete(event.name);
			this.completed++;
		} else {
			this.running.set(event.name, event.type === 'checkout' ? 'Refreshing checkout' : 'Checking dependencies');
		}
		if (this.timer !== undefined) {
			this.draw();
		}
	};

	public stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
		if (this.rows > 0) {
			process.stderr.write(this.erase());
			this.rows = 0;
		}
	}

	private elapsed(): string {
		return formatElapsed(performance.now() - this.start);
	}

	private erase(): string {
		return `\r${this.rows > 1 ? `\x1b[${this.rows - 1}A` : ''}\x1b[J`;
	}

	private draw(): void {
		const width = Math.max(1, (process.stderr.columns || 80) - 1);
		const fraction = this.completed / this.total;
		const bar = '█'.repeat(Math.floor(fraction * 20)).padEnd(20, '░');
		const counts = `${this.completed}/${this.total}  ${Math.floor(fraction * 100)}%  ${this.elapsed()}`;
		const header = width >= 60 ? `Scanning repositories  [${bar}]  ${counts}` : `Scanning ${counts}`;
		const title = header.slice(0, width);
		const lines = [this.color ? styleText('cyan', title, {stream: process.stderr}) : title];
		for (const [name, stage] of this.running) {
			if (lines.length >= (process.stderr.rows || 24) - 1) {
				break;
			}
			lines.push(`  ${terminalLabel(name)}  ${stage}`.slice(0, width));
		}
		process.stderr.write(this.erase() + lines.join('\n'));
		this.rows = lines.length;
	}
}
