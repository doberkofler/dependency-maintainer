/** Browser entry point for the shared React live and static dashboards. */

import {hydrateRoot} from 'react-dom/client';

import {liveDashboardCapabilities} from '../dashboardModel.js';
import {type EmbeddedDashboardState} from '../dashboardTypes.js';
import {BrowserDashboard} from './DashboardApp.js';

function isEmbeddedDashboardState(value: unknown): value is EmbeddedDashboardState {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const record = value as {readonly capabilities?: unknown; readonly state?: unknown};
	if (typeof record.capabilities !== 'object' || record.capabilities === null) {
		return false;
	}
	return typeof record.state === 'object' && record.state !== null;
}

function readEmbeddedState(): EmbeddedDashboardState | null {
	const element = document.querySelector<HTMLScriptElement>('#dashboard-data');
	const text = element?.textContent?.trim();
	if (!text) {
		return null;
	}
	const parsed: unknown = JSON.parse(text);
	if (!isEmbeddedDashboardState(parsed)) {
		throw new Error('The embedded dashboard state is malformed.');
	}
	return parsed;
}

const root = document.querySelector<HTMLElement>('#dashboard-root');
if (!root) {
	throw new Error('Missing dashboard element: #dashboard-root');
}
const token = document.querySelector<HTMLMetaElement>('meta[name="dashboard-token"]')?.content ?? '';
const embedded = readEmbeddedState();
const capabilities = embedded?.capabilities ?? liveDashboardCapabilities;
const heading = root.dataset['heading'] ?? 'Dependency maintainer';
const initialMeta = root.dataset['initialMeta'] ?? 'Loading repositories…';
const repositoriesHeading = root.dataset['repositoriesHeading'];

hydrateRoot(
	root,
	<BrowserDashboard
		capabilities={capabilities}
		token={token}
		embedded={embedded !== null}
		initialState={embedded?.state ?? null}
		heading={heading}
		initialMeta={initialMeta}
		{...(repositoriesHeading === undefined ? {} : {repositoriesHeading})}
	/>,
);
