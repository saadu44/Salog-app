import com.google.gms.googleservices.GoogleServicesPlugin.MissingGoogleServicesStrategy
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// SALOG STORE (com.salog.store): the company's own wholesale shop, as an app of its own.
// It signs in with the same Firebase accounts as Salog and talks to the same server
// (functions/store.js). It shares nothing else with :app - no code, no database on the phone.
//
// Firebase: this app has to be registered in the Salog Firebase project under the package name
// com.salog.store, and the google-services.json that Firebase then gives put at
// store/google-services.json. Until that is done the build still succeeds (the strategy below only
// warns) and the app says, on its first screen, that it is not set up yet.

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.google.services)
}

// The same permanent build number as :app uses: the number of commits in this checkout.
fun gitCommitCount(): Int {
  require(File(rootDir, ".git").exists()) { "No .git directory at $rootDir: the build number is the number of commits, so a real git clone is needed." }
  val proc = ProcessBuilder("git", "rev-list", "--count", "HEAD").directory(rootDir).redirectErrorStream(true).start()
  val output = proc.inputStream.bufferedReader().readText().trim()
  val exitCode = proc.waitFor()
  val count = output.toIntOrNull()
  require(exitCode == 0 && count != null) { "Could not count commits (git exited $exitCode: '$output'). A shallow clone is not enough." }
  return count
}

val permanentVersionCode = gitCommitCount()

android {
  namespace = "com.salog.store"
  compileSdk = 36

  defaultConfig {
    applicationId = "com.salog.store"
    minSdk = 24
    targetSdk = 36
    versionCode = permanentVersionCode
    versionName = "1.0.$permanentVersionCode"
  }

  signingConfigs {
    // the company's one upload key, as for :app; present only where a release is really built (CI)
    create("release") {
      val keystorePath = System.getenv("KEYSTORE_PATH") ?: "${rootDir}/my-upload-key.jks"
      storeFile = file(keystorePath)
      storePassword = System.getenv("STORE_PASSWORD")
      keyAlias = "upload"
      keyPassword = System.getenv("KEY_PASSWORD")
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      signingConfig = signingConfigs.getByName("release")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
  kotlin {
    compilerOptions {
      jvmTarget = JvmTarget.fromTarget("11")
      freeCompilerArgs.add("-Xskip-metadata-version-check")
      freeCompilerArgs.add("-opt-in=androidx.compose.material3.ExperimentalMaterial3Api")
      freeCompilerArgs.add("-opt-in=androidx.compose.foundation.layout.ExperimentalLayoutApi")
    }
  }
}

googleServices { missingGoogleServicesStrategy = MissingGoogleServicesStrategy.WARN }

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.firebase.bom))
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.ui.graphics)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.coil.compose)
  implementation(libs.firebase.auth)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  implementation(libs.okhttp)
  testImplementation(libs.junit)
}
