# Changelog

## 0.2.0 (2026-12-12)

### Desktop apps

- Add Windows Lite using WebView2 with window controls in the app header. Keep both Electron packages.
- Bring the macOS preview to the shared codebase with a native directory reader, APFS hard-link accounting and Electron builds for Apple Silicon and Intel.
- Add a WKWebView preview for Mac. Separate ZIPs are available for Apple Silicon and Intel.

### Cleanup

- Show one animated panel with completion percentage and remaining time when available. [Watch the recording](assets/cleanup/cleanup.mp4).
- Keep cache suggestions within recognized locations. Exclude installed packages and unrelated folders named `constructor` or `__proto__` from automatic cleanup suggestions.
- Distinguish moving to Trash from recovering space. Refresh the Mac index after a change so other hard links inherit their allocation.

### Performance and verification

- Reuse the last folder sort and up to eight category summaries. Update shared ancestors once per removal batch.
- Add a [reproducible comparison](docs/benchmarks.md) with package sizes, first and repeated queries and index updates.
- Cover cleanup progress and errors, reduced motion, invalid scanner records, deep trees, links and cache boundaries with regression tests.

## 0.1.1

- Fixed the layout in small windows. The overview and explorer stack vertically, and the explorer hides columns as space runs out.
- The title bar and tabs fit smaller windows, with a minimum window size of 760 × 540.
- Fixed an NTFS timestamp rounding error that could shift file times by one second.

## 0.1.0

First public release.

- Fast scanning with a native directory reader, and an NTFS Master File Table turbo mode for administrators.
- Storage widget with a dot-matrix category bar, live scan progress and cleanup suggestions.
- Explorer with a size-sorted folder tree and a treemap, plus largest files, file types and search.
- Forgotten files: filter by last use, size and category, with smart folder grouping.
- Safe cleanup: Recycle Bin by default, protected system and key folders, confirmation with sizes, in-use files skipped.
- English, Russian, Chinese and Spanish; dark and light themes with an animated switch, both following the system by default.
- Low resource use: no GPU process, idle animations stop, the file index is released on the start screen.
- Windows installer and portable build.
