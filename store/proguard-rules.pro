# Salog Store (com.salog.store): R8 rules beyond the libraries' own (see store/build.gradle.kts).

# Line numbers stay, so that a crash report can be read back to a line of the source with the build's mapping
# file; the name of the source file itself is hidden.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Enum constants keep their names: anything stored or sent by an enum's name reads back as the same constant.
-keepclassmembers enum com.salog.store.** { *; }
