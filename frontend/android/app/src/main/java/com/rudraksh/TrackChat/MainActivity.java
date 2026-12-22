package com.rudraksh.TrackChat;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.Rational;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import me.leolin.shortcutbadger.ShortcutBadger;

public class MainActivity extends BridgeActivity {

    private static MainActivity instance = null;

    public static MainActivity getInstance() {
        return instance;
    }

    private static final String CHANNEL_ID = "trackon_chat_channel_v6";
    private static final String CHANNEL_NAME = "Trackon Messages & Alerts";
    private static final String LEGACY_CHANNEL_ID = "trackon_chat_channel";
    private static final int BADGE_NOTIFICATION_ID = 9999;

    public static final String CALL_CHANNEL_ID = "trackon_call_channel_v2";
    public static final String CALL_CHANNEL_NAME = "Trackon Incoming Calls";
    public static final int CALL_NOTIFICATION_ID = 7777;

    public static final String ONGOING_CALL_CHANNEL_ID = "trackon_ongoing_call_channel";
    public static final String ONGOING_CALL_CHANNEL_NAME = "Trackon Ongoing Calls";
    public static final int ONGOING_CALL_NOTIFICATION_ID = 8889;

    private boolean isCallActive = false;
    private boolean isVideoCall = false;
    private String currentCallRoomId = "";
    private String currentCallerName = "";

    private PowerManager.WakeLock wakeLock = null;
    private Ringtone currentCallRingtone = null;
    private Vibrator callVibrator = null;
    private boolean isRinging = false;

    private static volatile String pendingCallAction = null;
    private static int pendingCallActionAttempts = 0;
    private static volatile String pendingConversationId = null;
    private static int pendingConversationAttempts = 0;
    private static volatile String pendingDirectReply = null;
    private static int pendingDirectReplyAttempts = 0;

    private int currentSafeTop = 0;
    private int currentSafeBottom = 0;
    private boolean bridgesAttached = false;

    private void setCallLockScreenFlags(boolean enable) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(enable);
                setTurnScreenOn(enable);
            } else if (enable) {
                getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                );
            } else {
                getWindow().clearFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                );
            }
        } catch (Throwable ignored) {}
    }

    private boolean isAllowedBackendUrl(String url) {
        if (url == null || url.trim().isEmpty()) return false;
        String clean = url.trim().toLowerCase(java.util.Locale.US);
        return clean.startsWith("https://")
            || clean.startsWith("http://localhost")
            || clean.startsWith("http://127.0.0.1")
            || clean.startsWith("http://10.0.2.2");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;

        // Lock-screen wake flags are enabled dynamically ONLY for incoming/active calls (not on every app launch)

        // Log uncaught exceptions cleanly and always delegate to default handler so corrupted background threads don't hang silently
        try {
            final Thread.UncaughtExceptionHandler defaultHandler = Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
                android.util.Log.e("MainActivity", "Uncaught exception on thread: " + (thread != null ? thread.getName() : "unknown"), throwable);
                if (defaultHandler != null) {
                    defaultHandler.uncaughtException(thread, throwable);
                }
            });
        } catch (Throwable ignored) {}

        // Catch any unhandled thread errors to prevent app-closing crashes
        try {
            // Pre-create the high-importance notification channel for Android 8.0+ (Oreo and higher)
            createNotificationChannel();
        } catch (Throwable t) {
            t.printStackTrace();
        }

        try {
            // Note: Notification & media permissions are requested via the onboarding Permissions dialog
            // on sign up / login (and via AndroidNotificationBridge) so users see all permissions clearly.
        } catch (Throwable t) {
            t.printStackTrace();
        }

        final SharedPreferences startupThemePrefs = getSharedPreferences("trackon_prefs", MODE_PRIVATE);
        final String initialStatusHex = startupThemePrefs.getString("theme_status_hex", "#161C24");
        final String initialNavHex = startupThemePrefs.getString("theme_nav_hex", "#212B36");
        final boolean initialLightIcons = startupThemePrefs.getBoolean("theme_light_icons", false);

        try {
            Window window = getWindow();
            if (window != null) {
                // Enable edge-to-edge so webview backgrounds seamlessly reach all screen edges
                WindowCompat.setDecorFitsSystemWindows(window, false);
                window.setStatusBarColor(Color.parseColor(initialStatusHex));
                window.setNavigationBarColor(Color.parseColor(initialNavHex));

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    window.setNavigationBarContrastEnforced(false);
                    window.setStatusBarContrastEnforced(false);
                }

                View decorView = window.getDecorView();
                WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, decorView);
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(initialLightIcons);
                    controller.setAppearanceLightNavigationBars(initialLightIcons);
                    // Ensure navigation bar is visible and does not conflict with gesture nav
                    controller.show(WindowInsetsCompat.Type.navigationBars());
                }
            }
        } catch (Throwable t) {
            t.printStackTrace();
        }

        // Measure exact system bars (status bar, camera notch cutout, navigation buttons / gestures)
        // and inject them into the webview as CSS custom properties (--safe-top, --safe-bottom).
        try {
            View contentView = findViewById(android.R.id.content);
            if (contentView != null) {
                contentView.setBackgroundColor(Color.parseColor(initialStatusHex));
                ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                    try {
                        Insets systemBars = windowInsets.getInsets(
                            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                        );
                        Insets imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                        boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) || imeInsets.bottom > 0;

                        float density = getResources().getDisplayMetrics().density;
                        int topDp = Math.round(systemBars.top / density);
                        int bottomDp = imeVisible ? 0 : Math.round(systemBars.bottom / density);

                        currentSafeTop = topDp;
                        currentSafeBottom = bottomDp;

                        applySafeAreaToWeb(topDp, bottomDp);

                        v.setPadding(0, 0, 0, 0);
                    } catch (Throwable ignored) {}
                    return windowInsets;
                });
                ViewCompat.requestApplyInsets(contentView);
            }
        } catch (Throwable t) {
            t.printStackTrace();
        }

        // Attach JavaScript interfaces
        try {
            attachBridgesIfReady();
        } catch (Throwable t) {
            t.printStackTrace();
        }

        // Handle Android Back navigation button: go back from 1-to-1 chat / sub-screens to Chats dashboard
        // Require a deliberate double-tap on the home chats list to exit, preventing sudden auto-close on startup
        try {
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                private long lastBackPressTime = 0;

                @Override
                public void handleOnBackPressed() {
                    try {
                        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                        if (wv != null) {
                            wv.evaluateJavascript(
                                "(function() { return typeof window.__handleAndroidBack === 'function' ? window.__handleAndroidBack() : 'STAY'; })()",
                                value -> {
                                    if (value != null && value.contains("EXIT")) {
                                        long now = System.currentTimeMillis();
                                        if (now - lastBackPressTime < 2000) {
                                            moveTaskToBack(true);
                                        } else {
                                            lastBackPressTime = now;
                                            android.widget.Toast.makeText(MainActivity.this, "Press back again to exit", android.widget.Toast.LENGTH_SHORT).show();
                                        }
                                    }
                                }
                            );
                        }
                    } catch (Throwable ignored) {}
                }
            });
        } catch (Throwable t) {
            t.printStackTrace();
        }

        try {
            handleIncomingIntent(getIntent());
        } catch (Throwable t) {
            t.printStackTrace();
        }

        try {
            SharedPreferences prefs = getSharedPreferences("trackon_prefs", MODE_PRIVATE);
            String savedUid = prefs.getString("user_id", "");
            String savedTok = prefs.getString("auth_token", "");
            if (savedUid != null && !savedUid.isEmpty()) {
                TrackonBackgroundService.startService(this, savedUid, savedTok);
            }
        } catch (Throwable ignored) {}
    }

    private synchronized void attachBridgesIfReady() {
        if (bridgesAttached) return;
        try {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView == null) return;

            try {
                webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
                String savedStatusHex = getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                    .getString("theme_status_hex", "#161C24");
                webView.setBackgroundColor(Color.parseColor(savedStatusHex));
            } catch (Throwable ignored) {}

            // 1. Expose a theme bridge so system bars update color dynamically when light/dark theme toggles in webview
            webView.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void setSystemBars(String statusHex, String navHex, boolean lightIcons) {
                    runOnUiThread(() -> {
                        Window win = getWindow();
                        if (win != null) {
                            try {
                                int statusColor = Color.parseColor(statusHex);
                                int navColor = Color.parseColor(navHex);
                                getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                                    .edit()
                                    .putString("theme_status_hex", statusHex)
                                    .putString("theme_nav_hex", navHex)
                                    .putBoolean("theme_light_icons", lightIcons)
                                    .apply();
                                win.setStatusBarColor(statusColor);
                                win.setNavigationBarColor(navColor);
                                View decor = win.getDecorView();
                                WindowInsetsControllerCompat c = WindowCompat.getInsetsController(win, decor);
                                if (c != null) {
                                    c.setAppearanceLightStatusBars(lightIcons);
                                    c.setAppearanceLightNavigationBars(lightIcons);
                                }
                                View content = findViewById(android.R.id.content);
                                if (content != null) {
                                    content.setBackgroundColor(statusColor);
                                }
                                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                                if (wv != null) {
                                    wv.setBackgroundColor(statusColor);
                                }
                            } catch (Exception ignored) {}
                        }
                    });
                }

                @android.webkit.JavascriptInterface
                public int getSafeTop() {
                    return currentSafeTop;
                }

                @android.webkit.JavascriptInterface
                public int getSafeBottom() {
                    return currentSafeBottom;
                }
            }, "AndroidThemeBridge");

            // 2. Expose a native notification bridge for notification bar alerts with sound & launcher badges
            webView.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void requestPermission() {
                    runOnUiThread(() -> checkAndRequestNotificationPermission());
                }

                @android.webkit.JavascriptInterface
                public void requestAllPermissions() {
                    runOnUiThread(() -> MainActivity.this.requestAllAppPermissions());
                }

                @android.webkit.JavascriptInterface
                public void requestSinglePermission(String kind) {
                    runOnUiThread(() -> MainActivity.this.requestSingleAppPermission(kind));
                }

                @android.webkit.JavascriptInterface
                public String getPermissionsStatus() {
                    return MainActivity.this.getPermissionsStatusJson();
                }

                @android.webkit.JavascriptInterface
                public boolean hasAllPermissions() {
                    return MainActivity.this.areAllAppPermissionsGranted();
                }

                @android.webkit.JavascriptInterface
                public void openAppSettings() {
                    runOnUiThread(() -> {
                        try {
                            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                            intent.setData(Uri.fromParts("package", getPackageName(), null));
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(intent);
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public boolean hasPermission() {
                    return isNotificationPermissionGranted();
                }

                @android.webkit.JavascriptInterface
                public boolean hasFullScreenIntentPermission() {
                    return isFullScreenIntentPermissionGranted();
                }

                @android.webkit.JavascriptInterface
                public void requestFullScreenIntentPermission() {
                    runOnUiThread(() -> openFullScreenIntentSettings());
                }

                @android.webkit.JavascriptInterface
                public boolean markMessageNotified(String messageId) {
                    return TrackonBackgroundService.markMessageNotifiedIfNew(MainActivity.this, messageId);
                }

                @android.webkit.JavascriptInterface
                public void playNotificationSound() {
                    runOnUiThread(() -> playAudibleNotification());
                }

                @android.webkit.JavascriptInterface
                public void showNotification(String title, String body, String conversationId) {
                    runOnUiThread(() -> postSystemNotification(title, body, conversationId, 0, 0));
                }

                @android.webkit.JavascriptInterface
                public void showNotificationWithBadge(String title, String body, String conversationId, int unreadCount) {
                    runOnUiThread(() -> postSystemNotification(title, body, conversationId, unreadCount, unreadCount));
                }

                @android.webkit.JavascriptInterface
                public void showNotificationWithBadge(String title, String body, String conversationId, int unreadCount, int totalBadgeCount) {
                    runOnUiThread(() -> postSystemNotification(title, body, conversationId, unreadCount, totalBadgeCount));
                }

                @android.webkit.JavascriptInterface
                public void showNotificationWithBadge(String title, String body, String conversationId, int unreadCount, int totalBadgeCount, String messageId) {
                    runOnUiThread(() -> {
                        if (messageId != null && !messageId.trim().isEmpty()
                                && !TrackonBackgroundService.markMessageNotifiedIfNew(MainActivity.this, messageId)) {
                            if (totalBadgeCount > 0) {
                                BadgeHelper.applyBadgeCount(MainActivity.this, totalBadgeCount);
                            }
                            return;
                        }
                        postSystemNotification(title, body, conversationId, unreadCount, totalBadgeCount);
                    });
                }

                @android.webkit.JavascriptInterface
                public void setBadgeCount(int count) {
                    runOnUiThread(() -> {
                        try {
                            if (count > 0) {
                                BadgeHelper.applyBadgeCount(MainActivity.this, count);
                                postBadgeSummaryNotification(count);
                            } else {
                                clearBadge();
                            }
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void clearBadge() {
                    runOnUiThread(() -> {
                        try {
                            BadgeHelper.removeBadge(MainActivity.this);
                            NotificationManagerCompat manager = NotificationManagerCompat.from(MainActivity.this);
                            manager.cancel(BADGE_NOTIFICATION_ID);
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void clearConversationNotification(String conversationId) {
                    runOnUiThread(() -> {
                        try {
                            if (conversationId != null && !conversationId.isEmpty()) {
                                NotificationManagerCompat.from(MainActivity.this).cancel(Math.abs(conversationId.hashCode()));
                            }
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void openNotificationSettings() {
                    runOnUiThread(() -> {
                        try {
                            Intent intent = new Intent();
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                            } else {
                                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                                intent.setData(Uri.fromParts("package", getPackageName(), null));
                            }
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(intent);
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void requestBatteryOptimizationExemption() {
                    runOnUiThread(() -> {
                        try {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                                if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                                    intent.setData(Uri.parse("package:" + getPackageName()));
                                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                    startActivity(intent);
                                }
                            }
                        } catch (Exception e) {
                            try {
                                Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(intent);
                            } catch (Exception ignored) {}
                        }
                    });
                }

                @android.webkit.JavascriptInterface
                public boolean isIgnoringBatteryOptimization() {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
                    }
                    return true;
                }

                
                @android.webkit.JavascriptInterface
                public String getPendingDirectReply() {
                    String reply = pendingDirectReply;
                    pendingDirectReply = null;
                    return reply != null ? reply : "";
                }

                @android.webkit.JavascriptInterface
                public void setLoggedInUser(String userId, String token, String backendUrl) {
                    runOnUiThread(() -> {
                        try {
                            if (userId != null && !userId.isEmpty()) {
                                SharedPreferences.Editor editor = getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                                    .edit()
                                    .putString("user_id", userId)
                                    .putString("auth_token", token != null ? token : "");
                                if (isAllowedBackendUrl(backendUrl)) {
                                    editor.putString("backend_url", backendUrl.trim());
                                }
                                editor.apply();
                                TrackonBackgroundService.startService(MainActivity.this, userId, token);
                            }
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void setLoggedInUser(String userId, String token) {
                    runOnUiThread(() -> {
                        try {
                            if (userId != null && !userId.isEmpty()) {
                                getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                                    .edit()
                                    .putString("user_id", userId)
                                    .putString("auth_token", token != null ? token : "")
                                    .apply();
                                TrackonBackgroundService.startService(MainActivity.this, userId, token);
                            }
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void clearLoggedInUser() {
                    runOnUiThread(() -> {
                        try {
                            getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                                .edit()
                                .remove("user_id")
                                .remove("auth_token")
                                .remove("backend_url")
                                .remove("notified_msg_ids")
                                .apply();
                            TrackonBackgroundService.stopService(MainActivity.this);
                        } catch (Exception ignored) {}
                    });
                }

                @android.webkit.JavascriptInterface
                public void setActiveConversation(String convId) {
                    TrackonBackgroundService.setActiveConversationId(convId);
                }

                @android.webkit.JavascriptInterface
                public String getPendingCallAction() {
                    String action = pendingCallAction;
                    pendingCallAction = null;
                    return action != null ? action : "";
                }

                @android.webkit.JavascriptInterface
                public void setSpeakerphoneOn(boolean on) {
                    try {
                        android.media.AudioManager audioManager = (android.media.AudioManager) getSystemService(android.content.Context.AUDIO_SERVICE);
                        if (audioManager != null) {
                            if (on) {
                                audioManager.setMode(android.media.AudioManager.MODE_IN_COMMUNICATION);
                                audioManager.setSpeakerphoneOn(true);
                            } else {
                                audioManager.setMode(android.media.AudioManager.MODE_IN_COMMUNICATION);
                                audioManager.setSpeakerphoneOn(false);
                            }
                        }
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                }

                @android.webkit.JavascriptInterface
                public void clearPendingCallAction() {
                    pendingCallAction = null;
                }

                @android.webkit.JavascriptInterface
                public String getPendingConversationId() {
                    String cid = pendingConversationId;
                    pendingConversationId = null;
                    return cid != null ? cid : "";
                }

                @android.webkit.JavascriptInterface
                public void clearPendingConversationId() {
                    pendingConversationId = null;
                }

                @android.webkit.JavascriptInterface
                public void showIncomingCall(String callerName, String callType, String roomID, String avatarUrl, String callerId) {
                    runOnUiThread(() -> CallNotificationManager.showIncomingCall(MainActivity.this, callerName, callType, roomID, avatarUrl, callerId));
                }

                @android.webkit.JavascriptInterface
                public void dismissIncomingCall() {
                    runOnUiThread(() -> CallNotificationManager.dismissIncomingCall(MainActivity.this));
                }

                @android.webkit.JavascriptInterface
                public void startCallSession(boolean isVideo, String roomId, String callerName) {
                    runOnUiThread(() -> MainActivity.this.startCallSession(isVideo, roomId, callerName));
                }

                @android.webkit.JavascriptInterface
                public void endCallSession() {
                    runOnUiThread(() -> MainActivity.this.endCallSession());
                }

                @android.webkit.JavascriptInterface
                public void enterPipMode() {
                    runOnUiThread(() -> MainActivity.this.enterPipMode());
                }

                @android.webkit.JavascriptInterface
                public boolean isPipSupported() {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
                    }
                    return false;
                }
            }, "AndroidNotificationBridge");

            // 3. Expose security bridge for FLAG_SECURE screenshot protection
            webView.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void setScreenSecurity(boolean enabled) {
                    runOnUiThread(() -> {
                        try {
                            Window win = getWindow();
                            if (win != null) {
                                if (enabled) {
                                    win.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                                } else {
                                    win.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                                }
                            }
                        } catch (Throwable ignored) {}
                    });
                }
            }, "AndroidSecurityBridge");

            bridgesAttached = true;

            // Delayed dispatch to ensure React has fully loaded listeners on cold-start
            if (webView != null) {
                webView.postDelayed(() -> {
                    dispatchPendingCallActionIfReady();
                    dispatchPendingConversationIfReady();
            dispatchPendingDirectReplyIfReady();
                }, 500L);
                webView.postDelayed(() -> {
                    dispatchPendingCallActionIfReady();
                    dispatchPendingConversationIfReady();
                }, 1500L);
            }
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        try {
            setIntent(intent);
            handleIncomingIntent(intent);
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        try {
            String action = intent.getAction();

            if ("ACTION_ANSWER_CALL".equals(action)) {
                setCallLockScreenFlags(true);
                String roomId = intent.getStringExtra("room_id");
                String callType = intent.getStringExtra("call_type");
                String callerId = intent.getStringExtra("caller_id");
                String callerName = intent.getStringExtra("caller_name");

                CallNotificationManager.markCallHandled(roomId);
                CallNotificationManager.dismissIncomingCall(this, roomId);

                try {
                    org.json.JSONObject actionJson = new org.json.JSONObject();
                    actionJson.put("action", "answer");
                    actionJson.put("roomId", roomId != null ? roomId : "");
                    actionJson.put("callType", callType != null ? callType : "audio");
                    actionJson.put("callerId", callerId != null ? callerId : "");
                    actionJson.put("callerName", callerName != null ? callerName : "");
                    pendingCallAction = actionJson.toString();
                    pendingCallActionAttempts = 0;
                    dispatchPendingCallActionIfReady();
                } catch (Throwable t) {
                    t.printStackTrace();
                }

            } else if ("ACTION_OPEN_CALL".equals(action)) {
                setCallLockScreenFlags(true);
                // DO NOT dismiss the incoming call here! 
                // We want it to continue ringing while the app loads on the lock screen.
                // React will dismiss it natively when the user explicitly clicks Answer/Decline.
                String roomId = intent.getStringExtra("room_id");
                String callType = intent.getStringExtra("call_type");
                String callerId = intent.getStringExtra("caller_id");
                String callerName = intent.getStringExtra("caller_name");

                try {
                    org.json.JSONObject actionJson = new org.json.JSONObject();
                    actionJson.put("action", "open");
                    actionJson.put("roomId", roomId != null ? roomId : "");
                    actionJson.put("callType", callType != null ? callType : "audio");
                    actionJson.put("callerId", callerId != null ? callerId : "");
                    actionJson.put("callerName", callerName != null ? callerName : "");
                    pendingCallAction = actionJson.toString();
                    pendingCallActionAttempts = 0;
                    dispatchPendingCallActionIfReady();
                } catch (Throwable t) {
                    t.printStackTrace();
                }

            } else if ("ACTION_RETURN_TO_CALL".equals(action)) {
                // Returning to active call screen from ongoing notification; do not re-trigger incoming call prompt
                return;

            } else if ("ACTION_DECLINE_CALL".equals(action)) {
                String roomId = intent.getStringExtra("room_id");
                String callType = intent.getStringExtra("call_type");
                String callerId = intent.getStringExtra("caller_id");
                notifyCallDeclined(roomId, callType, callerId);

            
            } else if ("com.rudraksh.TrackChat.ACTION_DIRECT_REPLY".equals(action)) {
                int notifId = intent.getIntExtra("notification_id", -1);
                if (notifId != -1) {
                    try {
                        NotificationManagerCompat.from(this).cancel(notifId);
                    } catch (Throwable ignored) {}
                }
                String convId = intent.getStringExtra("conversation_id");
                Bundle remoteInput = androidx.core.app.RemoteInput.getResultsFromIntent(intent);
                if (remoteInput != null && convId != null) {
                    CharSequence replySeq = remoteInput.getCharSequence("key_text_reply");
                    if (replySeq != null && replySeq.length() > 0) {
                        try {
                            org.json.JSONObject replyJson = new org.json.JSONObject();
                            replyJson.put("conversation_id", convId);
                            replyJson.put("text", replySeq.toString().trim());
                            pendingDirectReply = replyJson.toString();
                            dispatchPendingDirectReplyIfReady();
                        } catch (Throwable t) {
                            t.printStackTrace();
                        }
                    }
                }
                if (convId != null && !convId.isEmpty()) {
                    pendingConversationId = convId;
                    dispatchPendingConversationIfReady();
                }

            } else if (intent.hasExtra("conversation_id")) {
                String convId = intent.getStringExtra("conversation_id");
                if (convId != null && !convId.isEmpty()) {
                    pendingConversationId = convId;
                    dispatchPendingConversationIfReady();
                }
            }
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    private void dispatchPendingCallActionIfReady() {
        final String actionPayload = pendingCallAction;
        if (actionPayload == null || isFinishing() || isDestroyed()) return;
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.post(() -> {
                if (pendingCallAction == null || isFinishing() || isDestroyed()) return;
                String js = "(function(){if(window.__dashboardReady===true){window.dispatchEvent(new CustomEvent('native_call_action',{detail:"
                    + actionPayload
                    + "}));return 'OK';}return 'WAIT';})()";
                wv.evaluateJavascript(js, value -> {
                    if ("\"OK\"".equals(value)) {
                        if (actionPayload.equals(pendingCallAction)) {
                            pendingCallAction = null;
                        }
                        pendingCallActionAttempts = 0;
                    } else if (actionPayload.equals(pendingCallAction) && pendingCallActionAttempts < 120) {
                        pendingCallActionAttempts++;
                        new android.os.Handler(android.os.Looper.getMainLooper())
                            .postDelayed(this::dispatchPendingCallActionIfReady, 400L);
                    }
                });
            });
        }
    }

    
    private void dispatchPendingDirectReplyIfReady() {
        final String replyPayload = pendingDirectReply;
        if (replyPayload == null || isFinishing() || isDestroyed()) return;
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.post(() -> {
                if (pendingDirectReply == null || isFinishing() || isDestroyed()) return;
                String js = "(function(){if(window.__dashboardReady===true){window.dispatchEvent(new CustomEvent('native_direct_reply',{detail:"
                    + replyPayload
                    + "}));return 'OK';}return 'WAIT';})()";
                wv.evaluateJavascript(js, value -> {
                    if ("\"OK\"".equals(value)) {
                        if (replyPayload.equals(pendingDirectReply)) {
                            pendingDirectReply = null;
                        }
                        pendingDirectReplyAttempts = 0;
                    } else if (replyPayload.equals(pendingDirectReply) && pendingDirectReplyAttempts < 120) {
                        pendingDirectReplyAttempts++;
                        new android.os.Handler(android.os.Looper.getMainLooper())
                            .postDelayed(this::dispatchPendingDirectReplyIfReady, 400L);
                    }
                });
            });
        }
    }

    private void dispatchPendingConversationIfReady() {
        final String convId = pendingConversationId;
        if (convId == null || isFinishing() || isDestroyed()) return;
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.post(() -> {
                if (pendingConversationId == null || isFinishing() || isDestroyed()) return;
                String safeQuoted = org.json.JSONObject.quote(convId);
                String js = "(function(){if(window.__dashboardReady===true){window.dispatchEvent(new CustomEvent('open_notification_chat',{detail:{conversation_id:"
                    + safeQuoted
                    + "}}));return 'OK';}return 'WAIT';})()";
                wv.evaluateJavascript(js, value -> {
                    if ("\"OK\"".equals(value)) {
                        if (convId.equals(pendingConversationId)) {
                            pendingConversationId = null;
                        }
                        pendingConversationAttempts = 0;
                    } else if (convId.equals(pendingConversationId) && pendingConversationAttempts < 120) {
                        pendingConversationAttempts++;
                        new android.os.Handler(android.os.Looper.getMainLooper())
                            .postDelayed(this::dispatchPendingConversationIfReady, 400L);
                    }
                });
            });
        }
    }

    /**
     * Create high-importance notification channel with sound, vibration, and lights for notification bar.
     */
    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager != null) {
                    // Delete older channels if they exist to force clean sound & heads-up settings
                    try {
                        manager.deleteNotificationChannel("trackon_chat_channel");
                        manager.deleteNotificationChannel("trackon_chat_channel_v2");
                        manager.deleteNotificationChannel("trackon_chat_channel_v3");
                        manager.deleteNotificationChannel("trackon_chat_channel_v4");
                        manager.deleteNotificationChannel("trackon_chat_channel_v5");
                        manager.deleteNotificationChannel("trackon_call_channel_v1");
                    } catch (Exception ignored) {}

                    // Main high-priority channel with guaranteed sound, vibration, and heads-up banner
                    try {
                        NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ID);
                        if (channel == null) {
                            channel = new NotificationChannel(
                                CHANNEL_ID,
                                CHANNEL_NAME,
                                NotificationManager.IMPORTANCE_HIGH
                            );
                            channel.setDescription("Incoming chat messages, calls, and friendship alerts");
                            channel.setShowBadge(true);
                            channel.enableLights(true);
                            channel.setLightColor(Color.parseColor("#00A884"));
                            channel.enableVibration(true);
                            channel.setVibrationPattern(new long[]{0, 250, 150, 250});
                            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                            channel.setBypassDnd(true);

                            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                            if (soundUri == null) {
                                soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                            }
                            if (soundUri != null) {
                                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                                    .build();
                                channel.setSound(soundUri, audioAttributes);
                            }

                            manager.createNotificationChannel(channel);
                        }
                    } catch (Exception e) {
                        e.printStackTrace();
                    }

                    // Dedicated high-priority Call channel with incoming call ringtone
                    try {
                        NotificationChannel callChannel = manager.getNotificationChannel(CALL_CHANNEL_ID);
                        if (callChannel == null) {
                            callChannel = new NotificationChannel(
                                CALL_CHANNEL_ID,
                                CALL_CHANNEL_NAME,
                                NotificationManager.IMPORTANCE_HIGH
                            );
                            callChannel.setDescription("Incoming voice and video call alerts");
                            callChannel.setShowBadge(true);
                            callChannel.enableLights(true);
                            callChannel.setLightColor(Color.parseColor("#00A884"));
                            callChannel.enableVibration(true);
                            callChannel.setVibrationPattern(new long[]{0, 1000, 1000, 1000, 1000});
                            callChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

                            Uri callSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                            if (callSoundUri == null) {
                                callSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                            }
                            if (callSoundUri != null) {
                                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                    .build();
                                callChannel.setSound(callSoundUri, audioAttributes);
                            }

                            manager.createNotificationChannel(callChannel);
                        }
                    } catch (Exception e) {
                        e.printStackTrace();
                    }

                    // Dedicated ongoing call channel (silent, low importance to stay in status bar without sound alerts)
                    try {
                        NotificationChannel ongoingChannel = manager.getNotificationChannel(ONGOING_CALL_CHANNEL_ID);
                        if (ongoingChannel == null) {
                            ongoingChannel = new NotificationChannel(
                                ONGOING_CALL_CHANNEL_ID,
                                ONGOING_CALL_CHANNEL_NAME,
                                NotificationManager.IMPORTANCE_LOW
                            );
                            ongoingChannel.setDescription("Persistent status bar notification while a voice or video call is active");
                            ongoingChannel.setShowBadge(false);
                            ongoingChannel.enableLights(false);
                            ongoingChannel.enableVibration(false);
                            ongoingChannel.setSound(null, null);
                            ongoingChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                            manager.createNotificationChannel(ongoingChannel);
                        }
                    } catch (Exception e) {
                        e.printStackTrace();
                    }

                    // Legacy fallback channel so any FCM/backend notifications sent to trackon_chat_channel succeed
                    try {
                        NotificationChannel legacyChannel = manager.getNotificationChannel(LEGACY_CHANNEL_ID);
                        if (legacyChannel == null) {
                            legacyChannel = new NotificationChannel(
                                LEGACY_CHANNEL_ID,
                                "Trackon Chat",
                                NotificationManager.IMPORTANCE_HIGH
                            );
                            legacyChannel.setShowBadge(true);
                            legacyChannel.enableVibration(true);
                            legacyChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                            manager.createNotificationChannel(legacyChannel);
                        }
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                }
            } catch (Throwable t) {
                t.printStackTrace();
            }
        }
    }

    /**
     * Explicitly play phone's native notification chime with robust fallbacks
     */
    public void playAudibleNotification() {
        try {
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (soundUri == null) {
                soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            }
            if (soundUri != null) {
                Ringtone r = RingtoneManager.getRingtone(getApplicationContext(), soundUri);
                if (r != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        r.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
                    }
                    r.play();
                    return;
                }
            }

            // Fallback: play alert tone generator directly if ringtone uri is null or unplayable
            ToneGenerator toneGen = new ToneGenerator(AudioManager.STREAM_NOTIFICATION, 95);
            toneGen.startTone(ToneGenerator.TONE_PROP_BEEP2, 250);
        } catch (Exception ignored) {}
    }

    /**
     * Trigger hardware vibrator for physical feedback
     */
    public void triggerVibration() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                android.os.VibratorManager vm = (android.os.VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    android.os.Vibrator v = vm.getDefaultVibrator();
                    if (v != null && v.hasVibrator()) {
                        v.vibrate(VibrationEffect.createWaveform(new long[]{0, 200, 100, 200}, -1));
                    }
                }
            } else {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        v.vibrate(VibrationEffect.createWaveform(new long[]{0, 200, 100, 200}, -1));
                    } else {
                        v.vibrate(new long[]{0, 200, 100, 200}, -1);
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    /**
     * Post or update active notification with setNumber(count) and setShowBadge(true)
     * so that Android launchers (Pixel, Samsung One UI, OnePlus, Xiaomi HyperOS, etc.)
     * display the unread message count badge directly on the home screen app icon.
     */
    public void postBadgeSummaryNotification(int count) {
        if (count <= 0) {
            NotificationManagerCompat.from(this).cancel(BADGE_NOTIFICATION_ID);
            return;
        }

        try {
            createNotificationChannel();

            Intent intent = new Intent(this, MainActivity.class);
            intent.setAction(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(this, BADGE_NOTIFICATION_ID, intent, flags);

            String text = count == 1 ? "1 unread message" : count + " unread messages";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle("Trackon")
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setNumber(count)
                .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
                .setColor(Color.parseColor("#00A884"))
                .setOnlyAlertOnce(true);

            Bitmap largeIcon = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
            if (largeIcon != null) {
                builder.setLargeIcon(largeIcon);
            }

            Notification notification = builder.build();
            BadgeHelper.applyNotificationBadge(getApplicationContext(), notification, count);
            NotificationManagerCompat.from(this).notify(BADGE_NOTIFICATION_ID, notification);
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    /**
     * Post a native notification directly to the Android notification bar with sound, vibration, and badge count.
     */
    public void postSystemNotification(String title, String body, String conversationId, int unreadCount, int totalBadgeCount) {
        try {
            createNotificationChannel();

            Intent intent = new Intent(this, MainActivity.class);
            intent.setAction(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (conversationId != null && !conversationId.isEmpty()) {
                intent.putExtra("conversation_id", conversationId);
            }

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }

            // Derive stable notification ID per conversation so incoming messages update cleanly
            int notifId = (conversationId != null && !conversationId.isEmpty())
                ? Math.abs(conversationId.hashCode())
                : 1001;
            PendingIntent pendingIntent = PendingIntent.getActivity(this, notifId, intent, flags);

            Uri defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (defaultSoundUri == null) {
                defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            }

            String cleanTitle = (title != null && !title.isEmpty()) ? title : "Trackon";
            String displayTitle = (unreadCount > 1) ? cleanTitle + " (" + unreadCount + ")" : cleanTitle;
            String subText = (unreadCount > 1) ? unreadCount + " new messages" : (unreadCount == 1 ? "1 new message" : null);

            int badgeCountToApply = totalBadgeCount > 0 ? totalBadgeCount : unreadCount;

            Notification publicNotification = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(displayTitle)
                .setContentText(body != null && !body.isEmpty() ? body : "New message received")
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .setColor(Color.parseColor("#00A884"))
                .build();

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(displayTitle)
                .setContentText(body != null && !body.isEmpty() ? body : "New message received")
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body != null && !body.isEmpty() ? body : "New message received"))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPublicVersion(publicNotification)
                .setDefaults(Notification.DEFAULT_ALL)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setSound(defaultSoundUri)
                .setVibrate(new long[]{0, 250, 150, 250})
                .setColor(Color.parseColor("#00A884"))
                .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL);

            if (subText != null) {
                builder.setSubText(subText);
            }

            if (badgeCountToApply > 0) {
                builder.setNumber(badgeCountToApply);
            }

            Bitmap largeIcon = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
            if (largeIcon != null) {
                builder.setLargeIcon(largeIcon);
            }

            Notification notification = builder.build();

            // 1. Xiaomi / MIUI extra notification badge support
            BadgeHelper.applyNotificationBadge(getApplicationContext(), notification, badgeCountToApply);

            // 2. Post notification
            try {
                NotificationManagerCompat.from(this).notify(notifId, notification);
            } catch (SecurityException secEx) {
                android.util.Log.w("MainActivity", "Missing POST_NOTIFICATIONS permission: " + secEx.getMessage());
                return;
            }

            // 3. Light up lock screen so message banner appears immediately on lock screen
            wakeUpScreenForNotification();

            // 4. On pre-Android 8 devices without channel audio, explicitly play chime & vibrate
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                playAudibleNotification();
                triggerVibration();
            }

            // 4. Apply launcher icon badge count on supported phone launchers (Samsung, Xiaomi, Oppo, Vivo, etc.)
            try {
                if (badgeCountToApply > 0) {
                    BadgeHelper.applyBadgeCount(MainActivity.this, badgeCountToApply);
                } else {
                    BadgeHelper.removeBadge(MainActivity.this);
                }
            } catch (Exception ignored) {}
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    public void postSystemNotification(String title, String body, String conversationId, int unreadCount) {
        postSystemNotification(title, body, conversationId, unreadCount, unreadCount);
    }

    public void postSystemNotification(String title, String body, String conversationId) {
        postSystemNotification(title, body, conversationId, 0, 0);
    }

    private static final int ALL_PERMISSIONS_REQUEST_CODE = 1002;

    private boolean isPermissionGranted(String permission) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isMediaPermissionGranted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            return (isPermissionGranted(Manifest.permission.READ_MEDIA_IMAGES)
                && isPermissionGranted(Manifest.permission.READ_MEDIA_VIDEO))
                || isPermissionGranted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return isPermissionGranted(Manifest.permission.READ_MEDIA_IMAGES)
                && isPermissionGranted(Manifest.permission.READ_MEDIA_VIDEO);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return isPermissionGranted(Manifest.permission.READ_EXTERNAL_STORAGE);
        }
        return true;
    }

    private boolean isNotificationPermissionGranted() {
        boolean channelEnabled = NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return channelEnabled && isPermissionGranted(Manifest.permission.POST_NOTIFICATIONS);
        }
        return channelEnabled;
    }

    private boolean isNotificationPermanentlyDenied() {
        if (isNotificationPermissionGranted()) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean askedBefore = getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                .getBoolean("asked_notif_perm", false);
            return askedBefore && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        }
        return !NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled();
    }

    private boolean isFullScreenIntentPermissionGranted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                return nm != null && nm.canUseFullScreenIntent();
            } catch (Throwable ignored) {}
        }
        return true;
    }

    private void openFullScreenIntentSettings() {
        try {
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                intent.setAction(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                intent.setData(Uri.fromParts("package", getPackageName(), null));
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            openAppNotificationSettingsDirect();
        }
    }

    private void openAppNotificationSettingsDirect() {
        try {
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {}
    }

    private boolean isBatteryOptimizationIgnored() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        }
        return true;
    }

    public boolean areAllAppPermissionsGranted() {
        return isNotificationPermissionGranted()
            && isFullScreenIntentPermissionGranted()
            && isPermissionGranted(Manifest.permission.CAMERA)
            && isPermissionGranted(Manifest.permission.RECORD_AUDIO)
            && isMediaPermissionGranted();
    }

    public String getPermissionsStatusJson() {
        try {
            org.json.JSONObject json = new org.json.JSONObject();
            json.put("notifications", isNotificationPermissionGranted());
            json.put("notificationsPermanentlyDenied", isNotificationPermanentlyDenied());
            json.put("fullScreenIntent", isFullScreenIntentPermissionGranted());
            json.put("batteryOptimization", isBatteryOptimizationIgnored());
            json.put("camera", isPermissionGranted(Manifest.permission.CAMERA));
            json.put("microphone", isPermissionGranted(Manifest.permission.RECORD_AUDIO));
            json.put("media", isMediaPermissionGranted());
            return json.toString();
        } catch (Throwable t) {
            return "{}";
        }
    }

    public void requestAllAppPermissions() {
        try {
            if (isFinishing() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && isDestroyed())) {
                return;
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                dispatchNativePermissionsUpdated();
                return;
            }
            java.util.List<String> missing = new java.util.ArrayList<>();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (!isPermissionGranted(Manifest.permission.POST_NOTIFICATIONS)) {
                    getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                        .edit()
                        .putBoolean("asked_notif_perm", true)
                        .apply();
                    missing.add(Manifest.permission.POST_NOTIFICATIONS);
                }
                if (!isPermissionGranted(Manifest.permission.READ_MEDIA_IMAGES)) {
                    missing.add(Manifest.permission.READ_MEDIA_IMAGES);
                }
                if (!isPermissionGranted(Manifest.permission.READ_MEDIA_VIDEO)) {
                    missing.add(Manifest.permission.READ_MEDIA_VIDEO);
                }
            } else {
                if (!isPermissionGranted(Manifest.permission.READ_EXTERNAL_STORAGE)) {
                    missing.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                }
            }
            if (!isPermissionGranted(Manifest.permission.CAMERA)) {
                missing.add(Manifest.permission.CAMERA);
            }
            if (!isPermissionGranted(Manifest.permission.RECORD_AUDIO)) {
                missing.add(Manifest.permission.RECORD_AUDIO);
            }
            if (missing.isEmpty()) {
                dispatchNativePermissionsUpdated();
                return;
            }
            requestPermissions(missing.toArray(new String[0]), ALL_PERMISSIONS_REQUEST_CODE);
        } catch (Throwable ignored) {}
    }

    public void requestSingleAppPermission(String kind) {
        try {
            if (isFinishing() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && isDestroyed())) {
                return;
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                dispatchNativePermissionsUpdated();
                return;
            }
            java.util.List<String> req = new java.util.ArrayList<>();
            if ("notifications".equalsIgnoreCase(kind)) {
                if (isNotificationPermanentlyDenied() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && isPermissionGranted(Manifest.permission.POST_NOTIFICATIONS) && !NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled())) {
                    openAppNotificationSettingsDirect();
                    return;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isPermissionGranted(Manifest.permission.POST_NOTIFICATIONS)) {
                    getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                        .edit()
                        .putBoolean("asked_notif_perm", true)
                        .apply();
                    req.add(Manifest.permission.POST_NOTIFICATIONS);
                }
            } else if ("fullScreenIntent".equalsIgnoreCase(kind)) {
                openFullScreenIntentSettings();
                return;
            } else if ("batteryOptimization".equalsIgnoreCase(kind)) {
                try {
                    PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                    if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                        Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    }
                } catch (Exception e) {
                    try {
                        Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception ignored) {}
                }
                return;
            } else if ("camera".equalsIgnoreCase(kind)) {
                if (!isPermissionGranted(Manifest.permission.CAMERA)) {
                    req.add(Manifest.permission.CAMERA);
                }
            } else if ("microphone".equalsIgnoreCase(kind)) {
                if (!isPermissionGranted(Manifest.permission.RECORD_AUDIO)) {
                    req.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if ("media".equalsIgnoreCase(kind)) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    if (!isPermissionGranted(Manifest.permission.READ_MEDIA_IMAGES)) {
                        req.add(Manifest.permission.READ_MEDIA_IMAGES);
                    }
                    if (!isPermissionGranted(Manifest.permission.READ_MEDIA_VIDEO)) {
                        req.add(Manifest.permission.READ_MEDIA_VIDEO);
                    }
                } else if (!isPermissionGranted(Manifest.permission.READ_EXTERNAL_STORAGE)) {
                    req.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                }
            }
            if (req.isEmpty()) {
                dispatchNativePermissionsUpdated();
                return;
            }
            requestPermissions(req.toArray(new String[0]), ALL_PERMISSIONS_REQUEST_CODE);
        } catch (Throwable ignored) {}
    }

    private void dispatchNativePermissionsUpdated() {
        try {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv != null) {
                final String statusJson = getPermissionsStatusJson();
                wv.post(() -> {
                    String js = "window.dispatchEvent(new CustomEvent('native_permissions_updated', { detail: " + statusJson + " }));";
                    wv.evaluateJavascript(js, null);
                });
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        dispatchNativePermissionsUpdated();
    }

    /**
     * Request POST_NOTIFICATIONS on Android 13+ (API 33+)
     */
    public void checkAndRequestNotificationPermission() {
        try {
            if (isFinishing() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && isDestroyed())) {
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (isNotificationPermanentlyDenied() || (isPermissionGranted(Manifest.permission.POST_NOTIFICATIONS) && !NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled())) {
                    openAppNotificationSettingsDirect();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                        .edit()
                        .putBoolean("asked_notif_perm", true)
                        .apply();
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);
                }
            } else if (!NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled()) {
                openAppNotificationSettingsDirect();
            }
        } catch (Throwable ignored) {}
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Trackon:ChatKeepAlive");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(45 * 60 * 1000L); // Keep CPU alive for background WebSocket alerts
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void applySafeAreaToWeb(int topDp, int bottomDp) {
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.post(() -> {
                String js = String.format(
                    java.util.Locale.US,
                    "(function() {" +
                    "  document.documentElement.style.setProperty('--safe-top', '%dpx');" +
                    "  document.documentElement.style.setProperty('--safe-bottom', '%dpx');" +
                    "  window.__safeAreaTop = %d;" +
                    "  window.__safeAreaBottom = %d;" +
                    "  window.dispatchEvent(new CustomEvent('safe_area_changed', { detail: { top: %d, bottom: %d } }));" +
                    "})();",
                    topDp, bottomDp, topDp, bottomDp, topDp, bottomDp
                );
                wv.evaluateJavascript(js, null);
            });
        }
    }

    /**
     * Start playing phone's native incoming call ringtone in a continuous loop with vibration
     */
    public synchronized void startCallRingtone() {
        if (isRinging) return;
        isRinging = true;
        try {
            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri == null) {
                ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (ringtoneUri != null) {
                currentCallRingtone = RingtoneManager.getRingtone(getApplicationContext(), ringtoneUri);
                if (currentCallRingtone != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        currentCallRingtone.setLooping(true);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        currentCallRingtone.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
                    }
                    currentCallRingtone.play();
                }
            }

            // Continuous phone call vibration pattern: wait 0ms, vibrate 1000ms, pause 1000ms, repeat
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                android.os.VibratorManager vm = (android.os.VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    callVibrator = vm.getDefaultVibrator();
                }
            } else {
                callVibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (callVibrator != null && callVibrator.hasVibrator()) {
                long[] pattern = new long[]{0, 1000, 1000, 1000, 1000};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    callVibrator.vibrate(VibrationEffect.createWaveform(pattern, 0)); // 0 = repeat from index 0
                } else {
                    callVibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    /**
     * Stop call ringtone and vibration immediately
     */
    public synchronized void stopCallRingtone() {
        CallNotificationManager.dismissIncomingCall(this);
    }

    /**
     * Display a full heads-up incoming call notification on Android screen
     * with caller name, Answer and Decline buttons, and continuous ringing.
     */
    public void showIncomingCall(String callerName, String callType, String roomID, String avatarUrl, String callerId) {
        CallNotificationManager.showIncomingCall(this, callerName, callType, roomID, avatarUrl, callerId);
    }

    public boolean isCallActiveForRoom(String roomId) {
        if (!isCallActive) return false;
        if (roomId == null || roomId.trim().isEmpty()) return true;
        return currentCallRoomId != null && currentCallRoomId.equals(roomId.trim());
    }

    /**
     * Cancel incoming call notification and stop ringing
     */
    public void dismissIncomingCall() {
        CallNotificationManager.dismissIncomingCall(this);
    }

    /**
     * Notify JavaScript that a call was declined from notification tray
     */
    public void notifyCallDeclined(String roomId, String callType, String callerId) {
        CallNotificationManager.markCallHandled(roomId);
        CallNotificationManager.dismissIncomingCall(this, roomId);
        try {
            org.json.JSONObject actionJson = new org.json.JSONObject();
            actionJson.put("action", "decline");
            actionJson.put("roomId", roomId != null ? roomId : "");
            actionJson.put("callType", callType != null ? callType : "audio");
            actionJson.put("callerId", callerId != null ? callerId : "");
            pendingCallAction = actionJson.toString();
            pendingCallActionAttempts = 0;
            dispatchPendingCallActionIfReady();
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    private void acquireCallWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock callLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "Trackon:IncomingCallWake"
                );
                callLock.acquire(45000L); // 45 seconds wake lock while phone rings
            }
        } catch (Exception ignored) {}
    }

    /**
     * Wake up and illuminate screen when a message arrives so the notification banner
     * is immediately visible on the lock screen
     */
    private void wakeUpScreenForNotification() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                PowerManager.WakeLock screenLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "Trackon:MessageNotificationWake"
                );
                screenLock.acquire(4000L); // Light up screen for 4s so message appears on lock screen
            }
        } catch (Exception ignored) {}
    }

    /**
     * Start active call session: maintains ongoing notification, wake-lock, and enables auto-PiP
     */
    public void startCallSession(boolean isVideo, String roomId, String callerName) {
        this.isCallActive = true;
        this.isVideoCall = isVideo;
        this.currentCallRoomId = roomId != null ? roomId : "";
        this.currentCallerName = callerName != null ? callerName : "";

        setCallLockScreenFlags(true);
        try {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Throwable ignored) {}

        acquireWakeLock();
        showOngoingCallNotification(isVideo, callerName);
        updatePipParams();

        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.onResume();
            wv.resumeTimers();
        }
    }

    /**
     * End active call session: removes notification, releases wake-lock, and disables PiP
     */
    public void endCallSession() {
        this.isCallActive = false;
        this.isVideoCall = false;
        this.currentCallRoomId = "";
        this.currentCallerName = "";

        setCallLockScreenFlags(false);
        try {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Throwable ignored) {}

        dismissOngoingCallNotification();
        updatePipParams();
        releaseWakeLock();
    }

    /**
     * Update Picture-in-Picture params (ratio & auto-enter on Android 12+)
     */
    public void updatePipParams() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
                    return;
                }
                PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder();
                Rational aspectRatio = new Rational(9, 16);
                builder.setAspectRatio(aspectRatio);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    builder.setAutoEnterEnabled(isCallActive && isVideoCall);
                    builder.setSeamlessResizeEnabled(true);
                }
                setPictureInPictureParams(builder.build());
            } catch (Throwable t) {
                t.printStackTrace();
            }
        }
    }

    /**
     * Enter Picture-in-Picture mode for floating video call window (WhatsApp-style)
     */
    public void enterPipMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
                    return;
                }
                PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder();
                Rational aspectRatio = new Rational(9, 16);
                builder.setAspectRatio(aspectRatio);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    builder.setSeamlessResizeEnabled(true);
                }
                enterPictureInPictureMode(builder.build());
            } catch (Throwable t) {
                try {
                    enterPictureInPictureMode();
                } catch (Throwable ignored) {}
            }
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // If user presses Home or navigates to other apps during active video call, enter PiP immediately
        if (isCallActive && isVideoCall) {
            enterPipMode();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        try {
            WebView wv = getBridge() != null ? getBridge().getWebView() : null;
            if (wv != null) {
                wv.onResume();
                wv.resumeTimers();
                String js = String.format(
                    java.util.Locale.US,
                    "window.dispatchEvent(new CustomEvent('pip_mode_changed', { detail: { isInPip: %b } }));",
                    isInPictureInPictureMode
                );
                wv.evaluateJavascript(js, null);
            }
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    /**
     * Show ongoing call persistent notification with tap-to-return action
     */
    public void showOngoingCallNotification(boolean isVideo, String callerName) {
        try {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;

            Intent tapIntent = new Intent(this, MainActivity.class);
            tapIntent.setAction("ACTION_RETURN_TO_CALL");
            tapIntent.putExtra("room_id", currentCallRoomId);
            tapIntent.putExtra("call_type", isVideo ? "video" : "audio");
            tapIntent.putExtra("caller_name", callerName != null ? callerName : "");
            tapIntent.setFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);

            PendingIntent pendingTapIntent = PendingIntent.getActivity(
                this,
                ONGOING_CALL_NOTIFICATION_ID,
                tapIntent,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                    : PendingIntent.FLAG_UPDATE_CURRENT
            );

            String title = isVideo ? "Ongoing Video Call" : "Ongoing Voice Call";
            String contentText = (callerName != null && !callerName.isEmpty())
                ? "In call with " + callerName + " • Tap to return"
                : "Call in progress • Tap to return";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, ONGOING_CALL_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(title)
                .setContentText(contentText)
                .setContentIntent(pendingTapIntent)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(false);

            manager.notify(ONGOING_CALL_NOTIFICATION_ID, builder.build());
        } catch (Throwable t) {
            t.printStackTrace();
        }
    }

    /**
     * Dismiss ongoing call notification
     */
    public void dismissOngoingCallNotification() {
        try {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                manager.cancel(ONGOING_CALL_NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onResume() {
        super.onResume();
        TrackonBackgroundService.setAppInForeground(true);
        try {
            if (!isCallActive) {
                releaseWakeLock();
            }
            View contentView = findViewById(android.R.id.content);
            if (contentView != null) {
                ViewCompat.requestApplyInsets(contentView);
            }
            if (currentSafeTop > 0 || currentSafeBottom > 0) {
                applySafeAreaToWeb(currentSafeTop, currentSafeBottom);
            }
            attachBridgesIfReady();
            dispatchNativePermissionsUpdated();
        } catch (Throwable ignored) {}
    }

    @Override
    public void onPause() {
        super.onPause();
        TrackonBackgroundService.setAppInForeground(false);
        try {
            // Only keep CPU wake-lock / WebView timers active during an active call to avoid battery drain & Play Store issues
            if (isCallActive) {
                acquireWakeLock();
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv != null) {
                    wv.onResume();
                    wv.resumeTimers();
                }
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onStop() {
        super.onStop();
        try {
            if (isCallActive) {
                acquireWakeLock();
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv != null) {
                    wv.onResume();
                    wv.resumeTimers();
                }
            } else {
                releaseWakeLock();
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        try {
            if (currentCallRingtone != null) {
                try { currentCallRingtone.stop(); } catch (Throwable ignored) {}
                currentCallRingtone = null;
            }
            if (callVibrator != null) {
                try { callVibrator.cancel(); } catch (Throwable ignored) {}
                callVibrator = null;
            }
            isRinging = false;
            TrackonBackgroundService.setAppInForeground(false);
            TrackonBackgroundService bg = TrackonBackgroundService.getInstance();
            if (bg != null) {
                bg.emitPresenceChanged("Offline");
            }
            // Keep TrackonBackgroundService & any ringing incoming call notification running when UI activity closes
            if (isCallActive) {
                endCallSession();
            }
            releaseWakeLock();
        } catch (Throwable ignored) {}
        if (instance == this) {
            instance = null;
        }
    }
}
