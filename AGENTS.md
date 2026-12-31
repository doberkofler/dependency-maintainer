# AGENTS.md

## Releases

Never manually modify the package version or release changelog. Both are managed exclusively by `release-it`. Use Conventional Commits to communicate release-worthy changes.

CI runs `pnpm check:release-tag` to verify that `package.json` matches the latest `v*` release tag.
