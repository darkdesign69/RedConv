# RedConv (VERT for Android)

This is the [VERT](https://github.com/VERT-sh/VERT) web app wrapped in an Android app with
[Capacitor](https://capacitorjs.com). Everything (ffmpeg, ImageMagick, vips, pandoc… as WASM) runs
on-device, same as the website.

## Get the APK

1. Push this repo to GitHub.
2. Go to **Actions → Build Android APK**. It runs on every push to `main`.
3. Open the finished run and download the **VERT-apk** artifact (a zip containing `VERT-x.y.z.apk`).
4. Install it on your phone (allow "install unknown apps").

For a proper release page: push a tag (`git tag v1.0.0 && git push --tags`) or run the workflow manually
with **publish_release** ticked. The APK is attached to a GitHub Release.

## What was changed from upstream VERT

| Change | Why |
| --- | --- |
| `capacitor.config.ts`, `android/` | Capacitor Android project (`sh.vert.app`, Android 10+) |
| `MainActivity.java` | Adds COOP/COEP headers to local files so `SharedArrayBuffer` works (multithreaded ffmpeg, wasm-vips, vectorizer) |
| `FileSaverPlugin.java` + `src/lib/util/native.ts` | WebView can't download blob URLs, so converted files are streamed into **Downloads/VERT** |
| `file.svelte.ts`, `store/index.svelte.ts`, `debug.svelte.ts` | Use the native save when running in the app |
| `sw.ts` | No service worker in the app (headers are native, no reload dance) |
| `vite.config.ts`, `build:native` script | SPA fallback so every route works from the app's single `index.html` |
| `.github/workflows/android.yml` | Builds the signed APK. The upstream Pages/Docker workflows were removed |

## Signing

A key is committed at `android/app/vert.keystore` (password `vertapp123`, alias `vert`) so each build
installs over the last one. To use your own key, add these repo secrets and the workflow picks them up:
`KEYSTORE_BASE64` (`base64 -w0 my.keystore`), `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`.

## Local build

Needs Node 24+, Bun, JDK 21 and the Android SDK.

```bash
bun install
bun run android:sync
cd android && ./gradlew assembleRelease
# APK: android/app/build/outputs/apk/release/app-release.apk
```

## Notes

- Video conversion is the same as the website: it uses the VERT video server (`vertd`) unless you point
  `PUB_VERTD_URL` at your own. Everything else is local.
- Analytics are off in the app (`PUB_PLAUSIBLE_URL` is empty in the workflow).
- Very large files are limited by phone RAM, like the browser.
