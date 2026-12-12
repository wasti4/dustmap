# Windows package sizes and engine timings

Measured on 12 December 2026 against commit `54dd8276ddb972fce483b897290f81cef8cc8cc1`. The timing tests call the shared TypeScript engine in Node.js. They exclude application startup, drive scans, physical file operations, communication between processes and rendering.

## Windows x64 downloads

These are compressed file lengths from local Windows builds. Both Electron builds used Electron 45.4.1 and electron-builder 26.18.0. The baseline came from a clean checkout of `54dd827`.

| Package | Baseline bytes | Updated bytes | Reduction against the same package |
| --- | ---: | ---: | ---: |
| Electron portable EXE | 103,314,954 | 95,701,764 | 7.37% |
| Electron NSIS installer | 113,678,776 | 95,952,748 | 15.59% |
| Lite ZIP | Unavailable | 638,283 | — |

The Lite ZIP is about 150 times smaller than the updated Electron portable EXE (95,701,764 ÷ 638,283). Lite uses .NET Framework 4.8 and the shared WebView2 Runtime. Its ZIP is 99.33% smaller than the updated Electron portable download, which includes its own browser runtime. The ZIP size excludes any missing system prerequisites. Package sizes do not measure installed space or memory use.

To compare downloads on the same Windows host, run `npm ci` and `npm run dist -- --publish never` in each checkout, then `npm run dist:lite` in the updated checkout. Compare the byte lengths of the resulting files in `release/`. Build timestamps, signing and toolchain versions can change exact sizes.

## Folder browsing

Times are **median milliseconds** with the observed minimum and maximum in parentheses. Each trial starts with a fresh index. The second request asks for the first 400 rows of the same folder, including the original 200 rows. Both requests start at offset zero.

| Sort and folder size | Request | Baseline ms | Updated ms |
| --- | --- | ---: | ---: |
| Natural name order, 10,000 files | First 200 | 1,250.212 (814.098–1,336.154) | 77.724 (55.483–90.101) |
| Natural name order, 10,000 files | Repeat with 400 | 1,259.184 (822.891–1,570.720) | 0.064 (0.030–0.398) |
| Allocated bytes, 100,000 files | First 200 | 56.167 (36.332–77.551) | 35.767 (26.536–57.943) |
| Allocated bytes, 100,000 files | Repeat with 400 | 53.921 (35.291–77.429) | 0.038 (0.027–0.209) |

The benchmark generates the same filenames and sizes for both versions using seed 48527. It times sorting and building the response. The updated engine reuses a numeric, case-insensitive name comparator and caches one sorted folder per index, up to one million entries. Changing the folder, sort, direction or metric or modifying the index requires a new sort. The repeat timings describe cache hits.

## Index updates after cleanup

Each trial removes 10,000 alternating file IDs from an index of 20,000 files. Each file has 2,000 logical bytes and 4,096 allocated bytes. The baseline updates ancestors after each removal. The updated engine processes the same selection in one batch. No files on disk are touched.

| Layout | Baseline ms | Updated ms |
| --- | ---: | ---: |
| One folder with 20,000 files | 588.777 (379.909–679.106) | 0.674 (0.368–1.514) |
| 1,000 folders with 20 files each | 65.143 (59.978–68.573) | 0.909 (0.568–2.515) |

The wide folder makes repeated sibling scans especially expensive. These numbers cover only changes to the existing index. Recalculating the disk summary and refreshing folders from disk take additional time.

## Reproduce the engine measurements

Use a checkout with the baseline commit available locally and the project's locked dependencies installed. Run from the repository root.

```sh
node scripts/bench-browse.mjs 54dd827
```

The [benchmark script](../scripts/bench-browse.mjs) reads the comparison sources with `git show` and bundles both versions in memory. Omit the commit to measure the working tree alone.

- **Test machine** — Windows 11 Pro x64 build 26200, Intel Core i7-11800H, 8 cores, 16 logical processors, 16 GiB RAM.
- **Runtime** — Node.js 24.16.0, V8 13.6.233.17, esbuild 0.28.2, default collation locale `ru-KZ`.
- **Sampling** — Each scenario runs one full-size warm-up and six measured trials per version. Execution order alternates so each version runs first three times. The median is the mean of the two middle samples. The timer excludes data generation, initial aggregation and assertions.
- **Checks** — All comparisons passed. The script checks complete query responses, row counts, prefix order and remaining bytes. It compares the surviving ID order and verifies deletion flags, file and directory counts, logical and allocated sizes, and the root's last-used time.

These synthetic workloads exercise specific query and index paths on one PC. Locale, background load, JIT compilation and garbage collection can affect results, especially for sub-millisecond operations. The ranges describe the observed trials only.
