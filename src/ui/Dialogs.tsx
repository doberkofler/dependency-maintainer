import {Fragment} from 'react';

import {type DashboardRepository, type DashboardState} from '../dashboardTypes.js';
import {suggestedExclusions} from '../browser/model.js';
import {type ConfirmUpdateSelection, type ExclusionPreview} from './context.js';
import {CopyControl, CopyLabeledButton, CopyablePath} from './primitives.js';

export type ExclusionsModal = {
	readonly kind: 'exclusions';
	readonly repository: string;
	readonly manual: string;
	readonly selected: Readonly<Record<string, boolean>>;
	readonly preview: ExclusionPreview | null;
	readonly previewLoading: boolean;
	readonly previewError: string | null;
};

export type DashboardModalState =
	| {readonly kind: 'update'; readonly selections: readonly ConfirmUpdateSelection[]}
	| ExclusionsModal
	| {readonly kind: 'edit-exclude'; readonly repository: string; readonly previousPath: string; readonly value: string}
	| {readonly kind: 'remove-exclude'; readonly repository: string; readonly path: string}
	| {
			readonly kind: 'changes';
			readonly repository: string;
			readonly loading: boolean;
			readonly error: string | null;
			readonly files: readonly string[];
			readonly diff: string;
	  }
	| {readonly kind: 'prompt'; readonly title: string; readonly label: string; readonly text: string};

export function modalTitle(modal: DashboardModalState): string {
	if (modal.kind === 'update') {
		return 'Confirm dependency updates';
	}
	if (modal.kind === 'exclusions') {
		return 'Manage discovery exclusions';
	}
	if (modal.kind === 'edit-exclude') {
		return 'Edit discovery exclusion';
	}
	if (modal.kind === 'remove-exclude') {
		return 'Restore excluded directory';
	}
	if (modal.kind === 'changes') {
		return `Uncommitted changes in ${modal.repository}`;
	}
	return modal.title;
}

export function modalConfirmLabel(modal: DashboardModalState): string {
	if (modal.kind === 'update') {
		const count = modal.selections.filter((item) => item && item.target).length;
		return `Update ${String(count)} dependenc${count === 1 ? 'y' : 'ies'}`;
	}
	if (modal.kind === 'exclusions' || modal.kind === 'edit-exclude') {
		return 'Save and refresh';
	}
	if (modal.kind === 'remove-exclude') {
		return 'Restore and refresh';
	}
	if (modal.kind === 'changes') {
		return '';
	}
	return modal.label;
}

export function modalCancelLabel(modal: DashboardModalState): string {
	return modal.kind === 'changes' ? 'Close' : 'Cancel';
}

export function modalDanger(modal: DashboardModalState): boolean {
	return modal.kind === 'remove-exclude';
}

export function modalHasConfirm(modal: DashboardModalState): boolean {
	return modal.kind !== 'changes';
}

export function UpdateConfirmationBody({
	state,
	selections,
}: {
	readonly state: DashboardState | null;
	readonly selections: readonly ConfirmUpdateSelection[];
}) {
	const verifications = new Map<string, {repository: string; project: string; branch: string; command: string; warning: string}>();
	const valid = selections.filter((item) => item && item.target);
	return (
		<>
			<p>
				Dependency-maintainer will rescan each selected repository, update the selected dependency files in the local working copy, and run
				the displayed verification. Only verified changes are committed as <code>chore(deps): update dependencies</code> and pushed to each
				repository’s current branch. A failed update leaves the working copy as it was at the failure for manual recovery; if a push fails
				after a verified commit, that commit remains local for retry.
			</p>
			<ul className="update-preview">
				{valid.map((item, index) => {
					const repo = state?.repositories.find((candidate) => candidate.name === item.repository);
					const finding = repo?.report?.findings.find((candidate) => candidate.id === item.id);
					const pkg = finding ? finding.package : item.id;
					const from = finding ? finding.current || finding.declared : '?';
					const replacement = finding ? finding.replacement || item.target : item.target;
					if (repo && finding) {
						const key = `${repo.name}|${finding.project}`;
						if (!verifications.has(key)) {
							const project = repo.report?.projects.find((entry) => entry.path === finding.project);
							verifications.set(key, {
								repository: repo.name,
								project: finding.project,
								branch: repo.git?.branch ?? repo.report?.defaultBranch ?? '',
								command: project?.verify?.length ? project.verify.join(' ') : 'Not configured',
								warning: project?.verifyWarning ?? '',
							});
						}
					}
					return (
						<li key={`${item.repository}:${item.id}:${String(index)}`}>
							<strong>{repo ? repo.name : item.repository}</strong> · {pkg}: <code>{from}</code> → <code>{item.target}</code>
							{replacement && replacement !== item.target ? <span className="muted"> (declaration {replacement})</span> : null}
						</li>
					);
				})}
			</ul>
			<p>Verification and push destination:</p>
			<ul className="update-preview">
				{[...verifications.values()].map((entry) => (
					<li key={`${entry.repository}:${entry.project}`}>
						<strong>{entry.repository}</strong>
						{entry.project !== '.' ? ` · ${entry.project}` : ''}
						{entry.branch ? (
							<>
								{' '}
								· branch <code>{entry.branch}</code>
							</>
						) : null}
						: <code>{entry.command}</code>
						{entry.warning ? <span className="muted"> ({entry.warning})</span> : null}
					</li>
				))}
			</ul>
		</>
	);
}

function ExclusionsBody({
	modal,
	state,
	onUpdate,
	onPreview,
}: {
	readonly modal: ExclusionsModal;
	readonly state: DashboardState | null;
	readonly onUpdate: (modal: DashboardModalState) => void;
	readonly onPreview: (modal: ExclusionsModal) => void;
}) {
	const repo = state?.repositories.find((candidate) => candidate.name === modal.repository);
	const rules = repo?.excludeRules || [];
	const suggestions = repo?.report ? suggestedExclusions(repo.report) : [];
	const previewVisible = modal.preview !== null || modal.previewLoading || modal.previewError !== null;
	return (
		<>
			<p>
				Excluded directories are skipped only during dependency discovery in <strong>{modal.repository}</strong>. They remain in the
				checkout and are still available during verification and staging.
			</p>
			<h4>Configured repository exclusions</h4>
			{rules.length ? (
				rules.map((rule) => (
					<div key={rule} className="exclusion-rule-row">
						<code>{rule}</code>
						<button
							type="button"
							data-action="edit-exclude"
							data-repository={modal.repository}
							data-path={rule}
							onClick={() => onUpdate({kind: 'edit-exclude', repository: modal.repository, previousPath: rule, value: rule})}
						>
							Edit
						</button>
						<button
							type="button"
							data-action="remove-exclude"
							data-repository={modal.repository}
							data-path={rule}
							onClick={() => onUpdate({kind: 'remove-exclude', repository: modal.repository, path: rule})}
						>
							Restore
						</button>
					</div>
				))
			) : (
				<p className="muted">No repository-specific exclusions are configured.</p>
			)}
			<h4>Suggested exclusions</h4>
			{suggestions.length ? (
				<div className="exclusion-list">
					{suggestions.map((suggestion) => {
						const already = rules.some((rule) => suggestion.path === rule || suggestion.path.startsWith(`${rule}/`));
						const checked = already || modal.selected[suggestion.path] === true;
						return (
							<label key={suggestion.path} className="exclusion-option">
								<input
									type="checkbox"
									data-exclusion-suggestion={true}
									value={suggestion.path}
									checked={checked}
									disabled={already}
									onChange={(event) => {
										onUpdate({
											...modal,
											selected: {...modal.selected, [suggestion.path]: event.currentTarget.checked},
										});
									}}
								/>
								<span>
									<code>{suggestion.path}</code> · {String(suggestion.count)} problem
									{suggestion.count === 1 ? '' : 's'}
									<small>{suggestion.reasons.join(' · ')}</small>
								</span>
							</label>
						);
					})}
				</div>
			) : (
				<p className="muted">No suggested exclusions. This diagnostic cannot be resolved by excluding a directory.</p>
			)}
			<label htmlFor="exclude-paths">Additional relative directory paths (one per line)</label>
			<textarea
				id="exclude-paths"
				autoComplete="off"
				value={modal.manual}
				onChange={(event) => onUpdate({...modal, manual: event.currentTarget.value})}
			></textarea>
			<p className="muted">Paths are relative to the repository root. Glob characters are not accepted here.</p>
			<div className="repo-actions">
				<button type="button" data-action="preview-exclusions" data-repository={modal.repository} onClick={() => onPreview(modal)}>
					Preview impact
				</button>
			</div>
			<div id="exclude-preview" className="exclusion-preview" hidden={!previewVisible}>
				{modal.previewLoading ? (
					<p className="muted">Calculating discovery impact…</p>
				) : modal.previewError !== null ? (
					<p className="modal-error">{modal.previewError}</p>
				) : modal.preview ? (
					<>
						<strong>Projected impact</strong>
						<dl>
							<dt>Managed projects</dt>
							<dd>
								{String(modal.preview.current.projects)} → {String(modal.preview.projected.projects)}
							</dd>
							<dt>Blocking problems</dt>
							<dd>
								{String(modal.preview.current.problems)} → {String(modal.preview.projected.problems)}
							</dd>
							<dt>Projects outside discovery</dt>
							<dd>
								{modal.preview.removedProjects.length
									? modal.preview.removedProjects.map((path, index) => (
											<Fragment key={`${path}:${String(index)}`}>
												{index > 0 ? ' ' : null}
												<code>{path}</code>
											</Fragment>
										))
									: 'None'}
							</dd>
							<dt>Remaining problems</dt>
							<dd>
								{modal.preview.remainingProblems.length ? (
									<ul>
										{modal.preview.remainingProblems.map((problem, index) => (
											<li key={`${problem.project}:${String(index)}`}>
												<code>{problem.project}</code>: {problem.message}
											</li>
										))}
									</ul>
								) : (
									'None'
								)}
							</dd>
						</dl>
					</>
				) : null}
			</div>
		</>
	);
}

function ChangesBody({modal}: {readonly modal: Extract<DashboardModalState, {readonly kind: 'changes'}>}) {
	if (modal.loading) {
		return <p className="muted">Loading…</p>;
	}
	if (modal.error !== null) {
		return <p className="modal-error">{modal.error}</p>;
	}
	if (!modal.diff.trim()) {
		return <p className="muted">No uncommitted manifest or lockfile changes compared with HEAD.</p>;
	}
	return (
		<>
			{modal.files.length ? (
				<p className="muted">
					Changed project files:{' '}
					{modal.files.map((file, index) => (
						<Fragment key={`${file}:${String(index)}`}>
							{index > 0 ? ' ' : null}
							<CopyablePath path={file} label={`Copy changed filename ${file}`} />
						</Fragment>
					))}
					<CopyControl value={modal.files.join('\n')} label="Copy changed filenames" />
				</p>
			) : null}
			<div className="operation-log-toolbar">
				<CopyLabeledButton value={modal.diff} text="Copy diff" label="Copy complete diff" />
			</div>
			<pre>{modal.diff}</pre>
		</>
	);
}

export function ModalBody({
	modal,
	state,
	onUpdate,
	onPreview,
}: {
	readonly modal: DashboardModalState;
	readonly state: DashboardState | null;
	readonly onUpdate: (modal: DashboardModalState) => void;
	readonly onPreview: (modal: ExclusionsModal) => void;
}) {
	if (modal.kind === 'update') {
		return <UpdateConfirmationBody state={state} selections={modal.selections} />;
	}
	if (modal.kind === 'exclusions') {
		return <ExclusionsBody modal={modal} state={state} onUpdate={onUpdate} onPreview={onPreview} />;
	}
	if (modal.kind === 'edit-exclude') {
		return (
			<>
				<p>
					Change the repository-specific exclusion <code>{modal.previousPath}</code>.
				</p>
				<label htmlFor="exclude-path">Relative directory path inside the repository</label>
				<input
					type="text"
					id="exclude-path"
					value={modal.value}
					autoComplete="off"
					onChange={(event) => onUpdate({...modal, value: event.currentTarget.value})}
				/>
			</>
		);
	}
	if (modal.kind === 'remove-exclude') {
		return (
			<p>
				Remove the exclusion <code>{modal.path}</code> and rediscover projects under it in <strong>{modal.repository}</strong>?
			</p>
		);
	}
	if (modal.kind === 'changes') {
		return <ChangesBody modal={modal} />;
	}
	return (
		<>
			<p className="muted">
				Review this locally generated prompt before sharing. Secrets and credentials are redacted. Nothing is submitted automatically.
			</p>
			<label htmlFor="diagnostic-prompt-preview">{modal.label}</label>
			<textarea id="diagnostic-prompt-preview" className="prompt-preview" rows={18} readOnly value={modal.text}></textarea>
		</>
	);
}

export function modalExclusionPaths(modal: ExclusionsModal): readonly string[] {
	const paths: string[] = [];
	for (const [path, selected] of Object.entries(modal.selected)) {
		if (selected) {
			paths.push(path);
		}
	}
	for (const line of modal.manual.split('\n')) {
		const value = line.trim();
		if (value) {
			paths.push(value);
		}
	}
	return [...new Set(paths)];
}

export function repositoryForModal(state: DashboardState | null, repository: string): DashboardRepository | undefined {
	return state?.repositories.find((candidate) => candidate.name === repository);
}
