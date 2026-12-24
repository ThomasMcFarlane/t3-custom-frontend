import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use(::load)
}

fun quotedBuildConfig(value: String): String =
    "\"${value.replace("\\", "\\\\").replace("\"", "\\\"")}\""

fun releaseValue(name: String): String? =
    providers.gradleProperty(name).orNull?.takeIf(String::isNotBlank)
        ?: providers.environmentVariable(name).orNull?.takeIf(String::isNotBlank)
        ?: localProperties.getProperty(name)?.takeIf(String::isNotBlank)

val releaseStoreFile = releaseValue("T3INFINITY_ANDROID_STORE_FILE")
val releaseStorePassword = releaseValue("T3INFINITY_ANDROID_STORE_PASSWORD")
val releaseKeyAlias = releaseValue("T3INFINITY_ANDROID_KEY_ALIAS")
val releaseKeyPassword = releaseValue("T3INFINITY_ANDROID_KEY_PASSWORD")
val releaseSigningValues = listOf(
    releaseStoreFile,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
)
require(releaseSigningValues.all { it == null } || releaseSigningValues.all { it != null }) {
    "Android release signing is partially configured. Set all four T3INFINITY_ANDROID_* values or none for an unsigned local build."
}
val hasReleaseSigning = releaseSigningValues.all { it != null }

val rawVersionCode = releaseValue("T3INFINITY_VERSION_CODE")
val configuredVersionCode = if (rawVersionCode == null) {
    1
} else {
    val parsed = rawVersionCode.toIntOrNull()
    require(parsed != null && parsed > 0) {
        "T3INFINITY_VERSION_CODE must be a positive integer, got: '$rawVersionCode'"
    }
    parsed
}
val configuredVersionName = releaseValue("T3INFINITY_VERSION_NAME") ?: "0.1.0"
val defaultServerUrl = releaseValue("T3INFINITY_DEFAULT_SERVER_URL") ?: ""

android {
    namespace = "dev.dynacom.t3infinity"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.dynacom.t3infinity"
        minSdk = 26
        targetSdk = 35
        versionCode = configuredVersionCode
        versionName = configuredVersionName

        buildConfigField(
            "String",
            "DEFAULT_SERVER_URL",
            quotedBuildConfig(defaultServerUrl),
        )
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(requireNotNull(releaseStoreFile))
                storePassword = requireNotNull(releaseStorePassword)
                keyAlias = requireNotNull(releaseKeyAlias)
                keyPassword = requireNotNull(releaseKeyPassword)
            }
        }
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.google.android.material:material:1.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
