import {createContext, useContext} from 'react';

import {type DashboardSelection} from '../dashboardModel.js';
import {
	type DashboardCapabilities,
	type DashboardFinding,
	type DashboardJob,
	type DashboardRepository,
	type DashboardState,
} from '../dashboardTypes.js';
import {type SelectedFinding} from '../browser/selection.js';

export type DashboardInteraction = {
	readonly openDetails: (repository: string) => void;
	readonly toggleProjects: (repository: string) => void;
	readonly sortBy: (key: string) => void;
	readonly refreshRepository: (repository?: string, mode?: string) => void;
	readonly openUpdateConfirmation: (
		selections: readonly {readonly repository: string; readonly id: string; readonly target?: string | null; readonly status?: string}[],
	) => void;
	readonly updateOne: (repository: string, id: string, target: string) => void;
	readonly openExclude: (repository: string, path: string) => void;
	readonly manageExclusions: (repository: string, path: string) => void;
	readonly editExclude: (repository: string, path: string) => void;
	readonly removeExclude: (repository: string, path: string) => void;
	readonly previewExclusions: (repository: string) => void;
	readonly showChanges: (repository: string) => void;
	readonly cancelJob: (id: string) => void;
	readonly retryJob: (id: string) => void;
	readonly diagnoseFailure: (jobId: string, repository?: string) => void;
	readonly diagnoseRepository: (repository: string) => void;
	readonly setShowLinked: (value: boolean) => void;
	readonly selectRepository: (repository: DashboardRepository, checked: boolean) => void;
	readonly selectFinding: (repository: DashboardRepository, finding: DashboardFinding, checked: boolean) => void;
};

const noop = (): void => undefined;

const defaultInteraction: DashboardInteraction = {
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

export const DashboardInteractionContext = createContext<DashboardInteraction>(defaultInteraction);

export function useDashboardInteraction(): DashboardInteraction {
	return useContext(DashboardInteractionContext);
}

export type DashboardRenderContext = {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState;
	readonly selected: ReadonlyMap<string, SelectedFinding>;
	readonly showLinked: boolean;
	readonly projectExpansion: ReadonlyMap<string, boolean>;
	readonly searchQuery: string;
	readonly activeJobs: readonly DashboardJob[];
};

export const DashboardRenderContextValue = createContext<DashboardRenderContext | null>(null);

export function useDashboardRenderContext(): DashboardRenderContext {
	const context = useContext(DashboardRenderContextValue);
	if (!context) {
		throw new Error('Dashboard render context is missing.');
	}
	return context;
}

export type ConfirmUpdateSelection = {
	readonly repository: string;
	readonly id: string;
	readonly target: string;
	readonly status?: string;
};

export type PreparedUpdatePrompt = {
	readonly rows: readonly {
		readonly repository: string;
		readonly package: string;
		readonly from: string;
		readonly target: string;
		readonly replacement: string;
	}[];
	readonly verifications: readonly {
		readonly repository: string;
		readonly project: string;
		readonly branch: string;
		readonly command: string;
		readonly warning: string;
	}[];
};

export type PreparedPrompt = {
	readonly title: string;
	readonly label: string;
	readonly text: string;
};

export type ExclusionPreview = {
	readonly current: {readonly projects: number; readonly problems: number};
	readonly projected: {readonly projects: number; readonly problems: number};
	readonly removedProjects: readonly string[];
	readonly remainingProblems: readonly {readonly project: string; readonly message: string}[];
};

export type DashboardSelectionPayload = DashboardSelection;
