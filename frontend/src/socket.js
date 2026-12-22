import io from "socket.io-client";
import { BASE_URL } from "./config";
import { getSavedToken } from "./utils/jwt";

const initialUserId =
  typeof window !== "undefined" ? window.localStorage.getItem("user_id") : null;
const initialToken = getSavedToken();

export const socket = io(BASE_URL, {
  autoConnect: false,
  transports: ["polling", "websocket"],
  upgrade: true,
  timeout: 10000,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 3000,
  query: { client_type: "interactive" },
  auth: initialToken ? { token: initialToken } : {},
});

let heartbeatTimer = null;

export const stopSocketHeartbeat = () => {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
};

export const updateSocketToken = (token) => {
  if (!token) return;
  socket.auth = { token };
  if (socket.io && socket.io.opts) {
    socket.io.opts.auth = { token };
  }
  if (socket.connected) {
    socket.emit("update_socket_token", { token });
  }
};

export const connectSocket = (user_id) => {
  if (!user_id) {
    console.log("❌ No user_id available");
    return;
  }

  const token = getSavedToken();

  socket.io.opts.query = {
    client_type: "interactive",
  };
  socket.io.opts.auth = {
    token,
  };
  socket.auth = {
    token,
  };

  if (!socket.connected) {
    socket.connect();
  }

  console.log("✅ Socket connecting");
};

// Reconnect attempts always pull fresh token from storage
if (socket.io) {
  socket.io.on("reconnect_attempt", () => {
    const currentToken = getSavedToken();
    if (currentToken) {
      socket.auth = { token: currentToken };
      if (socket.io.opts) {
        socket.io.opts.auth = { token: currentToken };
      }
    }
  });
}

// Handle server-issued token refresh (update local auth without echoing back blindly)
socket.on("token_refreshed", (data) => {
  if (data?.token && typeof window !== "undefined") {
    window.localStorage.setItem("token", data.token);
    window.localStorage.setItem("accessToken", data.token);
    socket.auth = { token: data.token };
    if (socket.io && socket.io.opts) {
      socket.io.opts.auth = { token: data.token };
    }
    window.dispatchEvent(new CustomEvent("trackon_token_updated", { detail: { token: data.token } }));
  }
});

// Automatic reconnection recovery if socket hits authentication error (stop loop on permanent revocation)
let authRefreshAttempted = false;
socket.on("connect", () => {
  authRefreshAttempted = false;
});
socket.on("connect_error", async (err) => {
  const msg = String(err?.message || "");
  console.warn("Socket connect_error:", msg);
  const lower = msg.toLowerCase();
  const isPermanentRevocation =
    lower.includes("revoked") ||
    lower.includes("password changed") ||
    lower.includes("unverified") ||
    lower.includes("user not found") ||
    lower.includes("invalid token") ||
    lower.includes("valid token required");

  if (isPermanentRevocation) {
    socket.disconnect();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("trackon_auth_expired", { detail: { reason: msg } }));
    }
    return;
  }

  if (
    !authRefreshAttempted &&
    (lower.includes("jwt expired") || lower.includes("tokenexpirederror"))
  ) {
    authRefreshAttempted = true;
    try {
      const { refreshTokenNow } = await import("./utils/axios");
      const freshToken = await refreshTokenNow();
      if (freshToken) {
        updateSocketToken(freshToken);
        socket.connect();
      }
    } catch (e) {
      console.warn("Socket auto-refresh recovery failed:", e?.message);
      socket.disconnect();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("trackon_auth_expired", { detail: { reason: "Session expired" } }));
      }
    }
  }
});

// Pre-connect immediately on app boot if user is already logged in
if (initialUserId && initialToken) {
  connectSocket(initialUserId);
}

// Background network resilience & wake-up reconnection
if (typeof window !== "undefined") {
  window.addEventListener("focus", () => {
    const uid = window.localStorage.getItem("user_id");
    if (uid && !socket.connected) {
      connectSocket(uid);
    }
  });

  document.addEventListener("visibilitychange", () => {
    const uid = window.localStorage.getItem("user_id");
    if (uid && !document.hidden && !socket.connected) {
      connectSocket(uid);
    }
  });

  window.addEventListener("online", () => {
    const uid = window.localStorage.getItem("user_id");
    if (uid) {
      connectSocket(uid);
    }
  });

  // Periodic keep-alive check every 25 seconds to maintain active socket in background
  heartbeatTimer = setInterval(() => {
    const uid = window.localStorage.getItem("user_id");
    const tok = getSavedToken();
    if (uid && tok) {
      if (!socket.connected) {
        connectSocket(uid);
      } else {
        socket.emit("heartbeat");
      }
    }
  }, 25000);
}
