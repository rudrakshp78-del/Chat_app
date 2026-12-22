package com.rudraksh.TrackChat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * BroadcastReceiver for notification actions (e.g. user taps "Decline" on incoming call).
 */
public class CallActionReceiver extends BroadcastReceiver {

    private static final String TAG = "CallActionReceiver";
    public static final String ACTION_DECLINE_CALL = "com.rudraksh.TrackChat.ACTION_DECLINE_CALL";

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            if (intent == null) return;
            String action = intent.getAction();

            if (ACTION_DECLINE_CALL.equals(action)) {
                String roomId = intent.getStringExtra("room_id");
                String callType = intent.getStringExtra("call_type");
                String callerId = intent.getStringExtra("caller_id");

                Log.d(TAG, "Call declined via notification action: room=" + roomId + ", type=" + callType);

                // 1. Immediately dismiss incoming call notification, mark room handled, & stop ringtone/vibration
                CallNotificationManager.markCallHandled(roomId);
                CallNotificationManager.dismissIncomingCall(context, roomId);

                // 2. If MainActivity is open / in foreground, notify React WebView
                MainActivity mainActivity = MainActivity.getInstance();
                if (mainActivity != null) {
                    mainActivity.notifyCallDeclined(roomId, callType, callerId);
                }

                // 3. Notify backend via TrackonBackgroundService persistent socket
                TrackonBackgroundService service = TrackonBackgroundService.getInstance();
                boolean emittedOverSocket = false;
                if (service != null && service.isSocketConnected()) {
                    service.emitCallDenied(roomId, callType, callerId);
                    emittedOverSocket = true;
                }

                // 4. HTTP REST fallback when background service/socket is not connected (e.g. app killed)
                if (!emittedOverSocket && context != null && roomId != null && !roomId.trim().isEmpty()) {
                    final PendingResult pendingResult = goAsync();
                    final Context appCtx = context.getApplicationContext();
                    final String safeRoomId = roomId.trim();
                    final String safeCallType = (callType != null && !callType.trim().isEmpty()) ? callType.trim() : "audio";
                    final String safeCallerId = callerId != null ? callerId.trim() : "";

                    new Thread(() -> {
                        HttpURLConnection conn = null;
                        try {
                            SharedPreferences prefs = appCtx.getSharedPreferences("trackon_prefs", Context.MODE_PRIVATE);
                            String token = prefs.getString("auth_token", "");
                            if (token == null || token.trim().isEmpty()) {
                                return;
                            }
                            String configuredUrl = prefs.getString("backend_url", "");
                            String cleanCfg = configuredUrl != null ? configuredUrl.trim() : "";
                            String lowerCfg = cleanCfg.toLowerCase(java.util.Locale.US);
                            boolean validCfg = lowerCfg.startsWith("https://")
                                || lowerCfg.startsWith("http://localhost")
                                || lowerCfg.startsWith("http://127.0.0.1")
                                || lowerCfg.startsWith("http://10.0.2.2");
                            String baseUrl = validCfg ? cleanCfg : TrackonBackgroundService.BACKEND_URL;
                            if (baseUrl.endsWith("/")) {
                                baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
                            }

                            URL url = new URL(baseUrl + "/user/decline-call");
                            conn = (HttpURLConnection) url.openConnection();
                            conn.setRequestMethod("POST");
                            conn.setConnectTimeout(3500);
                            conn.setReadTimeout(4000);
                            conn.setDoOutput(true);
                            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                            conn.setRequestProperty("Authorization", "Bearer " + token.trim());

                            JSONObject body = new JSONObject();
                            body.put("roomID", safeRoomId);
                            body.put("call_id", safeRoomId);
                            body.put("callType", safeCallType);
                            if (!safeCallerId.isEmpty()) {
                                body.put("to", safeCallerId);
                            }

                            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                            try (OutputStream os = conn.getOutputStream()) {
                                os.write(bytes);
                            }
                            int code = conn.getResponseCode();
                            Log.d(TAG, "HTTP decline-call response code: " + code);
                        } catch (Throwable err) {
                            Log.w(TAG, "HTTP decline-call fallback failed: " + err.getMessage());
                        } finally {
                            if (conn != null) {
                                conn.disconnect();
                            }
                            try {
                                pendingResult.finish();
                            } catch (Throwable ignored) {}
                        }
                    }).start();
                }
            }
        } catch (Throwable t) {
            Log.e(TAG, "Error in CallActionReceiver: " + t.getMessage());
        }
    }
}
