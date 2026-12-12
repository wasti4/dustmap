# Contributing to Dustmap

Thanks for helping. Bug reports, translations, ideas and pull requests are all welcome.

## Getting started

Use Node.js 24 on Windows 10 or 11 (x64) or macOS 13 or later (Apple Silicon or Intel). Install Xcode Command Line Tools to build the native macOS helper and package the Mac apps.

```sh
npm ci
npm run dev
```

`npm run dev` starts Vite with hot reload and Electron pointed at it. See the README for the other scripts.

## Before you open a pull request

```sh
npm run typecheck
npm test
```

Run the checks for the platform you changed.

| Platform | Command | Coverage |
| --- | --- | --- |
| Windows | `npm run test:ui` | Cleanup dialogs, progress, reduced motion and results in Electron |
| Windows | `npm run test:lite` | Native scanner and cleanup tests using temporary files |
| Windows | `npm run dist:lite` | Builds the WebView2 ZIP with the pinned SDK |
| macOS | `SC_NO_HELPER=1 node dist-electron/cli.cjs --selftest` | Portable scanner fallback after `npm test` |
| macOS | `npm run test:mac-lite` | Builds the ad-hoc-signed WKWebView preview and runs native and packaged smoke tests |

Windows Lite needs .NET Framework 4.8 and the WebView2 Runtime. The build script can use a local SDK package supplied through `DUSTMAP_WEBVIEW2_PACKAGE` and checks its SHA-256 digest.

- Keep each pull request focused on one fix or feature.
- Describe what changed and how you tested it. Screenshots help for UI changes.
- Write commit messages in the imperative mood, for example “Add Spanish plural forms”.

## Testing without risking real files

Use the demo drive for UI checks and disposable fixtures for filesystem tests.

- `npm start -- --demo` opens Electron with a synthetic drive.
- In a browser, open the Vite URL from `npm run dev` with `?scan=C:\`. The in-browser demo backend uses the same engine query code, so layouts and numbers behave like the desktop app.

Windows Turbo mode reads the raw volume and needs administrator rights. Check it from an administrator terminal with `npm run bench -- C:\ --mft`. `npm test` covers the MFT parser without admin rights.

CI checks Windows x64 and both Mac architectures. On Apple Silicon it also scans the startup disk and tests a case-sensitive APFS disk image. Both Mac runners verify and mount the Electron DMG, exercise the packaged app with temporary files and upload the Lite preview separately.

## Release builds

Version tags create a draft with the Windows installer, portable executable, Windows Lite ZIP and two Mac Electron disk images. The workflow extracts and tests each Windows application payload and verifies the ZIP. For 0.2.0, the release also includes the two Mac Lite preview ZIPs from CI runs with the same Git tree as the tag.

For macOS distribution, configure the repository secrets `MAC_CSC_LINK` (base64-encoded Developer ID Application certificate export), `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. The tag workflow signs and notarizes the disk images when credentials are configured. Without credentials, it creates ad-hoc-signed test builds. Check signing and notarization before publishing a draft.

## Recording the demo video

The Windows demo renders the app offscreen at high resolution so zoomed views stay sharp. You need `ffmpeg` on `PATH`.

1. `npm run video:record` builds the app, opens it offscreen at 2x and plays `scripts/video/scenario.cjs` with real mouse and keyboard input. Frames go to `video-out/take`. The recording scans your real `C:\` drive with name masking enabled. Check the frames for private information before sharing. Run it from an administrator terminal to show turbo mode.
2. `npm run video:compose` adds the backdrop, the cursor, the camera moves and the scan stopwatch, and writes `video-out/dustmap-demo.mp4`.

The scenario sets camera cues (`overview`, `follow`, `focus`), and critically damped springs move the camera toward them, so it trails the cursor and eases to a stop. To put the video in the README, drag the MP4 into the README editor on GitHub: a README only plays videos from GitHub attachment links.

## Adding a language

1. Copy `src/renderer/lib/locales/es.ts` to a new file, for example `de.ts`, and translate every string. TypeScript reports missing keys.
2. Register it in `src/renderer/lib/i18n.ts`: add it to `dicts`, `LANG_NAMES` and `detectLang()`.
3. Add size units for it in `src/renderer/lib/format.ts`.
4. Add the matching Chromium locale to `build.electronLanguages` in `package.json`, for example `de`.
5. Check that nothing gets cut off: open each tab and the settings dialog in the new language.

## Project principles

- **Safety first.** Deletion goes to the Recycle Bin or Trash by default. Confirm destructive actions with their total size. Keep path protections consistent across Electron (`src/main/cleanup.ts` and `src/platform/mac-cleanup.ts`) and Lite (`src/lite/Cleanup.cs` and `src/lite/mac/FileOperations.swift`).
- **Light on resources.** Animations stop when idle, the engine process is released when not needed, and the tree stays in typed arrays. Measure memory and CPU before and after performance-sensitive changes.
- **Private.** No telemetry and no network calls.
- **Accessible.** Every control needs a label, keyboard support and visible focus.

## Project layout

See “How it works” in the [README](../README.md#how-it-works).
