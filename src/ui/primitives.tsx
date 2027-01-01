import {createContext, useContext, useEffect, useRef, useState, type ReactNode} from 'react';

export type CopyResult = {
	readonly ok: boolean;
	readonly message: string;
};

type CopyHandler = (text: string) => Promise<CopyResult>;

const CopyContext = createContext<CopyHandler | null>(null);

/** Provides the clipboard implementation to shared React copy controls. */
export function CopyProvider({copy, children}: {readonly copy: CopyHandler; readonly children: ReactNode}) {
	return <CopyContext.Provider value={copy}>{children}</CopyContext.Provider>;
}

export function CopyIcon() {
	return (
		<svg
			className="copy-icon"
			viewBox="0 0 24 24"
			width="14"
			height="14"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="9" y="9" width="11" height="11" rx="2"></rect>
			<path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"></path>
		</svg>
	);
}

export function CheckIcon() {
	return (
		<svg
			className="copy-check"
			viewBox="0 0 24 24"
			width="14"
			height="14"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m5 12 4.5 4.5L19 7"></path>
		</svg>
	);
}

export function ExternalLinkIcon() {
	return (
		<svg
			className="external-link-icon"
			viewBox="0 0 24 24"
			width="13"
			height="13"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M14 4h6v6"></path>
			<path d="m20 4-9 9"></path>
			<path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"></path>
		</svg>
	);
}

export function SearchIcon() {
	return (
		<svg
			className="search-icon"
			viewBox="0 0 24 24"
			width="17"
			height="17"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			aria-hidden="true"
		>
			<circle cx="11" cy="11" r="7"></circle>
			<path d="m20 20-3.5-3.5"></path>
		</svg>
	);
}

export function LockIcon() {
	return (
		<svg
			className="repo-lock-icon"
			viewBox="0 0 24 24"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="5" y="11" width="14" height="10" rx="2"></rect>
			<path d="M8 11V8a4 4 0 0 1 8 0v3"></path>
		</svg>
	);
}

export function BrandMark() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="21"
			height="21"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"></path>
			<path d="m3 12 9 4.5 9-4.5"></path>
			<path d="m3 16.5 9 4.5 9-4.5"></path>
		</svg>
	);
}

type CopyButtonOptions = {
	readonly value?: string;
	readonly label: string;
	readonly onCopy?: () => string | null | undefined;
	readonly action?: string;
	readonly className?: string;
	readonly text?: string;
	readonly title?: string;
	readonly ariaLabel?: string;
	readonly disabled?: boolean;
	readonly id?: string;
	readonly dataJob?: string;
	readonly dataRepository?: string;
	readonly dataPath?: string;
};

function useCopyState() {
	const copy = useContext(CopyContext);
	const [state, setState] = useState<{readonly kind: 'copied' | 'failed'; readonly message: string} | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (timer.current !== null) {
				clearTimeout(timer.current);
			}
		},
		[],
	);
	const run = (text: string): void => {
		if (timer.current !== null) {
			clearTimeout(timer.current);
		}
		const operation = copy ? copy(text) : Promise.resolve({ok: false, message: 'Clipboard is unavailable.'});
		void operation.then((result) => {
			setState({kind: result.ok ? 'copied' : 'failed', message: result.message});
			timer.current = setTimeout(
				() => {
					setState(null);
					timer.current = null;
				},
				result.ok ? 2000 : 5000,
			);
		});
	};
	const className = state === null ? '' : state.kind === 'copied' ? ' copied' : ' copy-failed';
	const feedback =
		state === null ? null : (
			<span className={`copy-feedback${state.kind === 'copied' ? ' visually-hidden' : ' copy-error'}`} role="status" aria-live="polite">
				{state.kind === 'copied' ? 'Copied' : state.message || 'Copy failed'}
			</span>
		);
	return {run, className, feedback};
}

/** Shared icon-only clipboard control for one complete value. */
export function CopyControl({
	value,
	label,
	onCopy,
	action = 'copy-value',
	dataJob,
	dataRepository,
	dataPath,
}: {
	readonly value?: string;
	readonly label: string;
	readonly onCopy?: () => string | null | undefined;
	readonly action?: string;
	readonly dataJob?: string;
	readonly dataRepository?: string;
	readonly dataPath?: string;
}) {
	const {run, className, feedback} = useCopyState();
	return (
		<>
			<button
				type="button"
				className={`copy-control${className}`}
				data-action={action}
				{...(action === 'copy-value' ? {'data-copy-value': value ?? ''} : {})}
				data-copy-label={label}
				title={label}
				aria-label={label}
				{...(dataJob === undefined ? {} : {'data-job': dataJob})}
				{...(dataRepository === undefined ? {} : {'data-repository': dataRepository})}
				{...(dataPath === undefined ? {} : {'data-path': dataPath})}
				onClick={(event) => {
					event.stopPropagation();
					const text = onCopy ? onCopy() : value;
					if (text !== null && text !== undefined) {
						run(text);
					}
				}}
			>
				<CopyIcon />
				<CheckIcon />
			</button>
			{feedback}
		</>
	);
}

/** Shared labeled clipboard button for larger actions. */
export function CopyLabeledButton({
	value,
	text,
	label,
	onCopy,
	action = 'copy-value',
	className = 'copy-button',
	title,
	ariaLabel,
	disabled,
	id,
	dataJob,
	dataRepository,
	dataPath,
}: CopyButtonOptions & {readonly text: string}) {
	const {run, className: stateClass, feedback} = useCopyState();
	return (
		<>
			<button
				type="button"
				className={`${className}${stateClass}`}
				data-action={action}
				{...(action === 'copy-value' ? {'data-copy-value': value ?? ''} : {})}
				{...(id === undefined ? {} : {id})}
				{...(dataJob === undefined ? {} : {'data-job': dataJob})}
				{...(dataRepository === undefined ? {} : {'data-repository': dataRepository})}
				{...(dataPath === undefined ? {} : {'data-path': dataPath})}
				data-copy-label={label}
				title={title ?? label}
				aria-label={ariaLabel ?? label}
				disabled={disabled}
				onClick={(event) => {
					event.stopPropagation();
					const copied = onCopy ? onCopy() : value;
					if (copied !== null && copied !== undefined) {
						run(copied);
					}
				}}
			>
				<CopyIcon />
				<CheckIcon />
				<span>{text}</span>
			</button>
			{feedback}
		</>
	);
}

export function CopyableValue({
	value,
	label,
	tag = 'code',
}: {
	readonly value: string;
	readonly label: string;
	readonly tag?: 'code' | 'span';
}) {
	return (
		<span className="copyable">
			{tag === 'code' ? <code>{value}</code> : <span>{value}</span>}
			<CopyControl value={value} label={label} />
		</span>
	);
}

export function CopyablePath({path, label}: {readonly path: string; readonly label: string}) {
	return (
		<span className="copyable copyable-path">
			<code>{path}</code>
			<CopyControl value={path} label={label} />
		</span>
	);
}

export function CopyableUrl({url, label, display}: {readonly url: string; readonly label: string; readonly display?: string}) {
	return (
		<span className="copyable copyable-url">
			<a href={url} target="_blank" rel="noreferrer">
				{display ?? url}
				<ExternalLinkIcon />
			</a>
			<CopyControl value={url} label={label} />
		</span>
	);
}

export function SelectCheckbox({
	checked,
	indeterminate,
	disabled,
	className,
	ariaLabel,
	title,
	dataRepository,
	dataId,
	onChange,
}: {
	readonly checked: boolean;
	readonly indeterminate?: boolean;
	readonly disabled?: boolean;
	readonly className: string;
	readonly ariaLabel: string;
	readonly title?: string;
	readonly dataRepository: string;
	readonly dataId?: string;
	readonly onChange: (checked: boolean) => void;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (inputRef.current) {
			inputRef.current.indeterminate = Boolean(indeterminate);
		}
	}, [indeterminate]);
	return (
		<input
			ref={inputRef}
			type="checkbox"
			className={className}
			aria-label={ariaLabel}
			{...(title === undefined ? {} : {title})}
			data-repository={dataRepository}
			{...(dataId === undefined ? {} : {'data-id': dataId})}
			checked={checked}
			disabled={disabled}
			onChange={(event) => onChange(event.currentTarget.checked)}
		/>
	);
}

export function CopyableTextarea({value, label}: {readonly value: string; readonly label: string}) {
	return (
		<span className="copyable copyable-multiline">
			<code>{value}</code>
			<CopyControl value={value} label={label} />
		</span>
	);
}
