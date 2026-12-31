plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val generatedFeedbackAssets = layout.buildDirectory.dir("generated/feedback-assets")
val generateFeedbackAssets = tasks.register<Exec>("generateFeedbackAssets") {
    workingDir = rootDir
    commandLine(
        "bun",
        "--no-install",
        "tools/generate-feedback-assets.ts",
        generatedFeedbackAssets.get().asFile.absolutePath,
    )
    inputs.file(rootProject.file("tools/generate-feedback-assets.ts"))
    inputs.files(
        rootProject.file("../web/src/sessions/presentation/progress-messages.ts"),
        rootProject.file("../web/src/sessions/presentation/progress-theme.ts"),
        rootProject.file("../web/src/sessions/presentation/progress-themes-lively.ts"),
        rootProject.file("../web/src/sessions/presentation/progress-themes-mood.ts"),
        rootProject.file("../web/src/sessions/presentation/progress-themes-world.ts"),
    )
    outputs.file(generatedFeedbackAssets.map { it.file("feedback-themes.json") })
}

android {
    namespace = "in.akashk.goldfinch"
    compileSdk = 37

    defaultConfig {
        applicationId = "in.akashk.goldfinch"
        minSdk = 36
        targetSdk = 37
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
    }
    sourceSets {
        getByName("main") {
            assets.srcDir(generatedFeedbackAssets.get().asFile)
        }
    }
}

tasks.named("preBuild").configure {
    dependsOn(generateFeedbackAssets)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.03.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.compose.material3:material3")
    implementation("com.mikepenz:multiplatform-markdown-renderer:0.41.0")
    implementation("com.mikepenz:multiplatform-markdown-renderer-m3:0.41.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
