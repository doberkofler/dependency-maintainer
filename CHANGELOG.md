# Changelog

## Unreleased

### Bug Fixes

- **working copies:** report duplicate discovered checkouts, remove clean pushed managed workspaces, and retain dirty or unpushed managed work with a blocking diagnostic when a local checkout exists.
- **scan:** remove temporary and legacy persistent scan checkouts after scanning; refresh probes use the last scanned commit without a cache checkout.

## 0.3.0 (2026-12-31)

### Features

- **discovery:** add Git-aware discovery, nested repository detection, workspace-only mode, and configurable Git-ignore and nested-repository handling.
- **diagnostics:** add structured diagnostic codes, severities, suggestions, and non-blocking informational discovery notes; separate blocked counts from manual-review counts.
- **dashboard:** distinguish ready, compatible, review, blocked, and problem states, move actionable diagnostics above dependency tables, remove repeated scan warnings from individual dependency rows, and remove the completed-operation history section.
- **exclusions:** add suggested exclusion directories, batch add, edit, restore, global-rule display, and an impact preview API and modal.

## [0.2.0](https://github.com/doberkofler/dependency-maintainer/compare/v0.1.2...v0.2.0) (2026-12-08)

### Features

- **report:** add --defer to postpone dependency updates ([a7b226b](https://github.com/doberkofler/dependency-maintainer/commit/a7b226b83df7eaf909c2615b79e9d17337527a84))

### Bug Fixes

- format generated changelog ([d2a8e43](https://github.com/doberkofler/dependency-maintainer/commit/d2a8e43c08d50e501591f55ebfb85d52f100b0e3))
- **report:** replace digest tables with stacked rows ([3586878](https://github.com/doberkofler/dependency-maintainer/commit/3586878c38fddfc4046b696b3aed43383be293cc))
- **report:** report scan problems once and mark local links ([e5795ef](https://github.com/doberkofler/dependency-maintainer/commit/e5795ef9a30cb55d9d10f88055ae14d38dc8d5a3))

## [0.1.2](https://github.com/doberkofler/dependency-maintainer/compare/v0.1.1...v0.1.2) (2026-12-07)

### Bug Fixes

- **scan:** fall back when pnpm reports no release age ([0fb3f86](https://github.com/doberkofler/dependency-maintainer/commit/0fb3f86817bd6e76bdf3acc4f8e5d10a406833e0))

## [0.1.1](https://github.com/doberkofler/dependency-maintainer/compare/v0.1.0...v0.1.1) (2026-12-07)

### Bug Fixes

- **report:** link repository names to local detail sections ([9d61c0f](https://github.com/doberkofler/dependency-maintainer/commit/9d61c0fe1af3c595da6c155bf2ff4c31d7df8f9b))
- **scan:** honor pnpm minimum release age ([861df19](https://github.com/doberkofler/dependency-maintainer/commit/861df1973e4547aab868b6e1207e09625d7d4634))

## 0.1.0 (2026-12-05)

### Features

- add dependency maintenance CLI ([01a13c0](https://github.com/doberkofler/dependency-maintainer/commit/01a13c09b4f0d1d6bfbc746d6b99c514badd36a4))
- add fleet digest with email reports ([f0516f3](https://github.com/doberkofler/dependency-maintainer/commit/f0516f3334326d475bc8cc9686284909ce545f58))

### Bug Fixes

- treat empty CI variables as unset ([3a43e9f](https://github.com/doberkofler/dependency-maintainer/commit/3a43e9f247aa8632f25b753dd863b8ebe29e2ee0))
