const mongoose = require("mongoose");
const User = require("../models/user");
const OneToOneMessage = require("../models/OneToOneMessage");
const AudioCall = require("../models/audioCall");
const VideoCall = require("../models/videoCall");
const { recordCallHistoryToChat } = require("./callHistory");
const {
  AUDIENCE_USER_SELECT,
  resolveProfileForViewer,
} = require("./audienceProfile");

// Track recently notified call roomIDs to deduplicate FCM push + server ring timeouts
const notifiedCalls = new Map();

const MAX_NOTIFIED_CALLS = 2000;

function pruneNotifiedCalls() {
  const cutoff = Date.now() - 120 * 1000;
  for (const [key, entry] of notifiedCalls.entries()) {
    if (entry.createdAt < cutoff) {
      notifiedCalls.delete(key);
    }
  }
  while (notifiedCalls.size > MAX_NOTIFIED_CALLS) {
    const oldestKey = notifiedCalls.keys().next().value;
    notifiedCalls.delete(oldestKey);
  }
}

/**
 * Extract a clean MongoDB ObjectId string from a string or populated object.
 */
function extractIdString(val) {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (val instanceof mongoose.Types.ObjectId) return val.toString();
  if (typeof val === "object") {
    const candidate = val._id || val.id || val.user_id;
    return candidate ? String(candidate).trim() : "";
  }
  return String(val).trim();
}

/**
 * Strip heavy or private fields from user objects returned in call payloads.
 */
function pickSafeUser(userDoc) {
  if (!userDoc) return null;
  return {
    _id: userDoc._id,
    firstName: userDoc.firstName || "",
    lastName: userDoc.lastName || "",
    avatar: userDoc.avatar || "",
    status: userDoc.status || "Offline",
  };
}

/**
 * Only send short http(s) URLs in FCM data payloads (base64 avatars exceed FCM 4KB limit).
 */
function sanitizeAvatarForPush(avatar) {
  if (!avatar || typeof avatar !== "string") return "";
  const trimmed = avatar.trim();
  if (/^https?:\/\//i.test(trimmed) && trimmed.length <= 500) {
    return trimmed;
  }
  return "";
}

/**
 * Emit a socket event to a user's personal room and known socket_id without duplicate delivery.
 */
async function emitToUser(io, targetUserId, eventName, payload, excludeSocketId = null) {
  if (!io || !targetUserId) return false;
  const uidStr = extractIdString(targetUserId);
  if (!uidStr || !mongoose.Types.ObjectId.isValid(uidStr)) return false;

  const targetUser = await User.findById(uidStr).select("socket_id status").lean();
  const roomSockets = await io.in(uidStr).fetchSockets();
  const activeInRoom = (roomSockets || []).filter((s) => s && s.id !== excludeSocketId);
  const hasActiveSocket =
    activeInRoom.length > 0 ||
    Boolean(targetUser?.socket_id && targetUser.socket_id !== excludeSocketId);

  let emitter = io.to(uidStr).to(`user_${uidStr}`);
  if (targetUser?.socket_id) {
    emitter = emitter.to(targetUser.socket_id);
  }
  if (excludeSocketId) {
    emitter = emitter.except(excludeSocketId);
  }
  emitter.emit(eventName, payload);
  return hasActiveSocket;
}

/**
 * Resolve recipient user from a user ID, conversation ID, or call document.
 */
async function resolveCallRecipient(fromIdStr, toCandidate, callDoc = null) {
  let targetTo = extractIdString(toCandidate);
  let toUser = null;

  if (targetTo && mongoose.Types.ObjectId.isValid(targetTo)) {
    toUser = await User.findById(targetTo)
      .select(`_id firstName lastName avatar socket_id status blocked_users privacy friends ${AUDIENCE_USER_SELECT}`)
      .lean();

    if (!toUser) {
      const conv = await OneToOneMessage.findOne({
        _id: targetTo,
        participants: fromIdStr,
      })
        .select("participants")
        .lean();
      if (conv && Array.isArray(conv.participants)) {
        const otherParticipant = conv.participants.find(
          (p) => p && p.toString() !== fromIdStr
        );
        if (otherParticipant) {
          targetTo = otherParticipant.toString();
          toUser = await User.findById(targetTo)
            .select(`_id firstName lastName avatar socket_id status blocked_users privacy friends ${AUDIENCE_USER_SELECT}`)
            .lean();
        }
      }
    }
  }

  if (!toUser && callDoc && Array.isArray(callDoc.participants)) {
    const otherParticipant = callDoc.participants.find(
      (p) => p && p.toString() !== fromIdStr
    );
    if (otherParticipant) {
      targetTo = otherParticipant.toString();
      toUser = await User.findById(targetTo)
        .select(`_id firstName lastName avatar socket_id status blocked_users privacy friends ${AUDIENCE_USER_SELECT}`)
        .lean();
    }
  }

  return { targetTo, toUser };
}

/**
 * Check if either user has blocked the other (null-safe).
 */
function hasBlockBetweenUsers(userA, userB) {
  if (!userA || !userB) return false;
  const idA = extractIdString(userA._id);
  const idB = extractIdString(userB._id);
  if (!idA || !idB) return false;

  const aBlockedB =
    Array.isArray(userA.blocked_users) &&
    userA.blocked_users.some((b) => b && b.toString() === idB);
  const bBlockedA =
    Array.isArray(userB.blocked_users) &&
    userB.blocked_users.some((b) => b && b.toString() === idA);

  return Boolean(aBlockedB || bBlockedA);
}

/**
 * Dispatch incoming audio/video call notification over Socket.IO + missed-call safety timer.
 * Note: Firebase Cloud Messaging (FCM) push wake-up is NOT configured in this repository.
 */
async function dispatchIncomingCallNotification({
  io,
  callType,
  roomID,
  fromUserId,
  toUserId,
  fromUser,
  toUser,
  excludeSocketId = null,
}) {
  const isVideo = callType === "video";
  const fromIdStr = extractIdString(fromUserId || fromUser?._id);
  const toIdStr = extractIdString(toUserId || toUser?._id);
  const roomIdStr = extractIdString(roomID);

  if (!fromIdStr || !toIdStr || !roomIdStr) {
    return { delivered: false };
  }

  const safeFromUser = pickSafeUser(resolveProfileForViewer(fromUser, toIdStr, { respectPrivacy: true }));
  const safeToUser = pickSafeUser(toUser);
  const callerName =
    `${safeFromUser?.firstName || ""} ${safeFromUser?.lastName || ""}`.trim() ||
    "Trackon";
  const receiverName =
    `${safeToUser?.firstName || ""} ${safeToUser?.lastName || ""}`.trim();

  const eventName = isVideo
    ? "video_call_notification"
    : "audio_call_notification";
  const missedEventName = isVideo ? "video_call_missed" : "audio_call_missed";
  const CallModel = isVideo ? VideoCall : AudioCall;

  const callerAvatar =
    safeFromUser?.avatar && safeFromUser.avatar.length <= 250000
      ? safeFromUser.avatar
      : sanitizeAvatarForPush(safeFromUser?.avatar);

  const payload = {
    call_id: roomIdStr,
    roomID: roomIdStr,
    streamID: fromIdStr,
    userID: toIdStr,
    userName: receiverName,
    from_user: safeFromUser,
    to_user: safeToUser,
    caller_name: callerName,
    caller_avatar: callerAvatar,
    caller_id: fromIdStr,
    call_type: isVideo ? "video" : "audio",
  };

  let delivered = false;
  if (io) {
    delivered = await emitToUser(io, toIdStr, eventName, payload, excludeSocketId);
  }

  pruneNotifiedCalls();
  const existingEntry = notifiedCalls.get(roomIdStr);

  if (!existingEntry) {
    notifiedCalls.set(roomIdStr, { createdAt: Date.now() });

    // Server-side missed-call safety timer (40s) if unanswered and not already ended
    if (mongoose.Types.ObjectId.isValid(roomIdStr)) {
      const timer = setTimeout(async () => {
        try {
          const callDoc = await CallModel.findById(roomIdStr).catch(() => null);
          if (
            callDoc &&
            callDoc.status === "Ongoing" &&
            !callDoc.verdict
          ) {
            const updatedMissed = await CallModel.findOneAndUpdate(
              {
                _id: roomIdStr,
                status: "Ongoing",
                $or: [{ verdict: { $exists: false } }, { verdict: null }, { verdict: "" }],
              },
              {
                $set: {
                  status: "Ended",
                  verdict: "Missed",
                  endedAt: Date.now(),
                },
              },
              { returnDocument: "after" }
            ).lean().catch(() => null);

            if (updatedMissed) {
              await recordCallHistoryToChat({
                io,
                callDoc: updatedMissed,
                callType: isVideo ? "video" : "audio",
              });
            }

            const missedPayload = {
              to: toIdStr,
              from: fromIdStr,
              roomID: roomIdStr,
              call_id: roomIdStr,
            };

            if (io) {
              await emitToUser(io, fromIdStr, missedEventName, missedPayload);
              await emitToUser(io, toIdStr, missedEventName, missedPayload);
            }
          }
        } catch (err) {
          console.warn("Server missed call timer error:", err?.message || err);
        }
      }, 40000);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    }
  }

  return { delivered, payload };
}

/**
 * Notify a newly connected / reconnected socket of any active ringing call within the last 38 seconds.
 */
async function deliverPendingIncomingCalls(socket, uidStr) {
  if (!socket || !uidStr || !mongoose.Types.ObjectId.isValid(uidStr)) return;
  const recentCutoff = new Date(Date.now() - 38 * 1000);

  const [pendingAudio, pendingVideo] = await Promise.all([
    AudioCall.findOne({
      to: uidStr,
      status: "Ongoing",
      $or: [{ verdict: { $exists: false } }, { verdict: null }, { verdict: "" }],
      startedAt: { $gte: recentCutoff },
    })
      .sort({ startedAt: -1 })
      .lean(),
    VideoCall.findOne({
      to: uidStr,
      status: "Ongoing",
      $or: [{ verdict: { $exists: false } }, { verdict: null }, { verdict: "" }],
      startedAt: { $gte: recentCutoff },
    })
      .sort({ startedAt: -1 })
      .lean(),
  ]);

  const emitPending = async (callDoc, callType) => {
    if (!callDoc || !callDoc.from) return;
    const [fromUser, toUser] = await Promise.all([
      User.findById(callDoc.from)
        .select(`_id firstName lastName avatar status privacy friends blocked_users ${AUDIENCE_USER_SELECT}`)
        .lean(),
      User.findById(uidStr)
        .select("_id firstName lastName avatar status blocked_users")
        .lean(),
    ]);
    if (!fromUser || !toUser) return;
    if (hasBlockBetweenUsers(fromUser, toUser)) return;

    const safeFromUser = pickSafeUser(resolveProfileForViewer(fromUser, uidStr, { respectPrivacy: true }));
    const safeToUser = pickSafeUser(toUser);
    const callerName =
      `${safeFromUser?.firstName || ""} ${safeFromUser?.lastName || ""}`.trim() ||
      "Trackon";
    const roomIdStr = callDoc._id.toString();
    const callerAvatar =
      safeFromUser?.avatar && safeFromUser.avatar.length <= 250000
        ? safeFromUser.avatar
        : sanitizeAvatarForPush(safeFromUser?.avatar);

    socket.emit(
      callType === "video" ? "video_call_notification" : "audio_call_notification",
      {
        call_id: roomIdStr,
        roomID: roomIdStr,
        streamID: fromUser._id.toString(),
        userID: uidStr,
        userName: `${safeToUser?.firstName || ""} ${safeToUser?.lastName || ""}`.trim(),
        from_user: safeFromUser,
        to_user: safeToUser,
        caller_name: callerName,
        caller_avatar: callerAvatar,
        caller_id: fromUser._id.toString(),
        call_type: callType,
      }
    );
  };

  if (pendingVideo && (!pendingAudio || new Date(pendingVideo.startedAt) >= new Date(pendingAudio.startedAt))) {
    await emitPending(pendingVideo, "video");
  } else if (pendingAudio) {
    await emitPending(pendingAudio, "audio");
  }
}

module.exports = {
  extractIdString,
  pickSafeUser,
  sanitizeAvatarForPush,
  emitToUser,
  resolveCallRecipient,
  hasBlockBetweenUsers,
  dispatchIncomingCallNotification,
  deliverPendingIncomingCalls,
};
