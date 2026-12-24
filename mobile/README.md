# T3 Infinity Android Mobile App (`dev.dynacom.t3infinity`)

Thin Kotlin/Android WebView host for `t3-infinity` with native per-group and per-thread Android `NotificationChannel`s, deep-link routing, microphone permission bridging for voice dictation, and optional foreground sync without any self-hosted push relay.

## Features
- **Full `t3-infinity` UI parity:** loads your live `t3-infinity` web bundle with HTTP asset caching, third-party cookies for embedded Momento widgets, edge-to-edge dark system bars, and IME-aware keyboard resizing.
- **Per-group & per-thread notifications:** dynamic Android `NotificationChannel`s grouped under *Sidebar Groups* and *Threads*, with in-app mode overrides (*Inherit*, *All updates*, *Needs input only*, *Muted*) plus one-tap links to Android's system sound/vibration settings.
- **Zero self-hosted push relay:** live notifications bridge directly through `window.T3InfinityAndroid` with an optional user-toggleable foreground sync service.
- **Signed APK delivery:** built and verified via `.github/workflows/android.yml` on `ubuntu-latest` using encrypted GitHub Actions secrets backed by Cloudwarden.

## Local Build & Test
```bash
cd mobile
./gradlew testDebugUnitTest assembleDebug
```

## Release Signing Configuration
Set all four environment variables or Gradle properties (never commit keystores):
- `T3INFINITY_ANDROID_STORE_FILE`
- `T3INFINITY_ANDROID_STORE_PASSWORD`
- `T3INFINITY_ANDROID_KEY_ALIAS`
- `T3INFINITY_ANDROID_KEY_PASSWORD`
