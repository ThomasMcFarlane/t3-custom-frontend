# T3 Infinity Android Mobile App (`dev.dynacom.t3infinity`)

Thin Kotlin/Android WebView host for `t3-infinity` with native per-group and per-thread Android `NotificationChannel`s, deep-link routing, and microphone permission bridging for voice dictation without any self-hosted push relay.

## Features
- **Full `t3-infinity` UI parity:** loads your live `t3-infinity` web bundle with HTTP asset caching, third-party cookies for embedded Momento widgets, edge-to-edge dark system bars, and IME-aware keyboard resizing.
- **Per-group & per-thread notifications:** dynamic Android `NotificationChannel`s grouped under *Sidebar Groups* and *Threads*, with in-app mode overrides (*Inherit*, *All updates*, *Needs input only*, *Muted*) plus one-tap links to Android's system sound/vibration settings.
- **Main-frame origin-locked bridge:** live notifications, metadata sync, and theme sync bridge through `WebViewCompat.addWebMessageListener` (`window.T3InfinityAndroid`) locked to the configured server origin and main frame only.
- **Native recovery & settings access:** launcher shortcut and load/renderer-error recovery screens always allow changing the server URL or opening notification settings.
- **Signed APK delivery:** built and verified via `.github/workflows/android.yml` on `ubuntu-latest` (debug + unsigned release R8 check on PRs; signed release APK once encrypted `T3INFINITY_ANDROID_*` GitHub Actions secrets are configured).

## Local Build & Test
```bash
cd mobile
./gradlew testDebugUnitTest assembleDebug assembleRelease
```

## Release Signing Configuration
Set all four environment variables or Gradle properties (never commit keystores):
- `T3INFINITY_ANDROID_STORE_FILE`
- `T3INFINITY_ANDROID_STORE_PASSWORD`
- `T3INFINITY_ANDROID_KEY_ALIAS`
- `T3INFINITY_ANDROID_KEY_PASSWORD`
- Optional `T3INFINITY_ANDROID_CERT_SHA256` to assert the expected signing certificate fingerprint in CI.
