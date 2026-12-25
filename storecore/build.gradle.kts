import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// THE SHOP ITSELF - every screen of Salog Store (goods, basket, checkout, orders, credit) and
// everything they need, written once and used by two apps:
//   :store  - the Salog Store app (com.salog.store), which is nothing but this with an icon;
//   :app    - Salog, which opens the same screens from its marketplace ("Salog Store" row), so
//             that someone with Salog alone can buy from the shop without another app.
// One copy on purpose: the screens deal with money, and two copies of them would drift apart.
// It has no resources and no manifest entries of its own - each app declares StoreActivity itself.

plugins {
  alias(libs.plugins.android.library)
  alias(libs.plugins.kotlin.compose)
}

// THE TEST OF THE PAPER'S DRAWING (PaperDrawingTest) draws an invoice for real, under Robolectric. As in :app, Robolectric's
// own downloader of its Android jar hangs in CI - so Gradle fetches that exact jar, and Robolectric is told to read it from disk.
val robolectricDeps by configurations.creating {
  isCanBeConsumed = false
  isCanBeResolved = true
}
dependencies.add("robolectricDeps", "org.robolectric:android-all-instrumented:14-robolectric-10818077-i7")
val robolectricJarsDir = layout.buildDirectory.dir("robolectric-jars")
val fetchRobolectricJars by tasks.registering(Copy::class) {
  from(robolectricDeps)
  into(robolectricJarsDir)
}

android {
  namespace = "com.salog.store.core"
  compileSdk = 36

  defaultConfig {
    minSdk = 24
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
  }
  buildFeatures {
    compose = true
  }
  testOptions {
    unitTests {
      isIncludeAndroidResources = true
      all {
        it.dependsOn(fetchRobolectricJars)
        it.systemProperty("robolectric.offline", "true")
        it.systemProperty("robolectric.dependency.dir", robolectricJarsDir.get().asFile.absolutePath)
      }
    }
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
  // the world's telephone numbers, country by country (Phones.kt): Google's own, as Android and the big apps use. api: Salog's sign-up uses it too.
  api(libs.libphonenumber)
  // the phone's own numbers offered as one starts to write one (PhoneField.kt: Google's Phone Number Hint, no permission asked)
  implementation(libs.play.services.auth)
  implementation(libs.firebase.auth)
  // the shop's goods are read straight from the database, and from its copy on the phone (Catalogue.kt)
  implementation(libs.firebase.firestore)
  // notices from the shop (Push.kt). Used by the Salog Store app only; Salog has this library already.
  implementation(libs.firebase.messaging)
  // App Check: proof to the shop's server that a request comes from this app on a real phone (the server decides whether to insist: STORE_APP_CHECK)
  implementation(libs.firebase.appcheck.playintegrity)
  // what happens in the shop, counted: goods looked at, put in the basket, checkouts begun, orders bought (Analytics.kt)
  implementation(libs.firebase.analytics)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.core)
  implementation(libs.okhttp)
  testImplementation(libs.junit)
  testImplementation(libs.robolectric)
  // PICTURES OF THE SCREENS (StoreScreensTest): the shop's screens drawn for real under Robolectric, as on a phone, and
  // kept as pictures (build/screens) that CI hands over with each build - how the screens are looked at without a phone.
  testImplementation(platform(libs.androidx.compose.bom))
  testImplementation(libs.androidx.compose.ui.test.junit4)
  testImplementation(libs.androidx.junit)
  debugImplementation(libs.androidx.compose.ui.test.manifest)
}
