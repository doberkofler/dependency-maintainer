# Changelog

## [0.4.1](https://github.com/doberkofler/dependency-maintainer/compare/v0.4.0...v0.4.1) (2026-12-31)

### Bug Fixes

- **release:** ignore non-version tags and truncate long release names ([a5957b9](https://github.com/doberkofler/dependency-maintainer/commit/a5957b9d6651c368e5d4ac8f6e2dc2c44577b6fb))

## [0.4.0](https://github.com/doberkofler/dependency-maintainer/compare/v0.3.0...v0.4.0) (2026-12-31)

### Features

- **dashboard:** show release commits and combine attention counts ([f57b31d](https://github.com/doberkofler/dependency-maintainer/commit/f57b31d2b2e0f7304a8c61319814b06ce5feb033))

## [0.3.0](https://github.com/doberkofler/dependency-maintainer/compare/v0.2.0...v0.3.0) (2026-12-31)

### Features

- acknowledge unsupported dependency declarations ([f812686](https://github.com/doberkofler/dependency-maintainer/commit/f81268698938be2192d56f650009bfa6a8d4077d))
- add --open for local HTML reports in interactive terminals ([cd6a12d](https://github.com/doberkofler/dependency-maintainer/commit/cd6a12d1fd58633aabfb94b165d1fdec4cff15f1))
- add changed-only dashboard refresh mode ([abb44b6](https://github.com/doberkofler/dependency-maintainer/commit/abb44b66d790e49ccd7c80a7ffaf39d48d8a2829))
- add ETA to active operations ([7792eeb](https://github.com/doberkofler/dependency-maintainer/commit/7792eeb3239c45e7a264f2f9d13f09477ba2edd3))
- add interactive dependency report dashboard ([a89af96](https://github.com/doberkofler/dependency-maintainer/commit/a89af96e58c04524852db3509b9aeff8995ea2ca))
- add interactive fleet web dashboard ([5bdc7ef](https://github.com/doberkofler/dependency-maintainer/commit/5bdc7ef7d9eda93d14b9041efcc7b59fb6312c79))
- add managed working copies and scoped dashboard copy actions ([25b9f63](https://github.com/doberkofler/dependency-maintainer/commit/25b9f63b04815d757a3dd090a38efbd38db5fa32))
- condense fleet check output to errors and totals ([21abaad](https://github.com/doberkofler/dependency-maintainer/commit/21abaada0d7d77de1b8a3d561d55eeac419b462c))
- copy operation logs from the dashboard ([461e69b](https://github.com/doberkofler/dependency-maintainer/commit/461e69bf1a243e53622a8741db95a5f09d4600b4))
- detect peer dependency blockers ([119aa52](https://github.com/doberkofler/dependency-maintainer/commit/119aa52926242fc3b566aedf89eef4d4a863d710))
- detect verification and clarify dashboard readiness ([4c0dfca](https://github.com/doberkofler/dependency-maintainer/commit/4c0dfcae57ed8319753795a06d20ccfc9034f0e1))
- discover local working copies under home directory ([bcaaac7](https://github.com/doberkofler/dependency-maintainer/commit/bcaaac7801ca58f8101fcb5001272de99be57628))
- improve discovery diagnostics and exclusion management ([e7272b9](https://github.com/doberkofler/dependency-maintainer/commit/e7272b9705faa4e5d8264dff429c5307b4389d0d))
- improve update scheduling and repository details ([0431548](https://github.com/doberkofler/dependency-maintainer/commit/043154887b0951315056407be5327d16c9cdd8c4))
- make saved report paths clickable in interactive terminals ([86bd922](https://github.com/doberkofler/dependency-maintainer/commit/86bd922dac65391015257e1c9f87981edc1aa66e))
- raise default fleet scan concurrency to four ([c788113](https://github.com/doberkofler/dependency-maintainer/commit/c788113b690552efbbfa5177d392290bcae12a5b))
- redesign live dashboard with repository details pane ([c4bb3d0](https://github.com/doberkofler/dependency-maintainer/commit/c4bb3d0f70b5dda7058898a58f9f2d08f4fb0f71))
- reload repository inventory on refresh all ([5335367](https://github.com/doberkofler/dependency-maintainer/commit/53353678bc9e11086044acceda158d74d4ea3f80))
- report blocked repositories separately ([7026242](https://github.com/doberkofler/dependency-maintainer/commit/7026242e67cbbfa67ba4062460c787ed28f002fc))
- show live fleet progress and a scan summary in interactive terminals ([a2950eb](https://github.com/doberkofler/dependency-maintainer/commit/a2950ebff44cee9e475a8c8aa2a56f92d287a9b1))
- stream live update command output in dashboard ([af699fe](https://github.com/doberkofler/dependency-maintainer/commit/af699fe2e2696e0aec9cd5888dd5e300b5844eb9))
- support pnpm workspace catalogs ([f73c677](https://github.com/doberkofler/dependency-maintainer/commit/f73c6772d765d5bb000a1e44561b991a8427112f))
- support repository-local configuration ([a8a16e5](https://github.com/doberkofler/dependency-maintainer/commit/a8a16e515ee5dc48db68be6eb96835225faa52c1))
- update major and pre-1.0 releases automatically ([172574b](https://github.com/doberkofler/dependency-maintainer/commit/172574b4bb3a3bb182d6409c8f4311376d5d6d4b))
- use GitHub CLI login and default fleet scans to the signed-in user ([47d04fa](https://github.com/doberkofler/dependency-maintainer/commit/47d04fa6298a034b104599b158d25eb4d974fe13))
- write report.html by default for fleet checks ([0e2d5c8](https://github.com/doberkofler/dependency-maintainer/commit/0e2d5c8c58a93a4bc4b452ca650a1c96ad58c103))

### Bug Fixes

- align dashboard repository header on one line ([c9730b3](https://github.com/doberkofler/dependency-maintainer/commit/c9730b3007187fd55a227c55eaa915b6c7a8ae06))
- always sort repositories by name ([fa5a005](https://github.com/doberkofler/dependency-maintainer/commit/fa5a0053b5ef8b5e3c288a4c17df324f0837be46))
- avoid duplicate scanning badge before first report ([2c0d68a](https://github.com/doberkofler/dependency-maintainer/commit/2c0d68a23afba47a52f7dca53915235b1b28af8f))
- clean up temporary working copies ([14fff6b](https://github.com/doberkofler/dependency-maintainer/commit/14fff6ba185181c34fc8936800b1dfac2366b9a9))
- collapse clean repository project rows ([a13cf4a](https://github.com/doberkofler/dependency-maintainer/commit/a13cf4af2591d9e8b76607cd7893eed1d098f2fd))
- collapse repository project rows by default ([fb2f851](https://github.com/doberkofler/dependency-maintainer/commit/fb2f8515e389c1374eba331f6cee6b999f783504))
- count active repositories in dashboard metric ([455720e](https://github.com/doberkofler/dependency-maintainer/commit/455720e3b7c904e1b94cc40f1cb2566e5dba38e8))
- format webServer test file ([b977b65](https://github.com/doberkofler/dependency-maintainer/commit/b977b6541204bb8e19579ff0ce89cfa809d046bc))
- hide inactive repositories by default ([adbed67](https://github.com/doberkofler/dependency-maintainer/commit/adbed67de2d270ddfe1f1fae3b6f5edacd985233))
- hide unavailable warning for up-to-date repositories ([db13b7c](https://github.com/doberkofler/dependency-maintainer/commit/db13b7c6feb5b7c8b624c98cc96e3c9dec48159e))
- ignore stale job responses after cancellation ([3f755d5](https://github.com/doberkofler/dependency-maintainer/commit/3f755d5a72eb9f994e6ad3c6e955d66801e9ff0c))
- include unsupported findings in review counts ([c99db59](https://github.com/doberkofler/dependency-maintainer/commit/c99db593b4d660fc14e56bbb13eaaf6fca1a96f5))
- keep selection controls compact and table headings visible ([01219e4](https://github.com/doberkofler/dependency-maintainer/commit/01219e409b22a50ab0ff1a9e0524254259c5e86b))
- label on-demand working copies clearly ([721e2e9](https://github.com/doberkofler/dependency-maintainer/commit/721e2e9ff215bc19ab2ef29706b330083d6b4b1e))
- only flag peer dependency conflicts ([a038828](https://github.com/doberkofler/dependency-maintainer/commit/a03882896a158738439906e20478a69d55a2e429))
- order repositories by actionable priority ([5944ed5](https://github.com/doberkofler/dependency-maintainer/commit/5944ed5fd3bd74e4d9b990d4bfb5776bd120b81c))
- place project expand toggle after repository name ([32e455a](https://github.com/doberkofler/dependency-maintainer/commit/32e455a15c70233ffd4009d740cfe4dc5e90f78c))
- preserve verification diagnostics from both output streams ([663cacd](https://github.com/doberkofler/dependency-maintainer/commit/663cacd458e116bd6c63d52346d34e9f84e506ef))
- **release:** declare conventionalcommits changelog preset ([c3c1434](https://github.com/doberkofler/dependency-maintainer/commit/c3c14342d73965433efb4e76de3d6186979a498c))
- **release:** format the changelog after it is generated ([cb81a96](https://github.com/doberkofler/dependency-maintainer/commit/cb81a966cf28730ac46650cf05967b5256c1fdd9))
- **release:** restore version and changelog to last published release ([1ff80c6](https://github.com/doberkofler/dependency-maintainer/commit/1ff80c64bb3335008dcacafc9427d7dc06065a47))
- show active operations only in progress banner ([6626654](https://github.com/doberkofler/dependency-maintainer/commit/6626654f1cb5fce5569e4fd4bdf2d710812e7b12))
- show full GitHub repository URL in reports ([8b1a8cc](https://github.com/doberkofler/dependency-maintainer/commit/8b1a8ccf775d34cfe7db358916e73a67f9477779))
- show individual projects in fleet dashboard ([6bd1412](https://github.com/doberkofler/dependency-maintainer/commit/6bd141289660a3561b8c3f4bcac281985a6e0095))
- show repository update progress and failures in details pane ([b5b4e91](https://github.com/doberkofler/dependency-maintainer/commit/b5b4e913641d8af6194bea40cd4470bc45375999))
- simplify dashboard update controls ([5a8ab1e](https://github.com/doberkofler/dependency-maintainer/commit/5a8ab1e11da87b4253003e0163555379888de355))
- simplify repository filters and style status select ([2695b98](https://github.com/doberkofler/dependency-maintainer/commit/2695b98afc192833ce4bf22f61a8ef1bd39ac927))
- start dashboard repositories collapsed ([b6d75b5](https://github.com/doberkofler/dependency-maintainer/commit/b6d75b5131bf7789d3043cc80aff7212605d27af))
- support multi-document pnpm lockfiles ([998a956](https://github.com/doberkofler/dependency-maintainer/commit/998a95681419bc1fdc721ba99eed0a615ac479ed))
- surface Git update blockers in dashboard ([a110c1b](https://github.com/doberkofler/dependency-maintainer/commit/a110c1b8269cd5d263c75b1931fb338617f3b23b))
- synchronize repository dependency selections ([1c917c1](https://github.com/doberkofler/dependency-maintainer/commit/1c917c1fdf1b11dc29389535ee1554ed9397a3ad))
- treat compatibility-blocked repositories as up to date ([47430ed](https://github.com/doberkofler/dependency-maintainer/commit/47430ed7e78e9115928348ce251294bd1baec612))
- treat pnpm workspace without packages as memberless ([d6ae4da](https://github.com/doberkofler/dependency-maintainer/commit/d6ae4da26d569f6dd577c1ead83194d53516c3cf))
- update dependencies in place and push verified changes ([e6df214](https://github.com/doberkofler/dependency-maintainer/commit/e6df21495facbe298836deb83699bea0af437830))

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
