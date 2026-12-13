import com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
  alias(libs.plugins.android.application)
  // kotlin-android removed (ROUND 6, 2026-11-24, part of fixing the AGP-8.x-vs-Gradle-9.9.1
  // incompatibility that GitHub's own "Automatic Dependency Submission (Gradle)" check hit after
  // the round-5 AGP 8.13.2 fix for alert #58 was merged -- see the root build.gradle.kts note and
  // this round's commit message for the full chain of evidence). AGP 9.0+ has built-in Kotlin
  // support and its release notes say org.jetbrains.kotlin.android "is not compatible with the
  // new DSL" AGP 9 uses, so it must come out rather than just being left unused.
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.google.devtools.ksp)
  alias(libs.plugins.secrets)
  alias(libs.plugins.google.services)
  alias(libs.plugins.firebase.crashlytics)
}

// Robolectric's own runtime downloader for its "android-all" SDK jar can hang forever with
// zero output in CI (confirmed: six straight CI runs sat silent until timeout). This makes
// Gradle's own dependency resolver -- rock solid all session, unlike Robolectric's own
// downloader -- fetch that exact jar instead; robolectric.offline/dependency.dir below then
// tell Robolectric to read it from disk and never try to download anything itself.
val robolectricDeps by configurations.creating {
  isCanBeConsumed = false
  isCanBeResolved = true
}

// Exact coordinate for API 34 ("Android 14"), discovered from Robolectric's own error
// message once offline mode was forced on: the one true source, not guessed.
dependencies.add("robolectricDeps", "org.robolectric:android-all-instrumented:14-robolectric-10818077-i7")

val robolectricJarsDir = layout.buildDirectory.dir("robolectric-jars")

val fetchRobolectricJars by tasks.registering(Copy::class) {
  from(robolectricDeps)
  into(robolectricJarsDir)
}

// Permanent, account/repo-independent versionCode: the number of commits in this checkout's git
// history. Unlike the GITHUB_RUN_NUMBER this replaces (which starts over at 1 the moment the project
// moves to a new GitHub Actions run-number counter - exactly what happened when this project moved to
// a new repository), the commit count travels WITH the git history itself, across any clone, account,
// or repository, and can only ever go up. Requires a real, non-shallow git checkout - never falls back
// to a guessed number, so a plain ZIP export (no .git folder) or a shallow CI checkout fails loudly
// here instead of silently producing an unstable build number.
fun gitCommitCount(): Int {
  val gitDir = File(rootDir, ".git")
  require(gitDir.exists()) {
    "No .git directory found at $rootDir - a permanent versionCode is computed from real git commit " +
      "history (git rev-list --count HEAD), never from a CI run number or a guessed fallback, so a " +
      "plain ZIP export (no .git folder) cannot build a signed Release here. Clone the repository " +
      "with git instead."
  }
  val proc = ProcessBuilder("git", "rev-list", "--count", "HEAD")
    .directory(rootDir)
    .redirectErrorStream(true)
    .start()
  val output = proc.inputStream.bufferedReader().readText().trim()
  val exitCode = proc.waitFor()
  val count = output.toIntOrNull()
  require(exitCode == 0 && count != null) {
    "Could not determine a permanent versionCode from git history (`git rev-list --count HEAD` " +
      "exited $exitCode, output: '$output'). If this is a SHALLOW clone (e.g. actions/checkout without " +
      "fetch-depth: 0), the commit count is incomplete and unstable - fetch full history instead of " +
      "guessing a version."
  }
  return count
}

val permanentVersionCode = gitCommitCount()

android {
  namespace = "com.example"
  compileSdk = 36

  defaultConfig {
    applicationId = "com.salog.app"
    minSdk = 24
    // Android 16. Since 31 August 2026 Google Play accepts a new app or an update only if it targets
    // API level 36 (the extension ran out on 1 November 2026); with 35 here, no update of this app
    // could be published any more. https://developer.android.com/google/play/requirements/target-sdk
    targetSdk = 36
    // Permanent, account/repo-independent build number - see gitCommitCount() above.
    versionCode = permanentVersionCode
    versionName = "1.0.$permanentVersionCode"

    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }

  signingConfigs {
    create("release") {
      val keystorePath = System.getenv("KEYSTORE_PATH") ?: "${rootDir}/my-upload-key.jks"
      storeFile = file(keystorePath)
      storePassword = System.getenv("STORE_PASSWORD")
      keyAlias = "upload"
      keyPassword = System.getenv("KEY_PASSWORD")
    }
    create("debugConfig") {
      storeFile = file("${rootDir}/debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
  }

  buildTypes {
    release {
      isCrunchPngs = false
      // R8 on (3 December 2026): the code that is never reached is left out and the names in what
      // remains are shortened - a smaller app, and one that is not laid open to whoever unpacks it.
      // The app's own code looks nothing up by name (no reflection, no JSON-to-class mapping), and the
      // libraries bring their own keep rules; app/proguard-rules.pro adds what crash reports need.
      // Resources are not shrunk: that is a separate step, with risks of its own.
      isMinifyEnabled = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      signingConfig = signingConfigs.getByName("release")
    }
    debug { signingConfig = signingConfigs.getByName("debugConfig") }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  testOptions {
    unitTests {
      isIncludeAndroidResources = true
      all {
        // Robolectric's own runtime downloader for its android-all SDK jar hangs forever
        // with zero output in this CI environment (confirmed across SDK 34, SDK 35, and two
        // JDK versions). Gradle fetches that exact jar itself instead (see top of file),
        // and these two properties tell Robolectric to read it from disk rather than ever
        // trying to download anything on its own.
        it.dependsOn(fetchRobolectricJars)
        it.systemProperty("robolectric.offline", "true")
        it.systemProperty("robolectric.dependency.dir", robolectricJarsDir.get().asFile.absolutePath)
      }
    }
  }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }

  // Moved from a top-level sibling kotlin{} block into here (ROUND 6, 2026-11-24, part of the
  // AGP 9.0 migration -- see the plugins{} comment above for why AGP 9 was needed at all): the
  // ROUND 4 top-level `kotlin { compilerOptions {...} }` block was correct for AGP 8.13.2 +
  // the separate org.jetbrains.kotlin.android plugin, but AGP 9's built-in-Kotlin docs/examples
  // (developer.android.com/build/migrate-to-built-in-kotlin, via the Flutter AGP-9 migration
  // guide's own before/after example) nest this same compilerOptions{} block INSIDE android{}
  // instead. Same JVM target, same compiler flag -- different DSL placement only.
  kotlin {
    compilerOptions {
      jvmTarget = JvmTarget.fromTarget("11")
      freeCompilerArgs.add("-Xskip-metadata-version-check")
    }
  }
}

secrets {
  propertiesFileName = ".env"
  defaultPropertiesFileName = ".env.example"
  ignoreList.add("FIREBASE_APPCHECK_DEBUG_TOKEN")
}

googleServices { missingGoogleServicesStrategy = MissingGoogleServicesStrategy.WARN }

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.firebase.bom))
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.camera.camera2)
  implementation(libs.androidx.camera.core)
  implementation(libs.androidx.camera.lifecycle)
  implementation(libs.androidx.camera.view)
  implementation(libs.androidx.camera.video)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.compose.material.icons.extended)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.androidx.navigation.compose)
  implementation(libs.androidx.room.ktx)
  implementation(libs.androidx.room.runtime)
  implementation(libs.coil.compose)
  implementation(libs.media3.transformer)
  implementation(libs.media3.effect)
  implementation(libs.media3.common)
  implementation(libs.media3.exoplayer)
  implementation(libs.koin.android)
  implementation(libs.firebase.ai)
  implementation(libs.firebase.firestore)
  implementation(libs.firebase.messaging)
  implementation(libs.firebase.crashlytics)
  implementation(libs.firebase.analytics)
  implementation(libs.firebase.auth)
  implementation(libs.androidx.credentials)
  implementation(libs.androidx.credentials.play.services)
  implementation(libs.googleid)
  implementation(libs.firebase.appcheck.recaptcha)
  implementation(libs.firebase.appcheck.playintegrity)
  implementation(libs.firebase.appcheck.debug)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  implementation("org.jetbrains.kotlin:kotlin-reflect:2.0.21")
  implementation(libs.okhttp)
  // Salog Store's screens, opened from the marketplace's "Salog Store" row (see storecore/build.gradle.kts)
  implementation(project(":storecore"))
  testImplementation(libs.androidx.compose.ui.test.junit4)
  testImplementation(libs.androidx.core)
  testImplementation(libs.androidx.junit)
  testImplementation(libs.junit)
  testImplementation(libs.kotlinx.coroutines.test)
  testImplementation(libs.robolectric)
  androidTestImplementation(platform(libs.androidx.compose.bom))
  androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  androidTestImplementation(libs.androidx.espresso.core)
  androidTestImplementation(libs.androidx.junit)
  androidTestImplementation(libs.androidx.runner)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
  debugImplementation(libs.androidx.compose.ui.tooling)
  "ksp"(libs.androidx.room.compiler)
}
