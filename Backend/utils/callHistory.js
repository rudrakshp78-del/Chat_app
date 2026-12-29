const mongoose = require("mongoose");
const User = require("../models/user");
const OneToOneMessage = require("../models/OneToOneMessage");
const AudioCall = require("../models/audioCall");
const VideoCall = require("../models/videoCall");
const {
  AUDIENCE_USER_SELECT,
  resolveProfileForViewer,
} = require("./audienceProfile");

const STALE_RING_TIMEOUT_MS = 45 * 1000;
const STALE_ACCEPTED_TIMEOUT_MS = 6 * 60 * 60 * 1000;

function computeCallDurationSeconds(callDoc) {
  if (!callDoc || callDoc.verdict !== "Accepted" || !callDoc.endedAt) {
    return 0;
  }
  const startRef = callDoc.acceptedAt || callDoc.startedAt;
  if (!startRef) return 0;
  const diffSec = Math.floor(
    (new Date(callDoc.endedAt).getTime() - new Date(startRef).getTime()) / 1000
  );
  return diffSec > 0 ? diffSec : 0;
}

function buildCallSummaryText(callType, verdict) {
  const isVideo = callType === "video";
  const label = isVideo ? "Video" : "Voice";
  const lowerLabel = isVideo ? "video" : "voice";

  switch (verdict) {
    case "Accepted":
      return `${label} call ended`;
    case "Denied":
      return `Declined ${lowerLabel} call`;
    case "Busy":
      return `${label} call (Busy)`;
    case "Missed":
    default:
      return `Missed ${lowerLabel} call`;
  }
}

function resolveCallParticipantIds(callDoc) {
  const participants = Array.isArray(callDoc?.participants)
    ? callDoc.participants
    : [];
  const candidates = [
    ...participants.map((p) => (p?._id || p)?.toString()),
    (callDoc?.from?._id || callDoc?.from)?.toString(),
    (callDoc?.to?._id || callDoc?.to)?.toString(),
  ].filter((id) => id && mongoose.Types.ObjectId.isValid(id));

  const unique = Array.from(new Set(candidates));
  const fromId = (callDoc?.from?._id || callDoc?.from)?.toString();
  const toId = (callDoc?.to?._id || callDoc?.to)?.toString();

  const p1 =
    fromId && mongoose.Types.ObjectId.isValid(fromId) ? fromId : unique[0];
  const p2 =
    toId && mongoose.Types.ObjectId.isValid(toId) && toId !== p1
      ? toId
      : unique.find((id) => id !== p1);

  if (!p1 || !p2 || p1 === p2) {
    return null;
  }
  return { p1, p2 };
}

function buildCallMessageObject({ callDoc, callType, deletedFor = [] }) {
  const normalizedType = callType === "video" ? "video" : "audio";
  const pair = resolveCallParticipantIds(callDoc);
  if (!pair) return null;

  const verdict = callDoc.verdict || "Missed";
  const duration = computeCallDurationSeconds(callDoc);
  const text = buildCallSummaryText(normalizedType, verdict);
  const wasAccepted = verdict === "Accepted";

  return {
    to: callDoc.to || pair.p2,
    from: callDoc.from || pair.p1,
    type: "Call",
    callType: normalizedType,
    callVerdict: verdict,
    callId: callDoc._id.toString(),
    text,
    duration,
    status: wasAccepted ? "seen" : "delivered",
    seen: wasAccepted,
    created_at: callDoc.endedAt || callDoc.startedAt || new Date(),
    ...(deletedFor.length > 0 ? { deleted_for: deletedFor } : {}),
  };
}

function pickSafeParticipant(userDoc) {
  if (!userDoc) return null;
  return {
    _id: userDoc._id,
    firstName: userDoc.firstName || "",
    lastName: userDoc.lastName || "",
    avatar: userDoc.avatar || "",
    status: userDoc.status || "Offline",
    about: userDoc.about || "",
    links: Array.isArray(userDoc.links) ? userDoc.links : [],
  };
}

/**
 * Atomically mark a call as logged and append a Call history message
 * into the 1-to-1 chat conversation so both voice & video calls appear in chat.
 */
async function recordCallHistoryToChat({ io, callDoc, callType }) {
  try {
    if (!callDoc || !callDoc._id) return null;

    const normalizedType = callType === "video" ? "video" : "audio";
    const CallModel = normalizedType === "video" ? VideoCall : AudioCall;

    // Atomically claim chatLogged = true so concurrent/duplicate hangup events never create duplicate chat rows
    const claimed = await CallModel.findOneAndUpdate(
      { _id: callDoc._id, chatLogged: { $ne: true } },
      { $set: { chatLogged: true } },
      { returnDocument: "after" }
    ).lean();

    if (!claimed) {
      return null;
    }

    const pair = resolveCallParticipantIds(claimed);
    if (!pair) {
      return null;
    }
    const { p1, p2 } = pair;

    let chat = await OneToOneMessage.findOne({
      participants: { $size: 2, $all: [p1, p2] },
    });

    if (!chat) {
      chat = await OneToOneMessage.create({
        participants: [p1, p2],
        messages: [],
      });
    }

    const callIdStr = claimed._id.toString();
    const alreadyInChat = (chat.messages || []).find(
      (m) => m && m.callId && m.callId.toString() === callIdStr
    );
    if (alreadyInChat) {
      return alreadyInChat.toObject ? alreadyInChat.toObject() : alreadyInChat;
    }

    const fromIdStr = (claimed.from || p1).toString();
    const toIdStr = (claimed.to || p2).toString();
    const [fromUser, toUser] = await Promise.all([
      mongoose.Types.ObjectId.isValid(fromIdStr)
        ? User.findById(fromIdStr)
            .select(`firstName lastName avatar status about links privacy friends blocked_users socket_id ${AUDIENCE_USER_SELECT}`)
            .lean()
        : null,
      mongoose.Types.ObjectId.isValid(toIdStr)
        ? User.findById(toIdStr)
            .select(`firstName lastName avatar status about links privacy friends blocked_users socket_id ${AUDIENCE_USER_SELECT}`)
            .lean()
        : null,
    ]);

    const fromBlockedTo = Array.isArray(fromUser?.blocked_users) && fromUser.blocked_users.some((b) => String(b) === toIdStr);
    const toBlockedFrom = Array.isArray(toUser?.blocked_users) && toUser.blocked_users.some((b) => String(b) === fromIdStr);
    const isBlockedPair = Boolean(fromBlockedTo || toBlockedFrom);

    // Restore chat only if neither participant has blocked the other
    if (!isBlockedPair && Array.isArray(chat.deleted_for) && chat.deleted_for.length > 0) {
      chat.deleted_for = chat.deleted_for.filter(
        (uid) => uid.toString() !== p1 && uid.toString() !== p2
      );
    }

    const newMessage = buildCallMessageObject({
      callDoc: claimed,
      callType: normalizedType,
    });
    if (!newMessage) return null;

    chat.messages.push(newMessage);
    try {
      await chat.save({ validateModifiedOnly: true });
    } catch (saveErr) {
      await CallModel.updateOne({ _id: claimed._id }, { $set: { chatLogged: false } }).catch(() => {});
      throw saveErr;
    }

    const rawSaved = chat.messages[chat.messages.length - 1];
    const savedMsg = rawSaved?.toObject
      ? rawSaved.toObject()
      : JSON.parse(JSON.stringify(rawSaved));

    const convIdStr = chat._id.toString();

    if (io) {
      const targetIds = Array.from(new Set([p1, p2]));
      const userDocsById = new Map();
      if (fromUser) userDocsById.set(fromIdStr, fromUser);
      if (toUser) userDocsById.set(toIdStr, toUser);
      for (const uid of targetIds) {
        const viewerFrom = fromUser
          ? resolveProfileForViewer(fromUser, uid, { respectPrivacy: true })
          : null;
        const viewerTo = toUser
          ? resolveProfileForViewer(toUser, uid, { respectPrivacy: true })
          : null;
        const senderInfo = {
          _id: fromIdStr,
          name:
            `${viewerFrom?.firstName || ""} ${viewerFrom?.lastName || ""}`.trim() ||
            "User",
          avatar: viewerFrom?.avatar || "",
        };
        const participants = [
          pickSafeParticipant(viewerFrom),
          pickSafeParticipant(viewerTo),
        ].filter(Boolean);
        const payload = {
          conversation_id: convIdStr,
          message: savedMsg,
          sender: senderInfo,
          participants,
          snackBar: newMessage.text,
        };
        const userDoc = userDocsById.get(uid);
        let emitter = io.to(uid).to(`user_${uid}`);
        if (userDoc?.socket_id) {
          emitter = emitter.to(userDoc.socket_id);
        }
        emitter.emit("new_message", payload);
        emitter.emit("call_history_updated", {
          conversation_id: convIdStr,
          callType: normalizedType,
          callVerdict: newMessage.callVerdict,
          call_id: callIdStr,
        });
      }
    }

    return savedMsg;
  } catch (err) {
    console.error("recordCallHistoryToChat error:", err);
    return null;
  }
}

/**
 * Finalize stale unanswered/abandoned calls and backfill any ended calls
 * missing from OneToOneMessage so chat timelines stay complete.
 */
async function syncUnloggedCallsToChat({
  userId,
  otherUserId = null,
  chatId = null,
}) {
  try {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return 0;
    }

    const userObjId = new mongoose.Types.ObjectId(userId.toString());
    let resolvedOtherId =
      otherUserId && mongoose.Types.ObjectId.isValid(otherUserId)
        ? otherUserId.toString()
        : null;

    if (!resolvedOtherId && chatId && mongoose.Types.ObjectId.isValid(chatId)) {
      const chatDoc = await OneToOneMessage.findOne({
        _id: chatId,
        participants: userObjId,
      })
        .select("participants")
        .lean();
      if (!chatDoc) {
        return 0;
      }
      const other = chatDoc.participants?.find(
        (p) => p && p.toString() !== userObjId.toString()
      );
      if (other) {
        resolvedOtherId = other.toString();
      }
    }

    const buildPairFilter = () => {
      if (resolvedOtherId) {
        const otherObjId = new mongoose.Types.ObjectId(resolvedOtherId);
        return {
          $or: [
            { participants: { $all: [userObjId, otherObjId] } },
            { from: userObjId, to: otherObjId },
            { from: otherObjId, to: userObjId },
          ],
        };
      }
      return {
        $or: [
          { participants: userObjId },
          { from: userObjId },
          { to: userObjId },
        ],
      };
    };

    const pairFilter = buildPairFilter();
    const now = Date.now();
    const ringCutoff = new Date(now - STALE_RING_TIMEOUT_MS);
    const acceptedCutoff = new Date(now - STALE_ACCEPTED_TIMEOUT_MS);

    // Finalize stale unanswered calls that timed out while server slept/restarted
    await Promise.all([
      AudioCall.updateMany(
        {
          ...pairFilter,
          status: "Ongoing",
          $or: [
            { verdict: { $exists: false } },
            { verdict: null },
            { verdict: "" },
          ],
          startedAt: { $lt: ringCutoff },
        },
        [
          {
            $set: {
              status: "Ended",
              verdict: "Missed",
              endedAt: {
                $ifNull: [
                  "$endedAt",
                  { $add: [{ $ifNull: ["$startedAt", new Date()] }, 40000] },
                ],
              },
            },
          },
        ],
        { updatePipeline: true }
      ).catch(() =>
        AudioCall.updateMany(
          {
            ...pairFilter,
            status: "Ongoing",
            $or: [
              { verdict: { $exists: false } },
              { verdict: null },
              { verdict: "" },
            ],
            startedAt: { $lt: ringCutoff },
          },
          { $set: { status: "Ended", verdict: "Missed", endedAt: new Date() } }
        )
      ),
      VideoCall.updateMany(
        {
          ...pairFilter,
          status: "Ongoing",
          $or: [
            { verdict: { $exists: false } },
            { verdict: null },
            { verdict: "" },
          ],
          startedAt: { $lt: ringCutoff },
        },
        [
          {
            $set: {
              status: "Ended",
              verdict: "Missed",
              endedAt: {
                $ifNull: [
                  "$endedAt",
                  { $add: [{ $ifNull: ["$startedAt", new Date()] }, 40000] },
                ],
              },
            },
          },
        ],
        { updatePipeline: true }
      ).catch(() =>
        VideoCall.updateMany(
          {
            ...pairFilter,
            status: "Ongoing",
            $or: [
              { verdict: { $exists: false } },
              { verdict: null },
              { verdict: "" },
            ],
            startedAt: { $lt: ringCutoff },
          },
          { $set: { status: "Ended", verdict: "Missed", endedAt: new Date() } }
        )
      ),
      AudioCall.updateMany(
        {
          ...pairFilter,
          status: "Ongoing",
          verdict: "Accepted",
          startedAt: { $lt: acceptedCutoff },
        },
        { $set: { status: "Ended", endedAt: new Date() } }
      ),
      VideoCall.updateMany(
        {
          ...pairFilter,
          status: "Ongoing",
          verdict: "Accepted",
          startedAt: { $lt: acceptedCutoff },
        },
        { $set: { status: "Ended", endedAt: new Date() } }
      ),
    ]);

    const [unloggedAudio, unloggedVideo] = await Promise.all([
      AudioCall.find({
        ...pairFilter,
        status: "Ended",
        chatLogged: { $ne: true },
      })
        .sort({ startedAt: 1 })
        .limit(100)
        .lean(),
      VideoCall.find({
        ...pairFilter,
        status: "Ended",
        chatLogged: { $ne: true },
      })
        .sort({ startedAt: 1 })
        .limit(100)
        .lean(),
    ]);

    const combined = [
      ...unloggedAudio.map((doc) => ({ doc, callType: "audio" })),
      ...unloggedVideo.map((doc) => ({ doc, callType: "video" })),
    ];

    if (combined.length === 0) return 0;

    // Group unlogged calls by sorted participant pair key
    const groupedByPair = new Map();
    for (const item of combined) {
      const pair = resolveCallParticipantIds(item.doc);
      if (!pair) continue;
      const key = [pair.p1, pair.p2].sort().join(":");
      if (!groupedByPair.has(key)) {
        groupedByPair.set(key, { p1: pair.p1, p2: pair.p2, items: [] });
      }
      groupedByPair.get(key).items.push(item);
    }

    let syncedCount = 0;

    for (const group of groupedByPair.values()) {
      const { p1, p2, items } = group;
      let chat = await OneToOneMessage.findOne({
        participants: { $size: 2, $all: [p1, p2] },
      });

      if (!chat) {
        chat = await OneToOneMessage.create({
          participants: [p1, p2],
          messages: [],
        });
      }

      const existingCallIds = new Set(
        (chat.messages || [])
          .map((m) => (m?.callId ? m.callId.toString() : null))
          .filter(Boolean)
      );

      // Preserve deleted_for for participants who deleted the chat before backfill
      const chatDeletedFor = Array.isArray(chat.deleted_for)
        ? chat.deleted_for.map((uid) => uid.toString())
        : [];

      const latestExistingTime =
        chat.messages && chat.messages.length > 0
          ? new Date(
              chat.messages[chat.messages.length - 1].created_at || 0
            ).getTime()
          : 0;
      let needsChronologicalSort = false;
      let addedToChat = false;

      const claimedCallIds = [];
      for (const { doc, callType } of items) {
        const CallModel = callType === "video" ? VideoCall : AudioCall;
        const claimed = await CallModel.findOneAndUpdate(
          { _id: doc._id, chatLogged: { $ne: true } },
          { $set: { chatLogged: true } },
          { returnDocument: "after" }
        ).lean();

        if (!claimed) continue;
        const callIdStr = claimed._id.toString();
        if (existingCallIds.has(callIdStr)) continue;

        const msgObj = buildCallMessageObject({
          callDoc: claimed,
          callType,
          deletedFor: chatDeletedFor,
        });
        if (!msgObj) continue;

        const msgTime = new Date(msgObj.created_at).getTime();
        if (latestExistingTime > 0 && msgTime < latestExistingTime) {
          needsChronologicalSort = true;
        }
        chat.messages.push(msgObj);
        existingCallIds.add(callIdStr);
        claimedCallIds.push({ id: claimed._id, CallModel });
        addedToChat = true;
        syncedCount += 1;
      }

      if (addedToChat) {
        if (needsChronologicalSort) {
          chat.messages.sort(
            (a, b) =>
              new Date(a?.created_at || 0).getTime() -
              new Date(b?.created_at || 0).getTime()
          );
        }
        try {
          await chat.save({ validateModifiedOnly: true });
        } catch (saveErr) {
          // Roll back chatLogged flags so calls are retried next sync
          await Promise.all(
            claimedCallIds.map(({ id, CallModel }) =>
              CallModel.updateOne({ _id: id }, { $set: { chatLogged: false } }).catch(() => {})
            )
          );
          throw saveErr;
        }
      }
    }

    return syncedCount;
  } catch (err) {
    console.warn("syncUnloggedCallsToChat warning:", err?.message || err);
    return 0;
  }
}

module.exports = {
  computeCallDurationSeconds,
  buildCallSummaryText,
  resolveCallParticipantIds,
  recordCallHistoryToChat,
  syncUnloggedCallsToChat,
};
