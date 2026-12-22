# ==========================================
# Capacitor Core & Plugin ProGuard / R8 Rules
# ==========================================

# Keep Capacitor annotations from being stripped or optimized away
-keep @interface com.getcapacitor.** { *; }

# Keep Capacitor plugin classes, methods, and callback hooks safe from obfuscation
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * {
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.Permission <methods>;
    @com.getcapacitor.PluginMethod public <methods>;
}

-keep public class * extends com.getcapacitor.Plugin { *; }

# Prevent R8 full mode from optimizing interface/annotations into null via reflection checks
-keep @interface com.getcapacitor.PluginMethod { *; }

# Ensure reflection-based lookup on non-public base classes doesn't fail
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# Preserve WebView JavaScript Interfaces
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep all app classes and helpers safe from obfuscation
-keep class com.rudraksh.TrackChat.** { *; }
-dontwarn com.rudraksh.TrackChat.**

# ShortcutBadger - Keep all badgers and reflection interfaces
-keep class me.leolin.shortcutbadger.** { *; }
-keep interface me.leolin.shortcutbadger.** { *; }
-keep class me.leolin.shortcutbadger.impl.** { *; }
-dontwarn me.leolin.shortcutbadger.**

# Preserve line numbers and source file for Play Console de-obfuscation & crash stack traces
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Keep Socket.IO / Engine.IO / OkHttp / JSON classes used by TrackonBackgroundService
-keep class io.socket.** { *; }
-keep class okhttp3.** { *; }
-keep class okio.** { *; }
-keep class org.json.** { *; }
-dontwarn okhttp3.**

# Suppress common non-fatal warnings
-dontwarn com.google.android.gms.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.apache.cordova.**
