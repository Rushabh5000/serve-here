# Changelog

## [1.0.3] — 2026-12-01

### Security

- **Fix: symlink escape via index.html and SPA fallback paths (CWE-59)**
  Added `fs.realpathSync()` containment check inside `serveFile()` itself, covering
  directory `index.html` auto-serving and `--spa` fallback — paths that bypassed the
  `resolveSafe()` check added in v1.0.2.
  Reported by Mustafa Rabbah Sabbar (MustafaRabbah, mohtrafq@gmail.com).

## [1.0.2] — 2026-11-30

### Security

- **Fix: arbitrary file read outside root via symlink (CWE-59, CVSS 7.5 High)**
  `resolveSafe()` now calls `fs.realpathSync()` on every requested path and returns
  403 Forbidden if the resolved target is outside the served root. Previously a symlink
  inside the root pointing to a file outside it was served without restriction.
  Reported by Mustafa Rabbah Sabbar (MustafaRabbah, mohtrafq@gmail.com).

### Fixed

- `--version` output showed `1.0.0` instead of `1.0.1`; bumped to `1.0.2`

## [1.0.1] — 2026-11-30

### Security

- Added null-byte guard in `resolveSafe()` (crash prevention)
- Added `startsWith(root + path.sep)` separator check to prevent prefix-match escapes
- Added `fs.realpathSync()` root-containment check for symlink escape (incomplete —
  only covered URL-requested paths, not index.html/SPA paths; completed in v1.0.2–1.0.3)

## [1.0.0] — 2026-11-01

Initial release.
