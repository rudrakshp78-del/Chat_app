const mongoose = require("mongoose");
const User = require("../models/user");
const FriendRequest = require("../models/friendRequest");
const AudioCall = require("../models/audioCall");
const VideoCall = require("../models/videoCall");
const OneToOneMessage = require("../models/OneToOneMessage");
const Group = require("../models/group");
const GroupMessage = require("../models/groupMessage");
const ScheduledMessage = require("../models/scheduledMessage");
const filterObj = require("../utils/filterObj");
const { isSafeHttpUrl } = require("../utils/authTokens");
const { generateToken04 } = require("./zegoServerAssistant");
const {
  extractIdString,
  pickSafeUser,
  resolveCallRecipient,
  hasBlockBetweenUsers,
  dispatchIncomingCallNotification,
  emitToUser,
} = require("../utils/callNotifier");
const {
  recordCallHistoryToChat,
  computeCallDurationSeconds,
  syncUnloggedCallsToChat,
} = require("../utils/callHistory");
const {
  DEFAULT_AUDIENCE_CIRCLES,
  AUDIENCE_USER_SELECT,
  MAX_AUDIENCE_CIRCLES,
  MAX_LINKS_PER_CIRCLE,
  slugifyCircleKey,
  isDefaultCircleKey,
  buildOwnerAudiencePayload,
  resolveProfileForViewer,
  sanitizeParticipantForViewer,
  emitProfileRefreshToViewers,
  collectAudienceMemberIds,
} = require("../utils/audienceProfile");
const { buildDiscoverableUserQuery } = require("../utils/userDiscoveryFilter");
const { enforceContentModeration } = require("../utils/moderationService");
const { decryptMessageForClient } = require("../utils/messageCrypto");

exports.updateMe = async (req, res, next) => {
  try {
    const { user } = req;

    const filteredBody = filterObj(
      req.body,
      "firstName",
      "lastName",
      "about",
      "avatar",
      "links",
    );

    if (typeof filteredBody.firstName === "string") {
      filteredBody.firstName = filteredBody.firstName.trim().slice(0, 50);
    }
    if (typeof filteredBody.lastName === "string") {
      filteredBody.lastName = filteredBody.lastName.trim().slice(0, 50);
    }
    if (typeof filteredBody.about === "string") {
      filteredBody.about = filteredBody.about.trim().slice(0, 200);
    }
    if (filteredBody.avatar !== undefined) {
      const av = String(filteredBody.avatar || "").trim();
      if (av && !isSafeHttpUrl(av) && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(av)) {
        return res.status(400).json({ status: "error", message: "Invalid avatar format" });
      }
      if (av.length > 2 * 1024 * 1024) {
        return res.status(400).json({ status: "error", message: "Avatar image is too large (max 2MB)" });
      }
      filteredBody.avatar = av;
    }
    if (filteredBody.links !== undefined) {
      if (!Array.isArray(filteredBody.links)) {
        return res.status(400).json({ status: "error", message: "Links must be an array" });
      }
      filteredBody.links = filteredBody.links
        .slice(0, 10)
        .map((l) => {
          if (typeof l === "string") {
            return isSafeHttpUrl(l) ? { title: "", url: l.trim().slice(0, 500) } : null;
          }
          if (l && typeof l === "object" && isSafeHttpUrl(l.url)) {
            return {
              title: String(l.title || l.label || "").trim().slice(0, 40),
              url: String(l.url).trim().slice(0, 500),
            };
          }
          return null;
        })
        .filter(Boolean);
    }

    const rawUserAvatar =
      typeof filteredBody.avatar === "string" ? filteredBody.avatar.trim() : "";
    const isLegacySvgUserAvatar = /^data:image\/svg\+xml\b/i.test(rawUserAvatar);
    if (isLegacySvgUserAvatar) {
      delete filteredBody.avatar;
    }
    const avatarIsDataImg =
      typeof filteredBody.avatar === "string" &&
      filteredBody.avatar.trim().toLowerCase().startsWith("data:image/");
    if (
      filteredBody.firstName ||
      filteredBody.lastName ||
      filteredBody.about ||
      avatarIsDataImg ||
      (Array.isArray(filteredBody.links) && filteredBody.links.length > 0)
    ) {
      const linkTexts = Array.isArray(filteredBody.links)
        ? filteredBody.links.flatMap((l) => [l?.title, l?.url].filter(Boolean))
        : [];
      const profileMod = await enforceContentModeration({
        userId: user._id,
        surface: "user_profile",
        contentType: avatarIsDataImg ? "mixed" : "text",
        text: [filteredBody.firstName, filteredBody.lastName, filteredBody.about].filter(Boolean).join(" "),
        extraTexts: linkTexts,
        media: avatarIsDataImg ? filteredBody.avatar : "",
        skipBurstCheck: true,
      });
      if (!profileMod.allowed) {
        return res.status(400).json({
          status: "error",
          code: "CONTENT_BLOCKED",
          category: profileMod.category,
          message: profileMod.reason,
        });
      }
    }

    const updated_user = await User.findByIdAndUpdate(user._id, filteredBody, {
      returnDocument: "after",
      runValidators: true,
      validateModifiedOnly: true,
    });

    const io = req.app?.get("io");
    if (io && updated_user) {
      const viewerIds = [
        ...(updated_user.friends || []).map(String),
        ...collectAudienceMemberIds(updated_user),
      ];
      emitProfileRefreshToViewers(io, updated_user, viewerIds);
    }

    res.status(200).json({
      status: "success",
      data: updated_user,
      message: "Profile Updated successfully!",
    });
  } catch (err) {
    console.error("updateMe error:", err);
    return next(err);
  }
};

const inFlightConversationFetches = new Map();

const fetchDirectConversationsForUser = async (currentUserId) => {
  if (!currentUserId || !mongoose.Types.ObjectId.isValid(currentUserId)) {
    return [];
  }

  const uidStr = currentUserId.toString();
  if (inFlightConversationFetches.has(uidStr)) {
    return inFlightConversationFetches.get(uidStr);
  }

  const promise = (async () => {
    await syncUnloggedCallsToChat({ userId: uidStr });

    const existing_conversations = await OneToOneMessage.find(
      { participants: { $all: [uidStr] } },
      { messages: { $slice: -30 } }
    )
      .populate(
        "participants",
        `firstName lastName _id status lastSeen avatar about links privacy friends blocked_users ${AUDIENCE_USER_SELECT}`
      )
      .lean();

    // Enforce audience profile overrides + privacy.lastSeen / privacy.profilePhoto / privacy.about & stop exposing emails
    const sanitizeParticipant = (p) =>
      sanitizeParticipantForViewer(p, uidStr, { respectPrivacy: true });

    // Filter out messages that were deleted for this user
    return existing_conversations
      .map((convObj) => {
        const safeParticipants = Array.isArray(convObj.participants)
          ? convObj.participants.map(sanitizeParticipant)
          : [];
        const allMsgs = Array.isArray(convObj.messages)
          ? convObj.messages
              .filter((msg) => {
                if (msg.deleted_for && Array.isArray(msg.deleted_for)) {
                  return !msg.deleted_for.some(
                    (uid) => (uid?._id || uid)?.toString() === uidStr
                  );
                }
                return true;
              })
              .map(decryptMessageForClient)
          : [];

        const lastMessage =
          allMsgs.length > 0 ? allMsgs[allMsgs.length - 1] : null;
        const unreadCount = allMsgs.filter(
          (m) =>
            (m.to?._id || m.to)?.toString() === uidStr &&
            !m.seen &&
            m.status !== "seen"
        ).length;

        // Preserve file on the latest message for instant chat list thumbnail preview,
        // but strip heavy file payloads on older historical messages in the sidebar list.
        const trimmedMsgs = allMsgs.slice(-15).map((m, idx, arr) => {
          if (idx === arr.length - 1) return m;
          const { file, ...rest } = m;
          return rest;
        });

        return {
          ...convObj,
          participants: safeParticipants,
          last_message: lastMessage,
          unread_count: unreadCount,
          messages: trimmedMsgs,
        };
      })
      .filter((conv) => {
        // If user deleted this chat and there are no messages left for this user, do not show in sidebar
        const isChatDeletedForUser =
          conv.deleted_for &&
          Array.isArray(conv.deleted_for) &&
          conv.deleted_for.some(
            (uid) => (uid?._id || uid)?.toString() === uidStr
          );
        if (
          isChatDeletedForUser &&
          (!conv.messages || conv.messages.length === 0)
        ) {
          return false;
        }
        return true;
      });
  })();

  inFlightConversationFetches.set(uidStr, promise);
  try {
    return await promise;
  } finally {
    inFlightConversationFetches.delete(uidStr);
  }
};

exports.fetchDirectConversationsForUser = fetchDirectConversationsForUser;

exports.getDirectConversations = async (req, res, next) => {
  try {
    const conversations = await fetchDirectConversationsForUser(req.user._id);
    res.status(200).json({
      status: "success",
      data: conversations,
    });
  } catch (err) {
    console.error("getDirectConversations error:", err);
    return next(err);
  }
};

exports.getUsers = async (req, res, next) => {
  try {
    const uid = req.user._id;
    const friendIds = Array.isArray(req.user.friends) ? req.user.friends : [];
    const myBlocked = Array.isArray(req.user.blocked_users) ? req.user.blocked_users : [];
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 200));

    const [blockedMeUsers, pendingRequests] = await Promise.all([
      User.find({ blocked_users: uid }).select("_id").lean(),
      FriendRequest.find({
        $or: [{ sender: uid }, { recipient: uid }],
      })
        .select("sender recipient")
        .lean(),
    ]);

    const pendingExclude = [];
    pendingRequests.forEach((r) => {
      if (String(r.sender) !== String(uid)) pendingExclude.push(r.sender);
      if (String(r.recipient) !== String(uid)) pendingExclude.push(r.recipient);
    });

    const excludeIds = [
      ...friendIds,
      ...myBlocked,
      ...blockedMeUsers.map((u) => u._id),
      ...pendingExclude,
      uid,
    ];

    const remaining_users = await User.find(
      buildDiscoverableUserQuery({
        _id: { $nin: excludeIds },
      })
    )
      .select(`firstName lastName _id status avatar privacy friends ${AUDIENCE_USER_SELECT}`)
      .limit(limit)
      .lean();

    const safeUsers = remaining_users.map((u) => {
      const resolved = resolveProfileForViewer(u, uid, { respectPrivacy: true });
      return {
        _id: resolved._id,
        firstName: resolved.firstName,
        lastName: resolved.lastName,
        status: resolved.status,
        avatar: resolved.avatar,
      };
    });

    res.status(200).json({
      status: "success",
      data: safeUsers,
      message: "Users found Successfully!",
    });
  } catch (err) {
    console.error("getUsers error:", err);
    res.status(500).json({
      status: "error",
      message: "Failed to load users",
    });
  }
};

exports.getAllVerifiedUsers = async (req, res, next) => {
  try {
    const uid = req.user._id;
    const friendIds = Array.isArray(req.user.friends) ? req.user.friends : [];
    const myBlocked = Array.isArray(req.user.blocked_users) ? req.user.blocked_users : [];
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 200));

    const blockedMeUsers = await User.find({ blocked_users: uid }).select("_id").lean();
    const excludeIds = [
      ...friendIds,
      ...myBlocked,
      ...blockedMeUsers.map((u) => u._id),
      uid,
    ];

    const users = await User.find(
      buildDiscoverableUserQuery({
        _id: { $nin: excludeIds },
      })
    )
      .select(`firstName lastName _id status avatar privacy friends ${AUDIENCE_USER_SELECT}`)
      .limit(limit)
      .lean();

    const safeUsers = users.map((u) => {
      const resolved = resolveProfileForViewer(u, uid, { respectPrivacy: true });
      return {
        _id: resolved._id,
        firstName: resolved.firstName,
        lastName: resolved.lastName,
        status: resolved.status,
        avatar: resolved.avatar,
      };
    });

    res.status(200).json({
      status: "success",
      data: safeUsers,
      message: "Users found successfully",
    });
  } catch (err) {
    console.error("getAllVerifiedUsers error:", err);
    res.status(500).json({
      status: "error",
      message: "Failed to load users",
    });
  }
};

exports.getRequests = async (req, res, next) => {
  try {
    const uid = req.user._id;
    const myBlockedSet = new Set((req.user.blocked_users || []).map(String));
    const friendSet = new Set((req.user.friends || []).map(String));

    const requests = await FriendRequest.find({ recipient: uid })
      .populate(
        "sender",
        `_id firstName lastName status avatar verified blocked_users privacy friends ${AUDIENCE_USER_SELECT}`
      )
      .lean();

    const safeRequests = requests
      .filter((r) => {
        if (!r.sender || !r.sender.verified) return false;
        const sid = String(r.sender._id);
        if (myBlockedSet.has(sid) || friendSet.has(sid)) return false;
        if ((r.sender.blocked_users || []).some((b) => String(b) === String(uid))) return false;
        return true;
      })
      .map((r) => {
        const resolved = resolveProfileForViewer(r.sender, uid, { respectPrivacy: true });
        return {
          _id: r._id,
          sender: {
            _id: resolved._id,
            firstName: resolved.firstName,
            lastName: resolved.lastName,
            status: resolved.status,
            avatar: resolved.avatar,
          },
          recipient: r.recipient,
          createdAt: r.createdAt,
        };
      });

    res.status(200).json({
      status: "success",
      data: safeRequests,
      message: "Friend request Found Successfully",
    });
  } catch (err) {
    console.error("getRequests error:", err);
    res.status(500).json({
      status: "error",
      message: "Failed to load requests",
    });
  }
};

exports.getfriends = async (req, res, next) => {
  try {
    const myBlockedSet = new Set((req.user.blocked_users || []).map(String));
    const this_user = await User.findById(req.user._id)
      .select("friends")
      .populate(
        "friends",
        `_id firstName lastName status avatar privacy friends blocked_users ${AUDIENCE_USER_SELECT}`
      )
      .lean();

    const safeFriends = (this_user?.friends || [])
      .filter((f) => {
        if (!f) return false;
        if (myBlockedSet.has(String(f._id))) return false;
        if ((f.blocked_users || []).some((b) => String(b) === String(req.user._id))) return false;
        return true;
      })
      .map((f) => {
        const resolved = resolveProfileForViewer(f, req.user._id, { respectPrivacy: true });
        return {
          _id: resolved._id,
          firstName: resolved.firstName,
          lastName: resolved.lastName,
          status: resolved.status,
          avatar: resolved.avatar,
        };
      });

    res.status(200).json({
      status: "success",
      data: safeFriends,
      message: "Friends found successfully",
    });
  } catch (err) {
    console.error("getfriends error:", err);
    res.status(500).json({
      status: "error",
      message: "Failed to load friends",
    });
  }
};

// ---------------- CALL CONTROLLERS ----------------

async function initiateCall(req, res, callType) {
  const isVideo = callType === "video";
  const CallModel = isVideo ? VideoCall : AudioCall;

  const from = req.user?._id;
  if (!from) {
    return res.status(401).json({
      status: "error",
      message: "Authentication required",
    });
  }

  const fromIdStr = from.toString();
  const rawTo = req.body?.id || req.body?.to || req.body?.userId;
  const toIdInput = extractIdString(rawTo);

  if (!toIdInput) {
    return res.status(400).json({
      status: "error",
      message: "Recipient ID is required",
    });
  }

  if (!mongoose.Types.ObjectId.isValid(toIdInput)) {
    return res.status(400).json({
      status: "error",
      message: "Invalid recipient ID",
    });
  }

  const [from_user, resolved] = await Promise.all([
    User.findById(fromIdStr)
      .select(`_id firstName lastName avatar status blocked_users privacy friends ${AUDIENCE_USER_SELECT}`)
      .lean(),
    resolveCallRecipient(fromIdStr, toIdInput),
  ]);

  const { targetTo, toUser: to_user } = resolved;

  if (!from_user) {
    return res.status(401).json({
      status: "error",
      message: "Caller account not found",
    });
  }

  if (!to_user || !targetTo) {
    return res.status(404).json({
      status: "error",
      message: "Recipient user not found",
    });
  }

  if (targetTo.toString() === fromIdStr) {
    return res.status(400).json({
      status: "error",
      message: "Cannot place a call to yourself",
    });
  }

  if (hasBlockBetweenUsers(to_user, from_user) || hasBlockBetweenUsers(to_user, req.user)) {
    return res.status(403).json({
      status: "error",
      message: "Unable to place call: User is blocked",
    });
  }

  const newCall = await CallModel.create({
    participants: [from, targetTo],
    from,
    to: targetTo,
    status: "Ongoing",
  });

  const roomID = newCall._id.toString();
  const safeFromUserForRecipient = pickSafeUser(resolveProfileForViewer(from_user, targetTo));
  const safeFromUserSelf = pickSafeUser(from_user);
  const safeToUserForCaller = pickSafeUser(resolveProfileForViewer(to_user, fromIdStr));

  // Proactively notify recipient immediately via Socket.IO + FCM Push
  const io = req.app?.get("io");
  dispatchIncomingCallNotification({
    io,
    callType,
    roomID,
    fromUserId: fromIdStr,
    toUserId: targetTo,
    fromUser: from_user,
    toUser: to_user,
  }).catch((err) =>
    console.warn(`Proactive ${callType} call notify warning:`, err?.message || err)
  );

  return res.status(200).json({
    status: "success",
    data: {
      call_id: newCall._id,
      roomID,
      streamID: targetTo.toString(),
      userID: fromIdStr,
      userName:
        `${safeFromUserSelf?.firstName || ""} ${safeFromUserSelf?.lastName || ""}`.trim() ||
        "User",
      from_user: safeFromUserSelf,
      to_user: safeToUserForCaller,
    },
  });
}

exports.startAudioCall = async (req, res, next) => {
  try {
    return await initiateCall(req, res, "audio");
  } catch (err) {
    console.error("startAudioCall error:", err);
    return res.status(500).json({
      status: "error",
      message: err?.message || "Failed to initiate voice call",
    });
  }
};

exports.startVideoCall = async (req, res, next) => {
  try {
    return await initiateCall(req, res, "video");
  } catch (err) {
    console.error("startVideoCall error:", err);
    return res.status(500).json({
      status: "error",
      message: err?.message || "Failed to initiate video call",
    });
  }
};

exports.declineCall = async (req, res, next) => {
  try {
    const currentUserId = req.user?._id?.toString();
    const roomID = extractIdString(req.body?.room_id || req.body?.roomID || req.body?.call_id);
    const callType = req.body?.call_type === "video" || req.body?.callType === "video" ? "video" : "audio";

    if (!roomID || !mongoose.Types.ObjectId.isValid(roomID)) {
      return res.status(400).json({ status: "error", message: "Valid roomID is required" });
    }

    const CallModel = callType === "video" ? VideoCall : AudioCall;
    const deniedEvent = callType === "video" ? "video_call_denied" : "audio_call_denied";

    const io = req.app?.get("io");
    const existingCall = await CallModel.findById(roomID).select("participants from to").lean();
    if (!existingCall) {
      return res.status(404).json({ status: "error", message: "Call not found" });
    }
    const isParticipant =
      String(existingCall.from) === currentUserId ||
      String(existingCall.to) === currentUserId ||
      (existingCall.participants || []).some((p) => String(p) === currentUserId);
    if (!isParticipant) {
      return res.status(403).json({ status: "error", message: "Not authorized for this call" });
    }

    let call = await CallModel.findOneAndUpdate(
      { _id: roomID, status: { $ne: "Ended" }, verdict: "Accepted" },
      { $set: { status: "Ended", endedAt: Date.now() } },
      { returnDocument: "after" }
    ).lean();

    if (!call) {
      call = await CallModel.findOneAndUpdate(
        { _id: roomID, status: { $ne: "Ended" } },
        {
          $set: {
            verdict: "Denied",
            status: "Ended",
            endedAt: Date.now(),
          },
        },
        { returnDocument: "after" }
      ).lean();
    }

    if (!call) {
      call = await CallModel.findById(roomID).lean();
    }

    if (call && !call.chatLogged) {
      await recordCallHistoryToChat({ io, callDoc: call, callType });
    }

    const payload = {
      roomID,
      call_id: roomID,
      from: currentUserId,
      to: existingCall.from?.toString(),
      streamID: existingCall.from?.toString(),
    };

    if (io && roomID) {
      io.to(`call_${roomID}`).emit(deniedEvent, payload);
    }

    // Derive recipients strictly from call DB record — never trust req.body.caller_id
    const participantIds = new Set();
    if (Array.isArray(existingCall.participants)) {
      existingCall.participants.forEach((p) => {
        if (p) participantIds.add(p.toString());
      });
    }
    if (existingCall.from) participantIds.add(existingCall.from.toString());
    if (existingCall.to) participantIds.add(existingCall.to.toString());

    for (const pid of participantIds) {
      if (io) {
        await emitToUser(io, pid, deniedEvent, payload);
      }
    }

    return res.status(200).json({
      status: "success",
      message: "Call declined",
    });
  } catch (err) {
    console.error("declineCall error:", err);
    return next(err);
  }
};

exports.generateZegoToken = async (req, res, next) => {
  try {
    const rawAppId = String(process.env.ZEGO_APP_ID || "").trim();
    const serverSecret = String(process.env.ZEGO_SERVER_SECRET || "").trim();

    if (!/^\d+$/.test(rawAppId) || !serverSecret) {
      return res.status(500).json({
        status: "error",
        message: "Calling service is temporarily unconfigured",
      });
    }
    const appId = Number(rawAppId);
    const effectiveTimeInSeconds = 1800; // 30 minutes
    const rawRoomId = typeof req.body?.room_id === "string" ? req.body.room_id.trim() : "";
    const payload =
      rawRoomId && /^[a-zA-Z0-9_-]{1,64}$/.test(rawRoomId)
        ? JSON.stringify({
            room_id: rawRoomId,
            privilege: { 1: 1, 2: 1 },
            stream_id_list: null,
          })
        : "";

    const userIdentifier = req.user._id.toString();
    const token = generateToken04(
      appId,
      userIdentifier,
      serverSecret,
      effectiveTimeInSeconds,
      payload
    );

    res.status(200).json({
      status: "success",
      token,
    });
  } catch (err) {
    console.error("generateZegoToken error:", err);
    return next(err);
  }
};

exports.getTurnCredentials = async (req, res, next) => {
  try {
    const turnServers = [];
    if (process.env.TURN_URL && process.env.TURN_SECRET) {
      // Short-lived time-limited HMAC-SHA1 coturn REST API credentials (expires in 1 hour)
      const ttlSec = 3600;
      const expiry = Math.floor(Date.now() / 1000) + ttlSec;
      const username = `${expiry}:${req.user._id.toString()}`;
      const credential = require("crypto")
        .createHmac("sha1", process.env.TURN_SECRET.trim())
        .update(username)
        .digest("base64");
      turnServers.push({
        urls: process.env.TURN_URL.split(",").map((u) => u.trim()).filter(Boolean),
        username,
        credential,
      });
    } else if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_PASSWORD) {
      turnServers.push({
        urls: process.env.TURN_URL.split(",").map((u) => u.trim()).filter(Boolean),
        username: process.env.TURN_USERNAME,
        credential: process.env.TURN_PASSWORD,
      });
    }

    return res.status(200).json({
      status: "success",
      iceServers: turnServers,
    });
  } catch (err) {
    return res.status(500).json({
      status: "error",
      message: "Failed to fetch TURN credentials",
    });
  }
};

exports.getCallLogs = async (req, res, next) => {
  try {
    const user_id = req.user._id;
    const callFilter = {
      $or: [
        { participants: { $all: [user_id] } },
        { from: user_id },
        { to: user_id },
      ],
    };

    const [audio_calls, video_calls] = await Promise.all([
      AudioCall.find(callFilter)
        .populate("from to", `firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
        .sort({ startedAt: -1 })
        .limit(150)
        .lean(),
      VideoCall.find(callFilter)
        .populate("from to", `firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
        .sort({ startedAt: -1 })
        .limit(150)
        .lean(),
    ]);

    const normalizeCallLog = (c, callType) => {
      const startedMs = c?.startedAt ? new Date(c.startedAt).getTime() : 0;
      const isStaleOngoing =
        c?.status === "Ongoing" &&
        !c?.verdict &&
        startedMs > 0 &&
        Date.now() - startedMs > 45000;
      const normalized = isStaleOngoing
        ? {
            ...c,
            status: "Ended",
            verdict: "Missed",
            endedAt: c.endedAt || new Date(startedMs + 40000),
          }
        : c;
      const safeFrom = normalized.from
        ? pickSafeUser(resolveProfileForViewer(normalized.from, user_id, { respectPrivacy: true }))
        : normalized.from;
      const safeTo = normalized.to
        ? pickSafeUser(resolveProfileForViewer(normalized.to, user_id, { respectPrivacy: true }))
        : normalized.to;
      return {
        ...normalized,
        from: safeFrom,
        to: safeTo,
        callType,
        duration: computeCallDurationSeconds(normalized),
      };
    };

    const normalizedAudio = audio_calls.map((c) => normalizeCallLog(c, "audio"));
    const normalizedVideo = video_calls.map((c) => normalizeCallLog(c, "video"));

    const call_logs = [...normalizedAudio, ...normalizedVideo].sort(
      (a, b) => new Date(b.startedAt) - new Date(a.startedAt)
    );

    res.status(200).json({
      status: "success",
      data: call_logs,
    });
  } catch (err) {
    console.error("getCallLogs error:", err);
    return next(err);
  }
};

exports.getChatCallHistory = async (req, res, next) => {
  try {
    const currentUserId = req.user?._id?.toString();
    const targetCandidate = extractIdString(
      req.params?.id || req.query?.conversationId || req.query?.userId
    );

    if (!currentUserId || !targetCandidate || !mongoose.Types.ObjectId.isValid(targetCandidate)) {
      return res.status(400).json({
        status: "error",
        message: "Valid conversation or user ID is required",
      });
    }

    const { targetTo, toUser } = await resolveCallRecipient(
      currentUserId,
      targetCandidate
    );

    if (!targetTo || !mongoose.Types.ObjectId.isValid(targetTo)) {
      return res.status(200).json({
        status: "success",
        data: [],
        otherUser: null,
      });
    }

    await syncUnloggedCallsToChat({
      userId: currentUserId,
      otherUserId: targetTo.toString(),
    });

    const currentObjId = new mongoose.Types.ObjectId(currentUserId);
    const otherObjId = new mongoose.Types.ObjectId(targetTo);
    const pairFilter = {
      $or: [
        { participants: { $all: [currentObjId, otherObjId] } },
        { from: currentObjId, to: otherObjId },
        { from: otherObjId, to: currentObjId },
      ],
    };

    const [audioCalls, videoCalls] = await Promise.all([
      AudioCall.find(pairFilter)
        .populate("from to", `firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
        .sort({ startedAt: -1 })
        .limit(100)
        .lean(),
      VideoCall.find(pairFilter)
        .populate("from to", `firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
        .sort({ startedAt: -1 })
        .limit(100)
        .lean(),
    ]);

    const resolveCallDoc = (c, callType) => ({
      ...c,
      from: c.from ? pickSafeUser(resolveProfileForViewer(c.from, currentUserId, { respectPrivacy: true })) : c.from,
      to: c.to ? pickSafeUser(resolveProfileForViewer(c.to, currentUserId, { respectPrivacy: true })) : c.to,
      callType,
      duration: computeCallDurationSeconds(c),
    });

    const history = [
      ...audioCalls.map((c) => resolveCallDoc(c, "audio")),
      ...videoCalls.map((c) => resolveCallDoc(c, "video")),
    ].sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));

    return res.status(200).json({
      status: "success",
      data: history,
      otherUser: toUser
        ? pickSafeUser(resolveProfileForViewer(toUser, currentUserId, { respectPrivacy: true }))
        : null,
    });
  } catch (err) {
    console.error("getChatCallHistory error:", err);
    return next(err);
  }
};

exports.blockUser = async (req, res, next) => {
  try {
    const { userId } = req.body;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ status: "error", message: "Valid userId is required" });
    }
    const currentUserId = req.user._id;
    if (currentUserId.toString() === userId.toString()) {
      return res.status(400).json({ status: "error", message: "Cannot block yourself" });
    }
    await Promise.all([
      User.findByIdAndUpdate(currentUserId, {
        $addToSet: { blocked_users: userId },
        $pull: { friends: userId },
      }),
      User.findByIdAndUpdate(userId, {
        $pull: { friends: currentUserId },
      }),
      FriendRequest.deleteMany({
        $or: [
          { sender: currentUserId, recipient: userId },
          { sender: userId, recipient: currentUserId },
        ],
      }),
    ]);
    res.status(200).json({ status: "success", message: "User blocked successfully" });
  } catch (err) {
    console.error("blockUser error:", err);
    return next(err);
  }
};

exports.unblockUser = async (req, res, next) => {
  try {
    const { userId } = req.body;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ status: "error", message: "Valid userId is required" });
    }
    await User.findByIdAndUpdate(req.user._id, {
      $pull: { blocked_users: userId },
    });
    res.status(200).json({ status: "success", message: "User unblocked successfully" });
  } catch (err) {
    console.error("unblockUser error:", err);
    return next(err);
  }
};

exports.removeFriend = async (req, res, next) => {
  try {
    const { userId } = req.body;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ status: "error", message: "Valid userId is required" });
    }
    const currentUserId = req.user._id;
    await Promise.all([
      User.findByIdAndUpdate(currentUserId, { $pull: { friends: userId } }),
      User.findByIdAndUpdate(userId, { $pull: { friends: currentUserId } }),
      FriendRequest.deleteMany({
        $or: [
          { sender: currentUserId, recipient: userId },
          { sender: userId, recipient: currentUserId },
        ],
      }),
    ]);
    const io = req.app?.get("io");
    if (io) {
      io.to(String(currentUserId)).to(`user_${currentUserId}`).emit("friend_removed", { user_id: String(userId) });
      io.to(String(userId)).to(`user_${userId}`).emit("friend_removed", { user_id: String(currentUserId) });
    }
    res.status(200).json({ status: "success", message: "Friend removed successfully" });
  } catch (err) {
    console.error("removeFriend error:", err);
    return next(err);
  }
};

exports.rejectFriendRequest = async (req, res, next) => {
  try {
    const { requestId } = req.body;
    if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(400).json({ status: "error", message: "Valid requestId is required" });
    }
    await FriendRequest.findOneAndDelete({ _id: requestId, recipient: req.user._id });
    res.status(200).json({ status: "success", message: "Friend request rejected" });
  } catch (err) {
    console.error("rejectFriendRequest error:", err);
    return next(err);
  }
};

exports.cancelFriendRequest = async (req, res, next) => {
  try {
    const { recipientId } = req.body;
    if (!recipientId || !mongoose.Types.ObjectId.isValid(recipientId)) {
      return res.status(400).json({ status: "error", message: "Valid recipientId is required" });
    }
    await FriendRequest.findOneAndDelete({ sender: req.user._id, recipient: recipientId });
    res.status(200).json({ status: "success", message: "Friend request cancelled" });
  } catch (err) {
    console.error("cancelFriendRequest error:", err);
    return next(err);
  }
};

// ---------------- CHAT STATES (ARCHIVED / PINNED / MUTED) IN MONGODB ----------------

function pruneExpiredMutes(mutedChats) {
  const now = Date.now();
  const raw = Array.isArray(mutedChats) ? mutedChats : [];
  let hadExpired = false;
  const active = raw.filter((entry) => {
    if (!entry || !entry.chatId) {
      hadExpired = true;
      return false;
    }
    if (entry.mutedUntil === "always") return true;
    if (typeof entry.mutedUntil === "number") {
      if (entry.mutedUntil > now) return true;
      hadExpired = true;
      return false;
    }
    return true;
  });
  return { active, hadExpired };
}

function serializeChatStates(userDoc) {
  const { active } = pruneExpiredMutes(userDoc?.mutedChats);
  return {
    archivedChats: Array.isArray(userDoc?.archivedChats)
      ? userDoc.archivedChats.map(String)
      : [],
    pinnedChats: Array.isArray(userDoc?.pinnedChats)
      ? userDoc.pinnedChats.map(String)
      : [],
    mutedChats: active,
  };
}

exports.getChatStates = async (req, res) => {
  try {
    const uid = req.user?._id?.toString();
    const userDoc = await User.findById(uid)
      .select("archivedChats pinnedChats mutedChats")
      .lean();
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }
    const { active, hadExpired } = pruneExpiredMutes(userDoc.mutedChats);
    if (hadExpired) {
      User.findByIdAndUpdate(uid, { mutedChats: active }).catch(() => {});
    }
    res.status(200).json({
      status: "success",
      data: serializeChatStates({ ...userDoc, mutedChats: active }),
    });
  } catch (err) {
    console.error("getChatStates error:", err);
    return next(err);
  }
};

async function toggleUserListChatState(req, res, { fieldName, bodyFlagKey }) {
  const uid = req.user?._id?.toString();
  const chatId = extractIdString(req.body?.chatId || req.body?.conversation_id);
  if (!chatId || !mongoose.Types.ObjectId.isValid(chatId)) {
    return res.status(400).json({ status: "error", message: "Valid chatId is required" });
  }

  const currentUser = await User.findById(uid).select(fieldName).lean();
  if (!currentUser) {
    return res.status(404).json({ status: "error", message: "User not found" });
  }

  const currentlyEnabled = (currentUser[fieldName] || []).map(String).includes(chatId);
  const nextEnabled =
    typeof req.body?.[bodyFlagKey] === "boolean" ? req.body[bodyFlagKey] : !currentlyEnabled;

  const updated = await User.findByIdAndUpdate(
    uid,
    nextEnabled
      ? { $addToSet: { [fieldName]: chatId } }
      : { $pull: { [fieldName]: chatId } },
    { returnDocument: "after" }
  )
    .select("archivedChats pinnedChats mutedChats")
    .lean();

  const states = serializeChatStates(updated);
  const io = req.app?.get("io");
  if (io) {
    emitToUser(io, uid, "chat_states_updated", states).catch(() => {});
  }

  return res.status(200).json({
    status: "success",
    data: { [bodyFlagKey]: nextEnabled, ...states },
  });
}

exports.toggleArchiveChat = async (req, res, next) => {
  try {
    return await toggleUserListChatState(req, res, {
      fieldName: "archivedChats",
      bodyFlagKey: "archived",
    });
  } catch (err) {
    console.error("toggleArchiveChat error:", err);
    return next(err);
  }
};

exports.togglePinChat = async (req, res, next) => {
  try {
    return await toggleUserListChatState(req, res, {
      fieldName: "pinnedChats",
      bodyFlagKey: "pinned",
    });
  } catch (err) {
    console.error("togglePinChat error:", err);
    return next(err);
  }
};

exports.updateMuteChat = async (req, res, next) => {
  try {
    const uid = req.user?._id?.toString();
    const chatId = extractIdString(req.body?.chatId || req.body?.conversation_id);
    if (!chatId || !mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(400).json({ status: "error", message: "Valid chatId is required" });
    }

    const shouldMute = req.body?.muted !== false;
    const rawDuration = req.body?.duration || "always";
    const duration = ["always", "8_hours", "1_week"].includes(rawDuration) ? rawDuration : "always";

    await User.findByIdAndUpdate(uid, {
      $pull: { mutedChats: { chatId } },
    });

    let updated;
    if (shouldMute) {
      let mutedUntil = "always";
      let label = "Always";
      if (duration === "8_hours") {
        mutedUntil = Date.now() + 8 * 60 * 60 * 1000;
        label = "8 Hours";
      } else if (duration === "1_week") {
        mutedUntil = Date.now() + 7 * 24 * 60 * 60 * 1000;
        label = "1 Week";
      }

      updated = await User.findByIdAndUpdate(
        uid,
        {
          $push: {
            mutedChats: {
              chatId,
              mutedUntil,
              duration,
              label,
              mutedAt: Date.now(),
            },
          },
        },
        { returnDocument: "after" }
      )
        .select("archivedChats pinnedChats mutedChats")
        .lean();
    } else {
      updated = await User.findById(uid)
        .select("archivedChats pinnedChats mutedChats")
        .lean();
    }

    const states = serializeChatStates(updated);
    const io = req.app?.get("io");
    if (io) {
      emitToUser(io, uid, "chat_states_updated", states).catch(() => {});
    }

    res.status(200).json({
      status: "success",
      data: { isMuted: shouldMute, ...states },
    });
  } catch (err) {
    console.error("updateMuteChat error:", err);
    return next(err);
  }
};

// ---------------- GROUPS IN MONGODB ----------------

function formatGroupForClient(doc) {
  if (!doc) return null;
  const id = doc._id?.toString();
  const memberNames = Array.isArray(doc.memberNames) ? doc.memberNames : [];
  const msg =
    doc.lastMessage ||
    (memberNames.length > 0 ? `Members: ${memberNames.join(", ")}` : "Group created");
  const ts = doc.updatedAt || doc.createdAt || new Date();
  return {
    _id: id,
    id,
    name: doc.name,
    description: doc.description || "",
    img: doc.avatar || "",
    avatar: doc.avatar || "",
    msg,
    members: Array.isArray(doc.members) ? doc.members.map((m) => (m?._id || m).toString()) : [],
    admins: Array.isArray(doc.admins) ? doc.admins.map((a) => (a?._id || a).toString()) : [],
    memberNames,
    createdBy: doc.createdBy?._id?.toString?.() || doc.createdBy?.toString?.() || "",
    onlyAdminsCanMessage: Boolean(doc.onlyAdminsCanMessage),
    disappearingTimer: doc.disappearingTimer || "Off",
    lastMessageAt: doc.lastMessageAt || ts,
    time: new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
    unread: 0,
    pinned: false,
    online: true,
    isGroup: true,
  };
}

exports.getGroups = async (req, res, next) => {
  try {
    const uid = req.user?._id;
    const groups = await Group.find({
      $or: [{ createdBy: uid }, { members: uid }],
    })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .lean();

    res.status(200).json({
      status: "success",
      data: groups.map(formatGroupForClient),
    });
  } catch (err) {
    console.error("getGroups error:", err);
    return next(err);
  }
};

exports.createGroup = async (req, res, next) => {
  try {
    const uid = req.user?._id;
    const uidStr = uid?.toString();
    const name = String(req.body?.name || req.body?.title || "").trim();

    if (!name) {
      return res.status(400).json({ status: "error", message: "Group title is required" });
    }
    if (name.length > 64) {
      return res.status(400).json({ status: "error", message: "Group title cannot exceed 64 characters" });
    }

    // Ignore legacy/default SVG data-URL placeholders so clients sending the default silhouette
    // are never stored, blocked as unsafe_media, or struck by moderation.
    const rawGroupAvatar =
      typeof req.body?.avatar === "string" ? req.body.avatar.trim() : "";
    const effectiveGroupAvatar = /^data:image\/svg\+xml\b/i.test(rawGroupAvatar)
      ? ""
      : rawGroupAvatar;
    const grpAvatarIsData = effectiveGroupAvatar.toLowerCase().startsWith("data:image/");
    if (grpAvatarIsData && effectiveGroupAvatar.length > 2800000) {
      return res.status(400).json({ status: "error", message: "Group avatar exceeds 2 MB limit." });
    }
    const grpCreateMod = await enforceContentModeration({
      userId: uid,
      surface: "group_profile",
      contentType: grpAvatarIsData ? "mixed" : "text",
      text: name,
      media: grpAvatarIsData ? effectiveGroupAvatar : "",
      skipBurstCheck: true,
    });
    if (!grpCreateMod.allowed) {
      return res.status(400).json({
        status: "error",
        code: "CONTENT_BLOCKED",
        category: grpCreateMod.category,
        message: grpCreateMod.reason,
      });
    }

    const rawMemberIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
    const candidateIds = Array.from(
      new Set(
        rawMemberIds
          .map(extractIdString)
          .filter((mid) => mid && mid !== uidStr && mongoose.Types.ObjectId.isValid(mid))
      )
    ).slice(0, 255);

    const creatorFriendsSet = new Set((req.user?.friends || []).map((f) => String(f?._id || f)));
    const creatorBlockedSet = new Set((req.user?.blocked_users || []).map(String));

    // Only allow adding verified users by explicit ID (never scanning strangers by display name),
    // respecting blocked_users and privacy.groups!
    const memberIdSet = new Set([uidStr]);
    const verifiedMemberNames = [];
    if (candidateIds.length > 0) {
      const candidateUsers = await User.find({
        _id: { $in: candidateIds },
        verified: true,
      })
        .select("_id firstName lastName privacy blocked_users friends")
        .lean();
      candidateUsers.forEach((u) => {
        const cid = String(u._id);
        if (creatorBlockedSet.has(cid)) return;
        if ((u.blocked_users || []).some((b) => String(b) === uidStr)) return;
        const gPriv = u.privacy?.groups || "Everyone";
        if (gPriv === "Nobody") return;
        if (gPriv === "My Contacts") {
          const targetKnowsCreator = (u.friends || []).some((f) => String(f) === uidStr);
          if (!targetKnowsCreator) return;
        }
        memberIdSet.add(cid);
        const fullName = `${u.firstName || ""} ${u.lastName || ""}`.trim();
        if (fullName) verifiedMemberNames.push(fullName);
      });
    }

    const memberNames = Array.from(new Set(verifiedMemberNames));
    let safeAvatar = "";
    if (effectiveGroupAvatar) {
      const av = effectiveGroupAvatar;
      if (isSafeHttpUrl(av) || /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(av)) {
        const storedAv = await storeMediaPayload(av, {
          folder: "trackon/groups",
          resourceType: "image",
          imageOnly: true,
        });
        safeAvatar = storedAv.url;
      }
    }

    const lastMessage =
      memberNames.length > 0 ? `Members: ${memberNames.join(", ")}` : "Group created";

    const created = await Group.create({
      name,
      avatar: safeAvatar,
      createdBy: uid,
      admins: [uid],
      members: Array.from(memberIdSet),
      memberNames,
      lastMessage,
      inviteCode: require("crypto").randomBytes(12).toString("hex"),
      inviteEnabled: true,
      lastMessageAt: new Date(),
    });

    const formatted = formatGroupForClient(created.toObject());
    const io = req.app?.get("io");
    if (io) {
      for (const mid of memberIdSet) {
        emitToUser(io, mid, "groups_updated", { group: formatted }).catch(() => {});
      }
    }

    res.status(201).json({
      status: "success",
      data: formatted,
    });
  } catch (err) {
    console.error("createGroup error:", err);
    return next(err);
  }
};

exports.deleteGroup = async (req, res, next) => {
  try {
    const uid = req.user?._id;
    const uidStr = uid?.toString();
    const groupId = extractIdString(req.params?.id || req.body?.groupId);

    if (!groupId || !mongoose.Types.ObjectId.isValid(groupId)) {
      return res.status(400).json({ status: "error", message: "Valid group ID is required" });
    }

    const group = await Group.findById(groupId);
    if (!group) {
      return res.status(404).json({ status: "error", message: "Group not found" });
    }

    const isCreator = group.createdBy?.toString() === uidStr;
    const isMember =
      isCreator || (group.members || []).some((m) => m?.toString() === uidStr);
    if (!isMember) {
      return res.status(403).json({ status: "error", message: "Not authorized to delete this group" });
    }

    const notifyMemberIds = (group.members || []).map((m) => m.toString());
    if (isCreator) {
      await Promise.all([
        Group.findByIdAndDelete(groupId),
        GroupMessage.deleteMany({ group: groupId }),
        ScheduledMessage.deleteMany({ groupId }),
        User.updateMany(
          { _id: { $in: notifyMemberIds } },
          {
            $pull: {
              archivedChats: groupId,
              pinnedChats: groupId,
              mutedChats: { chatId: groupId },
            },
          }
        ).catch(() => {}),
      ]);
    } else {
      const updatedGrp = await Group.findByIdAndUpdate(
        groupId,
        { $pull: { members: uid, admins: uid } },
        { returnDocument: "after" }
      ).select("members").lean();
      if (updatedGrp) {
        const rem = await User.find({ _id: { $in: updatedGrp.members || [] } }).select("firstName lastName").lean();
        await Group.updateOne(
          { _id: groupId },
          { $set: { memberNames: rem.map((u) => `${u.firstName || ""} ${u.lastName || ""}`.trim()).filter(Boolean) } }
        ).catch(() => {});
      }
      await User.findByIdAndUpdate(uidStr, {
        $pull: {
          archivedChats: groupId,
          pinnedChats: groupId,
          mutedChats: { chatId: groupId },
        },
      }).catch(() => {});
    }

    const io = req.app?.get("io");
    if (io) {
      if (isCreator) {
        for (const mid of notifyMemberIds) {
          io.in(mid).socketsLeave(`group_${groupId}`);
          io.in(`user_${mid}`).socketsLeave(`group_${groupId}`);
          emitToUser(io, mid, "groups_updated", { deletedId: groupId }).catch(() => {});
        }
      } else {
        io.in(uidStr).socketsLeave(`group_${groupId}`);
        io.in(`user_${uidStr}`).socketsLeave(`group_${groupId}`);
        emitToUser(io, uidStr, "groups_updated", { deletedId: groupId }).catch(() => {});
        const updated = await Group.findById(groupId).lean();
        if (updated) {
          delete updated.inviteCode;
          io.to(`group_${groupId}`).emit("group_updated", updated);
        }
      }
    }

    res.status(200).json({
      status: "success",
      message: "Group removed",
    });
  } catch (err) {
    console.error("deleteGroup error:", err);
    return next(err);
  }
};

// ---------------- AUDIENCE PROFILES (OPTIONAL: FAMILY / FRIENDS / BOSS / TEACHER / CUSTOM) ----------------

const validateAvatarField = (rawAvatar) => {
  const av = String(rawAvatar || "").trim();
  if (!av) return { ok: true, value: "" };
  if (!isSafeHttpUrl(av) && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(av)) {
    return { ok: false, message: "Invalid avatar format" };
  }
  if (av.length > 2 * 1024 * 1024) {
    return { ok: false, message: "Avatar image is too large (max 2MB)" };
  }
  return { ok: true, value: av };
};

const validateAudienceLinks = (rawLinks) => {
  if (!Array.isArray(rawLinks)) {
    return { ok: false, message: "Links must be an array" };
  }
  const cleaned = rawLinks
    .slice(0, MAX_LINKS_PER_CIRCLE)
    .map((l) => {
      if (typeof l === "string") {
        return isSafeHttpUrl(l) ? { title: "", url: l.trim().slice(0, 500) } : null;
      }
      if (l && typeof l === "object" && isSafeHttpUrl(l.url)) {
        return {
          title: String(l.title || l.label || "").trim().slice(0, 40),
          url: String(l.url).trim().slice(0, 500),
        };
      }
      return null;
    })
    .filter(Boolean);
  return { ok: true, value: cleaned };
};

const ensureOwnerCirclesArray = (userDoc) => {
  const current = Array.isArray(userDoc.audienceProfiles)
    ? userDoc.audienceProfiles.map((c) => (typeof c.toObject === "function" ? c.toObject() : { ...c }))
    : [];
  const existingKeys = new Set(current.map((c) => String(c.key)));
  for (const def of DEFAULT_AUDIENCE_CIRCLES) {
    if (!existingKeys.has(def.key)) {
      current.push({
        key: def.key,
        label: def.label,
        enabled: false,
        firstName: "",
        lastName: "",
        about: "",
        avatar: "",
        useCustomAvatar: false,
        useCustomLinks: false,
        links: [],
        memberIds: [],
        updatedAt: new Date(),
      });
    }
  }
  return current;
};

exports.getAudienceProfiles = async (req, res, next) => {
  try {
    const userDoc = await User.findById(req.user._id)
      .select(`firstName lastName about avatar links ${AUDIENCE_USER_SELECT}`)
      .lean();
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }
    return res.status(200).json({
      status: "success",
      data: buildOwnerAudiencePayload(userDoc),
    });
  } catch (err) {
    console.error("getAudienceProfiles error:", err);
    return next(err);
  }
};

exports.toggleAudienceProfiles = async (req, res, next) => {
  try {
    const userDoc = await User.findById(req.user._id).select(
      `firstName lastName about avatar links privacy friends ${AUDIENCE_USER_SELECT}`
    );
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }

    const nextEnabled =
      typeof req.body?.enabled === "boolean"
        ? req.body.enabled
        : !Boolean(userDoc.audienceProfilesEnabled);

    const affectedViewerIds = collectAudienceMemberIds(userDoc);
    userDoc.audienceProfilesEnabled = nextEnabled;
    await userDoc.save({ validateModifiedOnly: true });

    const io = req.app?.get("io");
    if (io && affectedViewerIds.length > 0) {
      emitProfileRefreshToViewers(io, userDoc, affectedViewerIds);
    }

    return res.status(200).json({
      status: "success",
      message: nextEnabled
        ? "Audience profiles enabled"
        : "Audience profiles disabled — everyone sees your normal profile",
      data: buildOwnerAudiencePayload(userDoc),
    });
  } catch (err) {
    console.error("toggleAudienceProfiles error:", err);
    return next(err);
  }
};

exports.upsertAudienceProfileCircle = async (req, res, next) => {
  try {
    const ownerIdStr = req.user._id.toString();
    const rawKey = String(req.params.key || req.body?.key || "").trim().toLowerCase();
    const isNewCustom = rawKey === "new" || !rawKey;
    const labelInput = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 40) : "";

    let key = isNewCustom ? slugifyCircleKey(labelInput) : rawKey;
    if (!/^[a-z0-9_-]{2,32}$/.test(key)) {
      return res.status(400).json({
        status: "error",
        message: "Invalid group key (use letters, numbers, hyphens, or underscores)",
      });
    }

    const userDoc = await User.findById(req.user._id).select(
      `firstName lastName about avatar links privacy friends ${AUDIENCE_USER_SELECT}`
    );
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }

    const circles = ensureOwnerCirclesArray(userDoc);
    if (isNewCustom) {
      const existingKeys = new Set(circles.map((c) => String(c.key)));
      if (existingKeys.has(key)) {
        key = `${key.slice(0, 26)}_${Date.now().toString(36).slice(-4)}`;
      }
      if (!labelInput) {
        return res.status(400).json({ status: "error", message: "Group name is required" });
      }
      if (circles.length >= MAX_AUDIENCE_CIRCLES) {
        return res.status(400).json({
          status: "error",
          message: `You can have up to ${MAX_AUDIENCE_CIRCLES} audience groups`,
        });
      }
    }

    const existingIdx = circles.findIndex((c) => String(c.key) === key);
    if (existingIdx === -1 && circles.length >= MAX_AUDIENCE_CIRCLES) {
      return res.status(400).json({
        status: "error",
        message: `You can have up to ${MAX_AUDIENCE_CIRCLES} audience groups`,
      });
    }

    const prevCircle = existingIdx >= 0 ? circles[existingIdx] : null;
    const defaultMeta = DEFAULT_AUDIENCE_CIRCLES.find((d) => d.key === key);

    const affectedViewerIds = new Set(
      (prevCircle?.memberIds || []).map((id) => String(id))
    );

    const nextCircle = {
      key,
      label: isDefaultCircleKey(key)
        ? defaultMeta?.label || prevCircle?.label || labelInput || key
        : labelInput || prevCircle?.label || key,
      enabled:
        typeof req.body?.enabled === "boolean"
          ? req.body.enabled
          : Boolean(prevCircle?.enabled),
      firstName:
        typeof req.body?.firstName === "string"
          ? req.body.firstName.trim().slice(0, 50)
          : prevCircle?.firstName || "",
      lastName:
        typeof req.body?.lastName === "string"
          ? req.body.lastName.trim().slice(0, 50)
          : prevCircle?.lastName || "",
      about:
        typeof req.body?.about === "string"
          ? req.body.about.trim().slice(0, 200)
          : prevCircle?.about || "",
      avatar: prevCircle?.avatar || "",
      useCustomAvatar:
        typeof req.body?.useCustomAvatar === "boolean"
          ? req.body.useCustomAvatar
          : Boolean(prevCircle?.useCustomAvatar),
      useCustomLinks:
        typeof req.body?.useCustomLinks === "boolean"
          ? req.body.useCustomLinks
          : Boolean(prevCircle?.useCustomLinks),
      links: Array.isArray(prevCircle?.links) ? prevCircle.links : [],
      memberIds: Array.isArray(prevCircle?.memberIds)
        ? prevCircle.memberIds.map((id) => String(id))
        : [],
      updatedAt: new Date(),
    };

    if (req.body?.avatar !== undefined) {
      const avCheck = validateAvatarField(req.body.avatar);
      if (!avCheck.ok) {
        return res.status(400).json({ status: "error", message: avCheck.message });
      }
      nextCircle.avatar = avCheck.value;
    }

    if (req.body?.links !== undefined) {
      const linksCheck = validateAudienceLinks(req.body.links);
      if (!linksCheck.ok) {
        return res.status(400).json({ status: "error", message: linksCheck.message });
      }
      nextCircle.links = linksCheck.value;
    }

    if (req.body?.memberIds !== undefined) {
      if (!Array.isArray(req.body.memberIds)) {
        return res.status(400).json({ status: "error", message: "memberIds must be an array" });
      }
      const uniqueIds = Array.from(
        new Set(
          req.body.memberIds
            .map(extractIdString)
            .filter((mid) => mid && mid !== ownerIdStr && mongoose.Types.ObjectId.isValid(mid))
        )
      ).slice(0, 200);
      const memberSet = new Set(uniqueIds);
      // Ensure each contact belongs to at most one circle
      for (const other of circles) {
        if (String(other.key) === key) continue;
        const prevOther = Array.isArray(other.memberIds) ? other.memberIds.map(String) : [];
        const filteredOther = prevOther.filter((id) => !memberSet.has(id));
        if (filteredOther.length !== prevOther.length) {
          other.memberIds = filteredOther;
          other.updatedAt = new Date();
        }
      }
      uniqueIds.forEach((id) => affectedViewerIds.add(id));
      nextCircle.memberIds = uniqueIds;
    }

    const circleModTexts = [nextCircle.firstName, nextCircle.lastName, nextCircle.about]
      .concat(
        Array.isArray(nextCircle.links)
          ? nextCircle.links.flatMap((l) => [l?.title, l?.label, l?.url].filter(Boolean))
          : []
      )
      .filter(Boolean);
    if (nextCircle.avatar && /^data:image\/svg\+xml\b/i.test(nextCircle.avatar.trim())) {
      nextCircle.avatar = "";
    }
    const circleImgData =
      nextCircle.avatar && nextCircle.avatar.trim().toLowerCase().startsWith("data:image/")
        ? nextCircle.avatar.trim()
        : "";
    if (circleModTexts.length > 0 || circleImgData) {
      const circleMod = await enforceContentModeration({
        userId: userDoc._id,
        surface: "user_profile",
        contentType: circleImgData ? "mixed" : "text",
        text: circleModTexts.join(" "),
        media: circleImgData,
        skipBurstCheck: true,
      });
      if (!circleMod.allowed) {
        return res.status(400).json({
          status: "error",
          code: "CONTENT_BLOCKED",
          category: circleMod.category,
          message: circleMod.reason,
        });
      }
    }

    if (existingIdx >= 0) {
      circles[existingIdx] = nextCircle;
    } else {
      circles.push(nextCircle);
    }

    userDoc.audienceProfiles = circles;
    userDoc.markModified("audienceProfiles");
    await userDoc.save({ validateModifiedOnly: true });

    const io = req.app?.get("io");
    if (io && affectedViewerIds.size > 0) {
      emitProfileRefreshToViewers(io, userDoc, Array.from(affectedViewerIds));
    }

    return res.status(200).json({
      status: "success",
      message: `${nextCircle.label} profile saved`,
      data: buildOwnerAudiencePayload(userDoc),
    });
  } catch (err) {
    console.error("upsertAudienceProfileCircle error:", err);
    return next(err);
  }
};

exports.deleteAudienceProfileCircle = async (req, res, next) => {
  try {
    const key = String(req.params.key || "").trim().toLowerCase();
    if (!key) {
      return res.status(400).json({ status: "error", message: "Group key is required" });
    }

    const userDoc = await User.findById(req.user._id).select(
      `firstName lastName about avatar links privacy friends ${AUDIENCE_USER_SELECT}`
    );
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }

    const circles = ensureOwnerCirclesArray(userDoc);
    const idx = circles.findIndex((c) => String(c.key) === key);
    if (idx === -1) {
      return res.status(404).json({ status: "error", message: "Audience group not found" });
    }

    const affectedViewerIds = (circles[idx].memberIds || []).map(String);

    if (isDefaultCircleKey(key)) {
      const def = DEFAULT_AUDIENCE_CIRCLES.find((d) => d.key === key);
      circles[idx] = {
        key,
        label: def?.label || key,
        enabled: false,
        firstName: "",
        lastName: "",
        about: "",
        avatar: "",
        useCustomAvatar: false,
        useCustomLinks: false,
        links: [],
        memberIds: [],
        updatedAt: new Date(),
      };
    } else {
      circles.splice(idx, 1);
    }

    userDoc.audienceProfiles = circles;
    userDoc.markModified("audienceProfiles");
    await userDoc.save({ validateModifiedOnly: true });

    const io = req.app?.get("io");
    if (io && affectedViewerIds.length > 0) {
      emitProfileRefreshToViewers(io, userDoc, affectedViewerIds);
    }

    return res.status(200).json({
      status: "success",
      message: isDefaultCircleKey(key)
        ? "Group reset to normal profile"
        : "Audience group deleted",
      data: buildOwnerAudiencePayload(userDoc),
    });
  } catch (err) {
    console.error("deleteAudienceProfileCircle error:", err);
    return next(err);
  }
};

exports.assignContactToAudienceCircle = async (req, res, next) => {
  try {
    const ownerIdStr = req.user._id.toString();
    const targetUserId = extractIdString(req.body?.userId);
    const rawCircleKey = String(req.body?.circleKey || "").trim().toLowerCase();
    const circleKey =
      !rawCircleKey || rawCircleKey === "normal" || rawCircleKey === "none"
        ? ""
        : rawCircleKey;
    const autoEnable = Boolean(req.body?.autoEnable);

    if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId) || targetUserId === ownerIdStr) {
      return res.status(400).json({ status: "error", message: "Valid contact userId is required" });
    }

    const userDoc = await User.findById(req.user._id).select(
      `firstName lastName about avatar links privacy friends ${AUDIENCE_USER_SELECT}`
    );
    if (!userDoc) {
      return res.status(404).json({ status: "error", message: "User not found" });
    }

    const circles = ensureOwnerCirclesArray(userDoc);
    if (circleKey && !circles.some((c) => String(c.key) === circleKey)) {
      return res.status(404).json({ status: "error", message: "Audience group not found" });
    }

    // Remove contact from every circle first so membership is mutually exclusive
    for (const circle of circles) {
      circle.memberIds = (circle.memberIds || [])
        .map(String)
        .filter((id) => id !== targetUserId);
    }

    if (circleKey) {
      const target = circles.find((c) => String(c.key) === circleKey);
      if (target) {
        target.memberIds.push(targetUserId);
        target.updatedAt = new Date();
        if (autoEnable) {
          target.enabled = true;
        }
      }
      if (autoEnable) {
        userDoc.audienceProfilesEnabled = true;
      }
    }

    userDoc.audienceProfiles = circles;
    userDoc.markModified("audienceProfiles");
    await userDoc.save({ validateModifiedOnly: true });

    const io = req.app?.get("io");
    if (io) {
      emitProfileRefreshToViewers(io, userDoc, [targetUserId]);
    }

    return res.status(200).json({
      status: "success",
      message: circleKey
        ? "Contact assigned to audience group"
        : "Contact reset to normal profile",
      data: buildOwnerAudiencePayload(userDoc),
    });
  } catch (err) {
    console.error("assignContactToAudienceCircle error:", err);
    return next(err);
  }
};
