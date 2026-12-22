package com.rudraksh.TrackChat;

import android.app.Notification;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;
import me.leolin.shortcutbadger.ShortcutBadger;

/**
 * Universal Android Launcher Badge Helper
 * Direct multi-OEM support for Samsung, Xiaomi, Vivo, Oppo, Realme, Huawei, Sony, Asus, etc.
 */
public class BadgeHelper {

    private static final String TAG = "BadgeHelper";

    public static void applyBadgeCount(Context context, int count) {
        if (context == null) return;

        int badgeCount = Math.max(0, count);

        // 1. ShortcutBadger (Standard library for Samsung, LG, Sony, HTC, Nova, Apex, etc.)
        try {
            if (badgeCount > 0) {
                ShortcutBadger.applyCount(context, badgeCount);
            } else {
                ShortcutBadger.removeCount(context);
            }
        } catch (Exception e) {
            Log.d(TAG, "ShortcutBadger note: " + e.getMessage());
        }

        // 2. Direct Samsung One UI / TouchWiz badge provider
        try {
            applySamsungBadge(context, badgeCount);
        } catch (Exception ignored) {}

        // 3. Direct Xiaomi MIUI / HyperOS broadcast
        try {
            applyXiaomiBadge(context, badgeCount);
        } catch (Exception ignored) {}

        // 4. Direct Vivo / iQOO broadcast
        try {
            applyVivoBadge(context, badgeCount);
        } catch (Exception ignored) {}

        // 5. Direct Oppo / Realme (ColorOS) provider
        try {
            applyOppoBadge(context, badgeCount);
        } catch (Exception ignored) {}

        // 6. Direct Huawei / Honor (EMUI) provider
        try {
            applyHuaweiBadge(context, badgeCount);
        } catch (Exception ignored) {}

        // 7. Direct Sony / Asus broadcast
        try {
            applySonyBadge(context, badgeCount);
        } catch (Exception ignored) {}
    }

    public static void removeBadge(Context context) {
        applyBadgeCount(context, 0);
    }

    /**
     * Attach badge count to Notification object for Xiaomi MIUI 6+ and other OEMs that read badge from notification
     */
    public static void applyNotificationBadge(Context context, Notification notification, int count) {
        if (notification == null || context == null) return;
        int badgeCount = Math.max(0, count);

        try {
            ShortcutBadger.applyNotification(context, notification, badgeCount);
        } catch (Exception ignored) {}

        try {
            Field field = notification.getClass().getDeclaredField("extraNotification");
            Object extraNotification = field.get(notification);
            if (extraNotification != null) {
                Method method = extraNotification.getClass().getDeclaredMethod("setMessageCount", int.class);
                method.invoke(extraNotification, badgeCount);
            }
        } catch (Exception ignored) {}
    }

    private static void applySamsungBadge(Context context, int count) {
        String launcherClass = getLauncherClassName(context);
        if (launcherClass == null) return;

        Uri uri = Uri.parse("content://com.sec.badge/apps");
        ContentValues cv = new ContentValues();
        cv.put("package", context.getPackageName());
        cv.put("class", launcherClass);
        cv.put("badgecount", count);

        try {
            ContentResolver cr = context.getContentResolver();
            int updated = cr.update(uri, cv, "package=?", new String[]{context.getPackageName()});
            if (updated == 0) {
                cr.insert(uri, cv);
            }
        } catch (Exception ignored) {}
    }

    private static void applyXiaomiBadge(Context context, int count) {
        String launcherClass = getLauncherClassName(context);
        if (launcherClass == null) return;

        Intent intent = new Intent("android.intent.action.APPLICATION_MESSAGE_UPDATE");
        intent.putExtra(
            "android.intent.extra.update_application_component_name",
            context.getPackageName() + "/" + launcherClass
        );
        intent.putExtra(
            "android.intent.extra.update_application_message_comments",
            count > 0 ? String.valueOf(count) : ""
        );
        context.sendBroadcast(intent);
    }

    private static void applyVivoBadge(Context context, int count) {
        String launcherClass = getLauncherClassName(context);
        if (launcherClass == null) return;

        Intent intent = new Intent("launcher.action.CHANGE_APPLICATION_NOTIFICATION_NUM");
        intent.putExtra("packageName", context.getPackageName());
        intent.putExtra("className", launcherClass);
        intent.putExtra("notificationNum", count);
        context.sendBroadcast(intent);
    }

    private static void applyOppoBadge(Context context, int count) {
        try {
            Bundle extras = new Bundle();
            extras.putInt("app_badge_count", count);
            context.getContentResolver().call(
                Uri.parse("content://com.android.badge/badge"),
                "setAppBadgeCount",
                String.valueOf(count),
                extras
            );
        } catch (Exception ignored) {}
    }

    private static void applyHuaweiBadge(Context context, int count) {
        String launcherClass = getLauncherClassName(context);
        if (launcherClass == null) return;

        try {
            Bundle bundle = new Bundle();
            bundle.putString("package", context.getPackageName());
            bundle.putString("class", launcherClass);
            bundle.putInt("badgenumber", count);
            context.getContentResolver().call(
                Uri.parse("content://com.huawei.android.launcher.settings/badge/"),
                "change_badge",
                null,
                bundle
            );
        } catch (Exception ignored) {}
    }

    private static void applySonyBadge(Context context, int count) {
        String launcherClass = getLauncherClassName(context);
        if (launcherClass == null) return;

        Intent intent = new Intent("com.sonyericsson.home.action.UPDATE_BADGE");
        intent.putExtra("com.sonyericsson.home.intent.extra.badge.PACKAGE_NAME", context.getPackageName());
        intent.putExtra("com.sonyericsson.home.intent.extra.badge.ACTIVITY_NAME", launcherClass);
        intent.putExtra("com.sonyericsson.home.intent.extra.badge.SHOW_MESSAGE", count > 0);
        intent.putExtra("com.sonyericsson.home.intent.extra.badge.MESSAGE", count > 0 ? String.valueOf(count) : "");
        context.sendBroadcast(intent);
    }

    public static String getLauncherClassName(Context context) {
        try {
            PackageManager pm = context.getPackageManager();
            Intent intent = new Intent(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            intent.setPackage(context.getPackageName());
            List<ResolveInfo> resolveInfos = pm.queryIntentActivities(intent, 0);
            if (resolveInfos != null && !resolveInfos.isEmpty()) {
                return resolveInfos.get(0).activityInfo.name;
            }
        } catch (Exception ignored) {}
        return MainActivity.class.getName();
    }
}
