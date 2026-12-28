# Dependency audit exceptions

CI runs `npm audit --audit-level=high` on every pull request and every push to `main`.

**There are no open exceptions.**

## Adding an exception

Fix the finding if you can: first a lockfile update within the current version ranges, then a direct dependency bump, then an `overrides` entry. Don't use `npm audit fix --force`, and don't loosen the audit level or the CI check.

If it can't be fixed yet, add a row here (any severity) in the same pull request:

| Package | Advisory | Severity | Runtime or dev | Why it can't be fixed | Revisit by |
| --- | --- | --- | --- | --- | --- |
| name and version | GHSA link | | | | date |

An exception records the decision; it does not silence the check, so `high` and `critical` findings still fail CI. Remove the row once the fix is in.

## Overrides in use

An `overrides` entry only affects installs of this repository, not people who install the published package.

| Override | Why | Remove when |
| --- | --- | --- |
| `esbuild` `^0.28.1` under `tsup` (dev only) | tsup 8 asks for esbuild 0.27, which is affected by [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) | The installed tsup accepts esbuild 0.28.1 or later by itself (tsup 9 does, but needs Node >= 22.18) |
