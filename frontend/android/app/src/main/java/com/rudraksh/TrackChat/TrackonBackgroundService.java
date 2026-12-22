package com.rudraksh.TrackChat;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

import org.json.JSONArray;

import io.socket.client.IO;
import io.socket.client.Socket;

public class TrackonBackgroundService extends Service {

    private static final String TAG = "TrackonService";
    public static final String SERVICE_CHANNEL_ID = "trackon_service_channel";
    public static final String CHAT_CHANNEL_ID = "trackon_chat_channel_v6";
    public static final String CALL_CHANNEL_ID = "trackon_call_channel_v2";
    private static final int SERVICE_NOTIFICATION_ID = 8888;
    public static final String BACKEND_URL = "https://chat-app-nx4v.onrender.com";

    private static volatile boolean isAppInForeground = false;
    private static volatile String activeConversationId = "";
    private static TrackonBackgroundService instance = null;

    private Socket mSocket = null;
    private volatile String currentUserId = "";
    private volatile String currentAuthToken = "";
    private volatile String connectedUserId = "";
    private volatile String connectedToken = "";
    private Handler mHandler = null;
    private Runnable mHeartbeatRunnable = null;
    private volatile boolean isRefreshingToken = false;
    private volatile long lastRefreshAttemptMs = 0L;
    private static final Set<String> processedMessageIds = Collections.synchronizedSet(new LinkedHashSet<>());
    private static boolean loadedPersistedMsgIds = false;

    public static synchronized boolean markMessageNotifiedIfNew(Context context, String msgId) {
        if (msgId == null || msgId.trim().isEmpty()) {
            return true;
        }
        String cleanId = msgId.trim();
        if (!loadedPersistedMsgIds && context != null) {
            loadedPersistedMsgIds = true;
            try {
                SharedPreferences prefs = context.getApplicationContext()
                        .getSharedPreferences("trackon_prefs", MODE_PRIVATE);
                String raw = prefs.getString("notified_msg_ids", "");
                if (!raw.isEmpty()) {
                    for (String part : raw.split(",")) {
                        if (!part.trim().isEmpty()) {
                            processedMessageIds.add(part.trim());
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }

        if (processedMessageIds.contains(cleanId)) {
            return false;
        }
        processedMessageIds.add(cleanId);
        while (processedMessageIds.size() > 250) {
            String oldest = processedMessageIds.iterator().next();
            processedMessageIds.remove(oldest);
        }
        if (context != null) {
            try {
                StringBuilder sb = new StringBuilder();
                int skip = Math.max(0, processedMessageIds.size() - 100);
                int idx = 0;
                for (String id : processedMessageIds) {
                    if (idx++ >= skip) {
                        if (sb.length() > 0) sb.append(",");
                        sb.append(id);
                    }
                }
                context.getApplicationContext()
                        .getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                        .edit()
                        .putString("notified_msg_ids", sb.toString())
                        .apply();
            } catch (Throwable ignored) {}
        }
        return true;
    }

    public static TrackonBackgroundService getInstance() {
        return instance;
    }

    public boolean isSocketConnected() {
        return mSocket != null && mSocket.connected();
    }

    public static void setAppInForeground(boolean foreground) {
        isAppInForeground = foreground;
    }

    public static void setActiveConversationId(String convId) {
        activeConversationId = convId != null ? convId : "";
    }

    public static void startService(Context context, String userId, String token) {
        try {
            if (context == null || userId == null || userId.isEmpty()) return;
            Intent intent = new Intent(context, TrackonBackgroundService.class);
            intent.putExtra("user_id", userId);
            intent.putExtra("auth_token", token != null ? token : "");
            
            // To keep socket connection alive on lock screen and in background without FCM, 
            // Android 8+ requires a Foreground Service.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Throwable t) {
            Log.w(TAG, "startService notice: " + t.getMessage());
        }
    }

    public static void stopService(Context context) {
        try {
            if (context == null) return;
            Intent intent = new Intent(context, TrackonBackgroundService.class);
            context.stopService(intent);
        } catch (Throwable ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        mHandler = new Handler(Looper.getMainLooper());
        ensureAllNotificationChannels();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureAllNotificationChannels();

        Intent tapIntent = new Intent(this, MainActivity.class);
        tapIntent.setAction(Intent.ACTION_MAIN);
        tapIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        tapIntent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent tapPendingIntent = PendingIntent.getActivity(this, SERVICE_NOTIFICATION_ID, tapIntent, piFlags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, SERVICE_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle("Trackon is active")
                .setContentText("Receiving messages and calls")
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setSilent(true)
                .setShowWhen(false)
                .setContentIntent(tapPendingIntent)
                .setOngoing(true);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(SERVICE_NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            } else {
                startForeground(SERVICE_NOTIFICATION_ID, builder.build());
            }
        } catch (Throwable fgErr) {
            Log.w(TAG, "startForeground failed; stopping service cleanly: " + fgErr.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }

        String userId = intent != null ? intent.getStringExtra("user_id") : null;
        String token = intent != null ? intent.getStringExtra("auth_token") : null;

        if (userId == null || userId.isEmpty()) {
            SharedPreferences prefs = getSharedPreferences("trackon_prefs", MODE_PRIVATE);
            userId = prefs.getString("user_id", "");
            token = prefs.getString("auth_token", "");
        }

        if (userId != null && !userId.isEmpty()) {
            currentUserId = userId;
            currentAuthToken = token != null ? token : "";
            connectWebSocket(currentUserId, currentAuthToken);
        }

        return START_STICKY;
    }


    private void ensureAllNotificationChannels() {
        createServiceNotificationChannel();
        CallNotificationManager.ensureCallChannel(getApplicationContext());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager == null) return;

                NotificationChannel channel = manager.getNotificationChannel(CHAT_CHANNEL_ID);
                if (channel == null) {
                    channel = new NotificationChannel(
                        CHAT_CHANNEL_ID,
                        "Trackon Messages & Alerts",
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
            } catch (Throwable ignored) {}
        }
    }

    private void createServiceNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager manager = getSystemService(NotificationManager.class);
                if (manager != null) {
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
                }
            } catch (Throwable ignored) {}
        }
    }

    private synchronized void connectWebSocket(String userId, String token) {
        if (userId == null || userId.isEmpty()) return;
        final String safeToken = token != null ? token : "";

        try {
            if (mSocket != null
                    && mSocket.connected()
                    && userId.equals(connectedUserId)
                    && safeToken.equals(connectedToken)) {
                return;
            }

            if (mSocket != null) {
                try {
                    mSocket.disconnect();
                    mSocket.off();
                } catch (Exception ignored) {}
            }

            connectedUserId = userId;
            connectedToken = safeToken;

            IO.Options opts = new IO.Options();
            opts.forceNew = true;
            opts.reconnection = true;
            opts.reconnectionAttempts = Integer.MAX_VALUE;
            opts.reconnectionDelay = 1000;
            opts.reconnectionDelayMax = 5000;
            opts.timeout = 15000;
            opts.transports = new String[]{"polling", "websocket"};
            StringBuilder queryBuilder = new StringBuilder();
            queryBuilder.append("client_type=background");

            // Keep JWT token strictly in Socket.IO auth handshake (never in URL query logs!)
            if (!safeToken.isEmpty()) {
                opts.auth = Collections.singletonMap("token", safeToken);
            }
            opts.query = queryBuilder.toString();

            SharedPreferences prefs = getSharedPreferences("trackon_prefs", MODE_PRIVATE);
            String configuredUrl = prefs.getString("backend_url", "");
            String cleanCfg = configuredUrl != null ? configuredUrl.trim() : "";
            String lowerCfg = cleanCfg.toLowerCase(java.util.Locale.US);
            boolean validCfg = lowerCfg.startsWith("https://")
                || lowerCfg.startsWith("http://localhost")
                || lowerCfg.startsWith("http://127.0.0.1")
                || lowerCfg.startsWith("http://10.0.2.2");
            String targetUrl = validCfg ? cleanCfg : BACKEND_URL;
            mSocket = IO.socket(URI.create(targetUrl), opts);

            mSocket.on(Socket.EVENT_CONNECT, args -> {
                Log.d(TAG, "Native Socket connected for background alerts: " + userId);
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("user_id", userId);
                    payload.put("client_type", "background");
                    mSocket.emit("background_client_connected", payload);
                } catch (Exception e) {
                    e.printStackTrace();
                }
            });

            mSocket.on("token_refreshed", args -> {
                try {
                    if (args == null || args.length == 0) return;
                    JSONObject data = parseJsonArg(args[0]);
                    String freshToken = data != null ? data.optString("token", "") : "";
                    if (!freshToken.isEmpty()) {
                        currentAuthToken = freshToken;
                        connectedToken = freshToken;
                        getSharedPreferences("trackon_prefs", MODE_PRIVATE)
                                .edit()
                                .putString("auth_token", freshToken)
                                .apply();
                        JSONObject updatePayload = new JSONObject();
                        updatePayload.put("token", freshToken);
                        mSocket.emit("update_socket_token", updatePayload);
                    }
                } catch (Throwable ignored) {}
            });

            mSocket.on(Socket.EVENT_DISCONNECT, args -> {
                Log.w(TAG, "Native Socket disconnected, reconnection manager active");
            });

            mSocket.on(Socket.EVENT_CONNECT_ERROR, args -> {
                String errText = (args != null && args.length > 0 && args[0] != null) ? args[0].toString() : "";
                Log.w(TAG, "Native Socket connect error: " + errText);
                String lowerErr = errText.toLowerCase();
                if (lowerErr.contains("auth") || lowerErr.contains("jwt") || lowerErr.contains("token")) {
                    refreshTokenAndReconnectAsync(targetUrl);
                }
            });

            // 1. Listen for incoming messages from MongoDB / Node.js
            mSocket.on("new_message", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    if (data != null) handleIncomingMessage(data);
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling new_message: " + t.getMessage());
                }
            });

            // 1b. Listen for missed messages caught up upon background socket reconnect
            mSocket.on("pending_notifications", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    JSONArray alerts = data != null ? data.optJSONArray("alerts") : null;
                    if (alerts != null) {
                        for (int i = 0; i < alerts.length(); i++) {
                            JSONObject item = alerts.optJSONObject(i);
                            if (item != null) {
                                handleIncomingMessage(item);
                            }
                        }
                    }
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling pending_notifications: " + t.getMessage());
                }
            });

            // 2. Listen for incoming audio calls (both standard event and legacy event)
            mSocket.on("audio_call_notification", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    if (data != null) handleIncomingCall(data, "audio");
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling audio_call_notification: " + t.getMessage());
                }
            });

            mSocket.on("start_audio_call", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    if (data != null) handleIncomingCall(data, "audio");
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling start_audio_call: " + t.getMessage());
                }
            });

            // 3. Listen for incoming video calls (both standard event and legacy event)
            mSocket.on("video_call_notification", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    if (data != null) handleIncomingCall(data, "video");
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling video_call_notification: " + t.getMessage());
                }
            });

            mSocket.on("start_video_call", args -> {
                if (args == null || args.length == 0) return;
                try {
                    JSONObject data = parseJsonArg(args[0]);
                    if (data != null) handleIncomingCall(data, "video");
                } catch (Throwable t) {
                    Log.e(TAG, "Error handling start_video_call: " + t.getMessage());
                }
            });

            // 4. Remote call ended / denied / missed / cancelled
            mSocket.on("audio_call_denied", this::handleCallEnded);
            mSocket.on("audio_call_missed", this::handleCallEnded);
            mSocket.on("video_call_denied", this::handleCallEnded);
            mSocket.on("video_call_missed", this::handleCallEnded);
            mSocket.on("webrtc_call_ended", this::handleCallEnded);

            mSocket.connect();
            startHeartbeat();

        } catch (Throwable t) {
            Log.e(TAG, "Error setting up WebSocket connection: " + t.getMessage());
        }
    }

    private void startHeartbeat() {
        stopHeartbeat();
        mHeartbeatRunnable = new Runnable() {
            @Override
            public void run() {
                try {
                    if (mSocket != null && mSocket.connected() && !currentUserId.isEmpty()) {
                        JSONObject payload = new JSONObject();
                        payload.put("user_id", currentUserId);
                        mSocket.emit("heartbeat", payload);
                    } else if (mSocket != null && !mSocket.connected() && !currentUserId.isEmpty()) {
                        mSocket.connect();
                    }
                } catch (Exception ignored) {}
                if (mHandler != null) {
                    mHandler.postDelayed(this, 25000L); // Heartbeat every 25s
                }
            }
        };
        mHandler.postDelayed(mHeartbeatRunnable, 25000L);
    }

    private void stopHeartbeat() {
        if (mHandler != null && mHeartbeatRunnable != null) {
            mHandler.removeCallbacks(mHeartbeatRunnable);
            mHeartbeatRunnable = null;
        }
    }

    private void refreshTokenAndReconnectAsync(final String baseUrl) {
        long now = System.currentTimeMillis();
        if (isRefreshingToken || (now - lastRefreshAttemptMs) < 15000L) {
            return;
        }
        final String tokenToRefresh = currentAuthToken;
        final String uid = currentUserId;
        if (tokenToRefresh == null || tokenToRefresh.isEmpty() || uid == null || uid.isEmpty()) {
            return;
        }
        isRefreshingToken = true;
        lastRefreshAttemptMs = now;
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String cleanBase = (baseUrl != null && !baseUrl.trim().isEmpty()) ? baseUrl.trim() : BACKEND_URL;
                if (cleanBase.endsWith("/")) cleanBase = cleanBase.substring(0, cleanBase.length() - 1);
                URL url = new URL(cleanBase + "/auth/refresh-token");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

                JSONObject body = new JSONObject();
                body.put("token", tokenToRefresh);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }

                if (conn.getResponseCode() == 200) {
                    StringBuilder sb = new StringBuilder();
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                    JSONObject resJson = new JSONObject(sb.toString());
                    final String freshToken = resJson.optString("token", "");
                    if (!freshToken.isEmpty()) {
                        // Guard against post-logout race: only persist & reconnect if user is still logged in
                        SharedPreferences prefs = getSharedPreferences("trackon_prefs", MODE_PRIVATE);
                        String persistedUid = prefs.getString("user_id", "");
                        if (uid.equals(currentUserId) && uid.equals(persistedUid)) {
                            currentAuthToken = freshToken;
                            prefs.edit()
                                    .putString("auth_token", freshToken)
                                    .apply();
                            if (mHandler != null) {
                                mHandler.post(() -> connectWebSocket(uid, freshToken));
                            }
                        }
                    }
                }
            } catch (Throwable err) {
                Log.w(TAG, "Background token refresh failed: " + err.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
                isRefreshingToken = false;
            }
        }).start();
    }

    private void handleIncomingMessage(JSONObject data) {
        if (data == null) return;
        try {
            String convId = data.optString("conversation_id", "");
            JSONObject message = data.optJSONObject("message");
            JSONObject sender = data.optJSONObject("sender");

            if (message == null) return;

            String msgId = message.optString("_id", message.optString("id", message.optString("temp_id", "")));
            String fromId = message.optString("from", "");

            // Ignore self-sent messages
            if (!currentUserId.isEmpty() && fromId.equals(currentUserId)) {
                return;
            }

            String msgType = message.optString("type", message.optString("subtype", "Text"));
            String callVerdict = message.optString("callVerdict", "");
            String bodyText = message.optString("text", message.optString("message", ""));
            boolean isCallMsg = "Call".equalsIgnoreCase(msgType);
            boolean isMissedCallMsg = isCallMsg && ("Missed".equalsIgnoreCase(callVerdict) || bodyText.toLowerCase().contains("missed"));
            if (isCallMsg && !isMissedCallMsg) {
                return;
            }

            // Shared deduplication across BackgroundService, WebView, and reconnect catch-up
            if (!markMessageNotifiedIfNew(getApplicationContext(), msgId)) {
                return;
            }

            // If user is actively viewing this exact conversation in foreground, don't show heads-up
            if (isAppInForeground && !convId.isEmpty() && convId.equals(activeConversationId)) {
                return;
            }

            String senderName = sender != null ? sender.optString("name", "Trackon") : "Trackon";
            if (senderName.trim().isEmpty()) {
                senderName = "Trackon";
            }

            if (isMissedCallMsg) {
                String callType = message.optString("callType", bodyText.toLowerCase().contains("video") ? "video" : "audio");
                bodyText = "video".equalsIgnoreCase(callType) ? "📹 Missed video call" : "📞 Missed voice call";
            } else if (bodyText.isEmpty()) {
                if ("Voice".equalsIgnoreCase(msgType) || "Audio".equalsIgnoreCase(msgType)) {
                    bodyText = "🎤 Voice message";
                } else if ("Media".equalsIgnoreCase(msgType)) {
                    bodyText = "📷 Photo";
                } else if ("Sticker".equalsIgnoreCase(msgType)) {
                    bodyText = "🌟 Sticker";
                } else if ("Document".equalsIgnoreCase(msgType) || "Doc".equalsIgnoreCase(msgType)) {
                    String fileName = message.optString("fileName", "File");
                    bodyText = "📁 Document: " + fileName;
                } else {
                    bodyText = "New message received";
                }
            }

            // Post notification: Heads-Up on Home Screen and lights up Lock Screen
            postNotificationToDevice(senderName, bodyText, convId);

        } catch (Throwable t) {
            Log.e(TAG, "handleIncomingMessage error: " + t.getMessage());
        }
    }

    private JSONObject parseJsonArg(Object arg) {
        if (arg == null) return null;
        if (arg instanceof JSONObject) return (JSONObject) arg;
        if (arg instanceof String) {
            try {
                return new JSONObject((String) arg);
            } catch (Exception ignored) {}
        }
        return null;
    }

    private void handleIncomingCall(JSONObject data, String callType) {
        if (data == null) return;
        try {
            JSONObject fromUser = data.optJSONObject("from_user");
            String callerId = data.optString("caller_id", "");
            if (callerId.isEmpty() && fromUser != null) {
                callerId = fromUser.optString("_id", "");
            }
            if (callerId.isEmpty()) {
                callerId = data.optString("streamID", data.optString("from", ""));
            }

            if (!callerId.isEmpty() && !currentUserId.isEmpty() && callerId.equals(currentUserId)) {
                return;
            }

            String callerName = "";
            String callerAvatar = "";
            if (fromUser != null) {
                String firstName = fromUser.optString("firstName", "");
                String lastName = fromUser.optString("lastName", "");
                callerName = (firstName + " " + lastName).trim();
                callerAvatar = fromUser.optString("avatar", "");
            }
            if (callerName.isEmpty()) {
                callerName = data.optString("caller_name", data.optString("callerName", data.optString("userName", "")));
            }
            if (callerName.isEmpty()) {
                callerName = "Trackon Incoming Call";
            }
            if (callerAvatar.isEmpty()) {
                callerAvatar = data.optString("caller_avatar", data.optString("callerAvatar", ""));
            }
            String roomID = data.optString("roomID", data.optString("call_id", data.optString("room_id", "")));

            if (!roomID.isEmpty() && CallNotificationManager.isRoomHandled(roomID)) {
                Log.d(TAG, "Ignoring already-handled incoming call room=" + roomID);
                return;
            }
            MainActivity main = MainActivity.getInstance();
            if (main != null && main.isCallActiveForRoom(roomID)) {
                Log.d(TAG, "Call already active in MainActivity, skipping duplicate native alert for room=" + roomID);
                return;
            }

            Log.d(TAG, "Incoming call received via native socket: caller=" + callerName + ", type=" + callType + ", room=" + roomID);

            // Present incoming call notification & continuous ringtone across outer screen / home screen / lock screen
            CallNotificationManager.showIncomingCall(
                getApplicationContext(),
                callerName,
                callType,
                roomID,
                callerAvatar,
                callerId
            );

        } catch (Throwable t) {
            Log.e(TAG, "handleIncomingCall error: " + t.getMessage(), t);
        }
    }

    private void handleCallEnded(Object... args) {
        String roomId = "";
        try {
            if (args != null && args.length > 0) {
                JSONObject data = parseJsonArg(args[0]);
                if (data != null) {
                    roomId = data.optString("roomID", data.optString("call_id", data.optString("room_id", "")));
                }
            }
        } catch (Throwable ignored) {}
        Log.d(TAG, "Call ended / denied / missed (room=" + roomId + ") -> dismissing call notification and ringtone");
        if (!roomId.isEmpty()) {
            CallNotificationManager.markCallHandled(roomId);
        }
        CallNotificationManager.dismissIncomingCall(getApplicationContext(), roomId);
    }

    /**
     * Send call denied event over native socket to the server so caller is instantly informed
     */
    public void emitCallDenied(String roomId, String callType, String callerId) {
        try {
            if (mSocket != null && mSocket.connected()) {
                JSONObject payload = new JSONObject();
                payload.put("roomID", roomId);
                payload.put("call_id", roomId);
                payload.put("streamID", callerId);
                payload.put("to", callerId);
                payload.put("from", currentUserId);
                String evt = "video".equalsIgnoreCase(callType) ? "video_call_denied" : "audio_call_denied";
                mSocket.emit(evt, payload);
                Log.d(TAG, "Call denied event emitted over native socket: " + evt);
            }
        } catch (Throwable t) {
            Log.e(TAG, "emitCallDenied error: " + t.getMessage());
        }
    }

    /**
     * Post notification with MAXIMUM priority:
     * - Wakes up & illuminates screen on Lock Screen
     * - Pops down floating Heads-Up banner on Home Screen / Outer Screen
     * - Plays notification chime & vibrates
     */
    private void postNotificationToDevice(String title, String body, String conversationId) {
        try {
            ensureAllNotificationChannels();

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

            int notifId = (conversationId != null && !conversationId.isEmpty())
                ? Math.abs(conversationId.hashCode())
                : (int) System.currentTimeMillis();

            PendingIntent pendingIntent = PendingIntent.getActivity(this, notifId, intent, flags);

            Uri defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (defaultSoundUri == null) {
                defaultSoundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            }

            // Public version for Lock Screen
            Notification publicNotification = new NotificationCompat.Builder(this, CHAT_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .setColor(Color.parseColor("#00A884"))
                .build();

            // Main notification with Heads-Up on Home Screen
            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHAT_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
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

            try {
                Bitmap largeIcon = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
                if (largeIcon != null) {
                    builder.setLargeIcon(largeIcon);
                }
            } catch (Throwable ignored) {}

                        // Direct Reply RemoteInput Action
            androidx.core.app.RemoteInput remoteInput = new androidx.core.app.RemoteInput.Builder("key_text_reply")
                .setLabel("Reply...")
                .build();

            Intent replyIntent = new Intent(this, MainActivity.class);
            replyIntent.setAction("com.rudraksh.TrackChat.ACTION_DIRECT_REPLY");
            replyIntent.putExtra("conversation_id", conversationId != null ? conversationId : "");
            replyIntent.putExtra("notification_id", notifId);

            int replyFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                replyFlags |= PendingIntent.FLAG_MUTABLE;
            }

            PendingIntent replyPendingIntent = PendingIntent.getActivity(this, notifId + 50000, replyIntent, replyFlags);

            NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
                R.drawable.ic_stat_notification,
                "Reply",
                replyPendingIntent
            )
            .addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(true)
            .build();

            builder.addAction(replyAction);

            Notification notification = builder.build();

            BadgeHelper.applyNotificationBadge(getApplicationContext(), notification, 1);

            // 1. Post notification
            try {
                NotificationManagerCompat.from(this).notify(notifId, notification);
            } catch (SecurityException secEx) {
                Log.w(TAG, "Missing POST_NOTIFICATIONS permission for message notification: " + secEx.getMessage());
                return;
            }

            // 2. Light up screen so message card appears on Lock Screen
            if (!isAppInForeground) {
                wakeUpScreen();
            }

            // 3. On pre-Android 8 devices without channel audio, explicitly play chime & vibrate
            if (!isAppInForeground && Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                playChimeSound();
                triggerVibrate();
            }

        } catch (Throwable t) {
            Log.e(TAG, "postNotificationToDevice error: " + t.getMessage());
        }
    }

    private void wakeUpScreen() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                PowerManager.WakeLock screenLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE,
                    "Trackon:ServiceMessageWake"
                );
                screenLock.acquire(4000L); // Turn on screen for 4s
            }
        } catch (Exception ignored) {}
    }

    private void playChimeSound() {
        try {
            Uri alert = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (alert == null) {
                alert = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            }
            if (alert != null) {
                Ringtone r = RingtoneManager.getRingtone(getApplicationContext(), alert);
                if (r != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        r.setAudioAttributes(
                            new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        );
                    }
                    r.play();
                }
            }
        } catch (Exception ignored) {}
    }

    private void triggerVibrate() {
        try {
            Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createWaveform(new long[]{0, 200, 100, 200}, -1));
                } else {
                    v.vibrate(new long[]{0, 200, 100, 200}, -1);
                }
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        isAppInForeground = false;
        try {
            if (mSocket != null && mSocket.connected() && !currentUserId.isEmpty()) {
                JSONObject payload = new JSONObject();
                payload.put("user_id", currentUserId);
                payload.put("status", "Offline");
                mSocket.emit("app_presence_changed", payload);
                Log.d(TAG, "onTaskRemoved: emitted Offline presence for " + currentUserId);
            }
        } catch (Exception ignored) {}
        // Keep background notification service alive even when task is swiped away
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        stopHeartbeat();
        if (mSocket != null) {
            try {
                mSocket.disconnect();
                mSocket.off();
            } catch (Exception ignored) {}
        }
        if (instance == this) {
            instance = null;
        }
    }

    public void emitPresenceChanged(String status) {
        try {
            if (mSocket != null && mSocket.connected() && !currentUserId.isEmpty()) {
                JSONObject payload = new JSONObject();
                payload.put("user_id", currentUserId);
                payload.put("status", status);
                mSocket.emit("app_presence_changed", payload);
                Log.d(TAG, "emitPresenceChanged: " + status);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
