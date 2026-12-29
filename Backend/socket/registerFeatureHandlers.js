const mongoose = require("mongoose");
const OneToOneMessage = require("../models/OneToOneMessage");
const ChatMessage = require("../models/chatMessage");
const Group = require("../models/group");
const GroupMessage = require("../models/groupMessage");
const User = require("../models/user");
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

module.exports = function registerFeatureHandlers(io, socket) {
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
  socket.on("group_join_room", async (data) => {
    try {
      const userId = getUserId();
      const group = await loadGroupIfMember(data?.groupId, userId);
      if (!group) return;
      socket.join(`group_${data.groupId}`);
    } catch {}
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

      const msg = await GroupMessage.create({
        group: groupId,
        sender: userId,
        type: safeType,
        text: cleanText,
        file: storedFile,
        fileName: String(fileName || "").slice(0, 200),
        duration: grpSafeDur,
        replyTo: safeReplyTo,
        mentions: Array.isArray(mentions) ? mentions.filter(isValidId).slice(0, 50) : [],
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
      if (msg.sender?.audienceProfilesEnabled) {
        const recipients = Array.from(new Set([...(group.members || []).map(String), String(group.createdBy)]));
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
      if (typeof callback === "function") {
        callback({ status: "success", message: { ...baseMsgObj, sender: safeCallbackSender } });
      }
    } catch (err) {
      console.error("group_send_message error:", err?.message || err);
      if (typeof callback === "function") callback({ status: "error", message: err?.message || "Failed to send" });
    }
  });

  socket.on("group_edit_message", async (data) => {
    try {
      const userId = getUserId();
      const { groupId, messageId, text } = data || {};
      const clean = String(text || "").trim().slice(0, 4000);
      if (!clean || !isValidId(messageId)) return;
      const group = await loadGroupIfMember(groupId, userId);
      if (!group) return;
      const msg = await GroupMessage.findOne({ _id: messageId, group: groupId, sender: userId });
      if (!msg) return;
      if (Date.now() - new Date(msg.createdAt).getTime() > 15 * 60 * 1000) return;
      const gEditModRes = await enforceContentModeration({
        userId,
        surface: "group_edit",
        contentType: "text",
        text: clean,
        skipBurstCheck: true,
      });
      if (!gEditModRes.allowed) {
        emitBlockedEvent(socket, { ...gEditModRes, group_id: groupId, message_id: messageId });
        return;
      }
      msg.text = clean;
      msg.edited = true;
      msg.editedAt = new Date();
      await msg.save();
      await msg.populate("sender", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);
      if (msg.sender?.audienceProfilesEnabled) {
        const msgObj = decryptMessageForClient(msg.toObject());
        emitEventWithAudienceProfile(
          io,
          msg.sender,
          (group.members || []).map(String),
          "group_message_updated",
          (resolved) => ({
            groupId: String(groupId),
            message: {
              ...msgObj,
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
        const msgObj = decryptMessageForClient(msg.toObject());
        if (msgObj.sender) {
          msgObj.sender = {
            _id: msgObj.sender._id,
            firstName: msgObj.sender.firstName,
            lastName: msgObj.sender.lastName,
            avatar: msgObj.sender.avatar,
          };
        }
        io.to(`group_${groupId}`).emit("group_message_updated", { groupId: String(groupId), message: msgObj });
      }
    } catch (err) {
      console.error("group_edit_message error:", err?.message || err);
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
            callback({ status: "error", message: "Only the sender or an admin can delete for everyone." });
          }
          return;
        }
        msg.deleted = true;
        msg.text = "This message was deleted";
        msg.textHash = "";
        msg.file = "";
        msg.fileName = "";
        msg.transcript = "";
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

  // 11. Group Call Room Signaling (membership required + DB-verified starterName)
  socket.on("group_call_start", async (data) => {
    try {
      const userId = getUserId();
      const group = await loadGroupIfMember(data?.groupId, userId);
      if (!group) return;
      const starter = await User.findById(userId).select("firstName lastName").lean();
      const starterName = `${starter?.firstName || ""} ${starter?.lastName || ""}`.trim() || "Member";
      const memberIds = Array.from(new Set([...(group.members || []).map(String), String(group.createdBy)]));
      emitToUserRooms(io, memberIds, "group_call_incoming", {
        groupId: String(data.groupId),
        groupName: group.name || "Group Call",
        callType: data.callType === "video" ? "video" : "audio",
        roomId: `grp_${data.groupId}`,
        startedBy: userId,
        starterName,
      });
    } catch {}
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
};
