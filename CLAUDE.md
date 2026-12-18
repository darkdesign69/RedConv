# RedConv – project handoff (read this first)

RedConv is an **Android app** made from the open-source web file converter **VERT** (https://github.com/VERT-sh/VERT).
The web app is wrapped with **Capacitor 9**, plus one extra feature: **Images → PDF** (zip of images or many images → one PDF).
Owner: darkdesign69. Builds are done on **GitHub Actions only** (no local Android toolchain is assumed).

## Stack
- Web: SvelteKit (Svelte 5 runes), Vite, Tailwind 3, `@sveltejs/adapter-static`, Paraglide (i18n), package manager **Bun**.
- Conversions run on-device as WASM (ffmpeg, ImageMagick, vips, pandoc, vectorizer). Video also uses VERT's `vertd` server (`PUB_VERTD_URL`).
- Android: Capacitor 9.2 (`android/`), AGP 9.x, Gradle 9.8, compileSdk 37, **minSdk 29**, Java 21. Needs **Node 24+** for the Capacitor CLI.
- App id `sh.vert.app` (kept on purpose so the Java package didn't have to move), display name **RedConv**.

## Repo layout (only what matters)
- `src/` – the VERT web app. `src/routes/*` pages, `src/lib/converters/*` engines, `src/lib/util/*` helpers.
- `capacitor.config.ts` – appId/appName, `webDir: build`.
- `android/` – committed Capacitor Android project. `app/src/main/java/sh/vert/app/` holds our two Java files.
- `android/app/vert.keystore` – committed signing key (alias `vert`, password `vertapp123`) so every build installs over the previous one. CI secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` override it (build.gradle reads env vars).
- `.github/workflows/build.yml` and `release.yml` – the two workflows (see below). **Not inside the upload zips** (see gotchas).
- `ANDROID.md` – short human README.

## How the build works
1. `bun run build:native` = `NATIVE_BUILD=1 bun run build && cp build/200.html build/index.html`.
   `vite.config.ts` sets the adapter `fallback: "200.html"` when `NATIVE_BUILD` is set. Copying it over `index.html` gives a SPA shell, because Capacitor's local server returns `index.html` for every path without a file extension (so `/convert/` etc. work).
2. `npx cap sync android` copies `build/` into `android/app/src/main/assets/public` (git-ignored, regenerated).
3. `cd android && ./gradlew assembleRelease` → `android/app/build/outputs/apk/release/app-release.apk` (single universal APK, no native libs/ABI splits).
4. Build-time env: `PUB_*` variables are static public env for SvelteKit (`src/env.ts`). Workflows set them; analytics (`PUB_PLAUSIBLE_URL`) is empty in the app. `VERSION_CODE`/`VERSION_NAME` env vars feed `android/app/build.gradle`.

## Workflows (user style)
- **build.yml – "Apply Patch and Build APK"**: triggers on push of any root `*.zip` and on manual run. Unzips the patch(es) onto the repo and commits, then builds and uploads artifact `redconv-apk`.
  - A zip whose name contains `full` first deletes every tracked file except `.github/`, then applies. Other zips just overlay files.
  - If a zip has a single wrapper folder it steps into it, except for known project folders (`android src static scripts messages docs nginx project.inlang .github`).
  - Applied zips are removed from the repo root afterwards.
- **release.yml – "Make Release"**: manual, inputs `tag` and `prerelease`; builds and publishes `RedConv-<tag>.apk` with `softprops/action-gh-release`.

## What was changed from upstream VERT
| File | Change / reason |
| --- | --- |
| `capacitor.config.ts`, `android/**` | New Capacitor Android project, RedConv name/icons/splash (generated from `static/lettermark*.png`, pink `#FF83FB`). |
| `android/.../MainActivity.java` | Registers `FileSaverPlugin`; overrides the WebViewClient to add `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`, `Cross-Origin-Resource-Policy: cross-origin` to every locally served file. This makes the WebView cross-origin isolated so `SharedArrayBuffer` works (multithreaded ffmpeg, wasm-vips, vectorizer). Capacitor's default `SystemBars` plugin handles safe-area padding (`insetsHandling: native`). |
| `android/.../FileSaverPlugin.java` | Capacitor plugin `FileSaver` (`open` → `write`* → `close`/`abort`). Streams base64 chunks into `Downloads/VERT` via MediaStore (no storage permission, minSdk 29). Needed because WebView can't download blob URLs. |
| `src/lib/util/native.ts` | JS side: `isNativeApp()` and `saveBlobNative(blob, filename)` (3 MiB chunks, toasts on success/failure). |
| `src/lib/types/file.svelte.ts`, `src/lib/store/index.svelte.ts`, `src/lib/util/debug.svelte.ts` | Download paths (single file, "download all" zip, debug report) call `saveBlobNative` when running in the app. Web behaviour unchanged. |
| `src/lib/util/sw.ts` | Skips service-worker registration in the app (headers come from native, avoids the reload dance). |
| `vite.config.ts`, `package.json` | `NATIVE_BUILD` SPA fallback; scripts `build:native`, `android:sync`; deps `@capacitor/core|android|cli` 9.2.0. |
| `android/app/build.gradle`, `variables.gradle` | Fixed signing config from env or committed keystore; version from env; `minSdkVersion = 29`; release `minifyEnabled false`. |
| `src/lib/util/images-to-pdf.ts` | **New feature core** (see below). |
| `src/routes/images-to-pdf/+page.svelte` | **New page** "Images to PDF" (English-only strings, not in Paraglide). |
| `src/lib/components/layout/Navbar/Base.svelte` | Added a "PDF" navbar item (FileTextIcon) → `/images-to-pdf`. |
| `.github/workflows/*` | Upstream Docker/Pages workflows removed; build.yml and release.yml added. |

## Images → PDF feature
Upstream VERT has **no PDF output** (commented out in `magick-automated.ts`) and **cannot read zip files**, so this was built as a standalone page, not as a VERT converter.
- `imagesToPdf(files, {pageSize: "fit"|"a4", quality})` in `images-to-pdf.ts`.
- Zips are read with `fflate` streaming `Unzip` (+ `UnzipInflate`, `UnzipPassThrough` for stored files) so only a small slice is in memory; entries are processed as they finish. If streaming throws (e.g. odd data descriptors) it falls back to `unzipSync` per entry (whole zip in RAM).
- JPEGs (1 or 3 components, no EXIF rotation, not Adobe-RGB-transform-0) are embedded **unchanged** as `DCTDecode` XObjects. Everything else (PNG/WebP/GIF/BMP/AVIF, rotated or CMYK JPEG) goes through `createImageBitmap` → canvas (white background, max 6000 px side) → JPEG at the chosen quality.
- Per-page image data is kept as `Blob`s and the PDF is assembled from Blob parts, so memory stays low. PDF is hand-written (catalog, pages, 3 objects per page, xref).
- Pages sorted with natural order (`localeCompare` numeric) on the full entry path. `__MACOSX`, `._*`, `.DS_Store` ignored. Unreadable files are counted as skipped. HEIC/TIFF are not supported by the WebView decoder.
- Output saved via `saveBlobNative` (app) or a normal download (web) as `RedConv_<zipname>.pdf`.
- Verified in Bun/Node with generated zips (deflate and stored, progressive, grayscale, PNG fallback) using pypdf, qpdf and pdfium. The Svelte page and Android side have **not** been run on a device by Claude.

## Gotchas / lessons learned
- **Do not put `.github/` in upload zips.** The default `GITHUB_TOKEN` can't push workflow-file changes, so the patch step's `git push` would be rejected. Edit workflows by hand in GitHub.
- Don't use `android-actions/setup-android` – it failed (`Failed to find package 'tools'`). The runner already has the SDK; the workflows just accept licences with the preinstalled `sdkmanager`.
- Groovy gotcha already fixed: use `versionCode Integer.parseInt(System.getenv("VERSION_CODE") ?: "1")` (the `( ... ).toInteger()` form threw "Value is null").
- Capacitor 9 CLI refuses Node < 24 – workflows use Node 24.
- Locally/offline `bun run build` can fail at prerender if `cdn.jsdelivr.net` (Paraglide plugins) is unreachable; on GitHub it works.
- `svelte-check` errors about `m["navbar.*"]` are only because Paraglide messages weren't compiled; ignore them.
- Keep `appId` `sh.vert.app` unless you also move `android/.../java/sh/vert/app`, change `namespace`/`applicationId` and `strings.xml`.
- Patch-zip workflow: small fixes = zip containing only the changed files at their repo paths (name without "full"). Whole project = a zip named with "full".

## Ideas / not done
- Page text for Images→PDF is not translated; no progress bar, only status text; no cancel button.
- Option to hook zip/PDF into the main VERT converter UI instead of a separate tab.
- HEIC support via the bundled ImageMagick WASM could be added to the PDF page's decode step.
- Optional: change `appId` to something like `com.redconv.app`.
