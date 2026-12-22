package com.rudraksh.TrackChat;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

public class TrackApplication extends Application {

    public static final String CHANNEL_ID = "trackon_chat_channel_v6";
    public static final String CHANNEL_NAME = "Trackon Messages & Alerts";
    public static final String LEGACY_CHANNEL_ID = "trackon_chat_channel";
    public static final String CALL_CHANNEL_ID = "trackon_call_channel_v2";
    public static final String CALL_CHANNEL_NAME = "Trackon Incoming Calls";
    public static final String SERVICE_CHANNEL_ID = "trackon_service_channel";

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannels();
    }

    /**
     * Pre-create high-priority notification channels at application startup
     * so incoming push notifications, background service, and system alerts are never dropped by Android OS
     */
    public void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager == null) return;

                // Delete only deprecated chat/call channel versions (never delete active service channel)
                try {
                    manager.deleteNotificationChannel("trackon_chat_channel_v2");
                    manager.deleteNotificationChannel("trackon_chat_channel_v3");
                    manager.deleteNotificationChannel("trackon_chat_channel_v4");
                    manager.deleteNotificationChannel("trackon_chat_channel_v5");
                    manager.deleteNotificationChannel("trackon_call_channel_v1");
                } catch (Exception ignored) {}

                // 0. Foreground background-socket service channel (silent low-importance)
                try {
                    NotificationChannel serviceChannel = manager.getNotificationChannel(SERVICE_CHANNEL_ID);
                    if (serviceChannel == null) {
                        serviceChannel = new NotificationChannel(
                            SERVICE_CHANNEL_ID,
                            "Trackon Active Status",
                            NotificationManager.IMPORTANCE_LOW
                        );
                        serviceChannel.setDescription("Keeps app connected to receive messages and calls");
                        serviceChannel.setShowBadge(false);
                        serviceChannel.enableLights(false);
                        serviceChannel.enableVibration(false);
                        serviceChannel.setSound(null, null);
                        manager.createNotificationChannel(serviceChannel);
                    }
                } catch (Exception e) {
                    e.printStackTrace();
                }

                // 1. Primary Chat & Alert Notification Channel (High priority, lockscreen public, heads-up)
                try {
                    NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ID);
                    if (channel == null) {
                        channel = new NotificationChannel(
                            CHANNEL_ID,
                            CHANNEL_NAME,
                            NotificationManager.IMPORTANCE_HIGH
                        );
                        channel.setDescription("Incoming chat messages, attachments, and alerts");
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

                // 2. Incoming Call Notification Channel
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
                        callChannel.setBypassDnd(true);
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

                // 3. Fallback channel for legacy FCM compatibility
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

            } catch (Throwable t) {
                t.printStackTrace();
            }
        }
    }
}
