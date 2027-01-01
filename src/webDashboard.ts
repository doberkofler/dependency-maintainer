import {liveDashboardCapabilities} from './dashboardModel.js';
import {renderDashboardShell} from './dashboardShell.js';

/** Renders the local live-server application shell with its session credential. */
export function renderWebDashboard(token: string): string {
	return renderDashboardShell({
		title: 'Dependency maintainer',
		heading: 'Dependency maintainer',
		capabilities: liveDashboardCapabilities,
		meta: 'Loading repositories…',
		token,
	});
}
