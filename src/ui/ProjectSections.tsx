import {Fragment, type ReactNode} from 'react';

import {findingDetailRows, findingLabels, isSelectableFinding, projectLockfile, sectionLabels, versionSummary} from '../dashboardModel.js';
import {type DashboardFinding, type DashboardProject, type DashboardReport, type DashboardRepository} from '../dashboardTypes.js';
import {blockingProblemCount, gitReady, projectProblemsFor, updateBlockers} from '../browser/model.js';
import {selectionKey, selectableFindings, type SelectedFinding} from '../browser/selection.js';
import {useDashboardInteraction, useDashboardRenderContext} from './context.js';
import {CopyablePath, CopyableValue, SelectCheckbox} from './primitives.js';

function localJoin(root: string | null | undefined, relative: string): string {
	if (!root) {
		return relative;
	}
	if (relative === '.' || relative === '') {
		return root;
	}
	return `${root.replace(/[\\/]+$/u, '')}/${relative.replace(/^[\\/]+/u, '')}`;
}

export function VerificationLine({project, repo}: {readonly project: DashboardProject | undefined; readonly repo: DashboardRepository}) {
	if (!project || project.status === 'unsupported') {
		return null;
	}
	const command = project.verify && project.verify.length ? project.verify.join(' ') : '';
	const source =
		project.verifySource === 'verify'
			? 'auto-detected from verify script'
			: project.verifySource === 'ci'
				? 'fallback auto-detected from ci script'
				: project.verifySource === 'configured'
					? 'configured explicitly'
					: '';
	const workingDirectory = localJoin(repo.localPath, project.path);
	const warning = project.verifyWarning ? (
		<>
			{' · '}
			<CopyableValue value={project.verifyWarning} label={`Copy verification warning ${project.verifyWarning}`} tag="span" />
		</>
	) : command ? null : (
		' · Add a "verify" script or configure verification to enable automatic updates.'
	);
	return (
		<div className={`verification${project.verifyWarning || !command ? ' warn' : ''}`}>
			{command ? (
				<>
					Verification: <CopyableValue value={command} label={`Copy verification command ${command}`} />
				</>
			) : (
				'Verification: not configured'
			)}
			{repo.localPath ? (
				<>
					{source ? ` · ${source}` : ''} · Working directory{' '}
					<CopyablePath path={workingDirectory} label={`Copy verification working directory ${workingDirectory}`} />
				</>
			) : source ? (
				` · ${source}`
			) : null}
			{warning}
		</div>
	);
}

function FindingRow({repo, finding}: {readonly repo: DashboardRepository; readonly finding: DashboardFinding}) {
	const context = useDashboardRenderContext();
	const interaction = useDashboardInteraction();
	const report = repo.report;
	if (!report) {
		return null;
	}
	const capabilities = context.capabilities;
	const selectable = isSelectableFinding(finding) && gitReady(repo);
	const key = selectionKey(repo.name, finding.id, finding.target || null);
	const checked = context.selected.has(key);
	const findingSelectableDetails = selectable;
	const versionsHtml = versionSummary(finding);
	const details = findingDetailRows(finding);
	const detailKey = `finding:${repo.name}:${finding.id}`;
	const detailHtml = (
		<details className="technical" data-detail-key={detailKey}>
			<summary data-detail-key={detailKey}>Details</summary>
			<dl>
				{details.map((row, index) => {
					const label = `Copy ${row[0].toLowerCase()} ${row[1]}`;
					return (
						<Fragment key={`${row[0]}:${String(index)}`}>
							<dt>{row[0]}</dt>
							<dd>{row[1] === '—' ? <code>—</code> : <CopyableValue value={row[1]} label={label} />}</dd>
						</Fragment>
					);
				})}
			</dl>
		</details>
	);
	const actions: ReactNode[] = [];
	const canUpdate = Boolean(
		capabilities.applyUpdates &&
		finding.status === 'update' &&
		repo.writable &&
		!repo.busy &&
		gitReady(repo) &&
		blockingProblemCount(report) === 0 &&
		finding.target,
	);
	let rowBlocker = '';
	if (capabilities.applyUpdates && finding.status === 'update' && !canUpdate) {
		const blockers = updateBlockersFor(repo, context.activeJobs);
		rowBlocker = blockers[0] || 'Automatic update is not available.';
		actions.push(
			<button key="disabled-update" type="button" disabled title={rowBlocker}>
				Update
			</button>,
		);
	} else if (canUpdate && finding.target) {
		actions.push(
			<button
				key="update"
				type="button"
				className="primary"
				data-action="update-one"
				data-repository={repo.name}
				data-id={finding.id}
				data-target={finding.target}
				onClick={() => interaction.updateOne(repo.name, finding.id, finding.target ?? '')}
			>
				Update
			</button>,
		);
	}
	const action =
		finding.status === 'update'
			? capabilities.applyUpdates
				? canUpdate
					? 'Ready'
					: 'Compatible'
				: findingLabels.update || 'Update'
			: findingLabels[finding.status] || finding.status;
	const showRowBlocker = capabilities.applyUpdates && rowBlocker && blockingProblemCount(report) === 0;
	return (
		<tr>
			<td className="select-cell">
				{findingSelectableDetails ? (
					<label className="select-box">
						<SelectCheckbox
							className="update-select"
							ariaLabel={`Select ${finding.package} in ${repo.name}`}
							dataRepository={repo.name}
							dataId={finding.id}
							checked={checked}
							onChange={(value) => interaction.selectFinding(repo, finding, value)}
						/>
						<span className="visually-hidden">Select</span>
					</label>
				) : (
					<span className="not-selectable">—</span>
				)}
			</td>
			<th scope="row" className="package-cell">
				<CopyableValue value={finding.package} label={`Copy package name ${finding.package}`} />
				<small>{sectionLabels[finding.section] || finding.section}</small>
			</th>
			<td className="versions-cell" dangerouslySetInnerHTML={{__html: versionsHtml}} />
			<td className="action-cell">
				<span className={`action action-${finding.status}`}>{action}</span>
				<p className="reason">{finding.reason}</p>
				{showRowBlocker ? <p className="row-blocker">{rowBlocker}</p> : null}
				{actions.length ? <div className="row-actions">{actions}</div> : null}
				{detailHtml}
			</td>
		</tr>
	);
}

type ActiveJobs = Parameters<typeof updateBlockers>[1];

function updateBlockersFor(repo: DashboardRepository, activeJobs: ActiveJobs): readonly string[] {
	return updateBlockers(repo, activeJobs);
}

export function LinkedToggle({report}: {readonly report: DashboardReport}) {
	const context = useDashboardRenderContext();
	const interaction = useDashboardInteraction();
	const linkedCount = report.findings.filter((finding) => finding.status === 'linked').length;
	if (linkedCount === 0) {
		return null;
	}
	return (
		<label className="toggle-label linked-toggle">
			<input
				type="checkbox"
				className="show-linked-toggle"
				checked={context.showLinked}
				onChange={(event) => interaction.setShowLinked(event.currentTarget.checked)}
			/>{' '}
			<span>Show linked dependencies ({String(linkedCount)})</span>
		</label>
	);
}

function ProjectPaths({
	repo,
	project,
	unsupported,
}: {
	readonly repo: DashboardRepository;
	readonly project: DashboardProject;
	readonly unsupported: boolean;
}) {
	if (unsupported) {
		return null;
	}
	const absolute = localJoin(repo.localPath, project.path);
	const lockfile = projectLockfile(project);
	const rows: ReactNode[] = [
		<Fragment key="relative">
			<dt>Relative path</dt>
			<dd>
				<CopyablePath path={project.path} label={`Copy project relative path ${project.path}`} />
			</dd>
		</Fragment>,
		...(repo.localPath
			? [
					<Fragment key="absolute">
						<dt>Absolute path</dt>
						<dd>
							<CopyablePath path={absolute} label={`Copy project absolute path ${absolute}`} />
						</dd>
					</Fragment>,
				]
			: []),
		<Fragment key="manifest">
			<dt>Manifest path</dt>
			<dd>
				<CopyablePath path={localJoin(absolute, 'package.json')} label={`Copy manifest path ${localJoin(absolute, 'package.json')}`} />
			</dd>
		</Fragment>,
		lockfile ? (
			<Fragment key="lockfile">
				<dt>Lockfile path</dt>
				<dd>
					<CopyablePath path={lockfile} label={`Copy lockfile path ${lockfile}`} />
					{repo.localPath ? (
						<>
							{' '}
							<span className="muted">
								(
								<CopyablePath
									path={localJoin(repo.localPath, lockfile)}
									label={`Copy absolute lockfile path ${localJoin(repo.localPath, lockfile)}`}
								/>
								)
							</span>
						</>
					) : null}
				</dd>
			</Fragment>
		) : (
			<Fragment key="lockfile">
				<dt>Lockfile path</dt>
				<dd>Not detected</dd>
			</Fragment>
		),
	];
	const detailKey = `project-paths:${repo.name}:${project.path}`;
	return (
		<details className="technical project-paths" data-detail-key={detailKey}>
			<summary data-detail-key={detailKey}>Project paths</summary>
			<dl>{rows}</dl>
		</details>
	);
}

export function ProjectSections({repo}: {readonly repo: DashboardRepository}) {
	const context = useDashboardRenderContext();
	const interaction = useDashboardInteraction();
	const report = repo.report;
	if (!report) {
		return null;
	}
	const groups = new Map<string, DashboardFinding[]>();
	for (const project of report.projects) {
		groups.set(project.path, []);
	}
	for (const finding of report.findings) {
		const group = groups.get(finding.project) ?? [];
		group.push(finding);
		groups.set(finding.project, group);
	}
	if (groups.size === 0) {
		return <p className="muted">No projects were discovered.</p>;
	}
	const showHeadings = groups.size > 1;
	const selectable = selectableFindings(repo, context.capabilities);
	return (
		<>
			{[...groups].map(([path, allFindings]) => {
				const hiddenLinked = context.showLinked ? 0 : allFindings.filter((finding) => finding.status === 'linked').length;
				const findings = context.showLinked ? allFindings : allFindings.filter((finding) => finding.status !== 'linked');
				if (allFindings.length > 0 && findings.length === 0) {
					return null;
				}
				const project = report.projects.find((entry) => entry.path === path);
				const unsupported = project?.status === 'unsupported';
				const problems = project ? projectProblemsFor(report, project) : [];
				const details: string[] = [];
				if (project) {
					if (project.workspace !== null && project.workspace !== undefined) {
						details.push(`workspace root ${project.workspace}`);
					}
					details.push(
						project.lockfile
							? project.workspace === '.'
								? project.lockfile
								: `${project.workspace || path}/${project.lockfile}`
							: unsupported
								? 'not scanned'
								: 'no lockfile',
					);
				}
				const heading = path === '.' ? 'Root project' : path;
				const linkedNote = hiddenLinked > 0 ? ` · ${String(hiddenLinked)} linked hidden` : '';
				const manager = project?.manager ?? 'no manager';
				const summary = (
					<>
						<span className="muted">{`${manager} · ${details.join(' · ')}`}</span>
						{linkedNote ? <span className="muted">{linkedNote}</span> : null}
						{unsupported ? null : <VerificationLine project={project} repo={repo} />}
					</>
				);
				const projectPaths = project ? <ProjectPaths repo={repo} project={project} unsupported={unsupported} /> : null;
				const header = showHeadings ? (
					<header className="project-header">
						<div>
							<h4>
								<CopyableValue value={heading} label={`Copy project path ${path}`} />
							</h4>
							{summary}
							{projectPaths}
						</div>
					</header>
				) : (
					<div className="project-meta">
						{summary}
						{projectPaths}
					</div>
				);
				const repoSelectable = selectableFindings(repo, context.capabilities);
				const repoSelected = repoSelectable.filter((entry) =>
					context.selected.has(selectionKey(repo.name, entry.id, entry.target || null)),
				).length;
				const selector =
					selectable.length > 0 ? (
						<label className="select-box" title="Select repository">
							<SelectCheckbox
								className="repo-select"
								ariaLabel={`Select updates in ${repo.name}`}
								dataRepository={repo.name}
								checked={repoSelectable.length > 0 && repoSelected === repoSelectable.length}
								indeterminate={repoSelected > 0 && repoSelected < repoSelectable.length}
								onChange={(value) => interaction.selectRepository(repo, value)}
							/>
							<span className="visually-hidden">Select repository</span>
						</label>
					) : (
						<span className="visually-hidden">Select</span>
					);
				return (
					<section className="project" data-project={path} key={path}>
						{header}
						<div className="table-scroll">
							<table className="outdated">
								<thead>
									<tr>
										<th className="select-cell">{selector}</th>
										<th>Package</th>
										<th>Versions</th>
										<th>Action</th>
									</tr>
								</thead>
								<tbody>
									{findings.length ? (
										findings.map((finding) => <FindingRow key={finding.id} repo={repo} finding={finding} />)
									) : (
										<tr>
											<td colSpan={4} className="muted">
												{unsupported
													? `Not scanned: ${problems[0]?.message ?? 'No supported npm or pnpm configuration.'}`
													: 'No outdated dependencies.'}
											</td>
										</tr>
									)}
								</tbody>
							</table>
						</div>
					</section>
				);
			})}
		</>
	);
}

export function workingCopyLabel(repo: DashboardRepository): string {
	if (!repo.localPath) {
		return 'No working copy available';
	}
	if (repo.localKind === 'managed') {
		return repo.localReady ? 'Managed working copy' : 'Managed working copy (created on update)';
	}
	if (repo.localKind === 'duplicate') {
		return 'Duplicate local working copies';
	}
	if (repo.localKind === 'discovered') {
		return 'Discovered working copy';
	}
	if (repo.localKind === 'configured' && !repo.localReady) {
		return 'Configured working copy missing';
	}
	return 'Local path';
}

export type {SelectedFinding};
