# dependency-maintainer

Find outdated npm and pnpm dependencies across a checkout. Generate CI reports or batch exact updates, verify them in a temporary copy, and apply the verified manifest and lockfile changes.

It can also inventory every repository of a GitHub account, scan each one in a disposable checkout, email a single HTML digest for the whole fleet, and run an interactive local web dashboard that refreshes repositories and applies verified updates to mapped local working copies.

## Run

Requires Node.js 26+, npm or pnpm on `PATH` for the projects you manage, and macOS or Linux.

```sh
git clone https://github.com/doberkofler/dependency-maintainer.git
cd dependency-maintainer
pnpm install --frozen-lockfile
pnpm build
npm link
```

In the checkout you want to maintain:

```sh
dependency-maintainer discover
dependency-maintainer check --json --html reports/dependencies.html > dependency-report.json
dependency-maintainer explain '.:devDependencies:typescript'
dependency-maintainer update --all
dependency-maintainer update --all --project apps/web --apply
dependency-maintainer update '.:devDependencies:typescript' '.:devDependencies:eslint' --apply
```

The scan root defaults to the current directory; use `--root` to scan elsewhere. `--project` selects a manifest directory relative to that root, using `.` for the root itself. JSON includes stable finding IDs and separate scan problems. The HTML report opens directly in a browser as an interactive dashboard for selecting updates and copying an AI prompt or local CLI commands. Schedule `check` in your CI system and retain the generated reports as artifacts. `--default-minimum-release-age <minutes>` sets the pnpm release-age fallback for `check`, `explain`, `update`, and `fleet check`.

`--defer <package[@range]>` defers matching updates for one run and can be repeated. A bare name defers every update of that package; `typescript@7` defers the 7.x line while an eligible older release can still be selected. Use `check --json` or `explain <id>` to confirm the result:

```sh
dependency-maintainer check --defer 'typescript@7'
dependency-maintainer fleet check --mail --defer 'typescript@7' --defer 'eslint'
```

To keep the decision across runs, put the same rule in the configuration with a reason.

### Fleet digest

If you're signed in to GitHub CLI (`gh auth login`), run these commands from the built `dependency-maintainer` checkout without a configuration file or an exported token:

```sh
node dist/cli.js fleet inventory
node dist/cli.js fleet check
```

Open `report.html` in a browser. It is an interactive dashboard with repository and dependency counts, search, and a filter for repositories requiring attention. Expand a repository to select individual updates or the whole repository, then copy a consolidated AI prompt or update commands for the selected compatible findings. Repository-level copy buttons act on the current selection within that repository. CLI commands are generated for compatible updates with an `Update` action; manual-review findings require an AI prompt instead. Project headings appear only for multi-project repositories; single-project repositories hide the redundant heading. Email delivery keeps the compact inline-styled digest.

Each `fleet check` replaces `report.html` in the current working directory, even when `--root` points elsewhere. Keep the report private if it contains private repository details. Repositories without a local working copy are cloned into a temporary directory under `.dependency-maintainer/checkouts` and that directory is removed after the scan. Working copies are resolved from `localPaths`, then from matching Git remotes found under `discoveryRoots` (the home directory by default), and otherwise default to a managed workspace under `.dependency-maintainer/workspaces/<owner>/<repository>`. Copied commands create a pending managed workspace with `git clone` before updating.

Use `--no-html` for terminal output only. `--json` and `--mail` also skip the default file. Add `--html <path>` to either option to save a local copy. For example, `fleet check --json --html reports/digest.html` writes JSON to stdout and saves the HTML report at the specified path.

Run `node dist/cli.js fleet check --open` to open the saved report with macOS `open` or Linux `xdg-open`. You can also use `--open` with `check --html <path>` and `fleet check --html <path>`. Opening requires a local file and is skipped in CI or when stdout or stderr is redirected. A launcher failure prints a warning and preserves the report and scan exit code.

The CLI prints the absolute report path as a clickable file link in terminals that support OSC 8. CI, redirected output, and `TERM=dumb` receive a plain path.

During interactive `fleet check`, a live progress bar on stderr tracks active repositories, elapsed time, and which checkouts or dependency checks are running. When the scan finishes, the terminal result contains only the elapsed status, scan errors grouped by cause, and aligned repository and dependency totals. Full findings, affected repositories, and diagnostics stay in the HTML report. Progress goes to stderr, so `--json` keeps stdout machine-readable. With `--no-html`, terminal errors include repository names and problem details instead of grouping by cause. Set `NO_COLOR=1` to disable color or `TERM=dumb` for plain messages without live updates. CI and redirected runs omit progress entirely.

### Interactive dashboard

Start the local web server from the built checkout:

```sh
node dist/cli.js fleet serve --open
node dist/cli.js fleet serve --root ../fleet-config --port 8080 --owner doberkofler
```

The server binds only to `127.0.0.1`, prints its URL, and starts scanning every selected repository immediately. Results arrive incrementally while the page is open through server-sent events. The dashboard supports:

- A compact single-line repository table showing status, update, review, problem, branch, CI, and working-copy columns with a sticky header when the table fits and contained horizontal scrolling when it does not. The header shows the owner, connection state, direct refresh actions, and a Fleet details popover containing paths, configuration, and timestamps. Repositories with only compatibility-blocked or deferred findings are reported as **Up to date** and do not require attention; their findings remain visible in details as **Waiting for compatibility** or **Deferred**. Skipped and unsupported repositories are hidden by default with a count and a toggle to show them; selecting either status explicitly in the status filter reveals them automatically and the toggle preference is remembered in the browser. Repositories with multiple or nested projects list each project as an indented, searchable row, including clean and unsupported manifests. Project rows start collapsed and expand automatically when searching, with a toggle to show or hide them. The status column also shows the exact Git blocker when a checkout has uncommitted changes, unpushed or incoming commits, a detached HEAD, no upstream, or is not a Git checkout; a blocked Git checkout cannot be selected or updated until it is resolved. Opening a repository shows its full details in a slide-over pane, including when dependency releases were last checked.
- Rescanning changed repositories, checking all repositories for new releases, or refreshing one repository. **Rescan changed inputs** skips repositories whose commit, dependency inputs, and scan configuration have not changed since their last successful scan; repositories without a local working copy compare their last scanned commit with the remote default branch. Initial scans and explicit **Check all for new releases** reload the GitHub repository list before rescanning, so newly created repositories appear and repositories deleted from GitHub disappear; a failed listing leaves the current list unchanged, and persisted configuration, defer and exclusion rules, and local working copies are never removed. Individual repository refreshes perform a full scan.
- Updating all eligible dependencies, one repository, a repository selection, or an individual dependency, with progress and failures shown directly in the open repository pane.
- Selecting updates at fleet, repository, and dependency level, including manual-review items for AI prompts, selecting only CLI-compatible updates, and copying consolidated or repository-scoped prompts and commands. Copied CLI commands always use `--apply`; the button label and copied command header state that running them updates, commits, and pushes. Selection actions move to a compact bottom bar while active, with warnings available on demand.
- A persistent top progress panel showing completed repositories, active scans, elapsed time, ETA, and cancellation. Completed repositories become available immediately during a fleet refresh.
- Repository summaries that separate ready, compatible, review, waiting-for-compatibility, and problem counts, with clear finding labels and a single repository-level explanation instead of repeating scan warnings on every dependency row.
- Exclusions management with suggested directories derived from discovery diagnostics, batch add, edit, restore, preview of affected projects and remaining problems, and read-only display of global exclusion rules.
- Clear disabled-update reasons, including missing verification, in-progress operations, read-only checkouts, Git readiness blockers, scan problems, and review-only findings.
- Confirmation with targets and the verification command before updates start, live progress, repository-level logs, and retrying failed or cancelled operations.
- Viewing uncommitted manifest and lockfile changes relative to `HEAD` for an existing working copy.
- Persisting repository-specific directory exclusions in `dependency-maintainer.fleet.json` and showing configured defer rules without adding or removing them interactively. Scan diagnostics are structured by code, severity, message, and suggested action, grouped above the dependency tables, and can be managed with impact previews from the dashboard.
- Verification discovery: `verify` is preferred, `ci` is used as a warned fallback, and missing verification is shown explicitly.
- Hiding linked local dependencies by default in repository details, with a toggle to display them; workspace packages are still scanned as projects in their own right.
- Filtering by repository status and text, with repositories always sorted alphabetically by name.

Working copies are resolved in this order: an explicit `localPaths` entry, a single Git checkout whose origin remote matches under `discoveryRoots`, or a managed workspace under `.dependency-maintainer/workspaces/<owner>/<repository>`. Multiple auto-discovered checkouts with the same remote are reported as a blocking duplicate instead of selecting one arbitrarily. Discovery searches recursively from the home directory by default and runs for each fleet run and before each dashboard refresh or update operation. Hidden directories, dependency and build output directories, platform data directories, symlinks, and inaccessible directories are skipped. Existing local working copies are used without pulling, resetting, or discarding local changes, and updates never create a managed workspace when a local copy exists. A managed workspace is created on demand only when no local checkout exists. It is removed after a scan when its worktree is clean and all commits are reachable from the remote default branch; dirty or unpushed work is retained and reported. A stale managed workspace beside a canonical local checkout is handled the same way and blocks updates while it retains unique work. Configured checkouts that are missing are reported and disabled. Refreshing a repository scans its current working directory when one exists, otherwise it uses a disposable clone. The dashboard shows whether a working copy was configured, discovered, managed, or duplicated. Because **Rescan changed inputs** compares repository inputs, it does not discover new dependency releases when the repository itself is unchanged; use **Check all for new releases** for that.

Each update requires a clean Git working copy synchronized with its upstream branch. Scans inspect that readiness so the dashboard shows the exact blocker before an update is attempted; the server also rejects selections against the recorded readiness, and the updater revalidates the checkout immediately before applying changes. The update rescans the local repository, rejects stale selections, updates manifests and lockfiles in place, installs dependencies, and runs verification. Repositories succeed or fail independently. A successful update commits the dependency files with `chore(deps): update dependencies`, pushes the commit, and refreshes the repository afterward. A failed update keeps the working copy as it was when the failure occurred for manual recovery; no rollback is attempted. If the push fails after a verified commit, the commit remains local for retry. The dashboard never opens pull requests. A managed workspace that retains dirty or unpushed work is reported until it is reconciled, then removed on a later scan. Active operations and repository feedback remain available during the current server session without a completed-operation history section, and Ctrl+C stops running work and shuts the server down.

- `fleet inventory` lists repositories owned by the signed-in account, including private repositories the token can read. GitHub is the source of truth, so a repository that was never cloned locally is still reported.
- Both commands accept `--owner <login>` to select another user or organization. This overrides `owner` in the fleet configuration. For another user's personal account, GitHub lists public repositories only.
- `fleet check` clones each selected repository into a temporary checkout, scans its npm/pnpm lockfiles, removes the checkout, and renders one digest. Repositories without an npm/pnpm project, forks, and archived repositories stay visible with a status instead of disappearing.
- For each repository the digest includes the checked commit, latest release, latest check-run result, latest deployment state, outdated dependencies, and scan problems. Metadata lookups are best effort and appear as warnings rather than hiding the dependency result.
- `--mail` sends the digest itself as the HTML email body. No attachment, tracker, or remote image is added. SMTP settings come from the environment (see below).
- `fleet check` exits `2` when any selected repository has scan problems, after it has written and mailed the report.

Exit codes are the same for both modes.

| Exit code     | Meaning                                                       |
| ------------- | ------------------------------------------------------------- |
| `0`           | Complete, including when updates are available                |
| `1`           | Command, configuration, or verification failed                |
| `2`           | Incomplete discovery or scan; `check` still generates reports |
| `130` / `143` | Interrupted / terminated                                      |

## Configure

Place `dependency-maintainer.config.json` at the scan root, or pass `--config <path>`. The file is optional for discovery and reporting. Verification is required for a project to qualify for automatic updates.

```json
{
	"description": "Projects maintained by this repository.",
	"skip": {"reason": "Configuration and benchmark fixtures only."},
	"exclude": ["examples/legacy", "fixtures/**"],
	"discovery": {
		"mode": "auto",
		"respectGitignore": true,
		"includeNestedRepositories": false
	},
	"verify": ["npm", "test"],
	"verifyByProject": {
		"apps/web": ["pnpm", "verify"],
		".": ["pnpm", "run", "ci"]
	},
	"defer": [{"package": "typescript", "to": ">=6", "reason": "Wait for plugin compatibility."}],
	"acknowledge": [
		{
			"package": "xlsx",
			"declared": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz",
			"reason": "SheetJS is intentionally installed from its official CDN."
		}
	]
}
```

- `description` documents the repository's maintenance context.
- `skip` excludes the repository from fleet scans and requires a non-empty `reason`. Standalone commands continue to scan the current checkout.
- `exclude` matches relative directory globs; a matching directory and its descendants are skipped during discovery.
- `discovery.mode` selects how projects are discovered. `auto` (default) uses Git-aware filesystem discovery, `workspace` limits discovery to the root and declared workspace members, and `recursive` restores the broad filesystem walk without Git-ignore filtering.
- `discovery.respectGitignore` defaults to `true` in `auto` and `workspace` modes. Git-ignored project directories are skipped with an informational diagnostic, while tracked and newly created non-ignored projects remain discoverable.
- `discovery.includeNestedRepositories` defaults to `false`. Nested Git checkouts and worktrees are then skipped with an informational diagnostic instead of being scanned as independent projects. Informational diagnostics never block updates.
- Diagnostics include a stable `code`, `severity`, `message`, and `suggestion`. Errors block automatic updates until resolved; informational entries are shown separately as discovery notes.
- `verify` gives the default command as an argument array. `verifyByProject` overrides it by **lockfile owner**, so a workspace test runs once from the workspace root even when updating a single member. When neither is configured, the lockfile owner’s `scripts.verify` is detected automatically; otherwise `scripts.ci` is used with a warning recommending a `verify` script. Missing both leaves automatic updates in review.
- A `defer` rule matches a package and target SemVer range; add `project` to restrict it to a relative manifest directory. An eligible lower target can still be selected. `--defer` adds the same rule for a single run, with the reason `Deferred by --defer.`
- An `acknowledge` rule permanently accepts an intentionally unsupported declaration. It matches the exact package name and declaration string, and optionally a relative `project` directory; changing the declaration requires a new review. The finding stays visible as `acknowledged` with its reason but does not mark the repository as `Needs review` or count as outdated.
- Findings blocked by peer dependency conflicts remain visible as **Waiting for compatibility** with the blocking package and range, but do not count as review or place the repository in **Needs attention**. A repository whose only findings are waiting for compatibility is reported as `Up to date`.
- Deferred findings remain visible in the details as **Deferred**, but do not count as review or place the repository in **Needs attention**. A repository whose only findings are deferred is reported as `Up to date`.
- A repository whose only findings are acknowledged unsupported declarations is reported as `Up to date`, while those findings remain visible with their acknowledgement reasons.
- A `workspace:`, `file:`, `link:`, or `portal:` declaration is reported as `linked`, since it points at a local package rather than a registry release. Links never require review.

### Repository-local configuration

Each repository may contain an optional `dependency-maintainer.config.json`. Fleet scans read it from the repository checkout and layer it between the shared fleet `scan` settings and `repositories.scanOverrides`. List settings (`exclude`, `defer`, and `acknowledge`) append across layers, `discovery` and `verify` replace lower layers, and `verifyByProject` merges per project. A local `description` and `skip.reason` are shown in the dashboard. Changes to the file trigger changed refreshes, including when a skip is added or removed.

Repository-defined `verify` and `verifyByProject` commands are ignored during fleet scans unless `repositories.trustRepositoryConfig` is explicitly enabled in the fleet configuration. The dashboard reports ignored repository commands and shows the effective value and origin for discovery, verification, exclusions, deferrals, acknowledgements, and skip decisions.

### Fleet configuration

`fleet` uses `dependency-maintainer.fleet.json` at the scan root if present. An explicit `--config <path>` must exist. By default, `fleet check` includes all repository names, skips forks, archived and disabled repositories, and scans four repositories at a time. The scan section accepts the same keys as `dependency-maintainer.config.json`.

```json
{
	"owner": "doberkofler",
	"repositories": {
		"include": ["*"],
		"exclude": ["archived-experiment"],
		"skip": {
			"documentation-only": {"reason": "No maintained dependencies."}
		},
		"trustRepositoryConfig": false,
		"forks": false,
		"archived": false,
		"disabled": false,
		"scanOverrides": {
			"codeindex-mcp": {
				"exclude": ["test/fixtures", "evaluation/fixtures"]
			}
		}
	},
	"checkout": ".dependency-maintainer/checkouts",
	"discoveryRoots": ["~"],
	"localPaths": {
		"my-repository": "../my-repository"
	},
	"concurrency": 4,
	"scan": {
		"verify": ["pnpm", "verify"],
		"exclude": ["fixtures/**"]
	},
	"mail": {
		"to": ["maintainer@example.com"],
		"from": "dependency-maintainer@example.com",
		"subject": "Dependency maintenance digest"
	}
}
```

- `owner` is an optional user or organization login. The authenticated token must be able to read every repository that should appear. For a fine-grained token, grant read access to contents, checks, and deployments.
- `repositories.include` and `exclude` match repository names. Forks, archived, and disabled repositories are listed but skipped unless enabled here.
- `repositories.skip` maps repository names to a required `reason` and skips them with that explanation. It takes precedence over repository-local configuration.
- `repositories.trustRepositoryConfig` enables repository-local `verify` and `verifyByProject` commands. It defaults to `false`; repository-local discovery, exclusions, deferrals, acknowledgements, descriptions, and skips are always honored.
- `repositories.scanOverrides` maps a repository name to scan settings that apply only to that repository. It is the highest-precedence configuration layer. `exclude`, `defer`, and `acknowledge` entries append to lower layers; `verify` and `discovery` replace them, while `verifyByProject` merges per project. Use `discovery: {"mode": "workspace"}` for workspace repositories with fixture trees, or `exclude` to ignore directories the repository itself does not treat as projects.
- `checkout` is the temporary directory used for shallow scan clones. Each clone is removed after its scan, and legacy persistent cache directories for scanned repositories are discarded. Keep it out of version control, for example by adding `.dependency-maintainer/` to `.gitignore`.
- `discoveryRoots` lists directories searched recursively for Git checkouts whose `origin` remote matches a repository. It defaults to `["~"]`, expands a leading `~`, resolves relative paths against the scan root, and can be set to `[]` to disable automatic discovery. Directories may have any name; matching uses the Git remote.
- `localPaths` optionally maps repository names to local working copies, resolved relative to the scan root. Explicit mappings take precedence over discovered checkouts. The static dashboard includes the resolved path in AI prompts and uses it as `--root` for copied update commands. `fleet serve` scans and updates the resolved working copies, creating a managed workspace under `.dependency-maintainer/workspaces/<owner>/<repository>` only when no local checkout exists and an update needs one. Managed workspaces are removed once clean and pushed; uncommitted or unpushed work is retained and reported. Configure verification explicitly or provide a `verify` or `ci` package script so those selected updates can be applied.
- `scan` configures reporting and verification. `fleet check` never applies updates; only `fleet serve` applies verified updates to mapped local checkouts. Reports mark upgrades as eligible without requiring verification, while local application requires an explicit or detected verification command.
- `mail.from` falls back to `SMTP_FROM`. Only recipients configured here receive the digest.

### Fleet authentication and mail

`GITHUB_TOKEN` takes precedence. If it is unset or empty, the CLI runs `gh auth token --hostname github.com` for the GitHub.com API. Other API origins require an explicit token.

| Variable                 | Purpose                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `GITHUB_TOKEN`           | Explicit token for CI or to override the GitHub CLI login.         |
| `GITHUB_API_URL`         | Optional API base for tests; defaults to `https://api.github.com`. |
| `SMTP_HOST`              | Required with `--mail`.                                            |
| `SMTP_PORT`              | Defaults to `587`.                                                 |
| `SMTP_SECURE`            | Set to `true` for implicit TLS.                                    |
| `SMTP_USER`, `SMTP_PASS` | Optional SMTP authentication.                                      |
| `SMTP_FROM`              | Default sender when `mail.from` is absent.                         |

The digest is generated locally and sent directly over SMTP. It uses inline styles, contains no remote images or scripts, and includes a plain-text alternative.

### Weekly email in a private repository

Keep the fleet configuration and secrets in a private repository, not here. A scheduled workflow can check out the public tool and run it against the configuration:

```yaml
name: dependency-digest
on:
  schedule:
    - cron: '0 6 * * 1'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  digest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/checkout@v7
        with:
          repository: doberkofler/dependency-maintainer
          path: .tool
      - uses: pnpm/action-setup@v6
        with:
          version: latest
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: pnpm install --frozen-lockfile && pnpm build
        working-directory: .tool
      - run: node .tool/dist/cli.js fleet check --html reports/digest.html --mail
        env:
          GITHUB_TOKEN: ${{ secrets.FLEET_TOKEN }}
          SMTP_HOST: ${{ secrets.SMTP_HOST }}
          SMTP_PORT: ${{ secrets.SMTP_PORT }}
          SMTP_SECURE: ${{ secrets.SMTP_SECURE }}
          SMTP_USER: ${{ secrets.SMTP_USER }}
          SMTP_PASS: ${{ secrets.SMTP_PASS }}
      - uses: actions/upload-artifact@v5
        with:
          name: dependency-digest
          path: reports/digest.html
```

`GITHUB_TOKEN` inside Actions is scoped to the workflow repository, so cross-repository access needs a fine-grained token or a GitHub App token stored as `FLEET_TOKEN`. Artifacts inherit the private repository's access control.

## Coverage and updates

- Discovery finds standalone manifests and npm/pnpm workspaces. Manager evidence comes from `packageManager`, lockfiles, and workspace configuration. Discovered manifests without supported manager evidence remain visible as unsupported projects with their diagnostic instead of disappearing. Hidden directories and common generated directories are skipped. With Git available, discovery honors `.gitignore` for untracked directories, skips nested repositories by default, and reports both as non-blocking informational diagnostics.
- Checks compare direct dependencies against registry metadata using the project’s package manager and its registry configuration. Current versions come from npm lockfile v2/v3 (`package-lock.json` or `npm-shrinkwrap.json`) or pnpm lockfile v9. Shared workspace lockfiles are supported. Installed dependencies aren’t required to check.
- pnpm projects also use the effective `minimumReleaseAge`, `minimumReleaseAgeExclude`, `minimumReleaseAgeIgnoreMissingTime`, and `referenceTime` settings. Releases pnpm would not install yet are neither reported nor recommended, so the digest matches `pnpm outdated`. When pnpm reports no configured value, the scanner applies pnpm’s own default (one day for pnpm 11 and later, no delay for pnpm 10); pass `--default-minimum-release-age <minutes>` to use a different fallback. A value from pnpm always wins over the fallback.
- Peer declarations are not updated automatically. A declared peer range satisfied by the locked version in the same project or an unambiguous workspace version produces no finding; a conflicting locked version is listed for review. Peer ranges declared as project dependencies, local packages, aliases, and other non-SemVer declarations are listed as unsupported, or as `acknowledged` when matched by an explicit rule. Local links using `workspace:`, `file:`, `link:`, or `portal:` are listed as `linked` and do not require review. Docker images and pinned downloads are outside this release.
- pnpm workspace catalog references (`catalog:` and `catalog:<name>`) are resolved from `pnpm-workspace.yaml` and scanned like direct declarations. Applying an update changes the catalog entry and lockfile; member `package.json` files keep their catalog references.
- Updates are checked against the `peerDependencies` of other direct dependencies in the same project or an unambiguous workspace version. An update that would violate a peer range is reported as **Waiting for compatibility** with the blocking package and range. When both packages can move together, the finding suggests the coordinated target; when a lower release satisfies all peer ranges, that release is selected instead. Direct-dependency peer checks do not resolve the full transitive dependency graph.
- Updates choose the latest stable release, including major and pre-1.0 upgrades, and can refresh a lockfile without changing a compatible range. Unsupported range rewrites and prerelease targets are left for review. Registry candidates can still fail package-manager policies during verification.
- `--apply` requires a complete scan and a clean Git working copy synchronized with its upstream branch. It resolves the exact targets, updates manifests and lockfiles in place, installs dependencies with lifecycle scripts disabled, and runs configured or automatically detected verification. Workspaces sharing a lockfile are installed as a group. On success it commits only the changed dependency inputs and pushes the current branch. Use apply on repositories and verification commands you trust.
- Verification runs against the actual working copy, so Git metadata, caches, and generated inputs remain available, and installed dependencies are already refreshed after a successful update.
- A failed, cancelled, or interrupted update leaves the working copy and installed dependencies as they were at that point for manual recovery. Inspect `git diff` to review or revert the changes and push manually if needed. If a push fails after a verified commit, the commit remains local for retry. The update lock is removed when the operation exits.

## Development

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`skipLibCheck` is enabled because the `@types/nodemailer` SMTP error typings conflict with Node 26's `ErrnoException`; project sources are still checked with the full strict configuration.

`pnpm test` builds the CLI and runs Vitest. Use this command after source changes: unit tests and CLI subprocesses both run the same compiled modules so their coverage maps back to the same TypeScript locations. Integration tests use a temporary local registry with npm and pnpm, a GitHub API stub, and a local SMTP server.

`pnpm test:coverage` prints the V8 coverage report and writes `coverage/index.html`. Coverage includes untested files under `src/**/*.ts`. The minimums apply across all source files combined: **90% statements, lines, and functions; 85% branches**. `pnpm verify` runs this check locally, in CI on Linux, and before releases. Missing any minimum fails verification.

The repository is MIT-licensed.

## Release

Commits follow Conventional Commits; the Husky `commit-msg` hook rejects other messages. Releases run locally:

```sh
GITHUB_TOKEN=$(gh auth token) pnpm release           # version from commits
GITHUB_TOKEN=$(gh auth token) pnpm release 0.1.0     # explicit version
```

`release-it` runs `pnpm verify`, prepends and formats `CHANGELOG.md`, updates the package version, commits `chore(release): <version>`, tags `v<version>`, pushes, and creates the GitHub release. npm publishing is disabled in `.release-it.json`.
