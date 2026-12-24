const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING_BLOCK = `        release {
            def ksPath = System.getenv("T3INFINITY_ANDROID_KEYSTORE_PATH")
            def ksStorePassword = System.getenv("T3INFINITY_ANDROID_STORE_PASSWORD")
            def ksKeyAlias = System.getenv("T3INFINITY_ANDROID_KEY_ALIAS")
            def ksKeyPassword = System.getenv("T3INFINITY_ANDROID_KEY_PASSWORD")
            if (ksPath && ksStorePassword && ksKeyAlias && ksKeyPassword) {
                storeFile file(ksPath)
                storePassword ksStorePassword
                keyAlias ksKeyAlias
                keyPassword ksKeyPassword
            }
        }`;

const RELEASE_BUILD_SIGNING = `            def hasReleaseSigning = System.getenv("T3INFINITY_ANDROID_KEYSTORE_PATH") &&
                System.getenv("T3INFINITY_ANDROID_STORE_PASSWORD") &&
                System.getenv("T3INFINITY_ANDROID_KEY_ALIAS") &&
                System.getenv("T3INFINITY_ANDROID_KEY_PASSWORD")
            if (System.getenv("T3INFINITY_REQUIRE_RELEASE_SIGNING") == "1" && !hasReleaseSigning) {
                throw new GradleException("T3INFINITY_REQUIRE_RELEASE_SIGNING=1 requires T3INFINITY_ANDROID_* signing env vars")
            }
            signingConfig hasReleaseSigning ? signingConfigs.release : signingConfigs.debug`;

/**
 * Configures Android release signing from T3INFINITY_ANDROID_* environment variables
 * during Expo prebuild so CI builds produce release-signed APKs without committing secrets.
 */
module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes("T3INFINITY_ANDROID_KEYSTORE_PATH")) {
      const debugConfigEnd =
        /(\s*signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\n\s*\})/m;
      if (!debugConfigEnd.test(contents)) {
        throw new Error(
          "withAndroidReleaseSigning: could not locate signingConfigs.debug block in app/build.gradle",
        );
      }
      contents = contents.replace(debugConfigEnd, `$1\n${RELEASE_SIGNING_BLOCK}`);

      const releaseSigningLine =
        /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/m;
      if (!releaseSigningLine.test(contents)) {
        throw new Error(
          "withAndroidReleaseSigning: could not locate release signingConfig line in app/build.gradle",
        );
      }
      contents = contents.replace(releaseSigningLine, `$1${RELEASE_BUILD_SIGNING}`);
    }
    mod.modResults.contents = contents;
    return mod;
  });
};
