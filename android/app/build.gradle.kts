plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.makerplace.boox"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.makerplace.boox"
        minSdk = 29
        targetSdk = 34
        versionCode = 22
        versionName = "0.5.8"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    sourceSets {
        // The web app is copied into assets/www at build time by
        // manual-build/build.sh; for Android Studio, copy the repo's web
        // files (index.html, style.css, js/, vendor/, icons/,
        // manifest.webmanifest) into app/src/main/assets/www first.
        getByName("main").assets.srcDirs("src/main/assets")
    }
}

dependencies {
    // Onyx SDK from the official repo (see settings.gradle.kts).
    // Verified Dec 11, 2026: repo reachable, AAR SHA-1s matched.
    // pen's POM carries onyxsdk-penbrush:1.1.2 at compile scope
    // (verified in manual-build/libs/onyxsdk-pen-1.5.9.pom), so the
    // Neo*Pen classes InkOverlayView imports for v0.2.0 bitmap
    // capture arrive transitively; penbrush in turn carries
    // onyxsdk-pennative:1.0.5 (libneopen_jni.so) at runtime scope.
    // No explicit penbrush line needed. Note: pen and pennative
    // AARs each ship a different libc++_shared.so — a Gradle build
    // may need packaging jniLibs pickFirst for it (the manual
    // build keeps pen's proven copy; see libs/README-onyx-sdk.md).
    implementation("com.onyx.android.sdk:onyxsdk-pen:1.5.9")
    implementation("com.onyx.android.sdk:onyxsdk-device:1.3.7")
    implementation("com.onyx.android.sdk:onyxsdk-base:1.8.10")
    // Onyx SDK reflects into EPD framework APIs and silently no-ops
    // when a lookup fails; lift hidden-API restrictions at startup.
    implementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.2")
}
