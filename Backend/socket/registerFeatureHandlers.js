const mongoose = require("mongoose");
const OneToOneMessage = require("../models/OneToOneMessage");
const ChatMessage = require("../models/chatMessage");
const Group = require("../models/group");
const GroupMessage = require("../models/groupMessage");
const CallLink = require("../models/callLink");
const AudioCall = require("../models/audioCall");
const User = require("../models/user");
const { dispatchIncomingCallNotification } = require("../utils/callNotifier");
const { storeMediaPayload } = require("../utils/mediaStorage");
const { isSafeHttpUrl } = require("../utils/authTokens");
const {
  AUDIENCE_USER_SELECT,
  resolveProfileForViewer,
  emitEventWithAudienceProfile,
} = require("../utils/audienceProfile");
const {
  enforceContentModeration,
  emitBlockedEvent,
} = require("../utils/moderationService");
const {
  isVerifiedClientE2EE,
  decryptMessageForClient,
  decryptTextAtRest,
  encryptTextAtRest,
  computeSha8WordHash,
  HASH_ALGORITHM,
} = require("../utils/messageCrypto");

const isValidId = (id) => id && mongoose.Types.ObjectId.isValid(String(id));

// Shared in-memory registry of active group voice/video call rooms across all connected sockets.
// Key: groupId -> { groupId, roomId, groupName, callType, startedBy, starterName, startedAt, createdAtMs, notified, emptyCleanupTimer, memberIds, peers: Map<socketId, peerMeta> }
const activeGroupCalls = new Map();
const MAX_GROUP_CALL_PARTICIPANTS = 8;
const GROUP_CALL_EMPTY_TTL_MS = 45 * 1000;
const GROUP_CALL_START_RING_WINDOW_MS = 15 * 1000;

function sanitizeCallAvatar(avatar) {
  if (typeof avatar !== "string") return "";
  const trimmed = avatar.trim();
  if (!trimmed) return "";
  if (isSafeHttpUrl(trimmed)) return trimmed;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed) && trimmed.length <= 250000) {
    return trimmed;
  }
  return "";
}

function clearEmptyGroupCallTimer(call) {
  if (call?.emptyCleanupTimer) {
    clearTimeout(call.emptyCleanupTimer);
    call.emptyCleanupTimer = null;
  }
}

function getFreshGroupCall(groupId) {
  const call = activeGroupCalls.get(groupId);
  if (!call) return null;
  if (call.peers.size === 0 && Date.now() - (call.createdAtMs || 0) > GROUP_CALL_EMPTY_TTL_MS) {
    clearEmptyGroupCallTimer(call);
    activeGroupCalls.delete(groupId);
    return null;
  }
  return call;
}

function scheduleEmptyGroupCallCleanup(io, groupId, call) {
  clearEmptyGroupCallTimer(call);
  call.emptyCleanupTimer = setTimeout(() => {
    const current = activeGroupCalls.get(groupId);
    if (current === call && current.peers.size === 0) {
      activeGroupCalls.delete(groupId);
      const endedPayload = { groupId, roomId: current.roomId, startedAt: current.startedAt };
      io.to(`group_${groupId}`).emit("group_call_ended", endedPayload);
      if (Array.isArray(current.memberIds) && current.memberIds.length > 0) {
        emitToUserRooms(io, current.memberIds, "group_call_ended", endedPayload);
      }
    }
  }, GROUP_CALL_EMPTY_TTL_MS);
  if (typeof call.emptyCleanupTimer.unref === "function") {
    call.emptyCleanupTimer.unref();
  }
}

function serializeGroupCallState(call) {
  if (!call) return null;
  const peersArr = Array.from(call.peers.values());
  return {
    groupId: call.groupId,
    roomId: call.roomId,
    groupName: call.groupName,
    callType: call.callType,
    startedBy: call.startedBy,
    starterName: call.starterName,
    startedAt: call.startedAt,
    participantCount: peersArr.length,
    participants: peersArr,
  };
}

function removePeerFromGroupCall(io, socket, groupId) {
  const gid = String(groupId || "");
  if (!gid) return;
  const roomName = `group_call_${gid}`;
  socket.leave(roomName);
  if (socket.data?.groupCallPeers) {
    delete socket.data.groupCallPeers[gid];
  }
  const call = activeGroupCalls.get(gid);
  if (!call) return;

  const removed = call.peers.get(socket.id);
  call.peers.delete(socket.id);

  socket.to(roomName).emit("group_call_peer_left", {
    groupId: gid,
    socketId: socket.id,
    userId: removed?.userId || String(socket.user_id || ""),
  });

  if (call.peers.size === 0) {
    clearEmptyGroupCallTimer(call);
    activeGroupCalls.delete(gid);
    const endedPayload = { groupId: gid, roomId: call.roomId, startedAt: call.startedAt };
    io.to(`group_${gid}`).emit("group_call_ended", endedPayload);
    if (Array.isArray(call.memberIds) && call.memberIds.length > 0) {
      emitToUserRooms(io, call.memberIds, "group_call_ended", endedPayload);
    }
  } else {
    const state = serializeGroupCallState(call);
    io.to(`group_${gid}`).emit("group_call_state", state);
    if (Array.isArray(call.memberIds) && call.memberIds.length > 0) {
      emitToUserRooms(io, call.memberIds, "group_call_state", state);
    }
  }
}

const TIMER_MS_MAP = {
  Off: 0,
  permanent: 0,
  "24 Hours": 24 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7 Days": 7 * 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "90 Days": 90 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

// Always emit to BOTH room conventions using a single chained broadcaster (Socket.IO deduplicates sockets automatically!)
function emitToUserRooms(io, userIds, event, payload) {
  if (!io || !Array.isArray(userIds) || userIds.length === 0) return;
  let chain = null;
  const seen = new Set();
  userIds.forEach((id) => {
    const uid = String(id || "");
    if (!uid || seen.has(uid)) return;
    seen.add(uid);
    chain = chain ? chain.to(uid).to(`user_${uid}`) : io.to(uid).to(`user_${uid}`);
  });
  if (chain) chain.emit(event, payload);
}

async function isBlockedBetween(uidA, uidB) {
  if (!isValidId(uidA) || !isValidId(uidB)) return false;
  const users = await User.find({ _id: { $in: [uidA, uidB] } })
    .select("_id blocked_users")
    .lean();
  const a = users.find((u) => String(u._id) === String(uidA));
  const b = users.find((u) => String(u._id) === String(uidB));
  return (
    (a?.blocked_users || []).some((id) => String(id) === String(uidB)) ||
    (b?.blocked_users || []).some((id) => String(id) === String(uidA))
  );
}

async function loadGroupIfMember(groupId, userId) {
  if (!isValidId(groupId)) return null;
  const group = await Group.findById(groupId);
  if (!group) return null;
  const isMember =
    String(group.createdBy) === String(userId) ||
    (group.members || []).some((m) => String(m) === String(userId));
  return isMember ? group : null;
}

function deliverPendingGroupCalls(socket, uidStr) {
  if (!socket || !uidStr) return Promise.resolve();
  const uid = String(uidStr);
  const now = Date.now();
  for (const gid of Array.from(activeGroupCalls.keys())) {
    const call = getFreshGroupCall(gid);
    if (!call || !call.notified) continue;
    if (now - (call.createdAtMs || 0) >= 38 * 1000) continue;
    if (!Array.isArray(call.memberIds) || !call.memberIds.includes(uid)) continue;
    if (call.startedBy === uid) continue;
    if (call.declinedBy && call.declinedBy.has(uid)) continue;
    const alreadyJoined = Array.from(call.peers.values()).some((p) => p.userId === uid);
    if (alreadyJoined) continue;
    socket.emit("group_call_incoming", {
      groupId: call.groupId,
      groupName: call.groupName,
      groupAvatar: call.groupAvatar || "",
      callType: call.callType,
      roomId: call.roomId,
      startedBy: call.startedBy,
      starterName: call.starterName,
      startedAt: call.startedAt,
      participantCount: call.peers.size,
    });
  }
  return Promise.resolve();
}

function registerFeatureHandlers(io, socket) {
  const getUserId = () => String(socket.user_id || "");
  const initialUid = getUserId();
  if (initialUid) {
    socket.join(initialUid);
    socket.join(`user_${initialUid}`);
  }

  // 1. Typing & Recording Indicator (1:1 & Group, with membership/block checks)
  socket.on("typing_status", async (data) => {
    try {
      const userId = getUserId();
      const { conversation_id, group_id, to, status = "typing" } = data || {};
      const safeStatus = ["typing", "recording", "stopped"].includes(status) ? status : "stopped";
      const payload = {
        conversation_id: conversation_id ? String(conversation_id) : null,
        group_id: group_id ? String(group_id) : null,
        from: userId,
        status: safeStatus,
        at: Date.now(),
      };
      if (group_id) {
        const group = await loadGroupIfMember(group_id, userId);
        if (!group) return;
        socket.to(`group_${group_id}`).emit("typing_status", payload);
        return;
      }
      if (to && isValidId(to)) {
        if (conversation_id && isValidId(conversation_id)) {
          const okConv = await OneToOneMessage.exists({
            _id: conversation_id,
            participants: { $all: [userId, to] },
          });
          if (!okConv) return;
        }
        if (await isBlockedBetween(userId, to)) return;
        const me = await User.findById(userId).select("privacy.lastSeen").lean();
        if (me?.privacy?.lastSeen === "Nobody") return;
        emitToUserRooms(io, [to], "typing_status", payload);
      }
    } catch (err) {
      console.error("typing_status error:", err?.message || err);
    }
  });

  // 2. Edit 1:1 Message (15-min window + participant check)
  socket.on("edit_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, message_id, new_text } = data || {};
      const clean = String(new_text || "").trim().slice(0, 4000);
      if (!isValidId(conversation_id) || !isValidId(message_id) || !clean) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid edit request" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) return;
      const msg = conv.messages.id(message_id);
      if (!msg || msg.deleted || msg.viewOnce || ["Call", "Poll", "Location"].includes(msg.type)) {
        if (typeof callback === "function") callback({ status: "error", message: "This message cannot be edited" });
        return;
      }
      if (String(msg.from) !== userId) {
        if (typeof callback === "function") callback({ status: "error", message: "You can only edit your own messages" });
        return;
      }
      if (Date.now() - new Date(msg.created_at).getTime() > 15 * 60 * 1000) {
        if (typeof callback === "function") callback({ status: "error", message: "Edit window (15 min) has expired" });
        return;
      }
      const verifiedE2eeEdit = isVerifiedClientE2EE(clean, Boolean(msg.encrypted), msg.encryptionMeta);
      const editModRes = await enforceContentModeration({
        userId,
        surface: "direct_edit",
        contentType: "text",
        text: clean,
        skipTextIfEncrypted: verifiedE2eeEdit,
        skipBurstCheck: true,
      });
      if (!editModRes.allowed) {
        emitBlockedEvent(socket, { ...editModRes, conversation_id, message_id }, callback);
        return;
      }
      msg.text = clean;
      msg.edited = true;
      msg.editedAt = new Date();
      conv.markModified("messages");
      await conv.save();

      // Explicitly encrypt and re-hash because updateOne bypasses Mongoose pre("save") hooks!
      const encText = encryptTextAtRest(clean, Boolean(msg.encrypted));
      const newHash = computeSha8WordHash(clean);
      ChatMessage.updateOne(
        { legacyMessageId: String(message_id) },
        {
          $set: {
            text: encText,
            textHash: newHash,
            hashAlgorithm: HASH_ALGORITHM,
            atRestEncrypted: true,
            edited: true,
            editedAt: msg.editedAt,
          },
        }
      ).catch((e) => console.warn("ChatMessage edit mirror warn:", e?.message || e));

      const payload = {
        conversation_id: String(conversation_id),
        message_id: String(message_id),
        text: clean,
        edited: true,
        editedAt: msg.editedAt,
      };
      emitToUserRooms(io, conv.participants, "message_edited", payload);
      if (typeof callback === "function") callback({ status: "success", data: payload });
    } catch (err) {
      console.error("edit_message error:", err?.message || err);
    }
  });

  // 3. Pin / Unpin 1:1 Message
  socket.on("pin_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, message_id } = data || {};
      if (!isValidId(conversation_id) || !isValidId(message_id)) return;
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) return;
      const msg = conv.messages.id(message_id);
      if (!msg) return;
      msg.pinned = !msg.pinned;
      const pinnedSet = new Set((conv.pinnedMessageIds || []).map(String));
      if (msg.pinned) pinnedSet.add(String(message_id));
      else pinnedSet.delete(String(message_id));
      conv.pinnedMessageIds = Array.from(pinnedSet);
      conv.markModified("messages");
      await conv.save();

      const payload = {
        conversation_id: String(conversation_id),
        message_id: String(message_id),
        pinned: msg.pinned,
        text: decryptTextAtRest(msg.text) || msg.fileName || "Message",
      };
      emitToUserRooms(io, conv.participants, "message_pinned", payload);
      if (typeof callback === "function") callback({ status: "success", data: payload });
    } catch (err) {
      console.error("pin_message error:", err?.message || err);
    }
  });

  // 4. Mark View-Once Media as Opened
  socket.on("mark_view_once_opened", async (data) => {
    try {
      const userId = getUserId();
      const { conversation_id, message_id } = data || {};
      if (!isValidId(conversation_id) || !isValidId(message_id)) return;
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) return;
      const msg = conv.messages.id(message_id);
      if (!msg || !msg.viewOnce) return;
      if (!(msg.viewedBy || []).some((id) => String(id) === userId)) {
        msg.viewedBy = [...(msg.viewedBy || []), userId];
      }
      if (String(msg.from) !== userId) {
        msg.file = "";
        msg.fileName = "";
        msg.transcript = "";
        msg.song = undefined;
        msg.location = undefined;
        msg.text = "Opened";
        ChatMessage.updateOne(
          { legacyMessageId: String(message_id) },
          {
            $set: {
              file: "",
              fileName: "",
              transcript: "",
              text: encryptTextAtRest("Opened"),
              textHash: computeSha8WordHash("Opened"),
              hashAlgorithm: HASH_ALGORITHM,
              atRestEncrypted: true,
            },
            $addToSet: { viewedBy: userId },
          }
        ).catch(() => {});
      }
      conv.markModified("messages");
      await conv.save();

      emitToUserRooms(io, conv.participants, "view_once_opened", {
        conversation_id: String(conversation_id),
        message_id: String(message_id),
        openedBy: userId,
      });
    } catch (err) {
      console.error("mark_view_once_opened error:", err?.message || err);
    }
  });

  // 5. Send 1:1 Poll Message (with block check, timer, ChatMessage mirror & sender info)
  socket.on("send_poll_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, question, options = [], multiSelect = false } = data || {};
      if (!isValidId(conversation_id) || !question || !Array.isArray(options) || options.length < 2) {
        if (typeof callback === "function") callback({ status: "error", message: "Question and at least 2 options required" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) {
        if (typeof callback === "function") callback({ status: "error", message: "Conversation not found" });
        return;
      }

      const recipient = conv.participants.find((p) => String(p) !== userId);
      if (!recipient || (await isBlockedBetween(userId, recipient))) {
        if (typeof callback === "function") callback({ status: "error", message: "Cannot send poll to this user" });
        return;
      }

      const cleanOpts = options
        .map((t) => ({
          text: String(typeof t === "string" ? t : t?.text || "").trim().slice(0, 160),
          votes: [],
        }))
        .filter((o) => o.text)
        .slice(0, 10);
      if (cleanOpts.length < 2) {
        if (typeof callback === "function") callback({ status: "error", message: "Provide at least 2 non-empty options" });
        return;
      }

      const pollModRes = await enforceContentModeration({
        userId,
        surface: "poll",
        contentType: "text",
        text: String(question || ""),
        extraTexts: cleanOpts.map((o) => o.text),
      });
      if (!pollModRes.allowed) {
        emitBlockedEvent(socket, { ...pollModRes, conversation_id }, callback);
        return;
      }

      const timerMs = TIMER_MS_MAP[conv.disappearingTimer] || 0;
      const [senderUser, recUser] = await Promise.all([
        User.findById(userId).select(`_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`).lean(),
        User.findById(recipient).select("status socket_id").lean(),
      ]);

      const newMsg = {
        to: recipient,
        from: userId,
        type: "Poll",
        text: `📊 ${String(question).trim().slice(0, 300)}`,
        poll: {
          question: String(question).trim().slice(0, 300),
          options: cleanOpts,
          multiSelect: Boolean(multiSelect),
          closed: false,
        },
        expiresAt: timerMs > 0 ? new Date(Date.now() + timerMs) : null,
        created_at: new Date(),
        status: recUser?.status === "Online" && recUser?.socket_id ? "delivered" : "sent",
      };
      conv.deleted_for = (conv.deleted_for || []).filter(
        (id) => String(id) !== userId && String(id) !== String(recipient)
      );
      conv.messages.push(newMsg);
      await conv.save();
      const saved = decryptMessageForClient(conv.messages[conv.messages.length - 1]);

      ChatMessage.create({
        conversationId: conv._id,
        legacyMessageId: String(saved._id),
        from: userId,
        to: recipient,
        type: "Poll",
        text: newMsg.text,
        expiresAt: newMsg.expiresAt,
        status: newMsg.status,
      }).catch(() => {});

      const senderForSelf = {
        _id: userId,
        name: `${senderUser?.firstName || ""} ${senderUser?.lastName || ""}`.trim() || "User",
        avatar: senderUser?.avatar || "",
      };
      const resolvedSenderForRec = resolveProfileForViewer(senderUser, recipient, { respectPrivacy: true });
      const senderForRec = {
        _id: userId,
        name: `${resolvedSenderForRec?.firstName || ""} ${resolvedSenderForRec?.lastName || ""}`.trim() || "User",
        avatar: resolvedSenderForRec?.avatar || "",
      };
      emitToUserRooms(io, [userId], "new_message", {
        conversation_id: String(conversation_id),
        message: saved,
        sender: senderForSelf,
      });
      emitToUserRooms(io, [recipient], "new_message", {
        conversation_id: String(conversation_id),
        message: saved,
        sender: senderForRec,
      });
      if (typeof callback === "function") callback({ status: "success", message: saved });
    } catch (err) {
      console.error("send_poll_message error:", err?.message || err);
    }
  });

  // 6. Vote in 1:1 Poll (markModified for nested Mongoose subdoc array)
  socket.on("vote_poll", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, message_id, option_index } = data || {};
      if (!isValidId(conversation_id) || !isValidId(message_id)) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid poll reference" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) {
        if (typeof callback === "function") callback({ status: "error", message: "Conversation not found" });
        return;
      }
      const msg = conv.messages.id(message_id);
      if (!msg || msg.deleted || !msg.poll) {
        if (typeof callback === "function") callback({ status: "error", message: "Poll not found" });
        return;
      }
      if (msg.poll.closed) {
        if (typeof callback === "function") callback({ status: "error", message: "This poll is closed" });
        return;
      }
      const idx = typeof option_index === "number" ? option_index : Number(String(option_index ?? "").trim());
      if (!Number.isInteger(idx) || idx < 0 || idx >= msg.poll.options.length) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid poll option" });
        return;
      }
      if (!msg.poll.multiSelect) {
        msg.poll.options.forEach((opt, i) => {
          if (i !== idx) opt.votes = opt.votes.filter((v) => String(v) !== userId);
        });
      }
      const target = msg.poll.options[idx];
      const already = target.votes.some((v) => String(v) === userId);
      target.votes = already ? target.votes.filter((v) => String(v) !== userId) : [...target.votes, userId];
      conv.markModified("messages");
      await conv.save();

      emitToUserRooms(io, conv.participants, "poll_updated", {
        conversation_id: String(conversation_id),
        message_id: String(message_id),
        poll: msg.poll,
      });
      if (typeof callback === "function") callback({ status: "success", poll: msg.poll });
    } catch (err) {
      console.error("vote_poll error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: "Failed to record vote" });
    }
  });

  // 7. Send 1:1 Location Card (with bounds, block check, timer, ChatMessage mirror)
  socket.on("send_location_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, lat, lng, label = "Shared location" } = data || {};
      const rawLat = data?.lat;
      const rawLng = data?.lng;
      const hasCoords =
        rawLat !== null && rawLat !== undefined && String(rawLat).trim() !== "" &&
        rawLng !== null && rawLng !== undefined && String(rawLng).trim() !== "";
      const numLat = hasCoords ? Number(rawLat) : NaN;
      const numLng = hasCoords ? Number(rawLng) : NaN;
      if (
        !isValidId(conversation_id) ||
        !Number.isFinite(numLat) ||
        !Number.isFinite(numLng) ||
        numLat < -90 ||
        numLat > 90 ||
        numLng < -180 ||
        numLng > 180
      ) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid location coordinates" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId });
      if (!conv) {
        if (typeof callback === "function") callback({ status: "error", message: "Conversation not found" });
        return;
      }
      const recipient = conv.participants.find((p) => String(p) !== userId);
      if (!recipient || (await isBlockedBetween(userId, recipient))) {
        if (typeof callback === "function") callback({ status: "error", message: "Cannot send location to this user" });
        return;
      }

      const [senderUser, recUser] = await Promise.all([
        User.findById(userId).select(`_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`).lean(),
        User.findById(recipient).select("status socket_id").lean(),
      ]);
      const cleanLabel = String(label || "Shared location").trim().slice(0, 120);
      const locModRes = await enforceContentModeration({
        userId,
        surface: "location",
        contentType: "text",
        text: cleanLabel,
        skipBurstCheck: true,
      });
      if (!locModRes.allowed) {
        emitBlockedEvent(socket, { ...locModRes, conversation_id }, callback);
        return;
      }
      const timerMs = TIMER_MS_MAP[conv.disappearingTimer] || 0;
      const newMsg = {
        to: recipient,
        from: userId,
        type: "Location",
        text: `📍 ${cleanLabel}`,
        location: { lat: numLat, lng: numLng, label: cleanLabel },
        expiresAt: timerMs > 0 ? new Date(Date.now() + timerMs) : null,
        created_at: new Date(),
        status: recUser?.status === "Online" && recUser?.socket_id ? "delivered" : "sent",
      };
      conv.deleted_for = (conv.deleted_for || []).filter(
        (id) => String(id) !== userId && String(id) !== String(recipient)
      );
      conv.messages.push(newMsg);
      await conv.save();
      const saved = decryptMessageForClient(conv.messages[conv.messages.length - 1]);

      ChatMessage.create({
        conversationId: conv._id,
        legacyMessageId: String(saved._id),
        from: userId,
        to: recipient,
        type: "Location",
        text: newMsg.text,
        expiresAt: newMsg.expiresAt,
        status: newMsg.status,
      }).catch(() => {});

      const senderForSelf = {
        _id: userId,
        name: `${senderUser?.firstName || ""} ${senderUser?.lastName || ""}`.trim() || "User",
        avatar: senderUser?.avatar || "",
      };
      const resolvedSenderForRec = resolveProfileForViewer(senderUser, recipient, { respectPrivacy: true });
      const senderForRec = {
        _id: userId,
        name: `${resolvedSenderForRec?.firstName || ""} ${resolvedSenderForRec?.lastName || ""}`.trim() || "User",
        avatar: resolvedSenderForRec?.avatar || "",
      };
      emitToUserRooms(io, [userId], "new_message", {
        conversation_id: String(conversation_id),
        message: saved,
        sender: senderForSelf,
      });
      emitToUserRooms(io, [recipient], "new_message", {
        conversation_id: String(conversation_id),
        message: saved,
        sender: senderForRec,
      });
      if (typeof callback === "function") callback({ status: "success", message: saved });
    } catch (err) {
      console.error("send_location_message error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: "Failed to send location" });
    }
  });

  // 8. Sync Conversation Retention Mode
  socket.on("set_conversation_retention", async (data) => {
    try {
      const userId = getUserId();
      const { conversation_id, timer = "Off" } = data || {};
      if (!isValidId(conversation_id)) return;
      const safeTimer = Object.prototype.hasOwnProperty.call(TIMER_MS_MAP, String(timer))
        ? String(timer)
        : "Off";
      const conv = await OneToOneMessage.findOneAndUpdate(
        { _id: conversation_id, participants: userId },
        { $set: { disappearingTimer: safeTimer } },
        { returnDocument: "after" }
      );
      if (!conv) return;
      emitToUserRooms(io, conv.participants, "conversation_retention_updated", {
        conversation_id: String(conversation_id),
        timer: safeTimer,
        expiresInMs: TIMER_MS_MAP[safeTimer] || 0,
      });
    } catch (err) {
      console.error("set_conversation_retention error:", err?.message || err);
    }
  });

  // 9. Listen Together (validates URL schemes, blocks, ack & initial fetch)
  socket.on("listen_together_get", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id } = data || {};
      if (!isValidId(conversation_id)) {
        if (typeof callback === "function") callback({ status: "error" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId })
        .select("activeListenTrack")
        .lean();
      if (!conv) {
        if (typeof callback === "function") callback({ status: "error" });
        return;
      }
      const active = conv.activeListenTrack;
      if (typeof callback === "function") {
        callback({
          status: "success",
          data: active && active.title
            ? {
                conversation_id: String(conversation_id),
                track: {
                  title: active.title,
                  artist: active.artist || "",
                  previewUrl: active.previewUrl || "",
                  coverUrl: active.coverUrl || "",
                  synthId: active.synthId || "",
                },
                isPlaying: Boolean(active.isPlaying),
                positionSec: Number(active.positionSec) || 0,
                startedBy: active.startedBy ? String(active.startedBy) : "",
              }
            : null,
        });
      }
    } catch {
      if (typeof callback === "function") callback({ status: "error" });
    }
  });

  socket.on("listen_together_sync", async (data, callback) => {
    try {
      const userId = getUserId();
      const { conversation_id, track, isPlaying, positionSec = 0 } = data || {};
      if (!isValidId(conversation_id)) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid conversation ID" });
        return;
      }
      const conv = await OneToOneMessage.findOne({ _id: conversation_id, participants: userId }).select("participants");
      if (!conv) {
        if (typeof callback === "function") callback({ status: "error", message: "Conversation not found" });
        return;
      }
      const recipient = conv.participants.find((p) => String(p) !== userId);
      if (recipient && (await isBlockedBetween(userId, recipient))) {
        if (typeof callback === "function") callback({ status: "error", message: "Cannot sync with a blocked user" });
        return;
      }

      const safePreview = track?.previewUrl && isSafeHttpUrl(track.previewUrl) ? track.previewUrl : "";
      const safeCover = track?.coverUrl && isSafeHttpUrl(track.coverUrl) ? track.coverUrl : "";
      const safeTrack = track
        ? {
            id: String(track.id || track.synthId || "").slice(0, 60),
            title: String(track.title || "").slice(0, 100),
            artist: String(track.artist || "").slice(0, 100),
            previewUrl: safePreview,
            coverUrl: safeCover,
            synthId: String(track.synthId || "").slice(0, 60),
          }
        : null;

      const safePos = Number.isFinite(Number(positionSec))
        ? Math.max(0, Math.min(86400, Number(positionSec)))
        : 0;

      await OneToOneMessage.updateOne(
        { _id: conversation_id },
        {
          $set: {
            activeListenTrack: safeTrack
              ? {
                  title: safeTrack.title,
                  artist: safeTrack.artist,
                  previewUrl: safeTrack.previewUrl,
                  coverUrl: safeTrack.coverUrl,
                  synthId: safeTrack.synthId,
                  startedAt: new Date(),
                  startedBy: userId,
                  isPlaying: Boolean(isPlaying),
                  positionSec: safePos,
                }
              : { title: "", artist: "", previewUrl: "", coverUrl: "", synthId: "", isPlaying: false },
          },
        }
      );
      const statePayload = {
        conversation_id: String(conversation_id),
        track: safeTrack,
        isPlaying: Boolean(isPlaying),
        positionSec: safePos,
        startedBy: userId,
        timestamp: Date.now(),
      };
      emitToUserRooms(io, conv.participants, "listen_together_state", statePayload);
      if (typeof callback === "function") callback({ status: "success", data: statePayload });
    } catch (err) {
      console.error("listen_together_sync error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: "Could not sync track" });
    }
  });

  // 10. Group Socket Rooms & Actions (STRICT membership verification!)
  socket.on("group_join_room", async (data, callback) => {
    try {
      const userId = getUserId();
      const group = await loadGroupIfMember(data?.groupId, userId);
      if (!group) {
        if (typeof callback === "function") callback({ status: "error", message: "Not a member of this group" });
        return;
      }
      socket.join(`group_${data.groupId}`);
      if (typeof callback === "function") callback({ status: "success" });
    } catch {
      if (typeof callback === "function") callback({ status: "error", message: "Could not join group room" });
    }
  });

  socket.on("group_leave_room", (data) => {
    if (data?.groupId) socket.leave(`group_${data.groupId}`);
  });

  socket.on("group_send_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const {
        groupId,
        type = "Text",
        text = "",
        file = "",
        fileName = "",
        duration = 0,
        replyTo = null,
        mentions = [],
        poll = null,
        location = null,
        moderationFrames = [],
        temp_id = null,
      } = data || {};
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;

      const isAdmin =
        String(group.createdBy) === userId ||
        (group.admins || []).some((a) => String(a) === userId);
      if (group.onlyAdminsCanMessage && !isAdmin) {
        if (typeof callback === "function") callback({ status: "error", message: "Admins only" });
        return;
      }

      const safeType = ["Text", "Media", "Document", "Link", "Sticker", "Voice", "Audio", "Poll", "Location"].includes(type)
        ? type
        : "Text";

      const cleanText = String(text || "").slice(0, 4000);
      if (safeType === "Text" && !cleanText.trim()) {
        if (typeof callback === "function") callback({ status: "error", message: "Message text is required" });
        return;
      }
      if (
        safeType === "Location" &&
        (!location ||
          location.lat === null ||
          location.lat === undefined ||
          location.lng === null ||
          location.lng === undefined ||
          !Number.isFinite(Number(location.lat)) ||
          !Number.isFinite(Number(location.lng)) ||
          Math.abs(Number(location.lat)) > 90 ||
          Math.abs(Number(location.lng)) > 180)
      ) {
        if (typeof callback === "function") callback({ status: "error", message: "Valid location coordinates are required" });
        return;
      }
      if (safeType === "Poll") {
        const cleanQ = String(poll?.question || "").trim();
        const cleanOpts = Array.isArray(poll?.options)
          ? poll.options
              .map((o) => String(typeof o === "string" ? o : o?.text || "").trim())
              .filter(Boolean)
          : [];
        if (!cleanQ || cleanOpts.length < 2) {
          if (typeof callback === "function") callback({ status: "error", message: "Poll question and at least 2 options are required" });
          return;
        }
      }
      const grpExtras = [];
      if (poll?.question) grpExtras.push(String(poll.question));
      if (Array.isArray(poll?.options)) {
        poll.options.forEach((o) => grpExtras.push(String(typeof o === "string" ? o : o?.text || "")));
      }
      if (location?.label) grpExtras.push(String(location.label));
      const grpModKind =
        typeof file === "string" && file.startsWith("data:video/")
          ? "video"
          : typeof file === "string" && file.startsWith("data:image/")
          ? "image"
          : safeType === "Voice" || safeType === "Audio"
          ? "audio"
          : file
          ? "document"
          : "text";
      const grpModRes = await enforceContentModeration({
        userId,
        surface: file ? "group_media" : "group_message",
        contentType: grpModKind,
        text: cleanText,
        extraTexts: grpExtras,
        media: file,
        fileName: String(fileName || ""),
        moderationFrames,
      });
      if (!grpModRes.allowed) {
        emitBlockedEvent(socket, { ...grpModRes, temp_id, group_id: groupId }, callback);
        return;
      }

      let storedFile = "";
      if (file) {
        const stored = await storeMediaPayload(file, { folder: "trackon/groups" });
        storedFile = stored.url;
      }
      const timerMs = TIMER_MS_MAP[group.disappearingTimer] || 0;
      let safeReplyTo = undefined;
      if (replyTo && typeof replyTo === "object" && isValidId(replyTo.messageId)) {
        const refMsg = await GroupMessage.findOne({ _id: replyTo.messageId, group: groupId, deleted: { $ne: true } })
          .populate("sender", "firstName lastName")
          .lean();
        if (refMsg) {
          safeReplyTo = {
            messageId: refMsg._id,
            text: decryptTextAtRest(refMsg.text || "").slice(0, 160),
            senderName: `${refMsg.sender?.firstName || ""} ${refMsg.sender?.lastName || ""}`.trim().slice(0, 60) || "Member",
          };
        }
      }

      const grpSafeDur = Number.isFinite(Number(duration))
        ? Math.max(0, Math.min(3600, Number(duration)))
        : 0;

      const grpMemberSet = new Set([
        ...(group.members || []).map(String),
        String(group.createdBy),
      ]);
      const safeMentions = Array.isArray(mentions)
        ? Array.from(new Set(mentions.filter((m) => isValidId(m) && grpMemberSet.has(String(m))).map(String))).slice(0, 50)
        : [];

      const msg = await GroupMessage.create({
        group: groupId,
        sender: userId,
        type: safeType,
        text: cleanText,
        file: storedFile,
        fileName: String(fileName || "").slice(0, 200),
        duration: grpSafeDur,
        replyTo: safeReplyTo,
        mentions: safeMentions,
        poll:
          safeType === "Poll" && poll?.question && Array.isArray(poll.options)
            ? {
                question: String(poll.question).trim().slice(0, 300),
                options: poll.options
                  .map((o) => ({ text: String(typeof o === "string" ? o : o?.text || "").trim().slice(0, 160), votes: [] }))
                  .filter((o) => o.text)
                  .slice(0, 10),
                multiSelect: Boolean(poll.multiSelect),
              }
            : undefined,
        location:
          safeType === "Location" &&
          location?.lat !== null &&
          location?.lat !== undefined &&
          location?.lng !== null &&
          location?.lng !== undefined &&
          Number.isFinite(Number(location.lat)) &&
          Number.isFinite(Number(location.lng)) &&
          Math.abs(Number(location.lat)) <= 90 &&
          Math.abs(Number(location.lng)) <= 180
            ? {
                lat: Number(location.lat),
                lng: Number(location.lng),
                label: String(location.label || "Location").slice(0, 120),
              }
            : undefined,
        readBy: [userId],
        expiresAt: timerMs > 0 ? new Date(Date.now() + timerMs) : null,
      });
      await msg.populate("sender", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);

      // Never store plaintext message text in Group.lastMessage (preserves at-rest encryption)
      const senderUsesPersonas = Boolean(msg.sender?.audienceProfilesEnabled);
      group.lastMessage =
        safeType === "Poll"
          ? "📊 Poll"
          : safeType === "Location"
          ? "📍 Location"
          : safeType === "Voice"
          ? "🎤 Voice message"
          : safeType === "Media"
          ? "📷 Media"
          : safeType === "Document"
          ? "📄 Document"
          : safeType === "Sticker"
          ? "Sticker"
          : "New message";
      group.lastMessageAt = new Date();
      group.lastMessageSender = senderUsesPersonas ? "" : msg.sender?.firstName || "";
      await group.save();

      const baseMsgObj = decryptMessageForClient(msg.toObject());
      const safeCallbackSender = {
        _id: msg.sender?._id || userId,
        firstName: msg.sender?.firstName || "",
        lastName: msg.sender?.lastName || "",
        avatar: msg.sender?.avatar || "",
      };
      const recipients = Array.from(new Set([...(group.members || []).map(String), String(group.createdBy)]));
      if (msg.sender?.audienceProfilesEnabled) {
        emitEventWithAudienceProfile(
          io,
          msg.sender,
          recipients,
          "group_new_message",
          (resolved) => ({
            groupId: String(groupId),
            message: {
              ...baseMsgObj,
              sender: {
                _id: resolved._id,
                firstName: resolved.firstName,
                lastName: resolved.lastName,
                avatar: resolved.avatar,
              },
            },
          })
        );
      } else {
        baseMsgObj.sender = safeCallbackSender;
        io.to(`group_${groupId}`).emit("group_new_message", { groupId: String(groupId), message: baseMsgObj });
      }
      emitToUserRooms(io, recipients, "group_list_preview", {
        groupId: String(groupId),
        lastMessage: group.lastMessage,
        lastMessageAt: group.lastMessageAt,
        lastMessageSender: group.lastMessageSender,
      });
      if (typeof callback === "function") {
        callback({ status: "success", message: { ...baseMsgObj, sender: safeCallbackSender } });
      }
    } catch (err) {
      console.error("group_send_message error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: err?.message || "Failed to send" });
    }
  });

  socket.on("group_edit_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { groupId, messageId, text } = data || {};
      const clean = String(text || "").trim().slice(0, 4000);
      if (!clean || !isValidId(messageId)) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid edit request" });
        return;
      }
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) {
        if (typeof callback === "function") callback({ status: "error", message: "Not a member of this group" });
        return;
      }
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId, sender: userId });
      if (!msg || msg.deleted || !["Text", "Link"].includes(msg.type)) {
        if (typeof callback === "function") callback({ status: "error", message: "This message cannot be edited" });
        return;
      }
      if (Date.now() - new Date(msg.createdAt).getTime() > 15 * 60 * 1000) {
        if (typeof callback === "function") callback({ status: "error", message: "Edit window (15 min) has expired" });
        return;
      }
      const gEditModRes = await enforceContentModeration({
        userId,
        surface: "group_edit",
        contentType: "text",
        text: clean,
        skipBurstCheck: true,
      });
      if (!gEditModRes.allowed) {
        emitBlockedEvent(socket, { ...gEditModRes, group_id: groupId, message_id: messageId }, callback);
        return;
      }
      msg.text = clean;
      msg.edited = true;
      msg.editedAt = new Date();
      await msg.save();
      io.to(`group_${groupId}`).emit("group_message_updated", {
        groupId: String(groupId),
        message: {
          _id: String(msg._id),
          text: clean,
          edited: true,
          editedAt: msg.editedAt,
        },
      });
      if (typeof callback === "function") callback({ status: "success" });
    } catch (err) {
      console.error("group_edit_message error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: "Failed to edit message" });
    }
  });

    socket.on("group_delete_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { groupId, messageId, forEveryone = false } = data || {};
      if (!isValidId(messageId)) return;
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId });
      if (!msg) return;
      const isAdmin =
        String(group.createdBy) === userId ||
        (group.admins || []).some((a) => String(a) === userId);
      if (forEveryone) {
        if (String(msg.sender) !== userId && !isAdmin) {
          if (typeof callback === "function") {
            callback({ status: "error", message: "Only the sender or an admin can unsend this message." });
          }
          return;
        }
        msg.deleted = true;
        msg.text = "Message unsent";
        msg.textHash = "";
        msg.file = "";
        msg.fileName = "";
        msg.transcript = "";
        msg.poll = undefined;
        msg.location = undefined;
        msg.song = undefined;
        msg.replyTo = undefined;
        msg.viewOnce = false;
        msg.viewedBy = [];
        msg.reactions = [];
        msg.mentions = [];
        msg.pinned = false;
        await msg.save();
        await Group.updateOne(
          { _id: groupId },
          { $pull: { pinnedMessages: msg._id } }
        ).catch(() => {});
        io.to(`group_${groupId}`).emit("group_message_deleted", {
          groupId: String(groupId),
          messageId: String(messageId),
          forEveryone: true,
        });
      } else {
        if (!(msg.deletedFor || []).some((id) => String(id) === userId)) {
          msg.deletedFor.push(userId);
          await msg.save();
        }
        // Only emit "delete for me" back to the deleting user!
        emitToUserRooms(io, [userId], "group_message_deleted", {
          groupId: String(groupId),
          messageId: String(messageId),
          forEveryone: false,
        });
      }
      if (typeof callback === "function") callback({ status: "success" });
    } catch (err) {
      console.error("group_delete_message error:", err?.message || err);
    }
  });

  // Compact delta broadcasts for reactions & pins (never re-broadcast 8MB inline media!)
  socket.on("group_react_message", async (data) => {
    try {
      const userId = getUserId();
      const { groupId, messageId, emoji } = data || {};
      if (!isValidId(messageId)) return;
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId, deleted: { $ne: true } }).select("reactions");
      if (!msg) return;
      const safeEmoji = Array.from(String(emoji || "")).slice(0, 4).join("");
      const idx = (msg.reactions || []).findIndex((r) => String(r.user) === userId);
      if (idx >= 0) {
        if (!safeEmoji || msg.reactions[idx].emoji === safeEmoji) msg.reactions.splice(idx, 1);
        else msg.reactions[idx].emoji = safeEmoji;
      } else if (safeEmoji) {
        msg.reactions.push({ user: userId, emoji: safeEmoji });
      }
      await msg.save({ validateModifiedOnly: true });
      io.to(`group_${groupId}`).emit("group_message_updated", {
        groupId: String(groupId),
        message: { _id: String(msg._id), reactions: msg.reactions },
      });
    } catch (err) {
      console.error("group_react_message error:", err?.message || err);
    }
  });

  socket.on("group_pin_message", async (data, callback) => {
    try {
      const userId = getUserId();
      const { groupId, messageId } = data || {};
      if (!isValidId(messageId)) return;
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;
      const isAdmin =
        String(group.createdBy) === userId ||
        (group.admins || []).some((a) => String(a) === userId);
      if (group.onlyAdminsCanMessage && !isAdmin) {
        if (typeof callback === "function") callback({ status: "error", message: "Only admins can pin messages" });
        return;
      }
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId, deleted: { $ne: true } }).select("pinned");
      if (!msg) return;
      msg.pinned = !msg.pinned;
      await msg.save({ validateModifiedOnly: true });
      await Group.updateOne(
        { _id: groupId },
        msg.pinned
          ? { $addToSet: { pinnedMessages: msg._id } }
          : { $pull: { pinnedMessages: msg._id } }
      ).catch(() => {});
      io.to(`group_${groupId}`).emit("group_message_updated", {
        groupId: String(groupId),
        message: { _id: String(msg._id), pinned: msg.pinned },
      });
      if (typeof callback === "function") callback({ status: "success", pinned: msg.pinned });
    } catch (err) {
      console.error("group_pin_message error:", err?.message || err);
    }
  });

  // Group View-Once Opened handler
  socket.on("group_mark_view_once_opened", async (data) => {
    try {
      const userId = getUserId();
      const { groupId, messageId } = data || {};
      if (!isValidId(groupId) || !isValidId(messageId)) return;
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId, viewOnce: true });
      if (!msg) return;
      await GroupMessage.updateOne(
        { _id: messageId },
        { $addToSet: { viewedBy: userId } }
      );
      io.to(`group_${groupId}`).emit("group_view_once_opened", {
        groupId: String(groupId),
        messageId: String(messageId),
        openedBy: userId,
      });
    } catch (err) {
      console.error("group_mark_view_once_opened error:", err?.message || err);
    }
  });

  // 11. Group Voice & Video Call Room Management + WebRTC Mesh Signaling
  socket.on("group_call_start", async (data, callback) => {
    try {
      const userId = getUserId();
      const groupId = String(data?.groupId || "").trim();
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Group not found or you are not a member." });
        }
        return;
      }
      const starter = await User.findById(userId).select("firstName lastName avatar").lean();
      const starterName = `${starter?.firstName || ""} ${starter?.lastName || ""}`.trim() || "Member";
      const memberIds = Array.from(
        new Set([...(group.members || []).map(String), String(group.createdBy)].filter(Boolean))
      );
      const requestedType = data?.callType === "video" ? "video" : "audio";

      const safeGroupAvatar = sanitizeCallAvatar(group.avatar);
      let call = getFreshGroupCall(groupId);
      const isNewCall = !call;
      if (!call) {
        call = {
          groupId,
          roomId: `grp_${groupId}`,
          groupName: group.name || "Group Call",
          groupAvatar: safeGroupAvatar,
          callType: requestedType,
          startedBy: userId,
          starterName,
          startedAt: new Date().toISOString(),
          createdAtMs: Date.now(),
          notified: false,
          emptyCleanupTimer: null,
          memberIds,
          declinedBy: new Set(),
          peers: new Map(),
        };
        activeGroupCalls.set(groupId, call);
      } else {
        call.groupName = group.name || call.groupName;
        call.groupAvatar = safeGroupAvatar || call.groupAvatar || "";
        call.memberIds = memberIds;
      }

      if (call.peers.size === 0) {
        scheduleEmptyGroupCallCleanup(io, groupId, call);
      }

      const payload = {
        groupId,
        groupName: call.groupName,
        groupAvatar: call.groupAvatar || "",
        callType: call.callType,
        roomId: call.roomId,
        startedBy: call.startedBy,
        starterName: call.starterName,
        startedAt: call.startedAt,
        participantCount: call.peers.size,
      };

      const callState = serializeGroupCallState(call);
      // Broadcast ongoing state to everyone viewing the group chat
      io.to(`group_${groupId}`).emit("group_call_state", callState);

      // Ring all OTHER group members when a fresh call starts.
      // Also handles the race where group_call_join_room creates the room before group_call_start resolves.
      // Note: Do NOT call dispatchIncomingCallNotification here because it emits 1:1
      // audio_call_notification / video_call_notification events with roomID "grp_...".
      const otherMemberIds = memberIds.filter((mid) => mid !== userId);
      const shouldNotify =
        !call.notified &&
        (isNewCall ||
          (call.startedBy === userId &&
            Date.now() - (call.createdAtMs || 0) < GROUP_CALL_START_RING_WINDOW_MS));
      if (shouldNotify && otherMemberIds.length > 0) {
        call.notified = true;
        emitToUserRooms(io, otherMemberIds, "group_call_incoming", payload);
      }

      if (typeof callback === "function") {
        callback({ status: "success", call: callState, isNewCall });
      }
    } catch (err) {
      console.error("group_call_start error:", err?.message || err);
      if (typeof callback === "function") {
        callback({ status: "error", message: "Could not start group call." });
      }
    }
  });

  socket.on("group_call_get_active", async (data, callback) => {
    try {
      const userId = getUserId();
      const groupId = String(data?.groupId || "").trim();
      if (!isValidId(groupId)) {
        if (typeof callback === "function") callback({ status: "success", call: null });
        return;
      }
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) {
        if (typeof callback === "function") callback({ status: "success", call: null });
        return;
      }
      const call = getFreshGroupCall(groupId);
      if (typeof callback === "function") {
        callback({ status: "success", call: call ? serializeGroupCallState(call) : null });
      }
    } catch {
      if (typeof callback === "function") callback({ status: "success", call: null });
    }
  });

  socket.on("group_call_join_room", async (data, callback) => {
    try {
      const userId = getUserId();
      const groupId = String(data?.groupId || "").trim();
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Not authorized to join this group call." });
        }
        return;
      }

      const memberIds = Array.from(
        new Set([...(group.members || []).map(String), String(group.createdBy)].filter(Boolean))
      );
      const me = await User.findById(userId).select("_id firstName lastName avatar").lean();
      const myName = `${me?.firstName || ""} ${me?.lastName || ""}`.trim() || "Member";

      let call = getFreshGroupCall(groupId);
      if (!call) {
        call = {
          groupId,
          roomId: `grp_${groupId}`,
          groupName: group.name || "Group Call",
          groupAvatar: sanitizeCallAvatar(group.avatar),
          callType: data?.callType === "video" ? "video" : "audio",
          startedBy: userId,
          starterName: myName,
          startedAt: new Date().toISOString(),
          createdAtMs: Date.now(),
          notified: false,
          emptyCleanupTimer: null,
          memberIds,
          declinedBy: new Set(),
          peers: new Map(),
        };
        activeGroupCalls.set(groupId, call);
      } else {
        call.memberIds = memberIds;
      }

      if (!call.peers.has(socket.id) && call.peers.size >= MAX_GROUP_CALL_PARTICIPANTS) {
        if (typeof callback === "function") {
          callback({
            status: "error",
            message: `Group call is full (max ${MAX_GROUP_CALL_PARTICIPANTS} participants).`,
          });
        }
        return;
      }

      clearEmptyGroupCallTimer(call);

      const peerMeta = {
        socketId: socket.id,
        userId,
        name: myName,
        avatar: sanitizeCallAvatar(me?.avatar),
        muted: Boolean(data?.muted),
        videoOff: Boolean(data?.videoOff ?? call.callType !== "video"),
      };

      const roomName = `group_call_${groupId}`;
      const existingPeers = Array.from(call.peers.values()).filter((p) => p.socketId !== socket.id);

      call.peers.set(socket.id, peerMeta);
      socket.data.groupCallPeers = socket.data.groupCallPeers || {};
      socket.data.groupCallPeers[groupId] = peerMeta;
      await socket.join(roomName);

      socket.to(roomName).emit("group_call_peer_joined", {
        groupId,
        peer: peerMeta,
      });

      const callState = serializeGroupCallState(call);
      io.to(`group_${groupId}`).emit("group_call_state", callState);
      emitToUserRooms(io, memberIds, "group_call_state", callState);

      if (typeof callback === "function") {
        callback({
          status: "success",
          peers: existingPeers,
          selfSocketId: socket.id,
          call: callState,
        });
      }
    } catch (err) {
      console.error("group_call_join_room error:", err?.message || err);
      if (typeof callback === "function") {
        callback({ status: "error", message: "Failed to join group call." });
      }
    }
  });

  socket.on("group_call_signal", (data) => {
    try {
      const groupId = String(data?.groupId || "").trim();
      const targetSocketId = String(data?.targetSocketId || "").trim();
      if (!isValidId(groupId) || !targetSocketId) return;
      const roomName = `group_call_${groupId}`;
      if (!socket.rooms.has(roomName)) return;
      const call = activeGroupCalls.get(groupId);
      if (!call || !call.peers.has(socket.id) || !call.peers.has(targetSocketId)) return;
      io.to(targetSocketId).emit("group_call_signal", {
        groupId,
        fromSocketId: socket.id,
        fromUserId: getUserId(),
        signal: data?.signal,
        mediaState:
          data?.mediaState && typeof data.mediaState === "object"
            ? {
                muted: Boolean(data.mediaState.muted),
                videoOff: Boolean(data.mediaState.videoOff),
              }
            : undefined,
      });
    } catch {}
  });

  socket.on("group_call_media_state", (data) => {
    const groupId = String(data?.groupId || "").trim();
    if (!isValidId(groupId)) return;
    const roomName = `group_call_${groupId}`;
    if (!socket.rooms.has(roomName)) return;
    const muted = Boolean(data?.muted);
    const videoOff = Boolean(data?.videoOff);
    const call = activeGroupCalls.get(groupId);
    const entry = call?.peers.get(socket.id);
    if (entry) {
      entry.muted = muted;
      entry.videoOff = videoOff;
    }
    socket.to(roomName).emit("group_call_media_state", {
      groupId,
      socketId: socket.id,
      userId: getUserId(),
      muted,
      videoOff,
    });
  });

  socket.on("group_call_leave_room", (data) => {
    const groupId = String(data?.groupId || "").trim();
    if (!isValidId(groupId)) return;
    removePeerFromGroupCall(io, socket, groupId);
  });

  socket.on("group_call_decline", (data) => {
    // Declining only dismisses it for this user; the group call continues for everyone else.
    const groupId = String(data?.groupId || "").trim();
    if (!isValidId(groupId)) return;
    const call = activeGroupCalls.get(groupId);
    const uid = getUserId();
    if (call && uid) {
      call.declinedBy = call.declinedBy || new Set();
      call.declinedBy.add(uid);
      // Dismiss any duplicate ringing notification on this user's other open devices/sockets
      emitToUserRooms(io, [uid], "group_call_declined_sync", {
        groupId,
        startedAt: call.startedAt,
      });
    }
    socket.emit("group_call_declined_ack", { groupId });
  });

  // 12. In-Call Emoji Reactions
  socket.on("call_reaction", async (data) => {
    try {
      const userId = getUserId();
      const safeEmoji = String(data?.emoji || "❤️").slice(0, 8);
      if (data?.to && isValidId(data.to)) {
        if (await isBlockedBetween(userId, data.to)) return;
        emitToUserRooms(io, [data.to], "call_reaction", {
          from: userId,
          emoji: safeEmoji,
          roomId: String(data.roomId || ""),
        });
      }
      if (data?.groupId) {
        const group = await loadGroupIfMember(data.groupId, userId);
        if (!group) return;
        io.to(`group_${data.groupId}`).emit("call_reaction", {
          from: userId,
          emoji: safeEmoji,
        });
      }
    } catch {}
  });

  // 13. Call Link Real-Time Room & WebRTC Mesh Signaling
  socket.on("call_link_join_room", async (data, callback) => {
    try {
      const userId = getUserId();
      const code = String(data?.code || "").trim().toLowerCase();
      if (!/^[a-f0-9]{6,32}$/.test(code)) {
        if (typeof callback === "function") callback({ status: "error", message: "Invalid call link code" });
        return;
      }
      const link = await CallLink.findOne({
        code,
        active: true,
        $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false } }],
      }).select("creator callType title").lean();
      if (!link) {
        if (typeof callback === "function") callback({ status: "error", message: "Call link expired or revoked" });
        return;
      }
      if (String(link.creator) !== userId && (await isBlockedBetween(userId, link.creator))) {
        if (typeof callback === "function") callback({ status: "error", message: "Not authorized for this call link" });
        return;
      }

      const roomName = `call_link_${code}`;
      const me = await User.findById(userId).select("_id firstName lastName avatar").lean();
      const peerMeta = {
        socketId: socket.id,
        userId,
        name: `${me?.firstName || ""} ${me?.lastName || ""}`.trim() || "Participant",
        avatar: me?.avatar || "",
      };
      socket.data.callLinkPeers = socket.data.callLinkPeers || {};
      socket.data.callLinkPeers[code] = peerMeta;

      await socket.join(roomName);
      const roomSockets = await io.in(roomName).fetchSockets();
      const peers = roomSockets
        .filter((s) => s.id !== socket.id && s.data?.callLinkPeers?.[code])
        .map((s) => s.data.callLinkPeers[code]);

      socket.to(roomName).emit("call_link_peer_joined", {
        code,
        peer: peerMeta,
      });

      if (typeof callback === "function") {
        callback({ status: "success", peers, selfSocketId: socket.id });
      }
    } catch (err) {
      console.error("call_link_join_room error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: "Failed to join call room" });
    }
  });

  socket.on("call_link_leave_room", (data) => {
    const code = String(data?.code || "").trim().toLowerCase();
    if (!/^[a-f0-9]{6,32}$/.test(code)) return;
    const roomName = `call_link_${code}`;
    socket.leave(roomName);
    if (socket.data?.callLinkPeers) {
      delete socket.data.callLinkPeers[code];
    }
    socket.to(roomName).emit("call_link_peer_left", {
      code,
      socketId: socket.id,
      userId: getUserId(),
    });
  });

  socket.on("call_link_signal", (data) => {
    try {
      const code = String(data?.code || "").trim().toLowerCase();
      const targetSocketId = String(data?.targetSocketId || "").trim();
      if (!/^[a-f0-9]{6,32}$/.test(code) || !targetSocketId) return;
      const roomName = `call_link_${code}`;
      if (!socket.rooms.has(roomName)) return;
      io.to(targetSocketId).emit("call_link_signal", {
        code,
        fromSocketId: socket.id,
        fromUserId: getUserId(),
        signal: data?.signal,
        mediaState: data?.mediaState,
      });
    } catch {}
  });

  socket.on("call_link_media_state", (data) => {
    const code = String(data?.code || "").trim().toLowerCase();
    if (!/^[a-f0-9]{6,32}$/.test(code)) return;
    const roomName = `call_link_${code}`;
    if (!socket.rooms.has(roomName)) return;
    socket.to(roomName).emit("call_link_media_state", {
      code,
      socketId: socket.id,
      userId: getUserId(),
      muted: Boolean(data?.muted),
      videoOff: Boolean(data?.videoOff),
    });
  });

  socket.on("disconnecting", () => {
    const peersMap = socket.data?.callLinkPeers;
    if (peersMap && typeof peersMap === "object") {
      Object.keys(peersMap).forEach((code) => {
        socket.to(`call_link_${code}`).emit("call_link_peer_left", {
          code,
          socketId: socket.id,
          userId: getUserId(),
        });
      });
    }
    const groupPeersMap = socket.data?.groupCallPeers;
    if (groupPeersMap && typeof groupPeersMap === "object") {
      Object.keys(groupPeersMap).forEach((gid) => {
        removePeerFromGroupCall(io, socket, gid);
      });
    }
  });

  // 14. Voice Call Hold / Resume & Multi-Person Conference Calling
  socket.on("audio_call_hold", async (data) => {
    try {
      const userId = getUserId();
      const roomID = String(data?.roomID || data?.call_id || "").trim();
      if (!isValidId(roomID)) return;
      const callDoc = await AudioCall.findById(roomID)
        .select("participants from to status")
        .lean();
      if (!callDoc) return;
      const participantIds = Array.from(
        new Set([
          ...(callDoc.participants || []).map(String),
          ...(callDoc.from ? [String(callDoc.from)] : []),
          ...(callDoc.to ? [String(callDoc.to)] : []),
        ])
      );
      if (!participantIds.includes(userId)) return;
      const payload = {
        roomID,
        call_id: roomID,
        from: userId,
        onHold: Boolean(data?.onHold),
      };
      socket.to(`call_${roomID}`).emit("audio_call_hold_state", payload);
      emitToUserRooms(
        io,
        participantIds.filter((pid) => pid !== userId),
        "audio_call_hold_state",
        payload
      );
    } catch (err) {
      console.error("audio_call_hold error:", err?.message || err);
    }
  });

  socket.on("audio_conference_peer_ready", async (data) => {
    try {
      const userId = getUserId();
      const roomID = String(data?.roomID || data?.call_id || "").trim();
      if (!isValidId(roomID)) return;
      const callDoc = await AudioCall.findById(roomID)
        .select("participants from to")
        .lean();
      if (!callDoc) return;
      const participantIds = Array.from(
        new Set([
          ...(callDoc.participants || []).map(String),
          ...(callDoc.from ? [String(callDoc.from)] : []),
          ...(callDoc.to ? [String(callDoc.to)] : []),
        ])
      );
      if (!participantIds.includes(userId)) return;
      const me = await User.findById(userId)
        .select("_id firstName lastName avatar")
        .lean();
      const payload = {
        roomID,
        userId,
        name: `${me?.firstName || ""} ${me?.lastName || ""}`.trim() || "Participant",
        avatar: me?.avatar || "",
      };
      socket.to(`call_${roomID}`).emit("audio_conference_peer_ready", payload);
      emitToUserRooms(
        io,
        participantIds.filter((pid) => pid !== userId),
        "audio_conference_peer_ready",
        payload
      );
    } catch (err) {
      console.error("audio_conference_peer_ready error:", err?.message || err);
    }
  });

  socket.on("audio_conference_invite", async (data, callback) => {
    try {
      const userId = getUserId();
      const roomID = String(data?.roomID || data?.call_id || "").trim();
      const rawInvitees = Array.isArray(data?.inviteeIds) ? data.inviteeIds : [];
      const inviteeIds = Array.from(
        new Set(rawInvitees.map(String).filter((id) => isValidId(id) && id !== userId))
      ).slice(0, 6);

      if (!isValidId(roomID) || inviteeIds.length === 0) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Select at least one person to add." });
        }
        return;
      }

      const callDoc = await AudioCall.findById(roomID);
      if (!callDoc) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Active call not found." });
        }
        return;
      }

      const currentIds = new Set([
        ...(callDoc.participants || []).map(String),
        ...(callDoc.from ? [String(callDoc.from)] : []),
        ...(callDoc.to ? [String(callDoc.to)] : []),
      ]);
      if (!currentIds.has(userId)) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Not authorized for this call." });
        }
        return;
      }

      const [inviter, candidateUsers] = await Promise.all([
        User.findById(userId)
          .select("_id firstName lastName avatar status blocked_users")
          .lean(),
        User.find({ _id: { $in: inviteeIds }, verified: true })
          .select("_id firstName lastName avatar status blocked_users")
          .lean(),
      ]);

      const inviterBlocked = new Set((inviter?.blocked_users || []).map(String));
      const addedUsers = [];
      for (const u of candidateUsers) {
        if (currentIds.size >= 8) break;
        const tid = String(u._id);
        if (inviterBlocked.has(tid)) continue;
        if ((u.blocked_users || []).some((b) => String(b) === userId)) continue;
        if (!currentIds.has(tid)) {
          currentIds.add(tid);
          callDoc.participants.push(u._id);
        }
        addedUsers.push(u);
      }

      if (addedUsers.length === 0) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "No eligible users could be added (max 8 participants)." });
        }
        return;
      }

      if (callDoc.status === "Ended") {
        callDoc.status = "Ongoing";
      }
      await callDoc.save();

      const allUsers = await User.find({ _id: { $in: Array.from(currentIds) } })
        .select("_id firstName lastName avatar status")
        .lean();
      const safeAllParticipants = allUsers.map((u) => ({
        _id: String(u._id),
        firstName: u.firstName || "",
        lastName: u.lastName || "",
        avatar: u.avatar || "",
      }));
      const safeInviter = {
        _id: String(inviter?._id || userId),
        firstName: inviter?.firstName || "User",
        lastName: inviter?.lastName || "",
        avatar: inviter?.avatar || "",
      };

      const confPayload = {
        roomID,
        call_id: roomID,
        participants: safeAllParticipants,
        isConference: safeAllParticipants.length > 2,
      };
      io.to(`call_${roomID}`).emit("audio_conference_participants_updated", confPayload);
      emitToUserRooms(
        io,
        Array.from(currentIds),
        "audio_conference_participants_updated",
        confPayload
      );

      for (const target of addedUsers) {
        const tid = String(target._id);
        const callNotif = {
          roomID,
          call_id: roomID,
          streamID: userId,
          from: userId,
          to: tid,
          userID: tid,
          userName: `${safeInviter.firstName} ${safeInviter.lastName}`.trim(),
          from_user: safeInviter,
          to_user: {
            _id: tid,
            firstName: target.firstName || "",
            lastName: target.lastName || "",
            avatar: target.avatar || "",
          },
          isConference: true,
          conferenceParticipants: safeAllParticipants,
        };
        emitToUserRooms(io, [tid], "audio_call_notification", callNotif);
        dispatchIncomingCallNotification({
          io,
          callType: "audio",
          roomID,
          fromUserId: userId,
          toUserId: tid,
          fromUser: inviter,
          toUser: target,
        }).catch(() => {});
      }

      if (typeof callback === "function") {
        callback({
          status: "success",
          addedCount: addedUsers.length,
          participants: safeAllParticipants,
        });
      }
    } catch (err) {
      console.error("audio_conference_invite error:", err?.message || err);
      if (typeof callback === "function") {
        callback({ status: "error", message: "Could not add participants." });
      }
    }
  });

  socket.on("audio_conference_merge", async (data, callback) => {
    try {
      const userId = getUserId();
      const primaryRoomID = String(data?.primaryRoomID || "").trim();
      const secondaryRoomID = String(data?.secondaryRoomID || "").trim();
      if (!isValidId(primaryRoomID) || !isValidId(secondaryRoomID) || primaryRoomID === secondaryRoomID) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Invalid calls to merge." });
        }
        return;
      }

      const [primaryDoc, secondaryDoc] = await Promise.all([
        AudioCall.findById(primaryRoomID),
        AudioCall.findById(secondaryRoomID),
      ]);
      if (!primaryDoc || !secondaryDoc) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "One of the calls is no longer active." });
        }
        return;
      }

      const primarySet = new Set([
        ...(primaryDoc.participants || []).map(String),
        ...(primaryDoc.from ? [String(primaryDoc.from)] : []),
        ...(primaryDoc.to ? [String(primaryDoc.to)] : []),
      ]);
      const secondarySet = new Set([
        ...(secondaryDoc.participants || []).map(String),
        ...(secondaryDoc.from ? [String(secondaryDoc.from)] : []),
        ...(secondaryDoc.to ? [String(secondaryDoc.to)] : []),
      ]);
      if (!primarySet.has(userId) || !secondarySet.has(userId)) {
        if (typeof callback === "function") {
          callback({ status: "error", message: "Not authorized to merge these calls." });
        }
        return;
      }

      const mergedIds = new Set(primarySet);
      secondarySet.forEach((pid) => {
        if (mergedIds.size < 8) mergedIds.add(pid);
      });
      primaryDoc.participants = Array.from(mergedIds);
      await primaryDoc.save();

      const allUsers = await User.find({ _id: { $in: Array.from(mergedIds) } })
        .select("_id firstName lastName avatar")
        .lean();
      const safeParticipants = allUsers.map((u) => ({
        _id: String(u._id),
        firstName: u.firstName || "",
        lastName: u.lastName || "",
        avatar: u.avatar || "",
      }));

      const mergePayload = {
        fromRoomID: secondaryRoomID,
        toRoomID: primaryRoomID,
        roomID: primaryRoomID,
        participants: safeParticipants,
        mergedBy: userId,
      };
      io.to(`call_${secondaryRoomID}`).emit("audio_conference_merged", mergePayload);
      emitToUserRooms(
        io,
        Array.from(secondarySet).filter((id) => id !== userId),
        "audio_conference_merged",
        mergePayload
      );
      const updatePayload = {
        roomID: primaryRoomID,
        call_id: primaryRoomID,
        participants: safeParticipants,
        isConference: safeParticipants.length > 2,
      };
      io.to(`call_${primaryRoomID}`).emit("audio_conference_participants_updated", updatePayload);
      emitToUserRooms(io, Array.from(mergedIds), "audio_conference_participants_updated", updatePayload);

      if (typeof callback === "function") {
        callback({ status: "success", roomID: primaryRoomID, participants: safeParticipants });
      }
    } catch (err) {
      console.error("audio_conference_merge error:", err?.message || err);
      if (typeof callback === "function") {
        callback({ status: "error", message: "Failed to merge calls." });
      }
    }
  });

  socket.on("audio_conference_leave", async (data) => {
    try {
      const userId = getUserId();
      const roomID = String(data?.roomID || data?.call_id || "").trim();
      if (!isValidId(roomID)) return;
      const callDoc = await AudioCall.findById(roomID);
      if (!callDoc) return;
      const currentIds = new Set((callDoc.participants || []).map(String));
      if (!currentIds.has(userId) && String(callDoc.from) !== userId && String(callDoc.to) !== userId) {
        return;
      }
      callDoc.participants = (callDoc.participants || []).filter((p) => String(p) !== userId);
      await callDoc.save();
      socket.leave(`call_${roomID}`);

      const remainingIds = (callDoc.participants || []).map(String);
      const leavePayload = {
        roomID,
        call_id: roomID,
        userId,
        remainingCount: remainingIds.length,
      };
      socket.to(`call_${roomID}`).emit("audio_conference_peer_left", leavePayload);
      emitToUserRooms(io, remainingIds, "audio_conference_peer_left", leavePayload);
    } catch (err) {
      console.error("audio_conference_leave error:", err?.message || err);
    }
  });
}

registerFeatureHandlers.deliverPendingGroupCalls = deliverPendingGroupCalls;
module.exports = registerFeatureHandlers;
