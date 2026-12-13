// Top-level build file where you can add configuration options common to all sub-projects/modules.
plugins {
  alias(libs.plugins.android.application) apply false
  alias(libs.plugins.android.library) apply false   // :storecore, the shop's screens shared by :app and :store
  // kotlin-android deliberately NOT applied here anymore: AGP 9.0+ has "built-in Kotlin" support
  // enabled by default, and its own release notes say the separate org.jetbrains.kotlin.android
  // plugin "is not compatible with the new DSL" that AGP 9 uses. See the matching note in
  // app/build.gradle.kts for the Kotlin-version-pinning and compilerOptions{} follow-up.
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
//
// ROUND 2 (2026-11-24): after the Bouncy Castle fix above merged and closed, the remaining 49
// open maven Dependabot alerts were checked the same way - every single one of them is ALSO
// attributed to manifest_path "settings.gradle.kts", i.e. this exact same root buildscript/plugin
// classpath, not a new or different problem. All but one of those packages (io.netty:*,
// com.google.guava:guava, com.google.protobuf:protobuf-java, org.jdom:jdom2,
// commons-io:commons-io, org.apache.commons:commons-compress, org.bitbucket.b_c:jose4j) are
// already force-fixed in the allprojects{} block below, at versions already confirmed safe for
// this project's own application/test dependency graph - they are simply added here too, at the
// identical versions, so the fix reaches this second scope as well. This closed all 48 of those
// alerts (41 io.netty: across netty-codec-http/-http2/-handler/-codec/-common/-handler-proxy,
// including 1 critical SNI-routing-bypass report on netty-handler; 1 guava; 2 commons-compress;
// 1 each of protobuf-java/jdom2/commons-io/jose4j), confirmed closed via the Dependabot API after
// merge, not assumed from CI success alone.
//
// The earlier note below about guava and 3 "direct" bcprov-jdk18on alerts needing an AGP upgrade
// predates the discovery of this buildscript{} mechanism and is now out of date for guava - see
// the correction in that comment. org.jetbrains.kotlin:kotlin-gradle-plugin is deliberately still
// NOT included here; see that same note for why, and for a 2026-11-24 update on its fix version.
//
// ROUND 3 (2026-11-24): merging ROUND 2 above (which upgraded org.apache.commons:commons-compress
// from unforced 1.21 to forced 1.26.0, to close ITS OWN alert) immediately surfaced a brand-new
// alert (#67, created at 10:08:32Z, i.e. minutes after that merge - confirmed via the Dependabot
// API to NOT have existed in the prior 49-alert set) for org.apache.commons:commons-lang3:3.14.0
// (CVE-2025-48924, uncontrolled recursion). Root cause traced via GitHub's own read-only
// dependency-graph SBOM API (zero new CI runs needed): the SBOM's own relationship edges show
// exactly one parent, "org.apache.commons:commons-compress@1.26.0 DEPENDS_ON
// org.apache.commons:commons-lang3@3.14.0" - i.e. commons-compress 1.26.0 itself pulls in
// commons-lang3 as a transitive dependency that commons-compress 1.21 apparently did not expose
// the same way in this classpath. Same category as every other package here (Robolectric-only
// test tooling, never shipped to a Salog user). Dependabot's own data names 3.18.0 as
// first_patched_version (vulnerable_version_range ">= 3.0, < 3.18.0"), so that is forced here too.
//
// ROUND 7 (2026-11-24): after the AGP 9.5.0 + Gradle 9.9.1 fix (see the kotlin-gradle-plugin note
// below, now superseded - that bump is done and merged) restored GitHub's "Automatic Dependency
// Submission", Dependabot immediately surfaced a brand-new alert (#68, CVE-2020-13956, "Cross-site
// scripting in Apache HttpClient", vulnerable_version_range "< 4.5.13") for
// org.apache.httpcomponents:httpclient. Traced via the dependency-graph SBOM's own relationship
// edges (zero new CI needed to find the source): this comes from AGP 9.5.0 ITSELF
// (com.android.tools.build:gradle:9.5.0), through its own internal tooling -
// com.android.tools:sdklib:32.5.0 and com.android.tools.analytics-library:crash:32.5.0 - both of
// which depend on org.apache.httpcomponents:httpmime:4.5.6, which in turn declares httpclient at
// the same lockstep 4.5.6 (same release-together pattern as Bouncy Castle's three modules above).
// Never declared anywhere in this project's own files; never shipped to a Salog user - same
// category as everything else in this file.
// Chose 4.5.14, not the bare 4.5.13 minimum Dependabot's advisory names, because the SBOM shows
// com.android.tools.analytics-library:crash:32.5.0 ALSO directly depends on httpclient:4.5.14
// itself - i.e. AGP 9.5.0's own internal tooling already requests and runs against exactly that
// version elsewhere in this same buildscript classpath, so it's proven compatible here already,
// not an untested pick. (The SBOM shows both 4.5.6 and 4.5.14 resolved simultaneously, confirming
// Gradle's per-configuration conflict resolution doesn't uniformly pick the higher version the way
// it did for kotlin-gradle-plugin below - the vulnerable 4.5.6 is a real resolved occurrence in at
// least one configuration here, not just a shadowed/moot declared edge.)
// ---------------------------------------------------------------
buildscript {
  configurations.classpath {
    resolutionStrategy {
      eachDependency {
        if (requested.group == "io.netty") useVersion("4.1.137.Final")
      }
      force(
        "org.bouncycastle:bcprov-jdk18on:1.85",
        "org.bouncycastle:bcpkix-jdk18on:1.85",
        "org.bouncycastle:bcutil-jdk18on:1.85",
        "com.google.protobuf:protobuf-java:3.25.5",
        "org.jdom:jdom2:2.0.6.1",
        "commons-io:commons-io:2.14.0",
        "org.apache.commons:commons-compress:1.26.0",
        "org.apache.commons:commons-lang3:3.18.0",
        "org.bitbucket.b_c:jose4j:0.9.6",
        "com.google.guava:guava:33.7.2-android",
        "org.apache.httpcomponents:httpclient:4.5.14",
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
// RESOLVED (2026-11-24, ROUND 6): org.jetbrains.kotlin:kotlin-gradle-plugin, previously listed
// below as "deliberately NOT force-fixed" (that old note said JetBrains had only shipped a BETA
// fix and that a direct 4-minor-version compiler jump on Kotlin 2.0.21 carried too much risk to
// bundle in here without its own separate, tested change) - alert #58 (CVE-2026-53914) is now
// confirmed "fixed" by Dependabot's own API. It was NOT fixed by adding a force() entry here:
// the project's own AGP 9.5.0 + Gradle 9.9.1 + built-in-Kotlin migration (its own separately
// authorized, separately tested change, exactly as that old note said this would need) made
// Kotlin's own version-catalog-pinned 2.4.20 (via the kotlin-compose plugin) win Gradle's normal
// version-conflict resolution for kotlin-gradle-plugin too, confirmed via buildEnvironment showing
// "2.2.10 -> 2.4.20". See gradle/libs.versions.toml and app/build.gradle.kts for that change.
//
// CORRECTION (2026-11-24): this note previously also listed com.google.guava:guava here, on the
// theory that it (and some "direct" bcprov-jdk18on alerts) were bundled inside the Android Gradle
// Plugin's own internal tooling and could only be fixed by upgrading AGP itself. That was before
// this project discovered (see the buildscript{} block above) that AGP's own buildscript/plugin
// classpath can be reached directly with resolutionStrategy.force(), without touching AGP's
// version at all. guava is now force-fixed there too, at the same 33.7.2-android used below.
//
// ROUND 3 (2026-11-24): org.apache.commons:commons-lang3 added below too, at the same 3.18.0 used
// in the buildscript{} block above - see that block's comment for the full story (alert #67,
// CVE-2025-48924, surfaced as a transitive dependency of commons-compress 1.26.0 itself).
//
// ROUND 7 (2026-11-24): org.apache.httpcomponents:httpclient added below too, at the same 4.5.14
// used in the buildscript{} block above - see that block's comment for the full story (alert #68,
// CVE-2020-13956, surfaced from AGP 9.5.0's own internal tooling once ROUND 6 above restored
// GitHub's "Automatic Dependency Submission").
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
        "org.apache.commons:commons-lang3:3.18.0",
        "org.bitbucket.b_c:jose4j:0.9.6",
        // Guava has not published a bare "X.Y.Z" version in years - every release ships as both
        // "X.Y.Z-jre" and "X.Y.Z-android" (confirmed: 33.7.2-jre is published; 33.7.2-android
        // follows the same lockstep pattern every prior 33.x release used). The first attempt at
        // this line used the bare "33.7.2" from Dependabot's advisory data directly, which failed
        // CI with "Could not find com.google.guava:guava:33.7.2." - the advisory names the fixed
        // semver, not the exact Maven coordinate. "-android" is the right flavor for this project.
        "com.google.guava:guava:33.7.2-android",
        "org.apache.httpcomponents:httpclient:4.5.14",
      )
    }
  }
}
