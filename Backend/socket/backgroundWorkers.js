const mongoose = require("mongoose");
const ScheduledMessage = require("../models/scheduledMessage");
const OneToOneMessage = require("../models/OneToOneMessage");
const ChatMessage = require("../models/chatMessage");
const GroupMessage = require("../models/groupMessage");
const Group = require("../models/group");
const User = require("../models/user");

let started = false;
let isProcessingScheduled = false;
let isPurgingExpired = false;
let scheduledInterval = null;
let purgeInterval = null;

function emitToUserAllRooms(io, userId, event, payload) {
  const uid = String(userId || "");
  if (!uid || !io) return;
  io.to(uid).to(`user_${uid}`).emit(event, payload);
}

async function deliverScheduledMessage(io, item) {
  const senderUser = await User.findById(item.owner)
    .select("_id firstName lastName avatar blocked_users")
    .lean();
  if (!senderUser) {
    throw new Error("Sender account no longer exists");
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
      msg = await GroupMessage.create({
        group: item.groupId,
        sender: item.owner,
        type: item.type || "Text",
        text: item.text,
        scheduledMessageId: schedIdStr,
        readBy: [item.owner],
      });
      await msg.populate("sender", "_id firstName lastName avatar");
      group.lastMessage = `${senderUser.firstName || "User"}: ${item.text}`.slice(0, 120);
      group.lastMessageAt = new Date();
      group.lastMessageSender = senderUser.firstName || "";
      await group.save();

      if (io) {
        io.to(`group_${item.groupId}`).emit("group_new_message", {
          groupId: String(item.groupId),
          message: msg,
        });
      }
    }
    deliveredMsgId = String(msg._id);
  } else {
    let conv = null;
    if (item.conversationId) {
      conv = await OneToOneMessage.findOne({ _id: item.conversationId, participants: item.owner });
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
      const recipientId =
        item.to || conv.participants.find((p) => String(p) !== String(item.owner));
      const recipientUser = recipientId
        ? await User.findById(recipientId).select("status socket_id blocked_users").lean()
        : null;

      if (
        (senderUser.blocked_users || []).some((b) => String(b) === String(recipientId)) ||
        (recipientUser?.blocked_users || []).some((b) => String(b) === String(item.owner))
      ) {
        throw new Error("Cannot deliver message because user is blocked");
      }

      const isRecipientOnline =
        recipientUser?.status === "Online" && Boolean(recipientUser?.socket_id);

      if (Array.isArray(conv.deleted_for) && conv.deleted_for.length > 0) {
        conv.deleted_for = conv.deleted_for.filter(
          (uid) =>
            String(uid) !== String(item.owner) &&
            String(uid) !== String(recipientId || "")
        );
      }

      conv.messages.push({
        to: recipientId,
        from: item.owner,
        type: item.type || "Text",
        text: item.text,
        scheduledMessageId: schedIdStr,
        created_at: new Date(),
        status: isRecipientOnline ? "delivered" : "sent",
        seen: false,
      });
      await conv.save({ validateModifiedOnly: true });

      const rawSaved = conv.messages[conv.messages.length - 1];
      const savedMessage = rawSaved.toObject
        ? rawSaved.toObject()
        : JSON.parse(JSON.stringify(rawSaved));
      deliveredMsgId = savedMessage._id ? String(savedMessage._id) : "";

      ChatMessage.create({
        conversationId: conv._id,
        legacyMessageId: deliveredMsgId || undefined,
        from: item.owner,
        to: recipientId,
        type: savedMessage.type || "Text",
        text: savedMessage.text || "",
        status: savedMessage.status || "sent",
        createdAt: savedMessage.created_at || new Date(),
      }).catch(() => {});

      const payload = {
        conversation_id: String(conv._id),
        message: savedMessage,
        sender: senderInfo,
        viaTimeChat: true,
      };

      if (io) {
        emitToUserAllRooms(io, item.owner, "new_message", payload);
        if (recipientId && String(recipientId) !== String(item.owner)) {
          emitToUserAllRooms(io, recipientId, "new_message", payload);
        }
      }
    }
  }

  item.status = "sent";
  item.sentAt = new Date();
  item.deliveredMessageId = deliveredMsgId;
  item.error = "";
  await item.save();

  if (io) {
    emitToUserAllRooms(io, item.owner, "time_chat_sent", {
      id: String(item._id),
      text: item.text,
      sentAt: item.sentAt,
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
  const stuck = await ScheduledMessage.find({
    status: "sending",
    $or: [{ sendingStartedAt: { $lt: cutoff } }, { sendingStartedAt: null }],
  }).limit(50);

  let recovered = 0;
  let failed = 0;
  for (const s of stuck) {
    if ((s.deliveryAttempts || 0) >= MAX_DELIVERY_ATTEMPTS) {
      s.status = "failed";
      s.error = "Exceeded max delivery attempts after server restart";
      await s.save();
      failed += 1;
    } else {
      s.status = "pending";
      s.sendingStartedAt = null;
      await s.save();
      recovered += 1;
    }
  }
  return { recovered, failed };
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
      .sort({ sendAt: 1 })
      .limit(25);

    for (const candidate of due) {
      // Atomically claim so concurrent send-now or multi-instance workers cannot double-deliver
      const item = await ScheduledMessage.findOneAndUpdate(
        { _id: candidate._id, status: "pending" },
        { $set: { status: "sending", sendingStartedAt: new Date() }, $inc: { deliveryAttempts: 1 } },
        { new: true }
      );
      if (!item) continue;
      try {
        await deliverScheduledMessage(io, item);
      } catch (innerErr) {
        item.status = "failed";
        item.error = String(innerErr?.message || innerErr);
        await item.save();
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
      .lean();

    if (expiredGroups.length > 0) {
      const ids = expiredGroups.map((m) => m._id);
      await GroupMessage.deleteMany({ _id: { $in: ids } });
      const byGroup = new Map();
      expiredGroups.forEach((m) => {
        const g = String(m.group);
        byGroup.set(g, [...(byGroup.get(g) || []), String(m._id)]);
      });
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
    }).select("_id participants messages._id messages.expiresAt");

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

function startBackgroundWorkers(io) {
  if (started || !io) return;
  started = true;
  // Recover & flush any due messages immediately on server start/restart
  processDueScheduledMessages(io).catch(() => {});
  scheduledInterval = setInterval(() => processDueScheduledMessages(io), 5000);
  purgeInterval = setInterval(() => purgeExpiredDisappearingMessages(io), 60000);
  console.log("✅ Background workers started (Time Chat 5s + Disappearing Purge 60s)");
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
};
