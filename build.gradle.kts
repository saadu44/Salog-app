// Top-level build file where you can add configuration options common to all sub-projects/modules.
plugins {
  alias(libs.plugins.android.application) apply false
  alias(libs.plugins.kotlin.android) apply false
  alias(libs.plugins.kotlin.compose) apply false
  alias(libs.plugins.google.devtools.ksp) apply false
  alias(libs.plugins.secrets) apply false
  alias(libs.plugins.google.services) apply false
  alias(libs.plugins.firebase.crashlytics) apply false
}

// ---------------------------------------------------------------
// DIAGNOSTIC ONLY - NOT a confirmed fix, NOT to be merged to main as-is. Added 2026-11-23 to
// answer one narrow, previously-unresolved question before deciding anything else:
//
// The allprojects{} force() block below has already been proven, by this project's own CI
// (buildEnvironment, commit 3f03ca3), NOT to reach AGP's own buildscript/plugin classpath -
// that is a separate Gradle resolution scope, and it is exactly where 61 open Dependabot
// "maven" alerts trace back to (manifest_path: settings.gradle.kts), with bcprov-jdk18on
// resolving there at 1.77-1.79 depending on AGP version, never at the 1.85 this project needs.
//
// buildscript{ configurations.classpath { resolutionStrategy { force(...) } } } is a different,
// separate Gradle mechanism, confirmed (by real, merged pull requests on other Android projects)
// to close identical Dependabot alerts elsewhere - but this project resolves AGP exclusively
// through the modern plugins{} DSL above, with NO buildscript{} block anywhere else in this
// repo, and Gradle's own community has given inconsistent, non-authoritative answers to whether
// this mechanism reaches plugins{}-DSL-resolved dependencies at all. That question cannot be
// settled by documentation alone - only by running this and reading Gradle's own output.
//
// This forces ONLY org.bouncycastle:bcprov-jdk18on, and ONLY to test the mechanism - not
// bcpkix-jdk18on, not netty, not any other package the Dependabot audit also covers. The CI
// step that follows checks: (1) whether buildEnvironment now reports this as "(forced) 1.85"
// instead of the already-confirmed, unforced 1.77-1.79 baseline, and (2) whether a second,
// separate bcprov-jdk18on occurrence remains elsewhere in :app's own real dependency graph (a
// pattern another project reported hitting even after this same fix, in an internal test-
// tooling classpath this project has not yet checked for).
//
// If the diagnostic confirms this reaches bcprov-jdk18on, extending it to the other affected
// packages is a separate, later decision requiring its own authorization. If it does not, this
// block should be removed, not expanded or reworked blindly.
// ---------------------------------------------------------------
buildscript {
  configurations.classpath {
    resolutionStrategy {
      force("org.bouncycastle:bcprov-jdk18on:1.85")
    }
  }
}

// ---------------------------------------------------------------
// DEPENDABOT SECURITY FIXES (Gradle side). None of these packages are declared anywhere in this
// project's own files - every one of them is pulled in transitively, almost entirely through
// Robolectric's test-only dependency tree (Robolectric simulates the whole Android framework on
// the JVM and drags in old, unrelated libraries - XML, compression, crypto, networking - to do
// it). They never reach the real app a user installs; they only ever sit on the unit-test
// classpath. Forcing them here, globally, is the Android-side equivalent of
// functions/package.json's "overrides" block: it keeps whatever already-working version
// Robolectric expects for everything it actually uses, while bumping just the exact vulnerable
// coordinate to the version GitHub's own Dependabot advisory data names as fixed (the "fixed"
// field of each alert - see Security > Dependabot alerts on GitHub). Netty ships every one of its
// modules in one lockstep release, so all io.netty:* modules are pinned together to the single
// highest version any individual module's alert required, rather than pinning each module to a
// different patch version (mixed Netty module versions are not supported upstream).
//
// Deliberately NOT force-fixed here, after weighing the real risk of each:
// - org.jetbrains.kotlin:kotlin-gradle-plugin: GitHub's own advisory data says the fix only
//   exists as a BETA release (2.4.20-Beta1) - there is no stable release yet. Pinning the exact
//   compiler plugin that builds this whole app to a beta, to resolve a medium-severity report
//   against a tool that only ever runs on our own trusted CI machine (never shipped to a Salog
//   user), is a worse trade than leaving it alone until a stable fix exists.
// - com.google.guava:guava and 3 of the org.bouncycastle:bcprov-jdk18on alerts (the ones marked
//   "direct", not "transitive"): these are not declared anywhere in this project either - they
//   are bundled inside the Android Gradle Plugin's (currently 8.7.3) own internal tooling, a
//   known, publicly-reported AGP issue, not anything specific to Salog. The real fix is upgrading
//   AGP itself, which - unlike the test-only packages below - touches the entire build's
//   compilation, not just the test classpath, and AGP is itself never shipped to users either.
//   This sandbox has no network access to Google's/Maven's servers to actually resolve and verify
//   a new AGP version compiles cleanly before pushing it, so - exactly like the Kotlin plugin
//   above - it is safer left for a deliberate, separately-tested AGP upgrade than guessed at
//   blindly here.
// ---------------------------------------------------------------
allprojects {
  configurations.all {
    resolutionStrategy {
      eachDependency {
        if (requested.group == "io.netty") useVersion("4.1.137.Final")
      }
      force(
        "org.bouncycastle:bcprov-jdk18on:1.85",
        "org.bouncycastle:bcpkix-jdk18on:1.85",
        "com.google.protobuf:protobuf-java:3.25.5",
        "org.jdom:jdom2:2.0.6.1",
        "commons-io:commons-io:2.14.0",
        "org.apache.commons:commons-compress:1.26.0",
        "org.bitbucket.b_c:jose4j:0.9.6",
        // Guava has not published a bare "X.Y.Z" version in years - every release ships as both
        // "X.Y.Z-jre" and "X.Y.Z-android" (confirmed: 33.7.2-jre is published; 33.7.2-android
        // follows the same lockstep pattern every prior 33.x release used). The first attempt at
        // this line used the bare "33.7.2" from Dependabot's advisory data directly, which failed
        // CI with "Could not find com.google.guava:guava:33.7.2." - the advisory names the fixed
        // semver, not the exact Maven coordinate. "-android" is the right flavor for this project.
        "com.google.guava:guava:33.7.2-android",
      )
    }
  }
}
