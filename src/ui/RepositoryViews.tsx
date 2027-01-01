import {Fragment, type ReactNode} from 'react';

import {dashboardCliBlockReason, dashboardCommands, dashboardPrompt, statusLabels, type DashboardSelection} from '../dashboardModel.js';
import {
	type DashboardCapabilities,
	type DashboardJob,
	type DashboardProject,
	type DashboardReport,
	type DashboardRepository,
} from '../dashboardTypes.js';
import {
	activityLabel,
	blockingProblemCount,
	counts,
	formatTime,
	gitBlocker,
	gitReady,
	gitStatusTitle,
	projectProblemsFor,
	projectStatus,
	repositoryHasProjectRows,
	suggestedExclusions,
	updateBlockers,
	workingCopyCell,
} from '../browser/model.js';
import {selectableFindings, selectedPayloads, selectionKey, updateSelections} from '../browser/selection.js';
import {useDashboardInteraction, useDashboardRenderContext, type DashboardRenderContext} from './context.js';
import {CopyControl, CopyLabeledButton, CopyablePath, CopyableUrl, CopyableValue, ExternalLinkIcon, SelectCheckbox} from './primitives.js';
import {LinkedToggle, ProjectSections, workingCopyLabel} from './ProjectSections.js';
import {ConfigurationSection, DeferRules, ExcludeRules, MetadataSection, ProblemsSection} from './RepositoryDetailsSections.js';
import {RepositoryOperation} from './OperationViews.js';

function GitStatusCell({repo}: {readonly repo: DashboardRepository}) {
	const git = repo.git;
	if (!git) {
		return <span className="muted">—</span>;
	}
	const labels: string[] = [];
	if (git.staged > 0) {
		labels.push(`${String(git.staged)} staged`);
	}
	if (git.modified > 0) {
		labels.push(`${String(git.modified)} modified`);
	}
	if (git.untracked > 0) {
		labels.push(`${String(git.untracked)} untracked`);
	}
	if (git.state === 'not-git') {
		labels.push('Not a Git checkout');
	} else if (git.state === 'detached') {
		labels.push('Detached HEAD');
	} else if (git.state === 'no-upstream') {
		labels.push('No upstream');
	} else if (git.state === 'unavailable') {
		if (labels.length === 0) {
			labels.push(git.summary || 'Unavailable');
		}
	} else {
		if (git.ahead > 0) {
			labels.push(`${String(git.ahead)} unpushed`);
		}
		if (git.behind > 0) {
			labels.push(`${String(git.behind)} behind`);
		}
	}
	if (labels.length === 0) {
		return (
			<span className="git-status git-status-clean" title={gitStatusTitle(git)}>
				Clean
			</span>
		);
	}
	const tone = git.ready ? 'warn' : 'blocked';
	return (
		<span className={`git-status git-status-${tone}`} title={gitStatusTitle(git)}>
			{labels.join(' · ')}
		</span>
	);
}

function AttentionCell({review, problems}: {readonly review: number; readonly problems: number}) {
	const parts: ReactNode[] = [];
	if (review > 0) {
		parts.push(
			<span
				key="review"
				className="attention-review"
				title={`${String(review)} ${review === 1 ? 'dependency requires manual review' : 'dependencies require manual review'}`}
			>
				{String(review)} review
			</span>,
		);
	}
	if (problems > 0) {
		parts.push(
			<span
				key="problems"
				className="attention-problem"
				title={`${String(problems)} ${problems === 1 ? 'blocking problem' : 'blocking problems'}`}
			>
				{String(problems)} problem{problems === 1 ? '' : 's'}
			</span>,
		);
	}
	if (parts.length === 0) {
		return <span className="muted">—</span>;
	}
	return (
		<>
			{parts.map((part, index) => (
				<Fragment key={index}>
					{index > 0 ? <span className="attention-sep"> · </span> : null}
					{part}
				</Fragment>
			))}
		</>
	);
}

function ReleaseCell({repo}: {readonly repo: DashboardRepository}) {
	const release = repo.report?.latestRelease;
	if (!release) {
		return <span className="muted">—</span>;
	}
	const version = (
		<>
			<a href={release.url} target="_blank" rel="noreferrer" title={release.tag}>
				{release.tag}
				<ExternalLinkIcon />
			</a>
			<CopyControl value={release.tag} label={`Copy release tag ${release.tag}`} />
		</>
	);
	if (release.commitsSince === null || release.commitsSince === undefined || release.commitsSince === 0) {
		return version;
	}
	const count = `+${String(release.commitsSince)}`;
	const label = `${String(release.commitsSince)} ${release.commitsSince === 1 ? 'commit' : 'commits'} since ${release.tag}`;
	const commits = release.compareUrl ? (
		<>
			<a href={release.compareUrl} target="_blank" rel="noreferrer" title={label}>
				{count}
			</a>
			<CopyControl value={release.compareUrl} label={`Copy compare URL ${release.compareUrl}`} />
		</>
	) : (
		<span title={label}>{count}</span>
	);
	return (
		<>
			{version}
			<span className="release-commits">{commits}</span>
		</>
	);
}

function BranchCell({repo}: {readonly repo: DashboardRepository}) {
	const branch = repo.git?.branch || repo.report?.defaultBranch;
	return branch ? branch : <span className="muted">—</span>;
}

export function RepositoryStatus({
	report,
	status,
	activity,
	busy,
}: {
	readonly report: DashboardReport | null;
	readonly status: string;
	readonly activity: string;
	readonly busy: boolean;
}) {
	if (!report) {
		return <span className="status status-pending">{activity || 'Not scanned'}</span>;
	}
	const statusLabel = status === 'pending' ? 'pending' : (statusLabelsFor(status) ?? status);
	return (
		<>
			<span className={`status status-${status}`}>{statusLabel}</span>
			{busy && activity ? <span className="status status-pending">{activity}</span> : null}
		</>
	);
}

function statusLabelsFor(status: string): string | undefined {
	return statusLabels[status as keyof typeof statusLabels];
}

function repositorySelector(
	repo: DashboardRepository,
	context: DashboardRenderContext,
	gitBlock: string,
	rawSelectable: number,
): ReactNode {
	const interaction = useDashboardInteraction();
	const selectable = selectableFindings(repo, context.capabilities);
	const selectedCount = selectable.filter((finding) =>
		context.selected.has(selectionKey(repo.name, finding.id, finding.target || null)),
	).length;
	const checked = selectable.length > 0 && selectedCount === selectable.length;
	const indeterminate = selectedCount > 0 && selectedCount < selectable.length;
	if (gitBlock && rawSelectable > 0) {
		return (
			<label className="select-box" title={gitBlock}>
				<SelectCheckbox
					className="repo-select"
					ariaLabel={`Select updates in ${repo.name}`}
					dataRepository={repo.name}
					checked={false}
					disabled
					onChange={() => undefined}
				/>
				<span className="visually-hidden">Select</span>
			</label>
		);
	}
	if (selectable.length > 0) {
		return (
			<label className="select-box">
				<SelectCheckbox
					className="repo-select"
					ariaLabel={`Select updates in ${repo.name}`}
					dataRepository={repo.name}
					checked={checked}
					indeterminate={indeterminate}
					onChange={(value) => interaction.selectRepository(repo, value)}
				/>
				<span className="visually-hidden">Select</span>
			</label>
		);
	}
	return <span className="muted">—</span>;
}

export function RepositoryRow({repo, context}: {readonly repo: DashboardRepository; readonly context: DashboardRenderContext}) {
	const interaction = useDashboardInteraction();
	const report = repo.report;
	const status = report ? report.status : 'pending';
	const activity = activityLabel(repo, context.activeJobs);
	const review = report ? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length : 0;
	const updates = report ? report.totals.eligible : 0;
	const problems = report ? blockingProblemCount(report) : 0;
	const numberCell = (value: number): ReactNode => (value > 0 ? String(value) : <span className="muted">—</span>);
	const tags = [...(repo.private ? ['private'] : []), ...(repo.archived ? ['archived'] : []), ...(repo.fork ? ['fork'] : [])];
	const tagHtml = tags.length ? (
		<>
			{' '}
			<span className="repo-tags">
				{tags.map((tag) => (
					<span key={tag} className="tag">
						{tag}
					</span>
				))}
			</span>
		</>
	) : null;
	const rawSelectable = report ? report.findings.filter((finding) => finding.status === 'update' || finding.status === 'manual').length : 0;
	const gitBlock = gitBlocker(repo);
	const selector = repositorySelector(repo, context, gitBlock, rawSelectable);
	const workingCopy = workingCopyCell(repo);
	const expanded = repositoryHasProjectRows(repo) && (context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()));
	const projectToggle = repositoryHasProjectRows(repo) ? (
		<button
			type="button"
			className="project-toggle"
			data-action="toggle-projects"
			data-repository={repo.name}
			aria-expanded={expanded ? 'true' : 'false'}
			aria-label={`${expanded ? 'Hide projects in ' : 'Show projects in '}${repo.name}`}
			title={expanded ? 'Hide projects' : 'Show projects'}
			onClick={() => interaction.toggleProjects(repo.name)}
		>
			<span className="chevron" aria-hidden="true">
				▸
			</span>
		</button>
	) : null;
	return (
		<tr
			className="repository-row"
			data-repository={repo.name}
			onClick={(event) => {
				const target = event.target as unknown as {readonly closest?: (selector: string) => unknown} | null;
				if (target?.closest?.('button, input, label, a, select, summary, details')) {
					return;
				}
				interaction.openDetails(repo.name);
			}}
		>
			<td className="select-cell">{selector}</td>
			<th scope="row" className="repo-cell">
				<button
					type="button"
					className="repo-open"
					data-action="details"
					data-repository={repo.name}
					onClick={() => interaction.openDetails(repo.name)}
				>
					{repo.name}
				</button>
				{projectToggle}
				{tagHtml}
			</th>
			<td>
				<div className="repo-status-cell">
					<RepositoryStatus report={report} status={status} activity={activity} busy={repo.busy} />
					{context.capabilities.refreshRepositories ? (
						<span className="repo-release-check" title="Last time package registries were queried for newly published dependency versions">
							Last checked for new releases: {formatTime(repo.releasesCheckedAt)}
						</span>
					) : null}
				</div>
			</td>
			<td className="num-cell">{numberCell(updates)}</td>
			<td className="num-cell attention-cell">
				<AttentionCell review={review} problems={problems} />
			</td>
			<td className="col-release release-cell">
				<ReleaseCell repo={repo} />
			</td>
			<td className="col-branch">
				<BranchCell repo={repo} />
			</td>
			<td className="col-git git-cell">
				<GitStatusCell repo={repo} />
			</td>
			<td className="col-ci">{report && report.checks !== 'none' ? report.checks : <span className="muted">—</span>}</td>
			<td className="col-working-copy">
				<span className={`wc-badge wc-${workingCopy.kind}`} title={workingCopy.title}>
					{workingCopy.label}
				</span>
			</td>
		</tr>
	);
}

export function ProjectRow({repo, project}: {readonly repo: DashboardRepository; readonly project: DashboardProject}) {
	const interaction = useDashboardInteraction();
	const report = repo.report;
	const status = projectStatus(report, project);
	const findings = report ? report.findings.filter((finding) => finding.project === project.path) : [];
	const updates = findings.filter((finding) => finding.status === 'update').length;
	const review = findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
	const projectProblems = projectProblemsFor(report, project);
	const problems = projectProblems.length;
	const numberCell = (value: number): ReactNode => (value > 0 ? String(value) : <span className="muted">—</span>);
	const label = project.path === '.' ? 'Root project' : project.path;
	const title = status === 'unsupported' ? (projectProblems[0]?.message ?? 'No supported npm or pnpm configuration.') : '';
	return (
		<tr
			className="project-row"
			data-repository={repo.name}
			data-project={project.path}
			onClick={(event) => {
				const target = event.target as unknown as {readonly closest?: (selector: string) => unknown} | null;
				if (target?.closest?.('button, input, label, a, select, summary, details')) {
					return;
				}
				interaction.openDetails(repo.name);
			}}
		>
			<td className="select-cell">
				<span className="muted">—</span>
			</td>
			<th scope="row" className="repo-cell project-cell">
				<button
					type="button"
					className="repo-open"
					data-action="details"
					data-repository={repo.name}
					onClick={() => interaction.openDetails(repo.name)}
				>
					{label}
				</button>
			</th>
			<td title={title}>
				<RepositoryStatus report={report} status={status} activity="" busy={false} />
			</td>
			<td className="num-cell">{numberCell(updates)}</td>
			<td className="num-cell attention-cell">
				<AttentionCell review={review} problems={problems} />
			</td>
			<td className="col-release">
				<span className="muted">—</span>
			</td>
			<td className="col-branch">
				<span className="muted">—</span>
			</td>
			<td className="col-git">
				<span className="muted">—</span>
			</td>
			<td className="col-ci">
				<span className="muted">—</span>
			</td>
			<td className="col-working-copy">
				<span className="muted">—</span>
			</td>
		</tr>
	);
}

export function projectRowsFor(repo: DashboardRepository, context: DashboardRenderContext): readonly DashboardProject[] {
	if (!repositoryHasProjectRows(repo) || !(context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()))) {
		return [];
	}
	return repo.report?.projects ?? [];
}

function payloadsForRepository(context: DashboardRenderContext, repoName: string): readonly DashboardSelection[] {
	return selectedPayloads(context.state, context.selected).filter((item) => item.repository === repoName);
}

export function RepositoryDetail({repo}: {readonly repo: DashboardRepository}) {
	const context = useDashboardRenderContext();
	const interaction = useDashboardInteraction();
	const report = repo.report;
	const status = report ? report.status : 'pending';
	const activity = activityLabel(repo, context.activeJobs);
	const capabilities = context.capabilities;
	const eligible = capabilities.applyUpdates ? updateSelections(context.state, capabilities, repo.name) : [];
	const blockers = capabilities.applyUpdates ? updateBlockers(repo, context.activeJobs) : [];
	const repoPayload = payloadsForRepository(context, repo.name);
	const repoCliBlocked = dashboardCliBlockReason(repoPayload) !== '';
	const canRefresh = report ? report.status !== 'skipped' || repo.configuration?.skip?.origin === 'repository' : true;
	const canUpdateRepo = Boolean(
		repo.writable && !repo.busy && gitReady(repo) && report && blockingProblemCount(report) === 0 && eligible.length > 0,
	);
	const canInspect = repo.localPath !== null && repo.localReady && report !== null && report.projects.length > 0 && !repo.busy;
	const meta = [
		report ? report.defaultBranch : '',
		workingCopyLabel(repo),
		...(repo.private ? ['private'] : []),
		...(repo.archived ? ['archived'] : []),
		...(repo.fork ? ['fork'] : []),
		...(report && report.checks !== 'none' ? [`CI ${report.checks}`] : []),
	].filter(Boolean);
	const blockingCount = report ? blockingProblemCount(report) : 0;
	const reviewCount = report
		? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length
		: 0;
	const blockedCount = report ? report.findings.filter((finding) => finding.status === 'blocked').length : 0;
	const compatibleCount = report ? report.findings.filter((finding) => finding.status === 'update').length : 0;
	const readyCount = report && blockingCount === 0 && repo.writable && !repo.busy && gitReady(repo) ? compatibleCount : 0;
	const summaryMetrics = report ? (
		<div className="repo-summary-metrics" aria-label="Repository dependency summary">
			{capabilities.applyUpdates ? (
				<>
					<span>
						<strong>{String(readyCount)}</strong>
						<small>Ready</small>
					</span>
					<span>
						<strong>{String(Math.max(0, compatibleCount - readyCount))}</strong>
						<small>Compatible</small>
					</span>
				</>
			) : (
				<span>
					<strong>{String(compatibleCount)}</strong>
					<small>Compatible updates</small>
				</span>
			)}
			<span>
				<strong>{String(reviewCount)}</strong>
				<small>Review</small>
			</span>
			<span>
				<strong>{String(blockedCount)}</strong>
				<small>Waiting for compatibility</small>
			</span>
			<span>
				<strong>{String(blockingCount)}</strong>
				<small>Problems</small>
			</span>
		</div>
	) : null;
	const readiness = !capabilities.applyUpdates ? null : blockers.length ? (
		<div className="repo-blockers">
			<strong>{compatibleCount > 0 ? 'Automatic updates temporarily unavailable' : 'Automatic updates unavailable'}</strong>
			<ul>
				{blockers.map((blocker, index) => (
					<li key={`${String(index)}:${blocker}`}>{blocker}</li>
				))}
			</ul>
		</div>
	) : eligible.length > 0 ? (
		<div className="repo-ready">
			{String(eligible.length)} compatible update{eligible.length === 1 ? '' : 's'} ready to apply.
		</div>
	) : null;
	const warningKey = `warnings:${repo.name}`;
	const warnings =
		report && report.warnings.length ? (
			<details className="technical" data-detail-key={warningKey}>
				<summary data-detail-key={warningKey}>Metadata warnings ({String(report.warnings.length)})</summary>
				<ul>
					{report.warnings.map((warning, index) => (
						<li key={`${String(index)}:${warning}`}>
							<CopyableValue value={warning} label={`Copy metadata warning ${warning}`} tag="span" />
						</li>
					))}
				</ul>
			</details>
		) : null;
	const cloneUrl = report?.cloneUrl ?? (repo.url ? `${repo.url.replace(/\/$/u, '')}.git` : '');
	const urlLine = repo.url ? (
		<p className="repo-url">
			<span className="muted">GitHub</span> <CopyableUrl url={repo.url} label={`Copy GitHub URL ${repo.url}`} />
		</p>
	) : null;
	const cloneLine = cloneUrl ? (
		<p className="repo-url">
			<span className="muted">Clone URL</span> <CopyableUrl url={cloneUrl} label={`Copy clone URL ${cloneUrl}`} />
		</p>
	) : null;
	const pathLine = repo.localPath ? (
		<p className="repo-path">
			<span className="muted">Working directory</span> <CopyablePath path={repo.localPath} label={`Copy path ${repo.localPath}`} />
		</p>
	) : null;
	const scanDiagnostic =
		capabilities.diagnoseFailedOperation && report && report.status === 'error' ? (
			<button
				type="button"
				data-action="diagnose-repository"
				data-repository={repo.name}
				onClick={() => interaction.diagnoseRepository(repo.name)}
			>
				Copy diagnostic prompt
			</button>
		) : null;
	return (
		<section className="repository-detail" data-repository={repo.name}>
			<div className="repo-detail-head">
				<div className="repo-heading">
					<RepositoryStatus report={report} status={status} activity={activity} busy={repo.busy} />
					<span className="copyable repo-detail-name">
						<strong>{repo.name}</strong>
						<CopyControl value={repo.name} label={`Copy repository name ${repo.name}`} />
					</span>
				</div>
				<span className="repo-counts">{counts(repo)}</span>
			</div>
			<p className="repo-meta muted">{meta.join(' · ')}</p>
			{urlLine}
			{cloneLine}
			{pathLine}
			<div className="repo-toolbar">
				<div className="repo-links">
					{repo.writable ? (
						<span className={`muted${gitReady(repo) ? '' : ' git-warning'}`}>
							{gitReady(repo)
								? repo.localReady
									? 'Local updates enabled'
									: 'Working copy will be created on update'
								: 'Local updates blocked'}
						</span>
					) : (
						<span className="muted">Read-only</span>
					)}
					{repo.scannedAt ? <span className="muted">Scanned {formatTime(repo.scannedAt)}</span> : null}
					{capabilities.refreshRepositories ? (
						<span className="muted" title="Last time package registries were queried for newly published dependency versions">
							Last checked for new releases: {formatTime(repo.releasesCheckedAt)}
						</span>
					) : null}
				</div>
				<div className="repo-actions">
					{scanDiagnostic}
					{capabilities.refreshRepositories ? (
						<button
							type="button"
							data-action="refresh"
							data-repository={repo.name}
							title="Rescan this repository and check package registries for newly published dependency versions"
							disabled={!canRefresh || repo.busy}
							onClick={() => interaction.refreshRepository(repo.name)}
						>
							Check for new releases
						</button>
					) : null}
					{capabilities.applyUpdates ? (
						<button
							type="button"
							className="primary"
							data-action="update-repo"
							data-repository={repo.name}
							disabled={!canUpdateRepo}
							title={canUpdateRepo ? undefined : blockers[0] || 'No eligible automatic updates.'}
							onClick={() => interaction.openUpdateConfirmation(updateSelections(context.state, capabilities, repo.name))}
						>
							Update repository
						</button>
					) : null}
					{capabilities.inspectChanges ? (
						<button
							type="button"
							data-action="changes"
							data-repository={repo.name}
							disabled={!canInspect}
							onClick={() => interaction.showChanges(repo.name)}
						>
							View changes
						</button>
					) : null}
					{capabilities.copyPromptAndCommands ? (
						<>
							<CopyLabeledButton
								value=""
								text="Copy AI prompt"
								label={`Copy AI prompt for selected updates in ${repo.name}`}
								action="copy-repo-ai"
								dataRepository={repo.name}
								disabled={repoPayload.length === 0}
								onCopy={() => promptForPayloads(context, repoPayload)}
							/>
							<CopyLabeledButton
								value=""
								text="Copy CLI commands (--apply: update, commit & push)"
								label={`Copy CLI commands for selected updates in ${repo.name}`}
								title="Copies update --apply commands that update dependencies, commit, and push"
								ariaLabel="Copy CLI commands (--apply: update, commit & push)"
								action="copy-repo-cli"
								dataRepository={repo.name}
								disabled={repoPayload.length === 0 || repoCliBlocked}
								onCopy={() => commandsForPayloads(repoPayload)}
							/>
						</>
					) : null}
				</div>
			</div>
			{summaryMetrics}
			{readiness}
			{report ? <ProblemsSection report={report} repo={repo} capabilities={capabilities} /> : null}
			<ConfigurationSection repo={repo} />
			{report ? <LinkedToggle report={report} /> : null}
			<ProjectSections repo={repo} />
			<ExcludeRules repo={repo} capabilities={capabilities} />
			<DeferRules repo={repo} />
			{warnings}
			<MetadataSection repo={repo} />
		</section>
	);
}

function promptForPayloads(_context: DashboardRenderContext, payload: readonly DashboardSelection[]): string {
	return dashboardPrompt(payload);
}

function commandsForPayloads(payload: readonly DashboardSelection[]): string | null {
	return dashboardCommands(payload);
}

export function RepositoryDetailsPanel({
	repo,
	jobs,
	capabilities,
}: {
	readonly repo: DashboardRepository;
	readonly jobs: readonly DashboardJob[];
	readonly capabilities: DashboardCapabilities;
}) {
	return (
		<>
			<RepositoryOperation repo={repo} jobs={jobs} capabilities={capabilities} />
			<RepositoryDetail repo={repo} />
		</>
	);
}

export function SortHeader({
	label,
	keyName,
	className,
	sortKey,
	direction,
}: {
	readonly label: string;
	readonly keyName: string;
	readonly className: string;
	readonly sortKey: string;
	readonly direction: 'asc' | 'desc';
}) {
	const interaction = useDashboardInteraction();
	const active = sortKey === keyName;
	const ariaSort = active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
	const indicator = active ? (direction === 'asc' ? '↑' : '↓') : '';
	return (
		<th scope="col" className={className || undefined} aria-sort={ariaSort}>
			<button type="button" className="sort-button" data-action="sort" data-sort={keyName} onClick={() => interaction.sortBy(keyName)}>
				{label}
				<span className="sort-indicator" aria-hidden="true">
					{indicator}
				</span>
			</button>
		</th>
	);
}

export function TableHeader({sortKey, direction}: {readonly sortKey: string; readonly direction: 'asc' | 'desc'}) {
	return (
		<tr>
			<th className="select-cell">
				<span className="visually-hidden">Select</span>
			</th>
			<SortHeader label="Repository / Project" keyName="name" className="" sortKey={sortKey} direction={direction} />
			<SortHeader label="Status" keyName="status" className="" sortKey={sortKey} direction={direction} />
			<SortHeader label="Updates" keyName="updates" className="num-cell" sortKey={sortKey} direction={direction} />
			<SortHeader label="Attention" keyName="attention" className="num-cell attention-cell" sortKey={sortKey} direction={direction} />
			<SortHeader label="Release" keyName="release" className="col-release" sortKey={sortKey} direction={direction} />
			<SortHeader label="Branch" keyName="branch" className="col-branch" sortKey={sortKey} direction={direction} />
			<SortHeader label="Git status" keyName="git" className="col-git" sortKey={sortKey} direction={direction} />
			<SortHeader label="CI" keyName="ci" className="col-ci" sortKey={sortKey} direction={direction} />
			<SortHeader label="Working copy" keyName="workingCopy" className="col-working-copy" sortKey={sortKey} direction={direction} />
		</tr>
	);
}

export function suggestedExclusionsFor(repo: DashboardRepository): ReturnType<typeof suggestedExclusions> {
	return repo.report ? suggestedExclusions(repo.report) : [];
}
