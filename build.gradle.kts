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
// DEPENDABOT SECURITY FIXES (Gradle root buildscript/plugin classpath). The allprojects{} block
// below already force-fixes org.bouncycastle:bcprov-jdk18on and bcpkix-jdk18on to 1.85 for this
// project's own application/test dependency graph - but this project has had 10 bcprov-jdk18on
// and 2 bcpkix-jdk18on Dependabot alerts open regardless, all attributed to manifest_path
// "settings.gradle.kts". That manifest path is this project's OWN root buildscript/plugin
// classpath - the dependencies used to resolve the Android Gradle Plugin itself and its own
// internal tooling, not anything the allprojects{} block's configurations.all{} can reach, since
// that only governs application/subproject configurations. This project's own CI confirmed the
// gap directly: with only the allprojects{} block in place, root buildEnvironment still showed
// bcprov-jdk18on resolving unforced at 1.77-1.79 in this classpath (commit 3f03ca3).
//
// This separate buildscript { configurations.classpath { resolutionStrategy { force(...) } } }
// block reaches that other scope instead - confirmed by two real CI runs on this project, not
// assumed from documentation or another project's experience:
//   - Run 45264492553 (bcprov-jdk18on alone): root buildEnvironment showed bcprov-jdk18on move
//     from unforced 1.79 to forced 1.85; no second, unforced bcprov occurrence anywhere in
//     :app's own full, unfiltered dependency graph; full build+unit-test+APK/AAB build+signing
//     cycle still succeeded.
//   - Run 45279921093 (all three modules together, same as below): root buildEnvironment showed
//     bcprov-jdk18on, bcpkix-jdk18on AND bcutil-jdk18on all resolving to 1.85; the real
//     bcpkix-jdk18on:1.85 and bcutil-jdk18on:1.85 artifacts' own published POM metadata each
//     declare the next module in the chain at a matching 1.85 version (Bouncy Castle ships these
//     three "-jdk18on" modules as version-coupled siblings - forcing bcprov alone while leaving
//     bcpkix/bcutil on an older version is a combination Bouncy Castle itself never ships or
//     tests); no bouncycastle line anywhere in :app's own full, unfiltered dependency graph
//     resolved to anything other than 1.85; and the full build+unit-test+APK/AAB build+signing
//     cycle again succeeded.
//
// bcutil-jdk18on itself currently carries no Dependabot alert of its own (unexplained - possibly
// GitHub's advisory database has no published CVE naming this specific module), but it is forced
// here alongside bcprov/bcpkix anyway, for the version-coupling reason above.
// ---------------------------------------------------------------
buildscript {
  configurations.classpath {
    resolutionStrategy {
      force(
        "org.bouncycastle:bcprov-jdk18on:1.85",
        "org.bouncycastle:bcpkix-jdk18on:1.85",
        "org.bouncycastle:bcutil-jdk18on:1.85",
      )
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
