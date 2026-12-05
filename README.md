# dependency-maintainer

Find outdated npm and pnpm dependencies across a checkout. Generate CI reports or batch exact updates, verify them in a temporary copy, and apply the verified manifest and lockfile changes.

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
dependency-maintainer update '.:devDependencies:typescript' --apply
```

The scan root defaults to the current directory; use `--root` to scan elsewhere. `--project` selects a manifest directory relative to that root, using `.` for the root itself. JSON includes stable finding IDs and separate scan problems. The HTML report opens directly in a browser. Schedule `check` in your CI system and retain the generated reports as artifacts.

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
	"exclude": ["examples/legacy", "fixtures/**"],
	"verify": ["npm", "test"],
	"verifyByProject": {
		"apps/web": ["pnpm", "verify"],
		".": ["pnpm", "run", "ci"]
	},
	"defer": [{"package": "typescript", "to": ">=6", "reason": "Wait for plugin compatibility."}]
}
```

- `exclude` matches relative directory globs; a matching directory and its descendants are skipped during discovery.
- `verify` gives the default command as an argument array. `verifyByProject` overrides it by **lockfile owner**, so a workspace test runs once from the workspace root even when updating a single member.
- A `defer` rule matches a package and target SemVer range; add `project` to restrict it to a relative manifest directory. An eligible lower target can still be selected.

## Coverage and updates

- Discovery finds standalone manifests and npm/pnpm workspaces. Manager evidence comes from `packageManager`, lockfiles, and workspace configuration. Hidden directories and common generated directories are skipped.
- Checks compare direct dependencies against registry metadata using the project’s package manager and its registry configuration. Current versions come from npm lockfile v2/v3 (`package-lock.json` or `npm-shrinkwrap.json`) or pnpm lockfile v9. Shared workspace lockfiles are supported. Installed dependencies aren’t required to check.
- Peer ranges, catalogs, local packages, aliases, and other non-SemVer declarations are listed as unsupported. Docker images and pinned downloads are outside this release.
- Updates choose an exact stable release on the same compatibility line and can refresh a lockfile without changing a compatible range. Major upgrades, potentially breaking `0.x` upgrades, and unsupported range rewrites are left for review. Registry candidates can still fail package-manager policies during staging.
- `--apply` requires a complete scan. It stages the checkout, resolves the exact targets, performs frozen installs with dependency lifecycle scripts disabled, and runs configured verification. Workspaces sharing a lockfile are installed as a group. Use apply on repositories and verification commands you trust.
- The temporary copy excludes symlinks, hidden directories, and generated directories such as `node_modules`. Verification that needs those inputs must recreate them or use a manual update workflow.
- Only verified manifests and lockfiles are promoted. The tool checks for concurrent edits to tracked inputs and uses atomic replacement per file. If promotion fails, it attempts rollback; if an original cannot be restored, it reports the backup directory and retains the update lock for recovery. Refresh installed packages in your checkout after applying.

## Development

```sh
pnpm install --frozen-lockfile
pnpm verify
```

Integration tests run against a temporary local registry with npm and pnpm. The repository is MIT-licensed.
