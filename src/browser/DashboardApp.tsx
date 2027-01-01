import {useEffect, useRef, useState} from 'react';

import {allFailureDiagnosticPrompt, failureDiagnosticPrompt, repositoryScanDiagnosticPrompt} from '../dashboardDiagnostics.js';
import {type DashboardCapabilities, type DashboardJob, type DashboardRepository, type DashboardState} from '../dashboardTypes.js';
import {applyRepositoryFilters, gitReady, jobSnapshotSupersedes, projectsExpanded, suggestedExclusions} from './model.js';
import {
	isCliCompatible,
	isSelectableStatus,
	selectableFindings,
	selectionFor,
	selectionKey,
	updateSelections as computeUpdateSelections,
	type SelectedFinding,
} from './selection.js';
import {writeClipboardText} from './clipboard.js';
import {persistBooleanPreference, persistHiddenColumnsPreference, readBooleanPreference, readHiddenColumnsPreference} from './dom.js';
import {COLUMN_KEYS} from '../ui/DashboardChrome.js';
import {DashboardView, type DashboardFilterState, type DashboardViewCallbacks} from '../ui/DashboardView.js';
import {type DashboardInteraction, type ExclusionPreview} from '../ui/context.js';
import {modalExclusionPaths, type DashboardModalState, type ExclusionsModal} from '../ui/Dialogs.js';
import {type CopyResult} from '../ui/primitives.js';

type BrowserDashboardProps = {
	readonly capabilities: DashboardCapabilities;
	readonly token: string;
	readonly embedded: boolean;
	readonly initialState: DashboardState | null;
	readonly heading: string;
	readonly initialMeta: string;
	readonly repositoriesHeading?: string;
};

type NoticeState = {readonly text: string; readonly kind?: string} | null;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function request<T>(token: string, path: string, options?: {readonly method?: string; readonly body?: unknown}): Promise<T> {
	const settings = options ?? {};
	const headers: Record<string, string> = {'x-dashboard-token': token};
	const init: RequestInit = {method: settings.method ?? 'GET', headers};
	if (settings.body !== undefined) {
		headers['content-type'] = 'application/json';
		init.body = JSON.stringify(settings.body);
	}
	const response = await fetch(path, init);
	const text = await response.text();
	let data: unknown = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}
	if (!response.ok) {
		let message = `Request failed (${String(response.status)}).`;
		if (typeof data === 'object' && data !== null && 'error' in data) {
			const error = (data as {readonly error?: unknown}).error;
			if (typeof error === 'string' && error.length > 0) {
				message = error;
			}
		}
		throw new Error(message);
	}
	return data as T;
}

function modalKey(modal: DashboardModalState | null): string | null {
	if (!modal) {
		return null;
	}
	if (modal.kind === 'exclusions') {
		return `exclusions:${modal.repository}`;
	}
	if (modal.kind === 'edit-exclude') {
		return `edit-exclude:${modal.repository}:${modal.previousPath}`;
	}
	if (modal.kind === 'remove-exclude') {
		return `remove-exclude:${modal.repository}:${modal.path}`;
	}
	if (modal.kind === 'changes') {
		return `changes:${modal.repository}`;
	}
	if (modal.kind === 'prompt') {
		return `prompt:${modal.title}:${modal.label}`;
	}
	return 'update';
}

function pruneSelection(selected: ReadonlyMap<string, SelectedFinding>, state: DashboardState): Map<string, SelectedFinding> {
	const next = new Map(selected);
	for (const [key, item] of selected) {
		const repo = state.repositories.find((candidate) => candidate.name === item.repository);
		const finding = repo?.report?.findings.find((candidate) => candidate.id === item.id);
		if (!repo || !gitReady(repo) || !finding || finding.status !== item.status || (finding.target || null) !== item.target) {
			next.delete(key);
		}
	}
	return next;
}

export function BrowserDashboard({
	capabilities,
	token,
	embedded,
	initialState,
	heading,
	initialMeta,
	repositoriesHeading,
}: BrowserDashboardProps) {
	const [state, setState] = useState<DashboardState | null>(initialState);
	const [selected, setSelected] = useState<ReadonlyMap<string, SelectedFinding>>(new Map());
	const [projectExpansion, setProjectExpansion] = useState<ReadonlyMap<string, boolean>>(new Map());
	const [showLinked, setShowLinked] = useState(false);
	const [showInactive, setShowInactive] = useState(!capabilities.filterRepositories);
	const [hiddenColumns, setHiddenColumns] = useState<ReadonlySet<string>>(new Set());
	const [query, setQuery] = useState('');
	const [statusFilter, setStatusFilter] = useState('all');
	const [gitFilter, setGitFilter] = useState('all');
	const [sortKey, setSortKey] = useState('name');
	const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
	const [drawerRepository, setDrawerRepository] = useState<string | null>(null);
	const [modal, setModal] = useState<DashboardModalState | null>(null);
	const [modalError, setModalError] = useState('');
	const [modalBusy, setModalBusy] = useState(false);
	const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
	const [notice, setNotice] = useState<NoticeState>(null);
	const [connection, setConnection] = useState(() =>
		capabilities.observeJobs
			? {text: 'Connecting…', className: 'connection connecting'}
			: {text: 'Offline report', className: 'connection readonly'},
	);
	const [now, setNow] = useState(() => Date.now());
	const drawerReturnFocus = useRef<HTMLElement | null>(null);
	const modalReturnFocus = useRef<HTMLElement | null>(null);
	const previousModalKey = useRef<string | null>(null);
	const drawerCloseRef = useRef<HTMLButtonElement>(null);
	const modalBodyRef = useRef<HTMLDivElement>(null);
	const modalConfirmRef = useRef<HTMLButtonElement>(null);
	const refreshToggleRef = useRef<HTMLButtonElement>(null);
	const previousRefreshBusy = useRef(false);

	const refreshBusy = state
		? state.jobs.some(
				(job) => (job.status === 'queued' || job.status === 'running') && job.kind === 'refresh' && job.repositoryNames.length > 1,
			)
		: false;

	const applyState = (next: DashboardState): void => {
		setState(next);
		setSelected((current) => pruneSelection(current, next));
	};

	const persistShowInactivePreference = (value: boolean): void => {
		persistBooleanPreference('dependency-maintainer.showInactiveRepositories', value);
	};

	useEffect(() => {
		if (capabilities.filterRepositories) {
			setShowInactive(readBooleanPreference('dependency-maintainer.showInactiveRepositories'));
		} else {
			setShowInactive(true);
		}
		setHiddenColumns(new Set(readHiddenColumnsPreference('dependency-maintainer.hiddenColumns', COLUMN_KEYS)));
	}, [capabilities.filterRepositories]);

	useEffect(() => {
		const handle = window.setInterval(() => {
			setNow(Date.now());
		}, 1000);
		return () => {
			window.clearInterval(handle);
		};
	}, []);

	useEffect(() => {
		if (embedded) {
			return;
		}
		let active = true;
		let source: EventSource | null = null;
		const start = async (): Promise<void> => {
			try {
				const next = await request<DashboardState>(token, '/api/state');
				if (!active) {
					return;
				}
				applyState(next);
				setConnection({text: 'Live connection active', className: 'connection'});
				source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
				source.addEventListener('open', () => {
					setConnection({text: 'Live connection active', className: 'connection'});
				});
				source.addEventListener('snapshot', (event: Event) => {
					if (!(event instanceof MessageEvent) || typeof event.data !== 'string') {
						return;
					}
					try {
						applyState(JSON.parse(event.data) as DashboardState);
					} catch (error) {
						setNotice({text: `Could not read dashboard update: ${String(error)}`, kind: 'error'});
					}
				});
				source.onerror = () => {
					setConnection({text: 'Connection interrupted; reconnecting…', className: 'connection offline'});
				};
			} catch (error) {
				if (!active) {
					return;
				}
				setConnection({text: 'Dashboard unavailable', className: 'connection offline'});
				setNotice({text: errorMessage(error), kind: 'error'});
			}
		};
		void start();
		return () => {
			active = false;
			source?.close();
		};
		// The live connection is keyed by the session token; state changes do not reconnect it.
	}, [embedded, token]);

	useEffect(() => {
		if (refreshBusy && !previousRefreshBusy.current) {
			setRefreshMenuOpen(false);
		}
		previousRefreshBusy.current = refreshBusy;
	}, [refreshBusy]);

	useEffect(() => {
		const open = drawerRepository !== null;
		const previous = document.body.classList.contains('drawer-open');
		if (open) {
			drawerCloseRef.current?.focus();
		} else if (previous) {
			const returnFocus = drawerReturnFocus.current;
			drawerReturnFocus.current = null;
			if (returnFocus && typeof returnFocus.focus === 'function') {
				returnFocus.focus({preventScroll: true});
			}
		}
		document.body.classList.toggle('drawer-open', open);
	}, [drawerRepository]);

	useEffect(() => {
		document.body.classList.toggle('has-selection', selected.size > 0);
	}, [selected]);

	useEffect(
		() => () => {
			document.body.classList.remove('drawer-open', 'has-selection');
		},
		[],
	);

	useEffect(() => {
		if (!drawerRepository || !state) {
			return;
		}
		if (!state.repositories.some((repo) => repo.name === drawerRepository)) {
			setDrawerRepository(null);
		}
	}, [state, drawerRepository]);

	useEffect(() => {
		if (modal !== null && modalReturnFocus.current === null) {
			modalReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		}
		const key = modalKey(modal);
		if (key !== previousModalKey.current) {
			setModalError('');
			setModalBusy(false);
			if (key !== null) {
				const input = modalBodyRef.current?.querySelector<HTMLElement>('input, textarea, select');
				const target = input ?? modalConfirmRef.current;
				if (target && !target.hidden) {
					target.focus();
				}
			} else {
				const returnFocus = modalReturnFocus.current;
				modalReturnFocus.current = null;
				if (returnFocus && typeof returnFocus.focus === 'function') {
					returnFocus.focus({preventScroll: true});
				}
			}
		}
		previousModalKey.current = key;
	}, [modal]);

	useEffect(() => {
		if (!refreshMenuOpen) {
			return;
		}
		const refreshAll = document.querySelector<HTMLButtonElement>('#refresh-all');
		if (refreshAll) {
			refreshAll.focus();
		}
		const handleClick = (event: MouseEvent): void => {
			const target = event.target;
			if (target instanceof Element && target.closest('.refresh-split')) {
				return;
			}
			setRefreshMenuOpen(false);
		};
		document.addEventListener('click', handleClick);
		return () => {
			document.removeEventListener('click', handleClick);
		};
	}, [refreshMenuOpen]);

	useEffect(() => {
		const handleKey = (event: KeyboardEvent): void => {
			if (event.key !== 'Escape') {
				return;
			}
			if (refreshMenuOpen) {
				setRefreshMenuOpen(false);
				refreshToggleRef.current?.focus();
			} else if (modal !== null) {
				setModal(null);
				setModalError('');
				setModalBusy(false);
			} else if (drawerRepository !== null) {
				setDrawerRepository(null);
			}
		};
		document.addEventListener('keydown', handleKey);
		return () => {
			document.removeEventListener('keydown', handleKey);
		};
	}, [refreshMenuOpen, modal, drawerRepository]);

	useEffect(() => {
		if (!modal || modal.kind !== 'changes' || !modal.loading) {
			return;
		}
		let active = true;
		const repository = modal.repository;
		void request<{readonly files: readonly string[]; readonly diff: string}>(
			token,
			`/api/repositories/${encodeURIComponent(repository)}/changes`,
		).then(
			(result) => {
				if (!active) {
					return;
				}
				setModal((current) =>
					current && current.kind === 'changes' && current.loading && current.repository === repository
						? {...current, loading: false, files: result.files, diff: result.diff}
						: current,
				);
			},
			(error: unknown) => {
				if (!active) {
					return;
				}
				setModal((current) =>
					current && current.kind === 'changes' && current.loading && current.repository === repository
						? {...current, loading: false, error: errorMessage(error)}
						: current,
				);
			},
		);
		return () => {
			active = false;
		};
	}, [modal, token]);

	const visibleRepositoriesNow = (): readonly DashboardRepository[] => {
		if (!state) {
			return [];
		}
		return applyRepositoryFilters(
			state,
			{query, status: statusFilter, git: gitFilter, showInactive},
			(repo) => computeUpdateSelections(state, capabilities, repo.name).length > 0,
		);
	};

	const updateFilters = (patch: {
		readonly query?: string;
		readonly status?: string;
		readonly git?: string;
		readonly showInactive?: boolean;
	}): void => {
		const nextQuery = patch.query ?? query;
		const nextStatus = patch.status ?? statusFilter;
		const nextGit = patch.git ?? gitFilter;
		const nextShowInactive = patch.showInactive ?? showInactive;
		setQuery(nextQuery);
		setStatusFilter(nextStatus);
		setGitFilter(nextGit);
		setShowInactive(nextShowInactive);
		if (patch.showInactive !== undefined) {
			persistShowInactivePreference(nextShowInactive);
		}
		if (!state) {
			return;
		}
		const names = new Set(
			applyRepositoryFilters(
				state,
				{query: nextQuery, status: nextStatus, git: nextGit, showInactive: nextShowInactive},
				(repo) => computeUpdateSelections(state, capabilities, repo.name).length > 0,
			).map((repo) => repo.name),
		);
		setSelected((current) => {
			const next = new Map(current);
			let changed = false;
			for (const [key, item] of current) {
				if (!names.has(item.repository)) {
					next.delete(key);
					changed = true;
				}
			}
			return changed ? next : current;
		});
	};

	const selectFindings = (
		repo: DashboardRepository,
		findings: readonly ReturnType<typeof selectableFindings>[number][],
		checked: boolean,
	): void => {
		setSelected((current) => {
			const next = new Map(current);
			for (const finding of findings) {
				const key = selectionKey(repo.name, finding.id, finding.target || null);
				if (checked) {
					next.set(key, selectionFor(repo, finding));
				} else {
					next.delete(key);
				}
			}
			return next;
		});
	};

	const visibleSelectableEntries = () => {
		if (!state) {
			return [];
		}
		const names = new Set(visibleRepositoriesNow().map((repo) => repo.name));
		return state.repositories
			.filter((repo) => names.has(repo.name))
			.flatMap((repo) => selectableFindings(repo, capabilities).map((finding) => ({repo, finding})));
	};

	const openUpdateConfirmation = (
		selections: readonly {
			readonly repository: string;
			readonly id: string;
			readonly target?: string | null;
			readonly status?: string;
		}[],
	): void => {
		const valid = selections
			.filter((item) => item && item.target)
			.map((item) => ({
				repository: item.repository,
				id: item.id,
				target: item.target ?? '',
				...(item.status === undefined ? {} : {status: item.status}),
			}));
		if (!valid.length) {
			setNotice({text: 'No eligible local updates are available for this action.', kind: 'error'});
			return;
		}
		setModal({kind: 'update', selections: valid});
	};

	const openManageExclusions = (repoName: string, defaultPath: string): void => {
		const repo = state?.repositories.find((candidate) => candidate.name === repoName);
		if (!repo) {
			return;
		}
		const initial = String(defaultPath || '')
			.replace(/^\.\/+/u, '')
			.replace(/\/+$/u, '');
		setModal({
			kind: 'exclusions',
			repository: repoName,
			manual: initial,
			selected: {},
			preview: null,
			previewLoading: false,
			previewError: null,
		});
	};

	const openPromptPreview = (title: string, label: string, text: string): void => {
		setModal({kind: 'prompt', title, label, text});
	};

	const openFailureDiagnosticPreview = (jobId: string, repositoryName?: string): void => {
		if (!state) {
			return;
		}
		const job = state.jobs.find((candidate) => candidate.id === jobId);
		if (!job) {
			setNotice({text: 'The failed operation is no longer available.', kind: 'error'});
			return;
		}
		if (repositoryName) {
			const failures = job.failures.length > 0 ? job.failures : (job.result?.failures ?? []);
			const failure = failures.find((item) => item.repository === repositoryName);
			if (!failure) {
				setNotice({text: 'No failure diagnostic is available for this repository.', kind: 'error'});
				return;
			}
			openPromptPreview(
				`Failure diagnostic prompt · ${repositoryName}`,
				'Copy diagnostic prompt',
				failureDiagnosticPrompt(state, job, failure),
			);
			return;
		}
		const prompt = allFailureDiagnosticPrompt(state, job);
		if (!prompt) {
			setNotice({text: 'No failure diagnostics are available for this operation.', kind: 'error'});
			return;
		}
		openPromptPreview('All failure diagnostic prompts', 'Copy all failure prompts', prompt);
	};

	const copyText = async (text: string): Promise<CopyResult> => {
		const result = await writeClipboardText(text);
		setNotice({text: result.message, kind: result.ok ? 'ok' : 'error'});
		return result;
	};

	const refreshRepository = async (name: string | undefined, mode?: string): Promise<void> => {
		setNotice(null);
		try {
			const body = name ? {repository: name} : {mode: mode || 'changed'};
			const result = await request<{readonly job?: DashboardJob}>(token, '/api/refresh', {
				method: 'POST',
				body,
			});
			acceptQueuedJob(result);
			const message = name
				? `New-release check queued for ${name}: rescanning the repository and querying package registries.`
				: body.mode === 'all'
					? 'New-release check queued: reloading repositories, rescanning all repositories, and querying package registries.'
					: 'Changed-input rescan queued: unchanged repositories are skipped without a release lookup.';
			setNotice({text: message, kind: 'ok'});
		} catch (error) {
			setNotice({text: errorMessage(error), kind: 'error'});
		}
	};

	const acceptQueuedJob = (result: {readonly job?: DashboardJob}): void => {
		if (!result.job) {
			return;
		}
		const job = result.job;
		setState((current) => {
			if (!current) {
				return current;
			}
			const existing = current.jobs.find((item) => item.id === job.id);
			if (existing && !jobSnapshotSupersedes(job, existing)) {
				return current;
			}
			return {...current, jobs: [job, ...current.jobs.filter((item) => item.id !== job.id)]};
		});
	};

	const cancelJob = async (id: string): Promise<void> => {
		try {
			const result = await request<{readonly job?: DashboardJob}>(token, `/api/jobs/${encodeURIComponent(id)}/cancel`, {
				method: 'POST',
				body: {},
			});
			acceptQueuedJob(result);
		} catch (error) {
			setNotice({text: errorMessage(error), kind: 'error'});
		}
	};

	const retryJob = async (id: string): Promise<void> => {
		try {
			const result = await request<{readonly job?: DashboardJob}>(token, `/api/jobs/${encodeURIComponent(id)}/retry`, {
				method: 'POST',
				body: {},
			});
			acceptQueuedJob(result);
			setNotice({text: 'Operation queued again.', kind: 'ok'});
		} catch (error) {
			setNotice({text: errorMessage(error), kind: 'error'});
		}
	};

	const exclusionPathsFor = (modalValue: ExclusionsModal): readonly string[] => {
		const repo = state?.repositories.find((candidate) => candidate.name === modalValue.repository);
		const rules = repo?.excludeRules || [];
		const suggestions = repo?.report ? suggestedExclusions(repo.report) : [];
		const paths: string[] = [];
		for (const suggestion of suggestions) {
			const already = rules.some((rule) => suggestion.path === rule || suggestion.path.startsWith(`${rule}/`));
			if (already || modalValue.selected[suggestion.path]) {
				paths.push(suggestion.path);
			}
		}
		paths.push(...modalExclusionPaths(modalValue));
		return [...new Set(paths)];
	};

	const previewExclusions = async (exclusionModal: ExclusionsModal): Promise<void> => {
		const paths = exclusionPathsFor(exclusionModal);
		if (!paths.length) {
			setNotice({text: 'Select or enter at least one exclusion path.', kind: 'error'});
			return;
		}
		setModal((current) =>
			current && current.kind === 'exclusions' ? {...current, preview: null, previewLoading: true, previewError: null} : current,
		);
		try {
			const preview = await request<ExclusionPreview>(token, '/api/exclude/preview', {
				method: 'POST',
				body: {repository: exclusionModal.repository, paths},
			});
			setModal((current) =>
				current && current.kind === 'exclusions' ? {...current, preview, previewLoading: false, previewError: null} : current,
			);
		} catch (error) {
			setModal((current) =>
				current && current.kind === 'exclusions'
					? {...current, preview: null, previewLoading: false, previewError: errorMessage(error)}
					: current,
			);
		}
	};

	const closeModal = (): void => {
		setModal(null);
		setModalError('');
		setModalBusy(false);
	};

	const confirmModal = async (): Promise<void> => {
		if (!modal) {
			closeModal();
			return;
		}
		setModalBusy(true);
		setModalError('');
		try {
			if (modal.kind === 'update') {
				const valid = modal.selections.filter((item) => item && item.target);
				const result = await request<{readonly job?: DashboardJob}>(token, '/api/update', {
					method: 'POST',
					body: {selection: valid.map((item) => ({repository: item.repository, id: item.id, target: item.target}))},
				});
				acceptQueuedJob(result);
				setNotice({text: 'Update queued. Progress appears in the active operations banner.', kind: 'ok'});
			} else if (modal.kind === 'exclusions') {
				const paths = exclusionPathsFor(modal);
				if (!paths.length) {
					throw new Error('Select or enter at least one exclusion path.');
				}
				const result = await request<{readonly job?: DashboardJob}>(token, '/api/exclude', {
					method: 'POST',
					body: {repository: modal.repository, paths},
				});
				acceptQueuedJob(result);
				setNotice({
					text: `${String(paths.length)} exclusion${paths.length === 1 ? '' : 's'} saved. Refreshing ${modal.repository}.`,
					kind: 'ok',
				});
			} else if (modal.kind === 'edit-exclude') {
				const value = modal.value.trim();
				const result = await request<{readonly job?: DashboardJob}>(token, '/api/exclude', {
					method: 'PUT',
					body: {repository: modal.repository, previousPath: modal.previousPath, path: value},
				});
				acceptQueuedJob(result);
				setNotice({text: `Exclusion updated. Refreshing ${modal.repository}.`, kind: 'ok'});
			} else if (modal.kind === 'remove-exclude') {
				const result = await request<{readonly job?: DashboardJob}>(token, '/api/exclude', {
					method: 'DELETE',
					body: {repository: modal.repository, path: modal.path},
				});
				acceptQueuedJob(result);
				setNotice({text: `Exclusion removed. Refreshing ${modal.repository}.`, kind: 'ok'});
			} else if (modal.kind === 'prompt') {
				await copyText(modal.text);
			}
			closeModal();
		} catch (error) {
			setModalError(errorMessage(error));
			setModalBusy(false);
		}
	};

	const interaction: DashboardInteraction = {
		openDetails: (repository) => {
			if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
				drawerReturnFocus.current = document.activeElement;
			}
			setDrawerRepository(repository);
		},
		toggleProjects: (repository) => {
			const repo = state?.repositories.find((candidate) => candidate.name === repository);
			if (!repo) {
				return;
			}
			const expanded = projectsExpanded(repo, query, projectExpansion);
			const next = new Map(projectExpansion);
			next.set(repository, !expanded);
			setProjectExpansion(next);
		},
		sortBy: (key) => {
			if (sortKey === key) {
				setSortDirection((current) => (current === 'asc' ? 'desc' : 'asc'));
			} else {
				setSortKey(key);
				setSortDirection('asc');
			}
		},
		refreshRepository: (repository, mode) => {
			void refreshRepository(repository, mode);
		},
		openUpdateConfirmation: (selections) => openUpdateConfirmation(selections),
		updateOne: (repository, id, target) => {
			openUpdateConfirmation([{repository, id, target, status: 'update'}]);
		},
		openExclude: (repository, path) => openManageExclusions(repository, path),
		manageExclusions: (repository, path) => openManageExclusions(repository, path),
		editExclude: (repository, path) => {
			setModal({kind: 'edit-exclude', repository, previousPath: path, value: path});
		},
		removeExclude: (repository, path) => {
			setModal({kind: 'remove-exclude', repository, path});
		},
		previewExclusions: () => undefined,
		showChanges: (repository) => {
			setModal({kind: 'changes', repository, loading: true, error: null, files: [], diff: ''});
		},
		cancelJob: (id) => {
			void cancelJob(id);
		},
		retryJob: (id) => {
			void retryJob(id);
		},
		diagnoseFailure: (jobId, repository) => openFailureDiagnosticPreview(jobId, repository),
		diagnoseRepository: (repository) => {
			if (!state) {
				return;
			}
			const prompt = repositoryScanDiagnosticPrompt(state, repository);
			if (!prompt) {
				setNotice({text: 'No scan diagnostic is available for this repository.', kind: 'error'});
				return;
			}
			openPromptPreview(`Scan diagnostic prompt · ${repository}`, 'Copy diagnostic prompt', prompt);
		},
		setShowLinked: (value) => setShowLinked(value),
		selectRepository: (repo, checked) => {
			if (!gitReady(repo)) {
				return;
			}
			selectFindings(repo, selectableFindings(repo, capabilities), checked);
		},
		selectFinding: (repo, finding, checked) => {
			if (!gitReady(repo) || !isSelectableStatus(finding)) {
				return;
			}
			selectFindings(repo, [finding], checked);
		},
	};

	const callbacks: DashboardViewCallbacks = {
		onQuery: (value) => updateFilters({query: value}),
		onStatus: (value) => updateFilters({status: value}),
		onGit: (value) => updateFilters({git: value}),
		onShowInactive: (value) => updateFilters({showInactive: value}),
		onMetric: (metric) => {
			if (metric === 'git') {
				updateFilters({query: '', status: 'all', git: 'attention'});
			} else {
				const allowed = ['ready', 'updates', 'review', 'blocked', 'errors'];
				const nextStatus = metric === 'errors' ? 'error' : allowed.includes(metric) ? metric : 'all';
				updateFilters({query: '', status: nextStatus, git: 'all'});
			}
		},
		onClearFilters: () => {
			updateFilters({query: '', status: 'all', git: 'all'});
			const search = document.querySelector<HTMLInputElement>('#repo-search');
			search?.focus();
		},
		onToggleColumn: (column, visible) => {
			const next = new Set(hiddenColumns);
			if (visible) {
				next.delete(column);
			} else {
				next.add(column);
			}
			setHiddenColumns(next);
			persistHiddenColumnsPreference('dependency-maintainer.hiddenColumns', next);
		},
		onSelectAll: (checked) => {
			for (const entry of visibleSelectableEntries()) {
				selectFindings(entry.repo, [entry.finding], checked);
			}
		},
		onSelectFleet: () => {
			if (!state) {
				return;
			}
			for (const repo of state.repositories) {
				selectFindings(repo, selectableFindings(repo, capabilities), true);
			}
		},
		onSelectCompatible: () => {
			if (!state) {
				return;
			}
			const compatible = new Map<string, readonly ReturnType<typeof selectableFindings>[number][]>();
			for (const entry of visibleSelectableEntries()) {
				if (!isCliCompatible(state, capabilities, entry.repo, entry.finding)) {
					continue;
				}
				compatible.set(entry.repo.name, [...(compatible.get(entry.repo.name) ?? []), entry.finding]);
			}
			setSelected((current) => {
				const next = new Map(current);
				for (const entry of visibleSelectableEntries()) {
					const key = selectionKey(entry.repo.name, entry.finding.id, entry.finding.target || null);
					const keep = compatible.get(entry.repo.name)?.includes(entry.finding) ?? false;
					if (keep) {
						next.set(key, selectionFor(entry.repo, entry.finding));
					} else {
						next.delete(key);
					}
				}
				return next;
			});
		},
		onUpdateAll: () => {
			if (!state) {
				return;
			}
			const names = new Set(visibleRepositoriesNow().map((repo) => repo.name));
			const selection = computeUpdateSelections(state, capabilities).filter((item) => names.has(item.repository));
			openUpdateConfirmation(selection);
		},
		onUpdateFleet: () => {
			if (!state) {
				return;
			}
			openUpdateConfirmation(computeUpdateSelections(state, capabilities));
		},
		onUpdateSelected: () => {
			if (!state) {
				return;
			}
			const eligible = new Map(
				computeUpdateSelections(state, capabilities).map((item) => [selectionKey(item.repository, item.id, item.target), item]),
			);
			const selections = [...selected.values()]
				.map((item) => eligible.get(selectionKey(item.repository, item.id, item.target)))
				.filter((item): item is NonNullable<typeof item> => item !== undefined);
			openUpdateConfirmation(selections);
		},
		onRefreshChanged: () => {
			setRefreshMenuOpen(false);
			void refreshRepository(undefined, 'changed');
		},
		onToggleRefreshMenu: () => setRefreshMenuOpen((open) => !open),
		onRefreshAll: () => {
			setRefreshMenuOpen(false);
			refreshToggleRef.current?.focus();
			void refreshRepository(undefined, 'all');
		},
		onCloseDrawer: () => setDrawerRepository(null),
		onModalCancel: closeModal,
		onModalConfirm: () => {
			void confirmModal();
		},
		onModalUpdate: (next) => {
			setModal(next);
		},
		onModalPreviewExclusions: (next) => {
			void previewExclusions(next);
		},
		copyText,
	};

	const filters: DashboardFilterState = {
		query,
		status: statusFilter,
		git: gitFilter,
		showInactive,
		hiddenColumns,
		sortKey,
		sortDirection,
		showLinked,
		projectExpansion,
	};

	return (
		<DashboardView
			capabilities={capabilities}
			state={state}
			selected={selected}
			notice={notice}
			connection={connection}
			heading={heading}
			initialMeta={initialMeta}
			{...(repositoriesHeading === undefined ? {} : {repositoriesHeading})}
			filters={filters}
			refreshMenuOpen={refreshMenuOpen}
			drawerRepository={drawerRepository}
			modal={modal}
			modalError={modalError}
			modalBusy={modalBusy}
			now={now}
			interaction={interaction}
			callbacks={callbacks}
			refreshToggleRef={refreshToggleRef}
			drawerCloseRef={drawerCloseRef}
			modalBodyRef={modalBodyRef}
			modalConfirmRef={modalConfirmRef}
		/>
	);
}
