package com.rudraksh.TrackChat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)
                && !"com.htc.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }

        // Start the background service automatically so incoming calls & messages work after a reboot
        try {
            android.content.SharedPreferences prefs = context.getSharedPreferences("trackon_prefs", Context.MODE_PRIVATE);
            String userId = prefs.getString("user_id", "");
            String token = prefs.getString("auth_token", "");
            if (!userId.isEmpty() && !token.isEmpty()) {
                TrackonBackgroundService.startService(context, userId, token);
            }
        } catch (Throwable ignored) {}
    }
}
