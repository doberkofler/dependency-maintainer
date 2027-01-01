import {Fragment, type ReactNode} from 'react';

import {dashboardCliBlockReason, type DashboardSelection} from '../dashboardModel.js';
import {type DashboardCapabilities, type DashboardProblem, type DashboardReport, type DashboardRepository} from '../dashboardTypes.js';
import {blockingProblems, formatTime, problemSeverity, suggestedExclusionPath} from '../browser/model.js';
import {useDashboardInteraction} from './context.js';
import {CopyControl, CopyLabeledButton, CopyablePath, CopyableUrl, CopyableValue} from './primitives.js';

function originLabel(origin: string): string {
	if (origin === 'fleet-override') {
		return 'Fleet override';
	}
	if (origin === 'repository') {
		return 'Repository';
	}
	if (origin === 'system') {
		return 'System';
	}
	if (origin === 'default') {
		return 'Default';
	}
	return 'Global';
}

function problemCause(message: string): string {
	const firstLine = (message || '').split('\n')[0] ?? '';
	return firstLine.replace(/^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*: /i, '') || firstLine;
}

function ProblemGroup({
	repo,
	problems,
	open,
	kind,
	capabilities,
}: {
	readonly repo: DashboardRepository;
	readonly problems: readonly DashboardProblem[];
	readonly open: boolean;
	readonly kind: 'blocking' | 'info';
	readonly capabilities: DashboardCapabilities;
}) {
	const interaction = useDashboardInteraction();
	const groups = new Map<string, DashboardProblem[]>();
	for (const problem of problems) {
		const cause = problemCause(problem.message);
		groups.set(cause, [...(groups.get(cause) ?? []), problem]);
	}
	return (
		<>
			{[...groups].map(([cause, entries], index) => {
				const detailKey = `problem:${repo.name}:${kind}:${String(index)}`;
				return (
					<details key={detailKey} className="problem-group" data-detail-key={detailKey} {...(open ? {open: true} : {})}>
						<summary data-detail-key={detailKey}>
							<strong>{cause}</strong> · {String(entries.length)} location{entries.length === 1 ? '' : 's'}
						</summary>
						<ul>
							{entries.map((problem, entryIndex) => {
								const firstLine = (problem.message || '').split('\n')[0] || '';
								const match = /^((?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*): /i.exec(firstLine);
								const prefix = match ? (match[1] ?? '') : '';
								const suggestion = problem.suggestion ? (
									<p className="diagnostic-suggestion">
										<span className="copyable">
											{problem.suggestion}
											<CopyControl value={problem.suggestion} label={`Copy suggested resolution: ${problem.suggestion}`} />
										</span>
									</p>
								) : null;
								const exclude =
									capabilities.manageExclusions && problem.project !== '.' ? (
										<>
											{' '}
											<button
												type="button"
												data-action="exclude"
												data-repository={repo.name}
												data-path={suggestedExclusionPath(problem.project)}
												onClick={() => interaction.openExclude(repo.name, suggestedExclusionPath(problem.project))}
											>
												Review exclusion…
											</button>
										</>
									) : null;
								const diagnostics = capabilities.copyAnyValue ? (
									<span className="problem-copy">
										<CopyControl value={problem.message} label={`Copy complete error message for ${problem.code}`} />
										<CopyControl value={problem.code} label={`Copy diagnostic code ${problem.code}`} />
										<CopyControl value={problem.project} label={`Copy affected path ${problem.project}`} />
									</span>
								) : null;
								return (
									<li key={`${problem.code}:${problem.project}:${String(entryIndex)}`}>
										<div>
											{prefix ? (
												<>
													<code>{prefix}</code> in <code>{problem.project}</code>
												</>
											) : (
												<code>{problem.project}</code>
											)}
											{diagnostics}
											{exclude}
										</div>
										{suggestion}
									</li>
								);
							})}
						</ul>
					</details>
				);
			})}
		</>
	);
}

export function ProblemsSection({
	report,
	repo,
	capabilities,
}: {
	readonly report: DashboardReport;
	readonly repo: DashboardRepository;
	readonly capabilities: DashboardCapabilities;
}) {
	const interaction = useDashboardInteraction();
	const blocking = blockingProblems(report);
	const informational = (report.problems || []).filter((problem) => problemSeverity(problem) === 'info');
	const blockingHtml = blocking.length ? (
		<section className="problems">
			<div className="problem-heading">
				<h4>
					Scan incomplete ({String(blocking.length)} blocking diagnostic{blocking.length === 1 ? '' : 's'})
				</h4>
				{capabilities.manageExclusions ? (
					<button
						type="button"
						data-action="manage-exclusions"
						data-repository={repo.name}
						onClick={() => interaction.manageExclusions(repo.name, '')}
					>
						Manage exclusions
					</button>
				) : null}
			</div>
			<p className="muted">
				Automatic updates are unavailable until these issues are resolved. Review each issue
				{capabilities.manageExclusions ? ', then exclude only unrelated fixture, template, or generated directories.' : '.'}
			</p>
			<ProblemGroup repo={repo} problems={blocking} open={blocking.length <= 8} kind="blocking" capabilities={capabilities} />
		</section>
	) : null;
	const infoKey = `discovery:${repo.name}`;
	const infoHtml = informational.length ? (
		<details className="technical discovery-notes" data-detail-key={infoKey}>
			<summary data-detail-key={infoKey}>Discovery notes ({String(informational.length)})</summary>
			<ProblemGroup repo={repo} problems={informational} open={false} kind="info" capabilities={capabilities} />
		</details>
	) : null;
	return (
		<>
			{blockingHtml}
			{infoHtml}
		</>
	);
}

export function ExcludeRules({repo, capabilities}: {readonly repo: DashboardRepository; readonly capabilities: DashboardCapabilities}) {
	const interaction = useDashboardInteraction();
	const configured = repo.configuration?.excludes ?? [];
	const localRules = configured.filter((entry) => entry.origin === 'repository').map((entry) => entry.pattern);
	const originByRule = new Map<string, string>();
	for (const entry of configured) {
		originByRule.set(entry.pattern, entry.origin);
	}
	const rules = [
		...new Set([
			...(repo.excludeRules || []),
			...configured.filter((entry) => entry.origin === 'fleet-override').map((entry) => entry.pattern),
		]),
	];
	const globalRules = [
		...new Set([
			...(repo.globalExcludeRules || []),
			...configured.filter((entry) => entry.origin === 'global').map((entry) => entry.pattern),
		]),
	];
	const localHtml = localRules.length ? (
		<ul>
			{localRules.map((rule) => (
				<li key={rule}>
					<CopyableValue value={rule} label={`Copy exclusion pattern ${rule}`} /> <span className="scope-badge">Repository config</span>
				</li>
			))}
		</ul>
	) : null;
	if (!capabilities.manageExclusions && rules.length === 0 && globalRules.length === 0 && localRules.length === 0) {
		return null;
	}
	const repoHtml = rules.length ? (
		<ul>
			{rules.map((rule) => {
				const origin = originByRule.get(rule);
				const badge = origin === undefined ? 'Repository' : originLabel(origin);
				return (
					<li key={rule}>
						<CopyableValue value={rule} label={`Copy exclusion pattern ${rule}`} /> <span className="scope-badge">{badge}</span>{' '}
						{capabilities.manageExclusions ? (
							<>
								<button
									type="button"
									data-action="edit-exclude"
									data-repository={repo.name}
									data-path={rule}
									onClick={() => interaction.editExclude(repo.name, rule)}
								>
									Edit
								</button>{' '}
								<button
									type="button"
									data-action="remove-exclude"
									data-repository={repo.name}
									data-path={rule}
									onClick={() => interaction.removeExclude(repo.name, rule)}
								>
									Restore
								</button>
							</>
						) : null}
					</li>
				);
			})}
		</ul>
	) : capabilities.manageExclusions ? (
		<p className="muted">No fleet repository-specific exclusions.</p>
	) : null;
	const globalHtml = globalRules.length ? (
		<p className="muted">
			Global rules from the fleet scan configuration:{' '}
			{globalRules.map((rule, index) => (
				<Fragment key={rule}>
					{index > 0 ? ' ' : null}
					<CopyableValue value={rule} label={`Copy global exclusion pattern ${rule}`} />
				</Fragment>
			))}
			.
		</p>
	) : null;
	return (
		<section className="exclude-rules">
			<div className="problem-heading">
				<div>
					<strong>Exclusions</strong>
					<p className="muted">Excluded directories stay in the checkout and remain available during verification.</p>
				</div>
				{capabilities.manageExclusions ? (
					<button
						type="button"
						data-action="manage-exclusions"
						data-repository={repo.name}
						onClick={() => interaction.manageExclusions(repo.name, '')}
					>
						Manage exclusions
					</button>
				) : null}
			</div>
			{localHtml}
			{repoHtml}
			{globalHtml}
		</section>
	);
}

export function ConfigurationSection({repo}: {readonly repo: DashboardRepository}) {
	const configuration = repo.configuration;
	if (!configuration) {
		return null;
	}
	const rows: ReactNode[] = [
		<Fragment key="local-config">
			<dt>Repository config</dt>
			<dd>
				{configuration.localConfig ? (
					<CopyablePath path={configuration.localConfig} label={`Copy repository configuration path ${configuration.localConfig}`} />
				) : (
					'Not present'
				)}
			</dd>
		</Fragment>,
	];
	if (configuration.description) {
		rows.push(
			<Fragment key="description">
				<dt>Description</dt>
				<dd>
					<CopyableValue value={configuration.description} label="Copy repository description" tag="span" />
				</dd>
			</Fragment>,
		);
	}
	if (configuration.skip) {
		rows.push(
			<Fragment key="skip">
				<dt>Skipped</dt>
				<dd>
					{configuration.skip.reason} <span className="scope-badge">{originLabel(configuration.skip.origin)}</span>
				</dd>
			</Fragment>,
		);
	}
	rows.push(
		<Fragment key="discovery">
			<dt>Discovery</dt>
			<dd>
				<CopyableValue value={configuration.discovery.value.mode} label={`Copy discovery mode ${configuration.discovery.value.mode}`} />{' '}
				<span className="scope-badge">{originLabel(configuration.discovery.origin)}</span>
			</dd>
		</Fragment>,
	);
	const verify = configuration.verify.command ? configuration.verify.command.join(' ') : '';
	rows.push(
		<Fragment key="verification">
			<dt>Verification</dt>
			<dd>
				{verify ? <CopyableValue value={verify} label={`Copy verification command ${verify}`} /> : 'Not configured'}{' '}
				<span className="scope-badge">{originLabel(configuration.verify.origin)}</span>
				{configuration.verifyIgnored ? (
					<p className="muted">
						Repository verification commands are ignored until <code>repositories.trustRepositoryConfig</code> is enabled.
					</p>
				) : null}
			</dd>
		</Fragment>,
	);
	if (configuration.verifyByProject.length) {
		const projects = configuration.verifyByProject.map((entry, index) => {
			const command = entry.command.join(' ');
			return (
				<Fragment key={`${entry.project}:${String(index)}`}>
					{index > 0 ? <br /> : null}
					<CopyableValue value={entry.project} label={`Copy verification project path ${entry.project}`} />:{' '}
					<CopyableValue value={command} label={`Copy project verification command ${command}`} />{' '}
					<span className="scope-badge">{originLabel(entry.origin)}</span>
				</Fragment>
			);
		});
		rows.push(
			<Fragment key="project-verification">
				<dt>Project verification</dt>
				<dd>{projects}</dd>
			</Fragment>,
		);
	}
	if (configuration.defers.length) {
		const defers = configuration.defers.map((entry, index) => {
			const text = `${entry.rule.package}${entry.rule.project ? ` in ${entry.rule.project}` : ''} to ${entry.rule.to}: ${entry.rule.reason}`;
			return (
				<Fragment key={`${entry.rule.package}:${String(index)}`}>
					{index > 0 ? <br /> : null}
					<CopyableValue value={entry.rule.package} label={`Copy deferred package ${entry.rule.package}`} />
					{entry.rule.project ? (
						<>
							{' '}
							in <CopyableValue value={entry.rule.project} label={`Copy deferred project ${entry.rule.project}`} />
						</>
					) : null}{' '}
					to <CopyableValue value={entry.rule.to} label={`Copy defer target ${entry.rule.to}`} />: {entry.rule.reason}{' '}
					<span className="scope-badge">{originLabel(entry.origin)}</span>
					<CopyControl value={text} label={`Copy defer rule ${text}`} />
				</Fragment>
			);
		});
		rows.push(
			<Fragment key="deferrals">
				<dt>Deferrals</dt>
				<dd>{defers}</dd>
			</Fragment>,
		);
	}
	if ((configuration.acknowledgements || []).length) {
		const acknowledgements = configuration.acknowledgements.map((entry, index) => {
			const text = `${entry.rule.package}${entry.rule.project ? ` in ${entry.rule.project}` : ''} declared as ${entry.rule.declared}: ${entry.rule.reason}`;
			return (
				<Fragment key={`${entry.rule.package}:${String(index)}`}>
					{index > 0 ? <br /> : null}
					<CopyableValue value={entry.rule.package} label={`Copy acknowledged package ${entry.rule.package}`} />
					{entry.rule.project ? (
						<>
							{' '}
							in <CopyableValue value={entry.rule.project} label={`Copy acknowledged project ${entry.rule.project}`} />
						</>
					) : null}{' '}
					declared as <CopyableValue value={entry.rule.declared} label={`Copy acknowledged declaration ${entry.rule.declared}`} />:{' '}
					{entry.rule.reason} <span className="scope-badge">{originLabel(entry.origin)}</span>
					<CopyControl value={text} label={`Copy acknowledgement rule ${text}`} />
				</Fragment>
			);
		});
		rows.push(
			<Fragment key="acknowledgements">
				<dt>Acknowledgements</dt>
				<dd>{acknowledgements}</dd>
			</Fragment>,
		);
	}
	const snippet = JSON.stringify(configuration, null, 2);
	const detailKey = `configuration:${repo.name}`;
	return (
		<details className="technical repository-configuration" data-detail-key={detailKey}>
			<summary data-detail-key={detailKey}>Effective configuration</summary>
			<div className="configuration-toolbar">
				<CopyLabeledButton value={snippet} text="Copy configuration snippet" label="Copy effective configuration snippet" />
			</div>
			<dl>{rows}</dl>
		</details>
	);
}

export function DeferRules({repo}: {readonly repo: DashboardRepository}) {
	const localRules = repo.configuration ? repo.configuration.defers.filter((entry) => entry.origin === 'repository') : [];
	if (repo.deferRules.length === 0 && localRules.length === 0) {
		return null;
	}
	return (
		<section className="defer-rules">
			<strong>Persistent defer rules</strong>
			<ul>
				{localRules.map((entry, index) => {
					const text = `${entry.rule.package}${entry.rule.project ? ` in ${entry.rule.project}` : ''} deferred to ${entry.rule.to}: ${entry.rule.reason}`;
					return (
						<li key={`configured:${entry.rule.package}:${String(index)}`}>
							<CopyableValue value={entry.rule.package} label={`Copy deferred package ${entry.rule.package}`} />
							{entry.rule.project ? (
								<>
									{' '}
									in <CopyableValue value={entry.rule.project} label={`Copy deferred project ${entry.rule.project}`} />
								</>
							) : null}{' '}
							deferred to <CopyableValue value={entry.rule.to} label={`Copy defer target ${entry.rule.to}`} />: {entry.rule.reason}{' '}
							<span className="scope-badge">Repository config</span>
							<CopyControl value={text} label={`Copy defer rule ${text}`} />
						</li>
					);
				})}
				{repo.deferRules.map((rule, index) => {
					const text = `${rule.package}${rule.project ? ` in ${rule.project}` : ''} deferred to ${rule.to}: ${rule.reason}`;
					return (
						<li key={`rule:${rule.package}:${String(index)}`}>
							<CopyableValue value={rule.package} label={`Copy deferred package ${rule.package}`} />
							{rule.project ? (
								<>
									{' '}
									in <CopyableValue value={rule.project} label={`Copy deferred project ${rule.project}`} />
								</>
							) : null}{' '}
							deferred to <CopyableValue value={rule.to} label={`Copy defer target ${rule.to}`} />: {rule.reason}
							<CopyControl value={text} label={`Copy defer rule ${text}`} />
						</li>
					);
				})}
			</ul>
		</section>
	);
}

export function MetadataSection({repo}: {readonly repo: DashboardRepository}) {
	const report = repo.report;
	if (!report) {
		return null;
	}
	const branch = repo.git?.branch || report.defaultBranch;
	const rows: ReactNode[] = [
		<Fragment key="branch">
			<dt>Branch</dt>
			<dd>
				<CopyableValue value={branch} label={`Copy branch ${branch}`} />
			</dd>
		</Fragment>,
		...(repo.git?.upstream
			? [
					<Fragment key="upstream">
						<dt>Upstream</dt>
						<dd>
							<CopyableValue value={repo.git.upstream} label={`Copy upstream ${repo.git.upstream}`} />
						</dd>
					</Fragment>,
				]
			: []),
		...(report.commit
			? [
					<Fragment key="commit">
						<dt>Commit</dt>
						<dd>
							<CopyableValue value={report.commit} label={`Copy commit SHA ${report.commit}`} />
						</dd>
					</Fragment>,
				]
			: []),
		<Fragment key="push">
			<dt>Last push</dt>
			<dd>{formatTime(report.pushedAt)}</dd>
		</Fragment>,
		<Fragment key="checks">
			<dt>Checks</dt>
			<dd>{report.checks}</dd>
		</Fragment>,
	];
	if (report.latestRelease) {
		const commits = report.latestRelease.commitsSince;
		const count =
			commits === null || commits === undefined || commits === 0 ? null : (
				<>
					{' ('}
					{report.latestRelease.compareUrl ? (
						<CopyableUrl
							url={report.latestRelease.compareUrl}
							label={`Copy compare URL ${report.latestRelease.compareUrl}`}
							display={`${String(commits)} ${commits === 1 ? 'commit' : 'commits'} since`}
						/>
					) : (
						`${String(commits)} ${commits === 1 ? 'commit' : 'commits'} since`
					)}
					{')'}
				</>
			);
		rows.push(
			<Fragment key="release">
				<dt>Latest release</dt>
				<dd>
					<CopyableValue value={report.latestRelease.tag} label={`Copy release tag ${report.latestRelease.tag}`} />{' '}
					<CopyableUrl url={report.latestRelease.url} label={`Copy release URL ${report.latestRelease.url}`} />
					{count}
				</dd>
			</Fragment>,
		);
		if (report.latestRelease.compareUrl && (commits === null || commits === undefined || commits === 0)) {
			rows.push(
				<Fragment key="compare-url">
					<dt>Compare URL</dt>
					<dd>
						<CopyableUrl url={report.latestRelease.compareUrl} label={`Copy compare URL ${report.latestRelease.compareUrl}`} />
					</dd>
				</Fragment>,
			);
		}
	}
	if (report.deployment) {
		const deployment = `${report.deployment.environment}: ${report.deployment.state} (${formatTime(report.deployment.createdAt)})`;
		rows.push(
			<Fragment key="deployment">
				<dt>Deployment</dt>
				<dd>
					<CopyableValue value={deployment} label={`Copy deployment ${deployment}`} tag="span" />
				</dd>
			</Fragment>,
		);
	}
	const detailKey = `metadata:${repo.name}`;
	return (
		<details className="technical" data-detail-key={detailKey}>
			<summary data-detail-key={detailKey}>Repository metadata</summary>
			<dl>{rows}</dl>
		</details>
	);
}

export function cliBlockedReasonForRepository(repoName: string, payloads: readonly DashboardSelection[]): string {
	const repoPayload = payloads.filter((item) => item.repository === repoName);
	return dashboardCliBlockReason(repoPayload);
}
