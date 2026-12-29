const mongoose = require("mongoose");
const Status = require("../models/status");
const User = require("../models/user");
const catchAsync = require("../utils/catchAsync");
const { storeMediaPayload } = require("../utils/mediaStorage");
const {
  AUDIENCE_USER_SELECT,
  resolveMinimalUserForViewer,
} = require("../utils/audienceProfile");
const { enforceContentModeration } = require("../utils/moderationService");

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

const MIN_SCHEDULE_LEAD_MS = 15 * 1000;
const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const STATUS_EXPIRY_MS = 24 * 60 * 60 * 1000;

function parseAndValidateScheduledAt(rawScheduledAt) {
  const scheduledDate = new Date(rawScheduledAt);
  if (isNaN(scheduledDate.getTime())) {
    return { ok: false, message: "Please choose a valid schedule date and time" };
  }
  const now = Date.now();
  if (scheduledDate.getTime() < now + MIN_SCHEDULE_LEAD_MS) {
    return { ok: false, message: "Schedule time must be at least 15 seconds in the future" };
  }
  if (scheduledDate.getTime() > now + MAX_SCHEDULE_AHEAD_MS) {
    return { ok: false, message: "Status cannot be scheduled more than 1 year in advance" };
  }
  return { ok: true, date: scheduledDate };
}

function sanitizeStatusSong(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const safeUrl = (u) => {
    if (typeof u !== "string") return "";
    const t = u.trim().slice(0, 1000);
    if (!t) return "";
    try {
      const parsed = new URL(t);
      return parsed.protocol === "https:" ? t : "";
    } catch {
      return "";
    }
  };
  return {
    id: typeof raw.id === "string" ? raw.id.trim().slice(0, 120) : "",
    title: typeof raw.title === "string" ? raw.title.trim().slice(0, 120) : "",
    artist: typeof raw.artist === "string" ? raw.artist.trim().slice(0, 120) : "",
    category: typeof raw.category === "string" ? raw.category.trim().slice(0, 40) : "",
    previewUrl: safeUrl(raw.previewUrl),
    coverUrl: safeUrl(raw.coverUrl),
    emoji: typeof raw.emoji === "string" ? raw.emoji.trim().slice(0, 8) : "🎵",
    color: typeof raw.color === "string" && /^#[0-9a-f]{3,8}$/i.test(raw.color.trim()) ? raw.color.trim() : "#1DB954",
    synthId: typeof raw.synthId === "string" ? raw.synthId.trim().slice(0, 60) : "",
  };
}

function sanitizeBackgroundCss(val, fallback = "#00a884") {
  if (typeof val !== "string") return fallback;
  const t = val.trim().slice(0, 120);
  if (/^#[0-9a-f]{3,8}$/i.test(t)) return t;
  if (/^linear-gradient\([0-9a-zA-Z\s,#%().-]+\)$/.test(t) && !/url\s*\(/i.test(t)) return t;
  if (/^rgba?\([\d\s.,%]+\)$/.test(t)) return t;
  return fallback;
}

function sanitizeFontFamily(val) {
  const allowed = new Set(["sans-serif", "serif", "monospace", "cursive", "fantasy", "Inter", "Roboto", "Georgia", "Poppins"]);
  if (typeof val !== "string") return "sans-serif";
  const t = val.trim().slice(0, 40);
  return allowed.has(t) ? t : "sans-serif";
}

function isUnpublishedStatus(statusDoc) {
  return (
    statusDoc?.publishStatus === "scheduled" ||
    statusDoc?.publishStatus === "publishing"
  );
}

/**
 * Emit a newly published status strictly to its author and permitted,
 * non-blocked friends (respecting status privacy & audience profiles).
 */
function emitNewStatusToAudience(io, statusDoc, authorUser) {
  if (!io || !statusDoc || !authorUser) return;
  const authorId = String(authorUser._id);
  const fullPayload =
    typeof statusDoc.toObject === "function" ? statusDoc.toObject() : { ...statusDoc };
  const friendPayload = { ...fullPayload };
  delete friendPayload.privacy;

  const safePrivacy = fullPayload.privacy || {
    mode: "contacts",
    excludedIds: [],
    includedIds: [],
  };
  const friendIds = (authorUser.friends || []).map((f) => String(f?._id || f));
  const blockedSet = new Set((authorUser.blocked_users || []).map((b) => String(b?._id || b)));
  const excludedSet = new Set((safePrivacy.excludedIds || []).map(String));
  const includedSet = new Set((safePrivacy.includedIds || []).map(String));

  io.to(authorId).to(`user_${authorId}`).emit("new_status", fullPayload);
  friendIds.forEach((fid) => {
    if (blockedSet.has(fid)) return;
    if (safePrivacy.mode === "except" && excludedSet.has(fid)) return;
    if (safePrivacy.mode === "only" && !includedSet.has(fid)) return;
    const viewerAuthor = resolveMinimalUserForViewer(authorUser, fid, { respectPrivacy: true });
    io.to(fid).to(`user_${fid}`).emit("new_status", {
      ...friendPayload,
      author: viewerAuthor || friendPayload.author,
    });
  });
}

/**
 * Publish an already-claimed ("publishing") scheduled status document.
 */
async function publishClaimedScheduledStatus(io, statusDoc) {
  if (!statusDoc) return null;
  const authorId = String(statusDoc.author?._id || statusDoc.author || "");
  const authorUser = await User.findById(authorId)
    .select(`_id firstName lastName avatar status friends blocked_users privacy ${AUDIENCE_USER_SELECT}`)
    .lean();

  if (!authorUser) {
    await Status.findByIdAndDelete(statusDoc._id).catch(() => {});
    return null;
  }

  // Re-verify scheduled status content before publishing to friends
  const recheck = await enforceContentModeration({
    userId: authorId,
    surface: "worker",
    contentType: statusDoc.type === "voice" ? "audio" : statusDoc.type || "text",
    text: statusDoc.content || "",
    extraTexts: statusDoc.music ? [statusDoc.music.title, statusDoc.music.artist].filter(Boolean) : [],
    skipBurstCheck: true,
    skipRestrictionCheck: true,
  });
  if (!recheck.allowed) {
    await Status.findByIdAndDelete(statusDoc._id).catch(() => {});
    if (io) {
      io.to(authorId).to(`user_${authorId}`).emit("content_blocked", {
        code: "CONTENT_BLOCKED",
        category: recheck.category,
        message: recheck.reason,
        reason: recheck.reason,
      });
    }
    return null;
  }

  const now = new Date();
  const updatedDoc = await Status.findByIdAndUpdate(
    statusDoc._id,
    {
      $set: {
        publishStatus: "published",
        publishedAt: now,
        createdAt: now,
        expiresAt: new Date(now.getTime() + STATUS_EXPIRY_MS),
        publishingStartedAt: null,
      },
    },
    { returnDocument: "after" }
  ).populate("author", "_id firstName lastName avatar status");

  if (!updatedDoc) return null;

  emitNewStatusToAudience(io, updatedDoc, authorUser);

  if (io) {
    io.to(authorId).to(`user_${authorId}`).emit("scheduled_status_updated", {
      action: "published",
      statusId: String(updatedDoc._id),
      scheduledAt: updatedDoc.scheduledAt,
      publishedAt: now.toISOString(),
    });
  }

  return updatedDoc;
}

exports.emitNewStatusToAudience = emitNewStatusToAudience;
exports.publishClaimedScheduledStatus = publishClaimedScheduledStatus;

// Create / Post a new status (or schedule it for a future date & time)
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
    scheduledAt = null,
    timezone = "UTC",
    moderationFrames = [],
  } = req.body || {};

  const safeType = ["text", "image", "video", "voice"].includes(type) ? type : "text";
  const cleanContent = typeof content === "string" ? content.trim().slice(0, 1000) : "";

  if (safeType === "text" && !cleanContent) {
    return res.status(400).json({ status: "error", message: "Status text cannot be empty" });
  }
  if (["image", "video", "voice"].includes(safeType) && !media) {
    return res.status(400).json({ status: "error", message: `Please provide media for your ${safeType} status` });
  }

  const statusMod = await enforceContentModeration({
    userId: req.user._id,
    surface: "status",
    contentType: safeType === "voice" ? "audio" : safeType,
    text: cleanContent,
    extraTexts: music && typeof music === "object" ? [music.title, music.artist].filter(Boolean) : [],
    media,
    moderationFrames,
  });
  if (!statusMod.allowed) {
    return res.status(400).json({
      status: "error",
      code: "CONTENT_BLOCKED",
      category: statusMod.category,
      message: statusMod.reason,
    });
  }

  let isScheduled = false;
  let scheduledDate = null;
  if (scheduledAt !== null && scheduledAt !== undefined && String(scheduledAt).trim() !== "") {
    const check = parseAndValidateScheduledAt(scheduledAt);
    if (!check.ok) {
      return res.status(400).json({ status: "error", message: check.message });
    }
    isScheduled = true;
    scheduledDate = check.date;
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

  const now = new Date();
  const safeTimezone = String(timezone || "UTC").trim().slice(0, 64) || "UTC";

  const safeDuration = Number.isFinite(Number(duration))
    ? Math.max(0, Math.min(300, Number(duration)))
    : 0;

  const newStatus = await Status.create({
    author: req.user._id,
    type: safeType,
    content: cleanContent,
    media: storedMedia,
    background: sanitizeBackgroundCss(background, "#00a884"),
    fontFamily: sanitizeFontFamily(fontFamily),
    duration: safeDuration,
    filter: typeof filter === "string" ? filter.replace(/[^a-zA-Z0-9\s().,%-]/g, "").slice(0, 80) : "none",
    music: sanitizeStatusSong(music),
    privacy: safePrivacy,
    publishStatus: isScheduled ? "scheduled" : "published",
    scheduledAt: isScheduled ? scheduledDate : null,
    publishedAt: isScheduled ? null : now,
    timezone: safeTimezone,
    // Scheduled statuses keep expiresAt = null so MongoDB TTL won't delete them before publish time
    expiresAt: isScheduled ? null : new Date(now.getTime() + STATUS_EXPIRY_MS),
  });

  await newStatus.populate("author", "_id firstName lastName avatar status");

  const io = req.app.get("io");
  if (isScheduled) {
    if (io) {
      const authorId = String(req.user._id);
      io.to(authorId).to(`user_${authorId}`).emit("scheduled_status_updated", {
        action: "created",
        statusId: String(newStatus._id),
        scheduledAt: scheduledDate.toISOString(),
      });
    }
    return res.status(201).json({
      status: "success",
      scheduled: true,
      data: newStatus,
      message: "Status scheduled successfully!",
    });
  }

  emitNewStatusToAudience(io, newStatus, req.user);

  return res.status(201).json({
    status: "success",
    scheduled: false,
    data: newStatus,
    message: "Status posted successfully!",
  });
});

// Get the authenticated user's own scheduled statuses
exports.getScheduledStatuses = catchAsync(async (req, res) => {
  const scheduledStatuses = await Status.find({
    author: req.user._id,
    publishStatus: { $in: ["scheduled", "publishing"] },
  })
    .populate("author", "_id firstName lastName avatar status")
    .sort({ scheduledAt: 1 })
    .limit(100);

  return res.status(200).json({
    status: "success",
    data: scheduledStatuses,
  });
});

// Update / reschedule an unreleased status (author only)
exports.updateScheduledStatus = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(String(id))) {
    return res.status(400).json({ status: "error", message: "Invalid status ID" });
  }

  const statusDoc = await Status.findOne({
    _id: id,
    author: req.user._id,
    publishStatus: "scheduled",
  });
  if (!statusDoc) {
    return res.status(404).json({
      status: "error",
      message: "Scheduled status not found or already published",
    });
  }

  if (req.body?.scheduledAt !== undefined) {
    const check = parseAndValidateScheduledAt(req.body.scheduledAt);
    if (!check.ok) {
      return res.status(400).json({ status: "error", message: check.message });
    }
    statusDoc.scheduledAt = check.date;
  }
  if (typeof req.body?.timezone === "string" && req.body.timezone.trim()) {
    statusDoc.timezone = req.body.timezone.trim().slice(0, 64);
  }
  if (typeof req.body?.content === "string") {
    const cleanContent = req.body.content.trim().slice(0, 1000);
    if (statusDoc.type === "text" && !cleanContent) {
      return res.status(400).json({ status: "error", message: "Status text cannot be empty" });
    }
    if (cleanContent) {
      const updStatusMod = await enforceContentModeration({
        userId: req.user._id,
        surface: "status",
        contentType: "text",
        text: cleanContent,
        skipBurstCheck: true,
      });
      if (!updStatusMod.allowed) {
        return res.status(400).json({
          status: "error",
          code: "CONTENT_BLOCKED",
          category: updStatusMod.category,
          message: updStatusMod.reason,
        });
      }
    }
    statusDoc.content = cleanContent;
  }
  if (typeof req.body?.background === "string") {
    statusDoc.background = sanitizeBackgroundCss(req.body.background, statusDoc.background || "#00a884");
  }
  if (typeof req.body?.fontFamily === "string") {
    statusDoc.fontFamily = sanitizeFontFamily(req.body.fontFamily);
  }

  await statusDoc.save({ validateModifiedOnly: true });
  await statusDoc.populate("author", "_id firstName lastName avatar status");

  const io = req.app.get("io");
  if (io) {
    const authorId = String(req.user._id);
    io.to(authorId).to(`user_${authorId}`).emit("scheduled_status_updated", {
      action: "updated",
      statusId: String(statusDoc._id),
      scheduledAt: statusDoc.scheduledAt?.toISOString() || null,
    });
  }

  return res.status(200).json({
    status: "success",
    data: statusDoc,
    message: "Scheduled status updated!",
  });
});

// Publish a scheduled status immediately (author only, atomic claim)
exports.postScheduledStatusNow = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(String(id))) {
    return res.status(400).json({ status: "error", message: "Invalid status ID" });
  }

  const claimed = await Status.findOneAndUpdate(
    { _id: id, author: req.user._id, publishStatus: "scheduled" },
    { $set: { publishStatus: "publishing", publishingStartedAt: new Date() } },
    { returnDocument: "after" }
  );

  if (!claimed) {
    return res.status(404).json({
      status: "error",
      message: "Scheduled status not found or already publishing",
    });
  }

  const io = req.app.get("io");
  const published = await publishClaimedScheduledStatus(io, claimed);
  if (!published) {
    return res.status(400).json({
      status: "error",
      message: "Scheduled status could not be published.",
    });
  }
  return res.status(200).json({
    status: "success",
    data: published,
    message: "Status posted now!",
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

  const [rawStatuses, scheduledStatuses] = await Promise.all([
    Status.find({
      author: { $in: allowedAuthorIds },
      publishStatus: { $nin: ["scheduled", "publishing"] },
      expiresAt: { $gt: new Date() },
    })
      .populate("author", `_id firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
      .populate("viewers.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
      .populate("reactions.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
      .sort({ createdAt: 1 }),
    Status.find({
      author: req.user._id,
      publishStatus: { $in: ["scheduled", "publishing"] },
    })
      .populate("author", "_id firstName lastName avatar status")
      .sort({ scheduledAt: 1 })
      .limit(100),
  ]);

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
      if (obj.author) {
        const resolvedAuthor = resolveMinimalUserForViewer(obj.author, currentUserId, {
          respectPrivacy: true,
        });
        obj.author = {
          ...resolvedAuthor,
          status: obj.author.status,
        };
      }
      if (Array.isArray(obj.reactions)) {
        obj.reactions = obj.reactions.map((r) => ({
          ...r,
          user: r.user
            ? resolveMinimalUserForViewer(r.user, currentUserId, { respectPrivacy: true })
            : r.user,
        }));
      }
      // Never expose another user's excludedIds/includedIds or viewers list
      if (String(obj.author?._id || obj.author) !== currentUserId) {
        delete obj.privacy;
        delete obj.viewers;
      } else if (Array.isArray(obj.viewers)) {
        obj.viewers = obj.viewers.map((v) => ({
          ...v,
          user: v.user
            ? resolveMinimalUserForViewer(v.user, currentUserId, { respectPrivacy: true })
            : v.user,
        }));
      }
      return obj;
    });

  const myStatuses = allStatuses.filter((s) => String(s.author?._id || s.author) === currentUserId);
  const rawStatusById = new Map(rawStatuses.map((rs) => [String(rs._id), rs]));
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

      const rawDoc = rawStatusById.get(String(statusItem._id));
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
    data: { myStatuses, otherStatuses, scheduledStatuses },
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
  if (
    !statusDoc ||
    isUnpublishedStatus(statusDoc) ||
    (statusDoc.expiresAt && statusDoc.expiresAt <= new Date() && !statusDoc.isHighlight)
  ) {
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

  const updated = await Status.findOneAndUpdate(
    { _id: id, "viewers.user": { $ne: req.user._id } },
    { $push: { viewers: { user: req.user._id, viewedAt: new Date() } } },
    { returnDocument: "after" }
  );

  if (updated) {
    const io = req.app.get("io");
    if (io) {
      const viewerForAuthor = resolveMinimalUserForViewer(req.user, authorId, {
        respectPrivacy: true,
      });
      io.to(authorId).to(`user_${authorId}`).emit("status_viewed", {
        statusId: statusDoc._id,
        viewer: viewerForAuthor,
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

  const wasScheduled = isUnpublishedStatus(statusDoc);
  await Status.findByIdAndDelete(id);

  const io = req.app.get("io");
  if (io) {
    if (wasScheduled) {
      io.to(currentUserId).to(`user_${currentUserId}`).emit("scheduled_status_updated", {
        action: "deleted",
        statusId: id,
      });
    } else {
      const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
      const blockedSet = new Set((req.user.blocked_users || []).map((b) => String(b?._id || b)));
      const safePrivacy = statusDoc.privacy || { mode: "contacts", excludedIds: [], includedIds: [] };
      const excludedSet = new Set((safePrivacy.excludedIds || []).map(String));
      const includedSet = new Set((safePrivacy.includedIds || []).map(String));
      let emitter = io.to(currentUserId).to(`user_${currentUserId}`);
      friendIds.forEach((fid) => {
        if (blockedSet.has(fid)) return;
        if (safePrivacy.mode === "except" && excludedSet.has(fid)) return;
        if (safePrivacy.mode === "only" && !includedSet.has(fid)) return;
        emitter = emitter.to(fid).to(`user_${fid}`);
      });
      emitter.emit("status_deleted", { statusId: id, authorId: currentUserId });
    }
  }

  return res.status(200).json({
    status: "success",
    wasScheduled,
    message: wasScheduled ? "Scheduled status cancelled" : "Status deleted successfully",
  });
});
