plugins {
    id("com.android.application")
}

android {
    namespace = "app.pandesh.phone"
    compileSdk = 35
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "app.pandesh.phone"
        minSdk = 26
        targetSdk = 35
        // Pandesh's own build number, so the page can say that a newer app is ready.
        versionCode = (project.findProperty("pandeshBuild") as String?)?.toInt() ?: 1
        versionName = "1.0.$versionCode"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // Its checker is a download of its own; the PC that builds Pandesh works without the internet.
    lint { checkReleaseBuilds = false }
    buildTypes {
        // Handed out by the PC that built it, signed with that PC's key (apps/desktop/scripts/lib/phone-app.mjs).
        release { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("debug") }
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
