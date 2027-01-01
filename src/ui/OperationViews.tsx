import {Fragment} from 'react';

import {failureStageLabel} from '../dashboardDiagnostics.js';
import {jobStatusLabels} from '../dashboardModel.js';
import {type DashboardCapabilities, type DashboardJob, type DashboardJobFailure, type DashboardRepository} from '../dashboardTypes.js';
import {repositoryOperationLogs} from '../browser/model.js';
import {formatElapsed, formatEta} from './format.js';
import {useDashboardInteraction} from './context.js';
import {CopyControl, CopyLabeledButton, CopyIcon, CopyablePath, CopyableValue} from './primitives.js';

function jobFailures(job: DashboardJob): readonly DashboardJobFailure[] {
	const failures = job.failures;
	if (failures && failures.length > 0) {
		return failures;
	}
	return job.result?.failures ?? [];
}

function FailureWorkingCopy({
	failure,
	jobId,
	repoName,
}: {
	readonly failure: DashboardJobFailure;
	readonly jobId: string;
	readonly repoName: string;
}) {
	const workingCopy = failure.workingCopy;
	if (!workingCopy) {
		return null;
	}
	const files = workingCopy.files ?? [];
	const diff = workingCopy.diff ?? '';
	const git = workingCopy.git;
	const recovery: string[] = [];
	if (git) {
		if (git.staged + git.modified + git.untracked > 0) {
			recovery.push(
				`Working copy remains modified at the failure point (${String(git.staged)} staged, ${String(git.modified)} modified, ${String(git.untracked)} untracked).`,
			);
		}
		if (git.ahead > 0) {
			recovery.push(`${String(git.ahead)} unpushed commit${git.ahead === 1 ? '' : 's'} remain relative to ${git.upstream ?? 'upstream'}.`);
		}
		if (git.summary) {
			recovery.push(git.summary);
		}
	}
	const key = `failure-changes:${repoName}:${jobId}`;
	return (
		<details className="technical failure-changes" data-detail-key={key}>
			<summary data-detail-key={key}>Working copy changes</summary>
			{recovery.length ? <p className="failure-recovery">{recovery.join(' ')}</p> : null}
			{files.length ? (
				<ul className="failure-files">
					{files.map((file) => (
						<li key={file}>
							<CopyablePath path={file} label={`Copy changed filename ${file}`} />
						</li>
					))}
				</ul>
			) : (
				<p className="muted">No uncommitted manifest or lockfile changes were detected.</p>
			)}
			{diff.trim() ? (
				<>
					<div className="operation-log-toolbar">
						<CopyLabeledButton value={diff} text="Copy diff" label="Copy complete working-copy diff" />
					</div>
					<pre>{diff}</pre>
					{workingCopy.diffTruncated ? (
						<p className="muted">Diff truncated for display; inspect the repository for complete changes.</p>
					) : null}
				</>
			) : null}
		</details>
	);
}

function JobFailure({
	failure,
	job,
	repoName,
	capabilities,
}: {
	readonly failure: DashboardJobFailure;
	readonly job: DashboardJob;
	readonly repoName: string;
	readonly capabilities?: DashboardCapabilities | undefined;
}) {
	const interaction = useDashboardInteraction();
	const stage = failureStageLabel(failure.stage ?? 'unknown');
	const firstLine = String(failure.message || '').split('\n')[0] ?? '';
	const detail = String(failure.message || '')
		.split('\n')
		.slice(1)
		.join('\n')
		.trim();
	const commandDetails =
		failure.failedCommand || (failure.exitCode !== null && failure.exitCode !== undefined) ? (
			<dl className="failure-command">
				{failure.failedCommand ? (
					<>
						<dt>Failed command</dt>
						<dd>
							<CopyableValue value={failure.failedCommand} label={`Copy failed command ${failure.failedCommand}`} />
						</dd>
					</>
				) : null}
				{failure.exitCode !== null && failure.exitCode !== undefined ? (
					<>
						<dt>Exit code</dt>
						<dd>
							<CopyableValue value={String(failure.exitCode)} label={`Copy exit code ${String(failure.exitCode)}`} />
						</dd>
					</>
				) : null}
			</dl>
		) : null;
	return (
		<li className="operation-failure">
			<div className="failure-head">
				<strong>{job.kind === 'update' ? 'Update failed' : 'Operation failed'}</strong>
				<span className="status status-failed">{stage}</span>
			</div>
			<div className="failure-message">
				{firstLine}
				{detail ? <pre>{detail}</pre> : null}
			</div>
			{commandDetails}
			{capabilities?.diagnoseFailedOperation ? (
				<div className="failure-actions">
					<button
						type="button"
						className="copy-button"
						data-action="diagnose-failure"
						data-job={job.id}
						data-repository={repoName}
						title={`Preview and copy the redacted diagnostic prompt for ${repoName}`}
						aria-label={`Copy diagnostic prompt for ${repoName}`}
						onClick={() => interaction.diagnoseFailure(job.id, repoName)}
					>
						<CopyIcon />
						<span>Copy diagnostic prompt</span>
					</button>
					<CopyLabeledButton value={failure.message || stage} text="Copy error" label={`Copy complete error for ${repoName}`} />
				</div>
			) : null}
			<FailureWorkingCopy failure={failure} jobId={job.id} repoName={repoName} />
		</li>
	);
}

export function RepositoryOperation({
	repo,
	jobs,
	capabilities,
}: {
	readonly repo: DashboardRepository;
	readonly jobs: readonly DashboardJob[];
	readonly capabilities?: DashboardCapabilities;
}) {
	const interaction = useDashboardInteraction();
	const job = jobs.find(
		(candidate) =>
			candidate.repositoryNames.includes(repo.name) && !(candidate.kind === 'refresh' && candidate.label === 'Initial refresh'),
	);
	if (!job) {
		return null;
	}
	const active = job.status === 'queued' || job.status === 'running';
	const allFailures = jobFailures(job);
	const failures = allFailures.filter((failure) => failure.repository === repo.name);
	const changedFiles = job.result ? job.result.changedFiles.filter((file) => file.repository === repo.name) : [];
	const logs = repositoryOperationLogs(job, repo.name);
	const progress = active ? (
		<progress
			max={String(Math.max(1, job.progress.total))}
			value={String(Math.min(job.progress.completed, Math.max(1, job.progress.total)))}
			aria-label="Repository operation progress"
		/>
	) : null;
	const changedHtml = changedFiles.length ? (
		<p className="repo-operation-changed">
			Changed:{' '}
			{changedFiles.map((file, index) => (
				<Fragment key={file.path}>
					{index > 0 ? ' ' : null}
					<CopyablePath path={file.path} label={`Copy changed filename ${file.path}`} />
				</Fragment>
			))}
			<CopyControl value={changedFiles.map((file) => file.path).join('\n')} label="Copy changed filenames" />
		</p>
	) : null;
	const logKey = `logs:${repo.name}:${job.id}`;
	const logsHtml = logs.length ? (
		<details className="technical" data-detail-key={logKey}>
			<summary data-detail-key={logKey}>Operation logs ({String(logs.length)})</summary>
			<div className="operation-log-toolbar">
				<CopyLabeledButton
					value={logs.join('\n')}
					text="Copy logs"
					label="Copy complete repository logs"
					action="copy-logs"
					dataJob={job.id}
					dataRepository={repo.name}
				/>
			</div>
			<pre>{logs.join('\n')}</pre>
			{allFailures.some((failure) => failure.repository === repo.name && failure.logsTruncated) ? (
				<p className="muted">Logs are truncated; unavailable earlier lines are not shown.</p>
			) : null}
		</details>
	) : null;
	const liveOutput = job.kind === 'update' && active ? logs.slice(-10) : [];
	const liveOutputHtml = liveOutput.length ? (
		<>
			<div className="operation-log-toolbar">
				<CopyLabeledButton value={liveOutput.join('\n')} text="Copy output" label="Copy live command output" />
			</div>
			<pre className="operation-output" aria-label="Live command output">
				{liveOutput.join('\n')}
			</pre>
		</>
	) : null;
	return (
		<section className={`repository-operation operation-${job.status}`} aria-label="Repository operation">
			<div className="repo-operation-head">
				<span className={`status status-${job.status}`}>{jobStatusLabels[job.status] || job.status}</span>
				<strong>{job.label}</strong>
				<div className="repo-operation-actions">
					{capabilities?.diagnoseFailedOperation && allFailures.length > 1 ? (
						<button
							type="button"
							className="copy-button"
							data-action="diagnose-all-failures"
							data-job={job.id}
							title="Preview and copy diagnostic prompts for all failed repositories"
							aria-label="Copy all failure prompts"
							onClick={() => interaction.diagnoseFailure(job.id)}
						>
							<CopyIcon />
							<span>Copy all failure prompts</span>
						</button>
					) : null}
					{active ? (
						<button
							type="button"
							className="danger"
							data-action="cancel-job"
							data-job={job.id}
							onClick={() => interaction.cancelJob(job.id)}
						>
							Cancel
						</button>
					) : job.status === 'failed' || job.status === 'cancelled' ? (
						<button type="button" data-action="retry-job" data-job={job.id} onClick={() => interaction.retryJob(job.id)}>
							Retry
						</button>
					) : null}
				</div>
			</div>
			{progress}
			{liveOutputHtml}
			<p className="repo-operation-message">{job.message || jobStatusLabels[job.status] || job.status}</p>
			{failures.length ? (
				<ul className="repo-operation-failures">
					{failures.map((failure, index) => (
						<JobFailure
							key={`${String(index)}:${failure.message}`}
							failure={failure}
							job={job}
							repoName={repo.name}
							capabilities={capabilities}
						/>
					))}
				</ul>
			) : null}
			{changedHtml}
			{logsHtml}
		</section>
	);
}

export function OperationProgress({jobs, now}: {readonly jobs: readonly DashboardJob[]; readonly now: number}) {
	const interaction = useDashboardInteraction();
	return (
		<>
			{jobs.map((job) => {
				const total = Math.max(1, job.progress.total || job.repositoryNames.length || 1);
				const completed = job.progress.completed || 0;
				const percent = Math.min(100, Math.round((completed / total) * 100));
				const activeNames = job.progress.active || [];
				const started = Date.parse(job.startedAt || job.createdAt) || now;
				const elapsed = now - started;
				const liveOutput = job.kind === 'update' && Array.isArray(job.logs) ? job.logs.slice(-10) : [];
				const detailKey = `operation:${job.id}`;
				return (
					<div className="operation-row" key={job.id}>
						<div className="operation-head">
							<div className="operation-title">
								<strong>{job.label}</strong>
								<span className={`status status-${job.status}`}>{jobStatusLabels[job.status] || job.status}</span>
							</div>
							<progress max={String(total)} value={String(Math.min(completed, total))} aria-label={`${job.label} progress`} />
							<div className="operation-meta">
								<span className="muted">
									{String(completed)} / {String(total)} repositories · {String(percent)}%
								</span>
								<span className="muted">
									Elapsed{' '}
									<span className="elapsed" data-started={String(started)}>
										{formatElapsed(elapsed)}
									</span>
								</span>
								<span className="muted">
									ETA{' '}
									<span className="eta" data-started={String(started)} data-completed={String(completed)} data-total={String(total)}>
										{formatEta(elapsed, completed, total)}
									</span>
								</span>
							</div>
							<button
								type="button"
								className="danger"
								data-action="cancel-job"
								data-job={job.id}
								onClick={() => interaction.cancelJob(job.id)}
							>
								Cancel
							</button>
						</div>
						<details className="operation-details" data-detail-key={detailKey}>
							<summary data-detail-key={detailKey}>Details</summary>
							{liveOutput.length ? (
								<>
									<div className="operation-log-toolbar">
										<CopyLabeledButton value={liveOutput.join('\n')} text="Copy output" label="Copy live operation output" />
									</div>
									<pre className="operation-output" aria-label="Live command output">
										{liveOutput.join('\n')}
									</pre>
								</>
							) : (
								<p>
									{activeNames.length && job.kind === 'refresh'
										? `Currently scanning: ${activeNames.join(', ')}`
										: job.message || jobStatusLabels[job.status] || job.status}
								</p>
							)}
						</details>
					</div>
				);
			})}
		</>
	);
}
