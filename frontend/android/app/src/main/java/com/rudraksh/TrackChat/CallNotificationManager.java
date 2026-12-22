package com.rudraksh.TrackChat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;

import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

public class CallNotificationManager {

    private static final String TAG = "CallNotifManager";
    public static final String CALL_CHANNEL_ID = "trackon_call_channel_v2";
    public static final String CALL_CHANNEL_NAME = "Trackon Incoming Calls";
    public static final int CALL_NOTIFICATION_ID = 7777;

    private static volatile boolean isRinging = false;
    private static String activeRoomId = "";
    private static final Set<String> handledRooms = Collections.synchronizedSet(new LinkedHashSet<>());

    public static void markCallHandled(String roomId) {
        if (roomId == null) return;
        String clean = roomId.trim();
        if (clean.isEmpty()) return;
        synchronized (handledRooms) {
            if (handledRooms.size() > 100) {
                String first = handledRooms.iterator().next();
                handledRooms.remove(first);
            }
            handledRooms.add(clean);
        }
    }

    public static boolean isRoomHandled(String roomId) {
        if (roomId == null) return false;
        String clean = roomId.trim();
        return !clean.isEmpty() && handledRooms.contains(clean);
    }
    private static Ringtone currentRingtone = null;
    private static Vibrator currentVibrator = null;
    private static PowerManager.WakeLock callWakeLock = null;
    private static Handler mainHandler = null;
    private static Runnable autoDismissRunnable = null;
    private static Runnable ringtoneLoopRunnable = null;

    private static Handler getHandler() {
        if (mainHandler == null) {
            mainHandler = new Handler(Looper.getMainLooper());
        }
        return mainHandler;
    }

    /**
     * Display a full-screen & heads-up incoming call alert across outer screen, home screen,
     * or lock screen with caller name, Answer and Decline buttons, continuous ringing, and vibration.
     */
    public static synchronized void showIncomingCall(
        Context context,
        String callerName,
        String callType,
        String roomID,
        String avatarUrl,
        String callerId
    ) {
        if (context == null) return;
        final String cleanRoomId = roomID != null ? roomID.trim() : "";
        if (!cleanRoomId.isEmpty() && isRoomHandled(cleanRoomId)) {
            Log.d(TAG, "Ignoring already-handled call room: " + cleanRoomId);
            return;
        }
        MainActivity main = MainActivity.getInstance();
        if (main != null && main.isCallActiveForRoom(cleanRoomId)) {
            Log.d(TAG, "Call already active in MainActivity for room: " + cleanRoomId);
            return;
        }
        if (isRinging && !cleanRoomId.isEmpty() && cleanRoomId.equals(activeRoomId)) {
            Log.d(TAG, "Already ringing for call room: " + cleanRoomId);
            return;
        }
        // If ringing for an older call, cleanly reset ringtone & vibration before showing the new call
        if (isRinging) {
            isRinging = false;
            stopContinuousRingtone();
            stopContinuousVibration();
        }
        activeRoomId = cleanRoomId;
        final Context appContext = context.getApplicationContext();

        try {
            ensureCallChannel(appContext);

            // Cancel any previous timeout / loop runnables
            Handler handler = getHandler();
            if (autoDismissRunnable != null) {
                handler.removeCallbacks(autoDismissRunnable);
                autoDismissRunnable = null;
            }
            if (ringtoneLoopRunnable != null) {
                handler.removeCallbacks(ringtoneLoopRunnable);
                ringtoneLoopRunnable = null;
            }

            // 1. Wake the screen immediately (illuminates lock screen & displays heads-up)
            acquireCallWakeLock(appContext);

            String name = (callerName != null && !callerName.trim().isEmpty()) ? callerName.trim() : "Incoming Call";
            boolean isVideo = "video".equalsIgnoreCase(callType);
            String title = name;
            String text = isVideo ? "📹 Incoming Video Call" : "📞 Incoming Audio Call";

            int pFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                pFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            // 1. Answer action intent -> launches MainActivity to connect call
            Intent answerIntent = new Intent(appContext, MainActivity.class);
            answerIntent.setAction("ACTION_ANSWER_CALL");
            answerIntent.putExtra("room_id", roomID != null ? roomID : "");
            answerIntent.putExtra("call_type", callType != null ? callType : "audio");
            answerIntent.putExtra("caller_id", callerId != null ? callerId : "");
            answerIntent.putExtra("caller_name", name);
            answerIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent answerPendingIntent = PendingIntent.getActivity(appContext, 101, answerIntent, pFlags);

            // 2. Decline action intent -> broadcast to CallActionReceiver to stop ringing & reject call
            Intent declineIntent = new Intent(appContext, CallActionReceiver.class);
            declineIntent.setAction(CallActionReceiver.ACTION_DECLINE_CALL);
            declineIntent.putExtra("room_id", roomID != null ? roomID : "");
            declineIntent.putExtra("call_type", callType != null ? callType : "audio");
            declineIntent.putExtra("caller_id", callerId != null ? callerId : "");
            PendingIntent declinePendingIntent = PendingIntent.getBroadcast(appContext, 102, declineIntent, pFlags);

            // 3. Full screen / Content intent (tapping the notification banner opens call)
            Intent fullScreenIntent = new Intent(appContext, MainActivity.class);
            fullScreenIntent.setAction("ACTION_OPEN_CALL");
            fullScreenIntent.putExtra("room_id", roomID != null ? roomID : "");
            fullScreenIntent.putExtra("call_type", callType != null ? callType : "audio");
            fullScreenIntent.putExtra("caller_id", callerId != null ? callerId : "");
            fullScreenIntent.putExtra("caller_name", name);
            fullScreenIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent fullScreenPendingIntent = PendingIntent.getActivity(appContext, 103, fullScreenIntent, pFlags);

            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri == null) {
                ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }

            long[] pattern = new long[]{0, 1000, 1000, 1000, 1000};

            NotificationCompat.Builder builder = new NotificationCompat.Builder(appContext, CALL_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(title)
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setContentIntent(fullScreenPendingIntent)
                .setFullScreenIntent(fullScreenPendingIntent, true) // Key for heads-up display over outer screen & home screen
                .setSound(ringtoneUri)
                .setVibrate(pattern)
                .setColor(Color.parseColor("#00A884"));

            // Use CallStyle on Android 12+ for prominent system-level incoming call UI
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Person person = new Person.Builder()
                    .setName(name)
                    .setImportant(true)
                    .build();
                builder.setStyle(
                    NotificationCompat.CallStyle.forIncomingCall(
                        person,
                        declinePendingIntent,
                        answerPendingIntent
                    )
                );
            } else {
                builder.setStyle(new NotificationCompat.BigTextStyle().bigText(text));
                builder.addAction(R.drawable.ic_stat_notification, "Decline", declinePendingIntent);
                builder.addAction(R.drawable.ic_stat_notification, "Answer", answerPendingIntent);
            }

            try {
                Bitmap largeIcon = BitmapFactory.decodeResource(appContext.getResources(), R.mipmap.ic_launcher);
                if (largeIcon != null) {
                    builder.setLargeIcon(largeIcon);
                }
            } catch (Throwable ignored) {}

            Notification notification = builder.build();
            try {
                NotificationManagerCompat.from(appContext).notify(CALL_NOTIFICATION_ID, notification);
            } catch (SecurityException secEx) {
                Log.w(TAG, "Missing POST_NOTIFICATIONS permission for incoming call: " + secEx.getMessage());
                activeRoomId = "";
                releaseCallWakeLock();
                return;
            } catch (Throwable notifyEx) {
                // Fallback to standard high-priority notification with actions if OEM rejects CallStyle
                Log.w(TAG, "CallStyle notification fallback: " + notifyEx.getMessage());
                NotificationCompat.Builder fallbackBuilder = new NotificationCompat.Builder(appContext, CALL_CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_notification)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setContentIntent(fullScreenPendingIntent)
                    .setFullScreenIntent(fullScreenPendingIntent, true)
                    .setColor(Color.parseColor("#00A884"))
                    .addAction(R.drawable.ic_stat_notification, "Decline", declinePendingIntent)
                    .addAction(R.drawable.ic_stat_notification, "Answer", answerPendingIntent);
                try {
                    NotificationManagerCompat.from(appContext).notify(CALL_NOTIFICATION_ID, fallbackBuilder.build());
                } catch (Throwable innerEx) {
                    Log.e(TAG, "Fallback incoming call notification failed: " + innerEx.getMessage());
                    activeRoomId = "";
                    releaseCallWakeLock();
                    return;
                }
            }

            // 4. Start continuous audible ringtone & repeating vibration
            startContinuousRingtone(appContext, ringtoneUri);
            startContinuousVibration(appContext, pattern);

            // 5. Automatically dismiss if unanswered after 42 seconds (slightly after 40s server timeout)
            autoDismissRunnable = () -> {
                Log.d(TAG, "Incoming call timeout reached (42s). Dismissing call.");
                markCallHandled(activeRoomId);
                dismissIncomingCall(appContext);
            };
            handler.postDelayed(autoDismissRunnable, 42000L);

            Log.d(TAG, "Incoming call notification presented successfully for " + name);

        } catch (Throwable t) {
            activeRoomId = "";
            isRinging = false;
            releaseCallWakeLock();
            Log.e(TAG, "Error in showIncomingCall: " + t.getMessage(), t);
        }
    }

    /**
     * Stop ringtone, vibration, and cancel the incoming call notification.
     */
    public static synchronized void dismissIncomingCall(Context context) {
        dismissIncomingCall(context, null);
    }

    public static synchronized void dismissIncomingCall(Context context, String roomId) {
        String clean = roomId != null ? roomId.trim() : "";
        if (!clean.isEmpty()) {
            markCallHandled(clean);
            if (!activeRoomId.isEmpty() && !activeRoomId.equals(clean)) {
                return;
            }
        }
        isRinging = false;
        activeRoomId = "";

        Handler handler = getHandler();
        if (autoDismissRunnable != null) {
            handler.removeCallbacks(autoDismissRunnable);
            autoDismissRunnable = null;
        }
        if (ringtoneLoopRunnable != null) {
            handler.removeCallbacks(ringtoneLoopRunnable);
            ringtoneLoopRunnable = null;
        }

        stopContinuousRingtone();
        stopContinuousVibration();
        releaseCallWakeLock();

        if (context != null) {
            try {
                NotificationManagerCompat.from(context.getApplicationContext()).cancel(CALL_NOTIFICATION_ID);
            } catch (Throwable ignored) {}
        }

        Log.d(TAG, "Incoming call alert dismissed");
    }

    public static boolean isCallActive() {
        return isRinging;
    }

    private static synchronized void startContinuousRingtone(Context context, Uri ringtoneUri) {
        if (isRinging) return;
        isRinging = true;

        try {
            if (ringtoneUri != null) {
                currentRingtone = RingtoneManager.getRingtone(context.getApplicationContext(), ringtoneUri);
                if (currentRingtone != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        currentRingtone.setLooping(true);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        currentRingtone.setAudioAttributes(
                            new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        );
                    }
                    currentRingtone.play();
                }
            }

            // Fallback loop check every 2.5s for devices where setLooping isn't fully supported
            ringtoneLoopRunnable = new Runnable() {
                @Override
                public void run() {
                    if (isRinging) {
                        try {
                            if (currentRingtone != null && !currentRingtone.isPlaying()) {
                                currentRingtone.play();
                            }
                        } catch (Exception ignored) {}
                        getHandler().postDelayed(this, 2500L);
                    }
                }
            };
            getHandler().postDelayed(ringtoneLoopRunnable, 2500L);

        } catch (Throwable t) {
            Log.e(TAG, "Error playing ringtone: " + t.getMessage());
        }
    }

    private static synchronized void stopContinuousRingtone() {
        try {
            if (currentRingtone != null && currentRingtone.isPlaying()) {
                currentRingtone.stop();
            }
        } catch (Throwable ignored) {}
        currentRingtone = null;
    }

    private static synchronized void startContinuousVibration(Context context, long[] pattern) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    currentVibrator = vm.getDefaultVibrator();
                }
            } else {
                currentVibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
            }

            if (currentVibrator != null && currentVibrator.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    currentVibrator.vibrate(VibrationEffect.createWaveform(pattern, 0)); // 0 = repeat from index 0
                } else {
                    currentVibrator.vibrate(pattern, 0);
                }
            }
        } catch (Throwable ignored) {}
    }

    private static synchronized void stopContinuousVibration() {
        try {
            if (currentVibrator != null) {
                currentVibrator.cancel();
            }
        } catch (Throwable ignored) {}
        currentVibrator = null;
    }

    private static void acquireCallWakeLock(Context context) {
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                if (callWakeLock == null) {
                    callWakeLock = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                        "Trackon:IncomingCallWakeLock"
                    );
                    callWakeLock.setReferenceCounted(false);
                }
                if (!callWakeLock.isHeld()) {
                    callWakeLock.acquire(45000L); // 45 seconds wake lock
                }
            }
        } catch (Throwable ignored) {}
    }

    private static void releaseCallWakeLock() {
        try {
            if (callWakeLock != null && callWakeLock.isHeld()) {
                callWakeLock.release();
            }
        } catch (Throwable ignored) {}
    }

    public static void ensureCallChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && context != null) {
            try {
                NotificationManager manager = context.getSystemService(NotificationManager.class);
                if (manager == null) return;

                // Clean up old legacy channel to ensure Android doesn't retain old low-importance settings
                try {
                    manager.deleteNotificationChannel("trackon_call_channel_v1");
                } catch (Throwable ignored) {}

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
                    callChannel.setBypassDnd(true);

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
            } catch (Throwable ignored) {}
        }
    }
}
