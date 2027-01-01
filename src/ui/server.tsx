import {renderToStaticMarkup} from 'react-dom/server';

import {type DashboardCapabilities, type DashboardState} from '../dashboardTypes.js';
import {DashboardView, type DashboardFilterState, type DashboardViewCallbacks} from './DashboardView.js';
import {type DashboardInteraction} from './context.js';
import {type SelectedFinding} from '../browser/selection.js';

const noop = (): void => undefined;

const serverInteraction: DashboardInteraction = {
	openDetails: noop,
	toggleProjects: noop,
	sortBy: noop,
	refreshRepository: noop,
	openUpdateConfirmation: noop,
	updateOne: noop,
	openExclude: noop,
	manageExclusions: noop,
	editExclude: noop,
	removeExclude: noop,
	previewExclusions: noop,
	showChanges: noop,
	cancelJob: noop,
	retryJob: noop,
	diagnoseFailure: noop,
	diagnoseRepository: noop,
	setShowLinked: noop,
	selectRepository: noop,
	selectFinding: noop,
};

const serverCallbacks: DashboardViewCallbacks = {
	onQuery: noop,
	onStatus: noop,
	onGit: noop,
	onShowInactive: noop,
	onMetric: noop,
	onClearFilters: noop,
	onToggleColumn: noop,
	onSelectAll: noop,
	onSelectFleet: noop,
	onSelectCompatible: noop,
	onUpdateAll: noop,
	onUpdateFleet: noop,
	onUpdateSelected: noop,
	onRefreshChanged: noop,
	onToggleRefreshMenu: noop,
	onRefreshAll: noop,
	onCloseDrawer: noop,
	onModalCancel: noop,
	onModalConfirm: noop,
	onModalUpdate: noop,
	onModalPreviewExclusions: noop,
	copyText: () => Promise.resolve({ok: false, message: 'Clipboard is unavailable.'}),
};

export type DashboardServerProps = {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState | null;
	readonly heading: string;
	readonly initialMeta: string;
	readonly repositoriesHeading?: string;
};

/** Renders the initial shared dashboard markup without browser globals. */
export function renderDashboardServerMarkup(props: DashboardServerProps): string {
	const filters: DashboardFilterState = {
		query: '',
		status: 'all',
		git: 'all',
		showInactive: !props.capabilities.filterRepositories,
		hiddenColumns: new Set(),
		sortKey: 'name',
		sortDirection: 'asc',
		showLinked: false,
		projectExpansion: new Map(),
	};
	const selected: ReadonlyMap<string, SelectedFinding> = new Map();
	return renderToStaticMarkup(
		<DashboardView
			capabilities={props.capabilities}
			state={props.state}
			selected={selected}
			notice={null}
			connection={
				props.capabilities.observeJobs
					? {text: 'Connecting…', className: 'connection connecting'}
					: {text: 'Offline report', className: 'connection readonly'}
			}
			heading={props.heading}
			initialMeta={props.initialMeta}
			{...(props.repositoriesHeading === undefined ? {} : {repositoriesHeading: props.repositoriesHeading})}
			filters={filters}
			refreshMenuOpen={false}
			drawerRepository={null}
			modal={null}
			modalError=""
			modalBusy={false}
			now={Date.now()}
			interaction={serverInteraction}
			callbacks={serverCallbacks}
		/>,
	);
}
