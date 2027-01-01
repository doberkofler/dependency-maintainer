import {dashboardClientScript} from './dashboardClient.js';
import {type DashboardCapabilities, escapeHtml, timestamp} from './dashboardModel.js';
import {dashboardStyles} from './dashboardStyles.js';
import {type DashboardState} from './dashboardTypes.js';
import {renderDashboardServerMarkup} from './ui/server.js';

export type EmbeddedDashboardState = {
	readonly capabilities: DashboardCapabilities;
	readonly state: unknown;
};

export type DashboardShellOptions = {
	readonly title: string;
	readonly heading: string;
	readonly capabilities: DashboardCapabilities;
	readonly meta: string;
	readonly token?: string;
	readonly embedded?: EmbeddedDashboardState;
	readonly initialState?: DashboardState | null;
	readonly interactive?: boolean;
	readonly generatedAt?: string;
	readonly repositoriesHeading?: string;
};

function serializeEmbeddedData(embedded: EmbeddedDashboardState): string {
	return JSON.stringify(embedded)
		.replaceAll('<', '\\u003c')
		.replaceAll('>', '\\u003e')
		.replaceAll('&', '\\u0026')
		.replaceAll('\u2028', '\\u2028')
		.replaceAll('\u2029', '\\u2029');
}

/** Renders the shared console shell used by the live server and static reports. */
export function renderDashboardShell(options: DashboardShellOptions): string {
	const {capabilities} = options;
	const interactive = options.interactive ?? true;
	const tokenMeta = options.token === undefined ? '' : `\n<meta name="dashboard-token" content="${escapeHtml(options.token)}">`;
	const embedded =
		interactive && options.embedded !== undefined
			? `\n<script type="application/json" id="dashboard-data">${serializeEmbeddedData(options.embedded)}</script>`
			: '';
	const initialState =
		options.initialState ??
		(options.embedded === undefined ? null : ((options.embedded.state as DashboardState | null | undefined) ?? null));
	const initialMeta =
		options.embedded === undefined
			? options.meta
			: `${options.meta}${options.generatedAt === undefined ? '' : ` · generated ${escapeHtml(timestamp(options.generatedAt))}`}`;
	const markup = renderDashboardServerMarkup({
		capabilities,
		state: initialState,
		heading: options.heading,
		initialMeta,
		...(options.repositoriesHeading === undefined ? {} : {repositoriesHeading: options.repositoriesHeading}),
	});
	const rootAttributes = [
		'id="dashboard-root"',
		`data-heading="${escapeHtml(options.heading)}"`,
		`data-initial-meta="${escapeHtml(initialMeta)}"`,
		...(options.repositoriesHeading === undefined ? [] : [`data-repositories-heading="${escapeHtml(options.repositoriesHeading)}"`]),
	].join(' ');
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${tokenMeta}
<title>${escapeHtml(options.title)}</title>
<style>${dashboardStyles}</style>
</head>
<body>
<div ${rootAttributes}>${markup}</div>${embedded}
${interactive ? dashboardClientScript() : ''}
</body>
</html>`;
}
