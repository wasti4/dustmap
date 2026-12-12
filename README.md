<p align="center">
  <img src="assets/logo.svg" width="96" alt="Dustmap logo">
</p>

<h1 align="center">Dustmap</h1>

<p align="center">
  <b>See what fills your disk and choose what to clean up.</b><br>
  An open-source disk space analyzer for Windows and macOS.
</p>

<p align="center">
  <a href="https://github.com/wasti4/dustmap/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/wasti4/dustmap?style=flat-square&color=5b6cff"></a>
  <a href="https://github.com/wasti4/dustmap/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/wasti4/dustmap/total?style=flat-square&color=22c55e"></a>
  <a href="https://github.com/wasti4/dustmap/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/wasti4/dustmap/ci.yml?branch=main&style=flat-square&label=build"></a>
  <img alt="macOS preview" src="https://img.shields.io/badge/macOS-preview-767676?style=flat-square">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?style=flat-square">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/wasti4/dustmap?style=flat-square&color=8b8b97"></a>
</p>

<p align="center">
  <a href="https://github.com/wasti4/dustmap/releases"><b>Downloads</b></a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href=".github/CONTRIBUTING.md">Contributing</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## What’s new in 0.2.0

Dustmap Lite uses the browser engine already on your computer. On Windows, the **623 KiB ZIP** is about **150× smaller** than this version’s Electron portable download. Lite and Electron share the same explorer, treemap and cleanup interface.

<p align="center">
  <a href="assets/cleanup/cleanup.mp4"><img src="assets/cleanup/cleanup.gif" width="810" alt="One cleanup panel showing the remaining time, an animated progress bar and completion"></a>
  <br><sub>Recorded in demo mode with synthetic files · <a href="assets/cleanup/cleanup.mp4">Watch the five-second MP4</a></sub>
</p>

- **One progress bar.** See how much work is complete and about how long remains. When an operation supplies no counts, the bar shows activity. The same panel reports completion, skipped items or an interruption.
- **More room for your files.** The Windows Lite header includes the window controls. The Mac interface keeps the standard traffic lights and supports ⌘ F.
- **More precise cleanup.** Dustmap checks recognized cache paths, skips protected locations and distinguishes a move to Trash from recovered disk space. Review the selected paths before confirming permanent deletion.

## Performance

The engine reuses a natural name comparator, keeps the last folder’s sort order and updates affected parent folders once per batch. A change to the index invalidates cached results.

| Operation on a synthetic Windows index | [Before](https://github.com/wasti4/dustmap/commit/54dd8276ddb972fce483b897290f81cef8cc8cc1) | 0.2.0 | Speedup |
| --- | ---: | ---: | ---: |
| First 200 rows by name out of 10,000 files | 1,250.21 ms | 77.72 ms | **16.1×** |
| First 200 rows by allocated space out of 100,000 files | 56.17 ms | 35.77 ms | **1.6×** |
| Remove 10,000 entries from the index across 1,000 folders | 65.14 ms | 0.91 ms | **71.7×** |

Medians of six paired runs on one Windows 11 computer. These timings cover in-memory queries and index updates only. Disk scanning, I/O, rendering and macOS performance are outside the measurement. [See ranges, package sizes and reproduction steps](docs/benchmarks.md).

## Download

[Dustmap 0.2.0](https://github.com/wasti4/dustmap/releases/tag/v0.2.0) · [SHA-256 checksums](https://github.com/wasti4/dustmap/releases/download/v0.2.0/SHA256SUMS.txt) · [All releases](https://github.com/wasti4/dustmap/releases)

| Platform | Lite | Electron |
| --- | --- | --- |
| Windows 10 or 11, x64 | [Lite ZIP](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-x64.zip) | [Installer](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Setup-0.2.0.exe) · [Portable](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-portable.exe) |
| macOS 13+ preview | [Apple Silicon](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-mac-arm64.zip) · [Intel](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-Lite-mac-x64.zip) | [Apple Silicon](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-mac-arm64.dmg) · [Intel](https://github.com/wasti4/dustmap/releases/download/v0.2.0/Dustmap-0.2.0-mac-x64.dmg) |

**Windows.** Extract the entire Lite ZIP and keep the DLLs next to `Dustmap-Lite.exe`. Lite requires .NET Framework 4.8 and [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/). The download size excludes the shared runtime. The Windows builds are unsigned.

**Mac.** Lite uses WKWebView. The ZIPs and DMGs are ad-hoc signed previews without Apple notarization. macOS may block them from opening.

### Exploring a drive

Choose a volume or drop a folder. Browse the tree and treemap, search by name or extension, and review large files, stale folders, caches and rebuildable project output. Light and dark themes, reduced motion and four languages are available. Analysis stays local. No accounts or telemetry.

- **Windows** uses native directory enumeration. An elevated session can read the NTFS Master File Table. If Lite cannot resolve all MFT extents it falls back to directory enumeration.
- **macOS** uses a native directory scanner, counts a hard link’s allocation once and reindexes after cleanup. APFS clones and snapshots can affect reported free space. Full Disk Access is optional. Without it, some folders may be unreadable.

## Screenshots

<table>
  <tr>
    <td><img src="assets/screenshots/overview-dark.png" alt="Dustmap overview in the dark theme"></td>
    <td><img src="assets/screenshots/overview-light.png" alt="Dustmap overview in the light theme"></td>
  </tr>
</table>

### Full drive scan

https://github.com/user-attachments/assets/4b7f5ba1-2586-428c-8a0b-e1f1628578ff

<p align="center"><sub>A real, unedited scan of a system drive with 877 thousand files, without administrator rights. Personal folder names are masked.</sub></p>

## Build from source

Use Node.js 24. The Windows Lite build uses the .NET Framework compiler and verifies a pinned WebView2 SDK. For offline builds set `DUSTMAP_WEBVIEW2_PACKAGE` to the local SDK package. On macOS install Xcode Command Line Tools.

```sh
npm ci
npm run typecheck
npm test
npm start -- --demo
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite and Electron with hot reload |
| `npm run test:ui` | Exercise the real cleanup component with simulated operations |
| `npm run test:lite` · `npm run dist:lite` | Test and package Lite on Windows |
| `npm run test:mac-lite` | Build, sign locally and smoke-test Lite on a Mac |
| `npm run dist:mac-lite` | Package Lite for the current Mac architecture |
| `npm run dist` | Package Electron for the current platform |
| `npm run bench:browse -- 54dd827` | Compare the current engine with the original Git revision |
| `npm run bench -- <folder>` | Time a real scan in the console |

The [contribution guide](.github/CONTRIBUTING.md) covers platform checks and safe test fixtures.

## How it works

The React interface talks to one storage API. Lite owns its index in a Web Worker. Electron runs the engine in a utility process. Returning to the home screen releases the index. All builds share the typed-array tree, classification and query logic.

| Source | Responsibility |
| --- | --- |
| [Engine](src/engine) | Scan orchestration, stream decoding, index, classification and queries |
| [Native helpers](src/native) | Windows directory reads, macOS metadata and identity-checked removal |
| [Lite](src/lite) · [Electron](src/main) | Desktop windows, local messages and file operations |
| [Renderer](src/renderer) | Explorer, treemap, cleanup, accessibility and translations |

## License

[MIT](LICENSE)
