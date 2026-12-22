// Shared WebRTC configuration & helpers for 1-to-1 Voice and Video Calls

export const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:stun3.l.google.com:19302" },
    { urls: "stun:stun4.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
  ],
  iceCandidatePoolSize: 10,
};

// Global cache for dynamically fetched ICE servers
export let dynamicIceServers = null;

export const fetchTurnCredentials = async (axiosInstance) => {
  try {
    const response = await axiosInstance.get('/user/turn-credentials');
    if (response?.data?.iceServers) {
      dynamicIceServers = response.data.iceServers;
      return dynamicIceServers;
    }
  } catch (err) {
    console.error("Failed to fetch TURN credentials", err);
  }
  return [];
};

export const getEffectiveIceServers = () => {
  const servers = [...ICE_SERVERS.iceServers];
  if (dynamicIceServers && Array.isArray(dynamicIceServers) && dynamicIceServers.length > 0) {
    servers.push(...dynamicIceServers);
  }
  // No hardcoded public TURN credentials! Configure TURN_URL/TURN_USERNAME/TURN_PASSWORD on backend.
  return {
    iceServers: servers,
    iceCandidatePoolSize: ICE_SERVERS.iceCandidatePoolSize
  };
};

export const formatCallDuration = (totalSeconds) => {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const mm = mins < 10 ? `0${mins}` : `${mins}`;
  const ss = secs < 10 ? `0${secs}` : `${secs}`;
  return `${mm}:${ss}`;
};

/**
 * Resolves the current user's ID and the remote participant's ID + profile
 * from call_details and Redux state, regardless of whether the call is incoming or outgoing.
 */
export const resolveCallParticipants = (call_details, appUser, authUserId) => {
  const myUserID = (
    authUserId ||
    appUser?._id ||
    (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "") ||
    call_details?.userID ||
    ""
  ).toString();

  const fromId = (
    call_details?.from_user?._id ||
    call_details?.from ||
    call_details?.caller_id ||
    ""
  ).toString();
  const toId = (call_details?.to_user?._id || call_details?.to || "").toString();
  const streamId = (call_details?.streamID || "").toString();
  const detailUserId = (call_details?.userID || "").toString();

  // Pick the participant ID that is NOT myUserID
  const candidates = [fromId, toId, streamId, detailUserId].filter(Boolean);
  const remoteUserID =
    candidates.find((id) => id !== myUserID) || streamId || toId || fromId || "";

  let otherUser = null;
  if (fromId && fromId !== myUserID && call_details?.from_user) {
    otherUser = call_details.from_user;
  } else if (toId && toId !== myUserID && call_details?.to_user) {
    otherUser = call_details.to_user;
  } else if (call_details?.caller_name && fromId !== myUserID) {
    otherUser = {
      _id: fromId,
      firstName: call_details.caller_name,
      lastName: "",
      avatar: call_details.caller_avatar || "",
    };
  } else {
    otherUser = call_details?.to_user || call_details?.from_user || null;
  }

  return {
    myUserID,
    remoteUserID,
    otherUser,
  };
};

const isAuthError = (err) => {
  const status = err?.statusCode || err?.response?.status;
  if (status === 401) return true;
  const msg = String(err?.message || err?.response?.data?.message || (typeof err === "string" ? err : "")).toLowerCase();
  return msg.includes("jwt") || msg.includes("token") || msg.includes("logged in") || msg.includes("unauthorized");
};

export const extractApiErrorMessage = (err, fallback) => {
  if (!err) return fallback;
  if (typeof err === "string" && err.trim()) return err;
  const msg = err?.response?.data?.message || err?.message;
  if (typeof msg === "string" && msg.trim()) return msg;
  return fallback;
};

/**
 * Shared API initiator for voice and video calls with auth-only retry.
 */
export const initiateCallRequest = async ({
  endpoint,
  id,
  token,
  axiosInstance,
  refreshTokenNow,
  isTokenExpiredOrNear,
  fallbackErrorMessage,
}) => {
  if (!id) {
    throw new Error("Recipient is required to start a call");
  }
  let activeToken = token;
  if (isTokenExpiredOrNear(activeToken, 60)) {
    try {
      const freshToken = await refreshTokenNow();
      if (freshToken) activeToken = freshToken;
    } catch (e) {
      console.warn("Pre-call token refresh warning:", e?.message);
    }
  }

  const doPost = async (bearerToken) => {
    const response = await axiosInstance.post(
      endpoint,
      { id },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearerToken}`,
        },
      }
    );
    const callData = response?.data?.data;
    if (!callData || !(callData.roomID || callData.call_id)) {
      throw new Error(fallbackErrorMessage);
    }
    return callData;
  };

  try {
    return await doPost(activeToken);
  } catch (err) {
    if (isAuthError(err)) {
      try {
        const freshToken = await refreshTokenNow();
        if (freshToken) {
          return await doPost(freshToken);
        }
      } catch (retryErr) {
        throw retryErr;
      }
    }
    throw err;
  }
};
