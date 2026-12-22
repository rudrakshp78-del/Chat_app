const mongoose = require("mongoose");
const Status = require("../models/status");
const User = require("../models/user");
const catchAsync = require("../utils/catchAsync");
const { storeMediaPayload } = require("../utils/mediaStorage");

function canViewerSeeStatus(statusDoc, viewerIdStr, authorFriendSet, authorBlockedSet, viewerBlockedSet) {
  const authorIdStr = String(statusDoc.author?._id || statusDoc.author || "");
  if (!viewerIdStr) return false;
  if (authorIdStr === viewerIdStr) return true;
  if (authorBlockedSet.has(viewerIdStr) || viewerBlockedSet.has(authorIdStr)) return false;
  if (!authorFriendSet.has(viewerIdStr)) return false;

  const mode = statusDoc.privacy?.mode || "contacts";
  if (mode === "except") {
    return !(statusDoc.privacy?.excludedIds || []).some((id) => String(id) === viewerIdStr);
  }
  if (mode === "only") {
    return (statusDoc.privacy?.includedIds || []).some((id) => String(id) === viewerIdStr);
  }
  return true;
}

// Create / Post a new status (scoped real-time emit to permitted friends only; no global io.emit!)
exports.createStatus = catchAsync(async (req, res) => {
  const {
    type = "text",
    content = "",
    media = "",
    background = "#00a884",
    fontFamily = "sans-serif",
    duration = 0,
    filter = "none",
    music = null,
    privacy = null,
  } = req.body || {};

  const safeType = ["text", "image", "video", "voice"].includes(type) ? type : "text";
  const cleanContent = typeof content === "string" ? content.trim().slice(0, 1000) : "";

  if (safeType === "text" && !cleanContent) {
    return res.status(400).json({ status: "error", message: "Status text cannot be empty" });
  }
  if (["image", "video", "voice"].includes(safeType) && !media) {
    return res.status(400).json({ status: "error", message: `Please provide media for your ${safeType} status` });
  }

  let storedMedia = "";
  if (media) {
    const resourceType = safeType === "video" || safeType === "voice" ? "video" : "image";
    const stored = await storeMediaPayload(media, {
      folder: "trackon/status",
      resourceType,
      imageOnly: safeType === "image",
    });
    storedMedia = stored.url;
  }

  const effectivePrivacy = privacy || req.user.statusPrivacy || { mode: "contacts", excludedIds: [], includedIds: [] };
  const safePrivacy = {
    mode: ["contacts", "except", "only"].includes(effectivePrivacy.mode) ? effectivePrivacy.mode : "contacts",
    excludedIds: Array.isArray(effectivePrivacy.excludedIds)
      ? effectivePrivacy.excludedIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
      : [],
    includedIds: Array.isArray(effectivePrivacy.includedIds)
      ? effectivePrivacy.includedIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
      : [],
  };

  const newStatus = await Status.create({
    author: req.user._id,
    type: safeType,
    content: cleanContent,
    media: storedMedia,
    background: typeof background === "string" ? background.slice(0, 120) : "#00a884",
    fontFamily: typeof fontFamily === "string" ? fontFamily.slice(0, 80) : "sans-serif",
    duration: Math.max(0, Number(duration) || 0),
    filter: typeof filter === "string" ? filter.slice(0, 80) : "none",
    music: music && typeof music === "object" ? music : undefined,
    privacy: safePrivacy,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });

  await newStatus.populate("author", "_id firstName lastName avatar status");

  // Strip private audience lists before emitting to friends
  const emitPayload = newStatus.toObject();
  delete emitPayload.privacy;

  const io = req.app.get("io");
  if (io) {
    const authorId = String(req.user._id);
    const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
    const blockedSet = new Set((req.user.blocked_users || []).map((b) => String(b?._id || b)));
    const excludedSet = new Set(safePrivacy.excludedIds.map(String));
    const includedSet = new Set(safePrivacy.includedIds.map(String));

    io.to(authorId).to(`user_${authorId}`).emit("new_status", newStatus);
    friendIds.forEach((fid) => {
      if (blockedSet.has(fid)) return;
      if (safePrivacy.mode === "except" && excludedSet.has(fid)) return;
      if (safePrivacy.mode === "only" && !includedSet.has(fid)) return;
      io.to(fid).to(`user_${fid}`).emit("new_status", emitPayload);
    });
  }

  return res.status(201).json({
    status: "success",
    data: newStatus,
    message: "Status posted successfully!",
  });
});

// Get all active statuses (last 24 hours) honoring friends, blocks, and audience privacy
exports.getAllStatuses = catchAsync(async (req, res) => {
  const currentUserId = req.user._id.toString();
  const friendIds = Array.isArray(req.user.friends)
    ? req.user.friends.map((f) => String(f?._id || f))
    : [];
  const viewerBlockedSet = new Set((req.user.blocked_users || []).map((b) => String(b?._id || b)));

  const allowedAuthorIds = [...friendIds.filter((fid) => !viewerBlockedSet.has(fid)), currentUserId];

  const authors = await User.find({ _id: { $in: allowedAuthorIds } })
    .select("_id friends blocked_users")
    .lean();
  const authorMeta = new Map(authors.map((a) => [String(a._id), a]));

  const rawStatuses = await Status.find({
    author: { $in: allowedAuthorIds },
    expiresAt: { $gt: new Date() },
  })
    .populate("author", "_id firstName lastName avatar status")
    .populate("viewers.user", "_id firstName lastName avatar")
    .populate("reactions.user", "_id firstName lastName avatar")
    .sort({ createdAt: 1 });

  const allStatuses = rawStatuses
    .filter((s) => {
      const aid = String(s.author?._id || s.author || "");
      const meta = authorMeta.get(aid);
      const authorFriendSet = new Set((meta?.friends || []).map(String));
      const authorBlockedSet = new Set((meta?.blocked_users || []).map(String));
      return canViewerSeeStatus(s, currentUserId, authorFriendSet, authorBlockedSet, viewerBlockedSet);
    })
    .map((s) => {
      const obj = s.toObject();
      // Never expose another user's excludedIds/includedIds or viewers list
      if (String(obj.author?._id || obj.author) !== currentUserId) {
        delete obj.privacy;
        delete obj.viewers;
      }
      return obj;
    });

  const myStatuses = allStatuses.filter((s) => String(s.author?._id || s.author) === currentUserId);
  const otherUsersMap = new Map();

  allStatuses
    .filter((s) => String(s.author?._id || s.author) !== currentUserId)
    .forEach((statusItem) => {
      const authorId = String(statusItem.author._id);
      if (!otherUsersMap.has(authorId)) {
        otherUsersMap.set(authorId, {
          user: statusItem.author,
          statuses: [],
          latestStatusAt: statusItem.createdAt,
          allViewed: true,
        });
      }
      const group = otherUsersMap.get(authorId);
      group.statuses.push(statusItem);

      const rawDoc = rawStatuses.find((rs) => String(rs._id) === String(statusItem._id));
      const hasViewedThis = (rawDoc?.viewers || []).some(
        (v) => String(v.user?._id || v.user) === currentUserId
      );
      if (!hasViewedThis) group.allViewed = false;
      if (new Date(statusItem.createdAt) > new Date(group.latestStatusAt)) {
        group.latestStatusAt = statusItem.createdAt;
      }
    });

  const otherStatuses = Array.from(otherUsersMap.values()).sort((a, b) => {
    if (a.allViewed !== b.allViewed) return a.allViewed ? 1 : -1;
    return new Date(b.latestStatusAt) - new Date(a.latestStatusAt);
  });

  return res.status(200).json({
    status: "success",
    data: { myStatuses, otherStatuses },
  });
});

// Mark a status as viewed (verifies friendship, block, expiry, privacy; emits ONLY to author!)
exports.viewStatus = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(String(id))) {
    return res.status(400).json({ status: "error", message: "Invalid status ID" });
  }
  const currentUserId = String(req.user._id);

  const statusDoc = await Status.findById(id);
  if (!statusDoc || (statusDoc.expiresAt && statusDoc.expiresAt <= new Date() && !statusDoc.isHighlight)) {
    return res.status(404).json({ status: "error", message: "Status not found or has expired" });
  }

  const authorId = String(statusDoc.author);
  if (authorId === currentUserId) {
    return res.status(200).json({ status: "success", message: "Own status viewed" });
  }

  const author = await User.findById(authorId).select("friends blocked_users").lean();
  const authorFriendSet = new Set((author?.friends || []).map(String));
  const authorBlockedSet = new Set((author?.blocked_users || []).map(String));
  const viewerBlockedSet = new Set((req.user.blocked_users || []).map(String));
  if (!canViewerSeeStatus(statusDoc, currentUserId, authorFriendSet, authorBlockedSet, viewerBlockedSet)) {
    return res.status(403).json({ status: "error", message: "You do not have permission to view this status" });
  }

  const alreadyViewed = statusDoc.viewers.some((v) => String(v.user) === currentUserId);
  if (!alreadyViewed) {
    statusDoc.viewers.push({ user: req.user._id, viewedAt: new Date() });
    await statusDoc.save({ validateModifiedOnly: true });

    const io = req.app.get("io");
    if (io) {
      io.to(authorId).to(`user_${authorId}`).emit("status_viewed", {
        statusId: statusDoc._id,
        viewer: {
          _id: req.user._id,
          firstName: req.user.firstName,
          lastName: req.user.lastName,
          avatar: req.user.avatar,
        },
        authorId,
      });
    }
  }

  return res.status(200).json({ status: "success", message: "Status marked as viewed" });
});

// Delete a status (author only; emits only to author & friends!)
exports.deleteStatus = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(String(id))) {
    return res.status(400).json({ status: "error", message: "Invalid status ID" });
  }
  const currentUserId = String(req.user._id);

  const statusDoc = await Status.findById(id);
  if (!statusDoc) {
    return res.status(404).json({ status: "error", message: "Status not found" });
  }
  if (String(statusDoc.author) !== currentUserId) {
    return res.status(403).json({ status: "error", message: "You are not authorized to delete this status" });
  }

  await Status.findByIdAndDelete(id);

  const io = req.app.get("io");
  if (io) {
    const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
    let emitter = io.to(currentUserId).to(`user_${currentUserId}`);
    friendIds.forEach((fid) => {
      emitter = emitter.to(fid).to(`user_${fid}`);
    });
    emitter.emit("status_deleted", { statusId: id, authorId: currentUserId });
  }

  return res.status(200).json({ status: "success", message: "Status deleted successfully" });
});
