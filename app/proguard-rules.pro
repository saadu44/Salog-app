# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Line numbers stay, so that a crash report (Crashlytics) can be read back to a line of the source
# with the mapping file of the build; the name of the source file itself is hidden.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# The classes kept in the phone's database (Room) and handed between screens: their names are part
# of nothing outside the app, but enum constants are stored BY NAME (orders' states, message types,
# notification types) and read back with valueOf - a renamed constant would read as unknown.
# (The default rules already keep values()/valueOf; this keeps the constants' names themselves.)
-keepclassmembers enum com.example.** { *; }
