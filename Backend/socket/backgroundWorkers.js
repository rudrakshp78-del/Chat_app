const mongoose = require("mongoose");
const ScheduledMessage = require("../models/scheduledMessage");
const OneToOneMessage = require("../models/OneToOneMessage");
const ChatMessage = require("../models/chatMessage");
const GroupMessage = require("../models/groupMessage");
const Group = require("../models/group");
const User = require("../models/user");
const Status = require("../models/status");
const { publishClaimedScheduledStatus } = require("../controllers/status");
const {
  AUDIENCE_USER_SELECT,
  resolveProfileForViewer,
  emitEventWithAudienceProfile,
} = require("../utils/audienceProfile");
const { enforceContentModeration } = require("../utils/moderationService");
const { decryptMessageForClient, decryptTextAtRest } = require("../utils/messageCrypto");

let started = false;
let isProcessingScheduled = false;
let isProcessingStatuses = false;
let isPurgingExpired = false;
let scheduledInterval = null;
let purgeInterval = null;

function emitToUserAllRooms(io, userId, event, payload) {
  const uid = String(userId || "");
  if (!uid || !io) return;
  io.to(uid).to(`user_${uid}`).emit(event, payload);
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

async function deliverScheduledMessage(io, item) {
  const senderUser = await User.findById(item.owner)
    .select(`_id firstName lastName avatar blocked_users privacy friends moderationBanned ${AUDIENCE_USER_SELECT}`)
    .lean();
  if (!senderUser) {
    throw new Error("Sender account no longer exists");
  }
  if (senderUser.moderationBanned) {
    throw new Error("Sender account is suspended");
  }

  const plainItemText = decryptTextAtRest(item.text || "");
  if (plainItemText === "[Encrypted message unavailable]") {
    throw new Error("Unable to decrypt scheduled message payload");
  }

  // Re-verify scheduled message (and any attachment) before delivery
  const modRes = await enforceContentModeration({
    userId: item.owner,
    surface: "worker",
    contentType: item.file ? "mixed" : "text",
    text: plainItemText,
    media: item.file || "",
    fileName: item.fileName || "",
    skipBurstCheck: true,
  });
  if (!modRes.allowed) {
    throw new Error(modRes.reason || "Blocked by safety moderation before delivery");
  }
  const senderInfo = {
    _id: String(item.owner),
    name: `${senderUser.firstName || ""} ${senderUser.lastName || ""}`.trim() || "User",
    avatar: senderUser.avatar || "",
  };

  const schedIdStr = String(item._id);
  let deliveredMsgId = "";

  if (item.scope === "group" && item.groupId) {
    const group = await Group.findById(item.groupId);
    if (!group) throw new Error("Group no longer exists");
    const isMember =
      String(group.createdBy) === String(item.owner) ||
      (group.members || []).some((m) => String(m) === String(item.owner));
    if (!isMember) throw new Error("Sender is no longer a member of this group");
    const isAdmin =
      String(group.createdBy) === String(item.owner) ||
      (group.admins || []).some((a) => String(a) === String(item.owner));
    if (group.onlyAdminsCanMessage && !isAdmin) {
      throw new Error("Only admins can send messages in this group");
    }

    // Idempotency guard: prevent duplicates across crash/restart recovery
    let msg = await GroupMessage.findOne({ scheduledMessageId: schedIdStr });
    if (!msg) {
      const grpTimerMs = TIMER_MS_MAP[group.disappearingTimer] || 0;
      const grpExpiresAt = grpTimerMs > 0 ? new Date(Date.now() + grpTimerMs) : null;
      msg = await GroupMessage.create({
        group: item.groupId,
        sender: item.owner,
        type: item.type || "Text",
        text: plainItemText,
        file: item.file || "",
        fileName: item.fileName || "",
        scheduledMessageId: schedIdStr,
        readBy: [item.owner],
        expiresAt: grpExpiresAt,
      });
      await msg.populate("sender", "_id firstName lastName avatar");
      const safeGroupMsg = decryptMessageForClient(msg.toObject());
      group.lastMessage = item.type && item.type !== "Text" ? `New ${item.type.toLowerCase()}` : "New message";
      group.lastMessageAt = new Date();
      group.lastMessageSender = senderUser.audienceProfilesEnabled ? "" : senderUser.firstName || "";
      await group.save();

      if (io) {
        if (senderUser.audienceProfilesEnabled) {
          emitEventWithAudienceProfile(
            io,
            senderUser,
            (group.members || []).map(String),
            "group_new_message",
            (resolved) => ({
              groupId: String(item.groupId),
              message: {
                ...safeGroupMsg,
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
          io.to(`group_${item.groupId}`).emit("group_new_message", {
            groupId: String(item.groupId),
            message: safeGroupMsg,
          });
        }
      }
    }
    deliveredMsgId = String(msg._id);
  } else {
    let conv = null;
    if (item.conversationId) {
      conv = await OneToOneMessage.findOne({ _id: item.conversationId, participants: item.owner });
    }
    const targetRecipientId =
      item.to || (conv ? conv.participants.find((p) => String(p) !== String(item.owner)) : null);
    if (!targetRecipientId) {
      throw new Error("Target conversation or recipient not found");
    }

    const recipientUser = await User.findById(targetRecipientId)
      .select("status socket_id blocked_users moderationBanned")
      .lean();
    if (!recipientUser) {
      throw new Error("Recipient account no longer exists");
    }
    if (
      (senderUser.blocked_users || []).some((b) => String(b) === String(targetRecipientId)) ||
      (recipientUser.blocked_users || []).some((b) => String(b) === String(item.owner))
    ) {
      throw new Error("Cannot deliver message because user is blocked");
    }

    if (!conv && item.to) {
      conv = await OneToOneMessage.findOne({
        participants: { $size: 2, $all: [item.owner, item.to] },
      });
      if (!conv) {
        conv = await OneToOneMessage.create({
          participants: [item.owner, item.to],
          messages: [],
        });
      }
    }
    if (!conv) {
      throw new Error("Target conversation or recipient not found");
    }

    // Idempotency guard: prevent duplicate 1:1 delivery after crash/restart
    const existingMsg = (conv.messages || []).find(
      (m) => m.scheduledMessageId && String(m.scheduledMessageId) === schedIdStr
    );
    if (existingMsg) {
      deliveredMsgId = String(existingMsg._id);
    } else {
      const recipientId = targetRecipientId;
      const isRecipientOnline =
        recipientUser.status === "Online" && Boolean(recipientUser.socket_id);

      if (Array.isArray(conv.deleted_for) && conv.deleted_for.length > 0) {
        conv.deleted_for = conv.deleted_for.filter(
          (uid) =>
            String(uid) !== String(item.owner) &&
            String(uid) !== String(recipientId || "")
        );
      }

      const convTimerMs = TIMER_MS_MAP[conv.disappearingTimer] || 0;
      const convExpiresAt = convTimerMs > 0 ? new Date(Date.now() + convTimerMs) : null;

      conv.messages.push({
        to: recipientId,
        from: item.owner,
        type: item.type || "Text",
        text: plainItemText,
        file: item.file || "",
        fileName: item.fileName || "",
        scheduledMessageId: schedIdStr,
        created_at: new Date(),
        expiresAt: convExpiresAt,
        status: isRecipientOnline ? "delivered" : "sent",
        seen: false,
      });
      await conv.save({ validateModifiedOnly: true });

      const rawSaved = conv.messages[conv.messages.length - 1];
      const savedMessage = decryptMessageForClient(
        rawSaved.toObject ? rawSaved.toObject() : JSON.parse(JSON.stringify(rawSaved))
      );
      deliveredMsgId = savedMessage._id ? String(savedMessage._id) : "";

      ChatMessage.create({
        conversationId: conv._id,
        legacyMessageId: deliveredMsgId || undefined,
        from: item.owner,
        to: recipientId,
        type: savedMessage.type || "Text",
        text: savedMessage.text || "",
        fileName: savedMessage.fileName || "",
        expiresAt: convExpiresAt,
        status: savedMessage.status || "sent",
        createdAt: savedMessage.created_at || new Date(),
      }).catch((err) => console.warn("Scheduled ChatMessage mirror warn:", err?.message || err));

      const payload = {
        conversation_id: String(conv._id),
        message: savedMessage,
        sender: senderInfo,
        viaTimeChat: true,
      };

      if (io) {
        emitToUserAllRooms(io, item.owner, "new_message", payload);
        if (recipientId && String(recipientId) !== String(item.owner)) {
          const resolvedForRec = resolveProfileForViewer(senderUser, recipientId, { respectPrivacy: true });
          const recipientSenderInfo = {
            _id: String(item.owner),
            name: `${resolvedForRec?.firstName || ""} ${resolvedForRec?.lastName || ""}`.trim() || "User",
            avatar: resolvedForRec?.avatar || "",
          };
          emitToUserAllRooms(io, recipientId, "new_message", {
            ...payload,
            sender: recipientSenderInfo,
          });
        }
      }
    }
  }

  // Use updateOne so status transition never fails validation on encrypted envelopes
  const sentAt = new Date();
  await ScheduledMessage.updateOne(
    { _id: item._id },
    { $set: { status: "sent", sentAt, deliveredMessageId: deliveredMsgId, error: "" } }
  );
  item.status = "sent";
  item.sentAt = sentAt;
  item.deliveredMessageId = deliveredMsgId;
  item.error = "";

  if (io) {
    emitToUserAllRooms(io, item.owner, "time_chat_sent", {
      id: String(item._id),
      text: plainItemText,
      sentAt,
      conversationId: item.conversationId ? String(item.conversationId) : null,
      groupId: item.groupId ? String(item.groupId) : null,
    });
  }
  return item;
}

const STUCK_SENDING_MS = 2 * 60 * 1000;
const MAX_DELIVERY_ATTEMPTS = 3;

async function recoverStuckScheduledMessages(staleThresholdMs = STUCK_SENDING_MS) {
  const cutoff = new Date(Date.now() - staleThresholdMs);
  const baseFilter = {
    status: "sending",
    $or: [{ sendingStartedAt: { $lt: cutoff } }, { sendingStartedAt: null }],
  };
  const [failRes, recRes] = await Promise.all([
    ScheduledMessage.updateMany(
      { ...baseFilter, deliveryAttempts: { $gte: MAX_DELIVERY_ATTEMPTS } },
      { $set: { status: "failed", error: "Exceeded max delivery attempts after server restart" } }
    ),
    ScheduledMessage.updateMany(
      { ...baseFilter, deliveryAttempts: { $lt: MAX_DELIVERY_ATTEMPTS } },
      { $set: { status: "pending", sendingStartedAt: null } }
    ),
  ]);
  return { recovered: recRes?.modifiedCount || 0, failed: failRes?.modifiedCount || 0 };
}

async function processDueScheduledMessages(io) {
  if (isProcessingScheduled) return;
  isProcessingScheduled = true;
  try {
    await recoverStuckScheduledMessages();
    const due = await ScheduledMessage.find({
      status: "pending",
      sendAt: { $lte: new Date() },
    })
      .select("_id")
      .sort({ sendAt: 1 })
      .limit(25)
      .lean();

    for (const candidate of due) {
      // Atomically claim so concurrent send-now or multi-instance workers cannot double-deliver
      const item = await ScheduledMessage.findOneAndUpdate(
        { _id: candidate._id, status: "pending" },
        { $set: { status: "sending", sendingStartedAt: new Date() }, $inc: { deliveryAttempts: 1 } },
        { returnDocument: "after" }
      );
      if (!item) continue;
      try {
        await deliverScheduledMessage(io, item);
      } catch (innerErr) {
        const msg = String(innerErr?.message || innerErr);
        const permanent =
          /no longer exists|blocked|moderation|suspended|Only admins|Unable to decrypt/i.test(msg) ||
          (item.deliveryAttempts || 0) >= MAX_DELIVERY_ATTEMPTS;
        await ScheduledMessage.updateOne(
          { _id: item._id },
          {
            $set: permanent
              ? { status: "failed", error: msg }
              : { status: "pending", sendingStartedAt: null, error: msg },
          }
        ).catch(() => {});
      }
    }
  } catch (err) {
    console.error("Time Chat worker error:", err?.message || err);
  } finally {
    isProcessingScheduled = false;
  }
}

async function purgeExpiredDisappearingMessages(io) {
  if (isPurgingExpired) return;
  isPurgingExpired = true;
  try {
    const now = new Date();

    const expiredGroups = await GroupMessage.find({
      expiresAt: { $ne: null, $lte: now },
    })
      .select("_id group")
      .limit(500)
      .lean();

    if (expiredGroups.length > 0) {
      const ids = expiredGroups.map((m) => m._id);
      await GroupMessage.deleteMany({ _id: { $in: ids } });
      const byGroup = new Map();
      for (const m of expiredGroups) {
        const g = String(m.group);
        let list = byGroup.get(g);
        if (!list) {
          list = [];
          byGroup.set(g, list);
        }
        list.push(String(m._id));
      }
      byGroup.forEach((messageIds, groupId) => {
        io.to(`group_${groupId}`).emit("group_messages_expired", { groupId, messageIds });
        Group.updateOne(
          { _id: groupId },
          { $pull: { pinnedMessages: { $in: messageIds } } }
        ).catch(() => {});
      });
    }

    await ChatMessage.deleteMany({ expiresAt: { $ne: null, $lte: now } });

    const convsWithExpired = await OneToOneMessage.find({
      "messages.expiresAt": { $ne: null, $lte: now },
    })
      .select("_id participants messages._id messages.expiresAt")
      .limit(200);

    for (const conv of convsWithExpired) {
      const expiredObjIds = conv.messages
        .filter((m) => m.expiresAt && new Date(m.expiresAt) <= now)
        .map((m) => m._id);
      if (expiredObjIds.length === 0) continue;
      const expiredStrIds = expiredObjIds.map(String);
      await OneToOneMessage.updateOne(
        { _id: conv._id },
        {
          $pull: {
            messages: { _id: { $in: expiredObjIds } },
            pinnedMessageIds: { $in: expiredStrIds },
          },
        }
      );
      conv.participants.forEach((pid) => {
        emitToUserAllRooms(io, pid, "messages_expired", {
          conversation_id: String(conv._id),
          messageIds: expiredStrIds,
        });
      });
    }
  } catch (err) {
    console.error("Disappearing message purge error:", err?.message || err);
  } finally {
    isPurgingExpired = false;
  }
}

const statusAttemptMap = new Map();

async function recoverStuckScheduledStatuses(staleThresholdMs = STUCK_SENDING_MS) {
  const cutoff = new Date(Date.now() - staleThresholdMs);
  const res = await Status.updateMany(
    {
      publishStatus: "publishing",
      $or: [{ publishingStartedAt: { $lt: cutoff } }, { publishingStartedAt: null }],
    },
    {
      $set: { publishStatus: "scheduled", publishingStartedAt: null },
    }
  );
  return { recovered: res?.modifiedCount || 0 };
}

async function processDueScheduledStatuses(io) {
  if (isProcessingStatuses) return;
  isProcessingStatuses = true;
  try {
    await recoverStuckScheduledStatuses();
    const due = await Status.find({
      publishStatus: "scheduled",
      scheduledAt: { $lte: new Date() },
    })
      .select("_id")
      .sort({ scheduledAt: 1 })
      .limit(25)
      .lean();

    for (const candidate of due) {
      const sid = String(candidate._id);
      const attempts = statusAttemptMap.get(sid) || 0;
      if (attempts >= MAX_DELIVERY_ATTEMPTS) {
        await Status.deleteOne({ _id: candidate._id, publishStatus: "scheduled" }).catch(() => {});
        statusAttemptMap.delete(sid);
        continue;
      }
      // Atomically claim so concurrent Post Now or multi-instance workers cannot double-publish
      const claimed = await Status.findOneAndUpdate(
        { _id: candidate._id, publishStatus: "scheduled" },
        { $set: { publishStatus: "publishing", publishingStartedAt: new Date() } },
        { returnDocument: "after" }
      );
      if (!claimed) continue;
      try {
        await publishClaimedScheduledStatus(io, claimed);
        statusAttemptMap.delete(sid);
      } catch (innerErr) {
        statusAttemptMap.set(sid, attempts + 1);
        console.error("Scheduled status publish error:", innerErr?.message || innerErr);
        await Status.findByIdAndUpdate(claimed._id, {
          $set: { publishStatus: "scheduled", publishingStartedAt: null },
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.error("Scheduled status worker error:", err?.message || err);
  } finally {
    isProcessingStatuses = false;
  }
}

function startBackgroundWorkers(io) {
  if (started || !io) return;
  started = true;
  // Recover & flush any due messages and statuses immediately on server start/restart
  processDueScheduledMessages(io).catch(() => {});
  processDueScheduledStatuses(io).catch(() => {});
  scheduledInterval = setInterval(() => {
    processDueScheduledMessages(io);
    processDueScheduledStatuses(io);
  }, 5000);
  purgeInterval = setInterval(() => purgeExpiredDisappearingMessages(io), 60000);
  console.log("✅ Background workers started (Time Chat + Scheduled Status 5s + Disappearing Purge 60s)");
}

function stopBackgroundWorkers() {
  if (scheduledInterval) clearInterval(scheduledInterval);
  if (purgeInterval) clearInterval(purgeInterval);
  scheduledInterval = null;
  purgeInterval = null;
  started = false;
}

module.exports = {
  startBackgroundWorkers,
  stopBackgroundWorkers,
  deliverScheduledMessage,
  processDueScheduledMessages,
  recoverStuckScheduledMessages,
  processDueScheduledStatuses,
  recoverStuckScheduledStatuses,
};
