const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const User = require("../models/user");
const Group = require("../models/group");
const GroupMessage = require("../models/groupMessage");
const OneToOneMessage = require("../models/OneToOneMessage");
const ChatMessage = require("../models/chatMessage");
const Status = require("../models/status");
const ScheduledMessage = require("../models/scheduledMessage");
const MoodNote = require("../models/moodNote");
const CallLink = require("../models/callLink");
const CustomSticker = require("../models/sticker");
const AudioCall = require("../models/audioCall");
const VideoCall = require("../models/videoCall");
const FriendRequest = require("../models/friendRequest");
const catchAsync = require("../utils/catchAsync");
const { getStorageStatus, storeMediaPayload } = require("../utils/mediaStorage");
const { isSafeHttpUrl } = require("../utils/authTokens");

const TIMER_MS_MAP = {
  Off: 0,
  permanent: 0,
  "After Viewing": -1,
  "after_view": -1,
  "24 Hours": 24 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7 Days": 7 * 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "90 Days": 90 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

const isValidId = (id) => id && mongoose.Types.ObjectId.isValid(String(id));

const ensureAdmin = (group, userId) => {
  const uid = String(userId);
  if (String(group.createdBy) === uid) return true;
  return (group.admins || []).some((a) => String(a?._id || a) === uid);
};

const ensureMember = (group, userId) => {
  const uid = String(userId);
  if (String(group.createdBy) === uid) return true;
  return (group.members || []).some((m) => String(m?._id || m) === uid);
};

const issueFreshToken = (userId, tokenVersion = 0, sessionId = null) => {
  const payload = { userId, tv: Number(tokenVersion) || 0 };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "90d",
  });
};

// ==========================================
// STORAGE STATUS
// ==========================================
exports.getStorageStatus = catchAsync(async (req, res) => {
  res.status(200).json({ status: "success", data: getStorageStatus() });
});

// ==========================================
// PRIVACY SETTINGS (server-enforced)
// ==========================================
exports.getPrivacy = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("privacy blocked_users statusPrivacy");
  res.status(200).json({
    status: "success",
    data: {
      ...(user?.privacy?.toObject ? user.privacy.toObject() : user?.privacy || {}),
      blocked_users: user?.blocked_users || [],
      statusPrivacy: user?.statusPrivacy || { mode: "contacts", excludedIds: [], includedIds: [] },
    },
  });
});

exports.updatePrivacy = catchAsync(async (req, res) => {
  const visibilityEnum = ["Everyone", "My Contacts", "Nobody"];
  const timerEnum = Object.keys(TIMER_MS_MAP);
  const update = {};
  ["lastSeen", "profilePhoto", "about", "groups"].forEach((field) => {
    if (req.body[field] !== undefined) {
      if (!visibilityEnum.includes(req.body[field])) return;
      update[`privacy.${field}`] = req.body[field];
    }
  });
  if (req.body.readReceipts !== undefined) update["privacy.readReceipts"] = Boolean(req.body.readReceipts);
  if (req.body.screenSecurity !== undefined) update["privacy.screenSecurity"] = Boolean(req.body.screenSecurity);
  if (req.body.disappearingTimer !== undefined && timerEnum.includes(String(req.body.disappearingTimer))) {
    update["privacy.disappearingTimer"] = String(req.body.disappearingTimer);
  }

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: update },
    { new: true }
  ).select("privacy blocked_users statusPrivacy");

  res.status(200).json({
    status: "success",
    message: "Privacy settings saved to server",
    data: user?.privacy || {},
  });
});

// ==========================================
// SECURITY, 2FA PIN, SESSIONS & LOCKED CHATS
// ==========================================
exports.getSecurity = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("security activeSessions linkedDevices publicKey publicKeyUpdatedAt");
  const sessions = (user?.activeSessions || []).filter((s) => !s.revoked);
  res.status(200).json({
    status: "success",
    data: {
      twoStepEnabled: Boolean(user?.security?.twoStepEnabled),
      appLockTimeout: user?.security?.appLockTimeout || "15 minutes",
      securityNotifications: user?.security?.securityNotifications !== false,
      activeSessions: sessions,
      linkedDevicesCount: (user?.linkedDevices || []).length,
      hasPublicKey: Boolean(user?.publicKey),
      publicKeyUpdatedAt: user?.publicKeyUpdatedAt || null,
    },
  });
});

exports.updateSecurity = catchAsync(async (req, res) => {
  const update = {};
  if (req.body.securityNotifications !== undefined) {
    update["security.securityNotifications"] = Boolean(req.body.securityNotifications);
  }
  if (typeof req.body.appLockTimeout === "string") {
    update["security.appLockTimeout"] = req.body.appLockTimeout;
  }
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: update },
    { new: true }
  ).select("security");
  res.status(200).json({
    status: "success",
    data: {
      twoStepEnabled: Boolean(user?.security?.twoStepEnabled),
      appLockTimeout: user?.security?.appLockTimeout || "15 minutes",
      securityNotifications: user?.security?.securityNotifications !== false,
    },
  });
});

exports.setTwoStepPin = catchAsync(async (req, res) => {
  const pin = String(req.body.pin || "").trim();
  if (!/^\d{6}$/.test(pin)) {
    return res.status(400).json({ status: "error", message: "PIN must be exactly 6 digits" });
  }
  const user = await User.findById(req.user._id).select(
    "+security.twoStepPinHash security.twoStepEnabled"
  );
  if (user?.security?.twoStepEnabled && user?.security?.twoStepPinHash) {
    const currentPin = String(req.body.currentPin || "").trim();
    const ok = await bcrypt.compare(currentPin, user.security.twoStepPinHash);
    if (!ok) {
      return res.status(400).json({ status: "error", message: "Current 6-digit PIN is required to change your PIN." });
    }
  }
  const hash = await bcrypt.hash(pin, 12);
  await User.findByIdAndUpdate(req.user._id, {
    $set: {
      "security.twoStepEnabled": true,
      "security.twoStepPinHash": hash,
    },
  });
  res.status(200).json({
    status: "success",
    message: "Two-step verification PIN enabled on server",
    data: { twoStepEnabled: true },
  });
});

exports.verifyTwoStepPin = catchAsync(async (req, res) => {
  const pin = String(req.body.pin || "").trim();
  const user = await User.findById(req.user._id).select("+security.twoStepPinHash security.twoStepEnabled");
  if (!user?.security?.twoStepEnabled || !user?.security?.twoStepPinHash) {
    return res.status(200).json({ status: "success", verified: true, twoStepEnabled: false });
  }
  const ok = await bcrypt.compare(pin, user.security.twoStepPinHash);
  if (!ok) {
    return res.status(400).json({ status: "error", verified: false, message: "Incorrect 6-digit PIN" });
  }
  res.status(200).json({ status: "success", verified: true });
});

exports.disableTwoStepPin = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("+security.twoStepPinHash +password security.twoStepEnabled");
  if (user?.security?.twoStepEnabled && user?.security?.twoStepPinHash) {
    const currentPin = String(req.body?.currentPin || "").trim();
    const password = String(req.body?.password || "");
    const pinOk = currentPin ? await bcrypt.compare(currentPin, user.security.twoStepPinHash) : false;
    const pwdOk = password && user.password ? await bcrypt.compare(password, user.password) : false;
    if (!pinOk && !pwdOk) {
      return res.status(400).json({
        status: "error",
        message: "Provide your current PIN or account password to disable Two-Step Verification.",
      });
    }
  }
  await User.findByIdAndUpdate(req.user._id, {
    $set: {
      "security.twoStepEnabled": false,
      "security.twoStepPinHash": "",
    },
  });
  res.status(200).json({
    status: "success",
    message: "Two-step verification disabled",
    data: { twoStepEnabled: false },
  });
});

exports.revokeOtherSessions = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("+security.tokenVersion activeSessions linkedDevices");
  const nextTv = Number(user?.security?.tokenVersion || 0) + 1;
  const newSessionId = crypto.randomBytes(12).toString("hex");
  const ua = req.get("user-agent") || "";
  const ip = req.ip || "";

  user.security = user.security || {};
  user.security.tokenVersion = nextTv;
  user.activeSessions = [
    {
      sessionId: newSessionId,
      deviceName: req.body?.deviceName || "Current Device",
      userAgent: ua.slice(0, 200),
      ipAddress: ip,
      createdAt: new Date(),
      lastActive: new Date(),
      revoked: false,
    },
  ];
  // Also clear linked web devices so QR-paired browsers are logged out
  user.linkedDevices = [];
  await user.save({ validateBeforeSave: false });

  const newToken = issueFreshToken(user._id, nextTv, newSessionId);

  const io = req.app.get("io");
  if (io) {
    io.to(user._id.toString()).to(`user_${user._id}`).emit("session_revoked", {
      user_id: user._id.toString(),
      keepSessionId: newSessionId,
    });
  }

  res.setHeader("x-new-token", newToken);
  res.setHeader("Access-Control-Expose-Headers", "x-new-token");

  res.status(200).json({
    status: "success",
    message: "All other devices and linked browsers have been signed out.",
    token: newToken,
    sessionId: newSessionId,
  });
});

exports.getLockedChats = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("privacy.lockedChats");
  res.status(200).json({ status: "success", data: user?.privacy?.lockedChats || [] });
});

exports.toggleLockedChat = catchAsync(async (req, res) => {
  const chatId = String(req.body.chatId || "").trim();
  if (!chatId) {
    return res.status(400).json({ status: "error", message: "chatId is required" });
  }
  const user = await User.findById(req.user._id).select("privacy.lockedChats");
  const current = new Set((user?.privacy?.lockedChats || []).map(String));
  let locked = false;
  if (current.has(chatId)) {
    current.delete(chatId);
    locked = false;
  } else {
    current.add(chatId);
    locked = true;
  }
  const updated = Array.from(current);
  await User.findByIdAndUpdate(req.user._id, {
    $set: { "privacy.lockedChats": updated },
  });
  res.status(200).json({ status: "success", locked, data: updated });
});

// ==========================================
// E2EE PUBLIC KEY DIRECTORY (Web Crypto ECDH P-256, Multi-Device)
// ==========================================
const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi"];
const MAX_E2EE_DEVICES = 15;

function computeKeyFingerprint(jwkString) {
  return crypto
    .createHash("sha256")
    .update(String(jwkString))
    .digest()
    .subarray(0, 8)
    .reduce((acc, b) => [...acc, b.toString(16).padStart(2, "0").toUpperCase()], [])
    .join(":");
}

function validateEcPublicJwk(raw) {
  if (!raw || typeof raw !== "string" || raw.length > 4096) {
    return { ok: false, message: "Valid JWK publicKey string required" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "publicKey must be valid JSON JWK" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, message: "publicKey must be a JSON object" };
  }
  // Security hard guard: NEVER accept or store private key components
  if (PRIVATE_JWK_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(parsed, k))) {
    return { ok: false, message: "Private key material must never be sent to the server" };
  }
  if (parsed.kty !== "EC" || parsed.crv !== "P-256" || typeof parsed.x !== "string" || typeof parsed.y !== "string") {
    return { ok: false, message: "publicKey must be an ECDH P-256 public JWK" };
  }
  // Verify base64url coordinate lengths (~43 chars for 32-byte P-256 x/y)
  if (!/^[A-Za-z0-9_-]{40,48}$/.test(parsed.x) || !/^[A-Za-z0-9_-]{40,48}$/.test(parsed.y)) {
    return { ok: false, message: "Invalid P-256 public key coordinates" };
  }
  // Canonical public-only representation (strips extraneous fields while keeping exact JWK params)
  const canonical = JSON.stringify({
    crv: "P-256",
    ext: true,
    key_ops: [],
    kty: "EC",
    x: parsed.x,
    y: parsed.y,
  });
  return { ok: true, publicKey: raw, canonical, fingerprint: computeKeyFingerprint(raw) };
}

async function isAuthorizedForPublicKey(requesterUser, targetUser) {
  const reqId = String(requesterUser._id);
  const tgtId = String(targetUser._id);
  if (reqId === tgtId) return { ok: true };

  const blocked =
    (requesterUser.blocked_users || []).some((b) => String(b) === tgtId) ||
    (targetUser.blocked_users || []).some((b) => String(b) === reqId);
  if (blocked) return { ok: false, message: "Not authorized to access this user's keys" };

  const isFriend =
    (requesterUser.friends || []).some((f) => String(f) === tgtId) ||
    (targetUser.friends || []).some((f) => String(f) === reqId);
  if (isFriend) return { ok: true };

  const [sharedConv, sharedGroup] = await Promise.all([
    OneToOneMessage.exists({ participants: { $all: [requesterUser._id, targetUser._id] } }),
    Group.exists({ members: { $all: [requesterUser._id, targetUser._id] } }),
  ]);
  if (sharedConv || sharedGroup) return { ok: true };

  return { ok: false, message: "Public keys are only accessible to friends or shared chat participants" };
}

async function emitE2EEKeyUpdated(req, ownerUser, payload) {
  const io = req.app.get("io");
  if (!io) return;
  const ownerId = String(ownerUser._id);
  const [convs, groups] = await Promise.all([
    OneToOneMessage.find({ participants: ownerUser._id }).select("participants").lean(),
    Group.find({ members: ownerUser._id }).select("members").lean(),
  ]);
  const recipients = new Set([ownerId]);
  (ownerUser.friends || []).forEach((f) => recipients.add(String(f)));
  convs.forEach((c) => (c.participants || []).forEach((p) => recipients.add(String(p))));
  groups.forEach((g) => (g.members || []).forEach((m) => recipients.add(String(m))));

  let chain = null;
  recipients.forEach((rid) => {
    chain = chain ? chain.to(rid).to(`user_${rid}`) : io.to(rid).to(`user_${rid}`);
  });
  if (chain) chain.emit("e2ee_key_updated", payload);
}

exports.publishPublicKey = catchAsync(async (req, res) => {
  const { publicKey, deviceId = "default", deviceName = "Web/Mobile Device" } = req.body || {};
  const check = validateEcPublicJwk(publicKey);
  if (!check.ok) {
    return res.status(400).json({ status: "error", message: check.message });
  }
  const cleanDeviceId = String(deviceId || "default").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "default";
  const cleanDeviceName = String(deviceName || "Device").trim().slice(0, 64) || "Device";

  const user = await User.findById(req.user._id).select("publicKey publicKeyUpdatedAt e2eeDevices friends");
  if (!user) return res.status(404).json({ status: "error", message: "User not found" });

  user.e2eeDevices = Array.isArray(user.e2eeDevices) ? user.e2eeDevices : [];
  const existing = user.e2eeDevices.find((d) => d.deviceId === cleanDeviceId);
  const now = new Date();
  let keyChanged = false;

  if (existing) {
    if (existing.revoked) {
      return res.status(403).json({
        status: "error",
        message: "This device key ID was revoked. Generate a new device key pair.",
      });
    }
    keyChanged = existing.fingerprint !== check.fingerprint;
    existing.publicKey = check.publicKey;
    existing.fingerprint = check.fingerprint;
    existing.deviceName = cleanDeviceName;
    existing.lastSeenAt = now;
  } else {
    const activeCount = user.e2eeDevices.filter((d) => !d.revoked).length;
    if (activeCount >= MAX_E2EE_DEVICES) {
      // Drop oldest non-revoked device entry if limit exceeded? Better: reject explicitly so attacker cannot silently evict!
      return res.status(400).json({
        status: "error",
        message: `Maximum of ${MAX_E2EE_DEVICES} registered E2EE devices reached. Revoke an unused device first.`,
      });
    }
    keyChanged = Boolean(user.publicKey && computeKeyFingerprint(user.publicKey) !== check.fingerprint);
    user.e2eeDevices.push({
      deviceId: cleanDeviceId,
      deviceName: cleanDeviceName,
      publicKey: check.publicKey,
      fingerprint: check.fingerprint,
      createdAt: now,
      lastSeenAt: now,
      revoked: false,
    });
  }

  user.publicKey = check.publicKey;
  user.publicKeyUpdatedAt = now;
  await user.save({ validateBeforeSave: false });

  if (keyChanged || !existing) {
    await emitE2EEKeyUpdated(req, user, {
      userId: String(user._id),
      deviceId: cleanDeviceId,
      fingerprint: check.fingerprint,
      updatedAt: now.toISOString(),
      action: keyChanged ? "rotated" : "registered",
    });
  }

  res.status(200).json({
    status: "success",
    message: "E2EE public key registered",
    data: {
      deviceId: cleanDeviceId,
      deviceName: cleanDeviceName,
      fingerprint: check.fingerprint,
      publicKeyUpdatedAt: now,
      keyChanged,
    },
  });
});

exports.getPublicKey = catchAsync(async (req, res) => {
  const { userId } = req.params;
  if (!isValidId(userId)) {
    return res.status(400).json({ status: "error", message: "Invalid user ID" });
  }
  const user = await User.findById(userId).select(
    "_id publicKey publicKeyUpdatedAt e2eeDevices friends blocked_users"
  );
  if (!user) {
    return res.status(404).json({ status: "error", message: "User not found" });
  }

  const authCheck = await isAuthorizedForPublicKey(req.user, user);
  if (!authCheck.ok) {
    return res.status(403).json({ status: "error", message: authCheck.message });
  }

  const activeDevices = (user.e2eeDevices || [])
    .filter((d) => !d.revoked && d.publicKey)
    .sort((a, b) => new Date(b.lastSeenAt || b.createdAt || 0) - new Date(a.lastSeenAt || a.createdAt || 0))
    .map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName || "Device",
      publicKey: d.publicKey,
      fingerprint: d.fingerprint || computeKeyFingerprint(d.publicKey),
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
    }));

  const primaryKey = activeDevices[0]?.publicKey || user.publicKey || "";
  const primaryFp = primaryKey ? (activeDevices[0]?.fingerprint || computeKeyFingerprint(primaryKey)) : "";

  res.status(200).json({
    status: "success",
    data: {
      userId: user._id,
      publicKey: primaryKey,
      publicKeyUpdatedAt: activeDevices[0]?.lastSeenAt || user.publicKeyUpdatedAt || null,
      fingerprint: primaryFp,
      hasKey: Boolean(primaryKey),
      devices: activeDevices,
    },
  });
});

exports.revokeE2EEDevice = catchAsync(async (req, res) => {
  const cleanDeviceId = String(req.params.deviceId || "").trim().slice(0, 64);
  if (!cleanDeviceId) {
    return res.status(400).json({ status: "error", message: "deviceId is required" });
  }
  const user = await User.findById(req.user._id).select("publicKey publicKeyUpdatedAt e2eeDevices friends");
  if (!user) return res.status(404).json({ status: "error", message: "User not found" });

  const target = (user.e2eeDevices || []).find((d) => d.deviceId === cleanDeviceId && !d.revoked);
  if (!target) {
    return res.status(404).json({ status: "error", message: "Active E2EE device not found" });
  }
  target.revoked = true;
  const remaining = (user.e2eeDevices || [])
    .filter((d) => !d.revoked && d.publicKey)
    .sort((a, b) => new Date(b.lastSeenAt || b.createdAt || 0) - new Date(a.lastSeenAt || a.createdAt || 0));

  user.publicKey = remaining[0]?.publicKey || "";
  user.publicKeyUpdatedAt = new Date();
  await user.save({ validateBeforeSave: false });

  await emitE2EEKeyUpdated(req, user, {
    userId: String(user._id),
    deviceId: cleanDeviceId,
    fingerprint: remaining[0]?.fingerprint || "",
    updatedAt: user.publicKeyUpdatedAt.toISOString(),
    action: "revoked",
  });

  res.status(200).json({
    status: "success",
    message: "Device encryption key revoked",
    data: { remainingDevices: remaining.length },
  });
});

// ==========================================
// REAL ACCOUNT EXPORT & DELETION (GDPR / Play Store)
// ==========================================
exports.exportAccountData = catchAsync(async (req, res) => {
  const uid = req.user._id;
  const [user, conversations, groups, groupMsgs, statuses, audioCalls, videoCalls, notes] =
    await Promise.all([
      User.findById(uid).select("firstName lastName email about links avatar status lastSeen privacy statusPrivacy createdAt friends blocked_users linkedDevices"),
      OneToOneMessage.find({ participants: uid }).select("participants messages.from messages.to messages.type messages.text messages.created_at messages.fileName messages.deleted").lean(),
      Group.find({ members: uid }).select("name description members admins createdAt").lean(),
      GroupMessage.find({ sender: uid }).select("group type text fileName createdAt").limit(1000).lean(),
      Status.find({ author: uid }).select("type content createdAt isHighlight highlightTitle viewers").lean(),
      AudioCall.find({ $or: [{ from: uid }, { to: uid }] }).select("from to verdict duration startedAt endedAt").lean(),
      VideoCall.find({ $or: [{ from: uid }, { to: uid }] }).select("from to verdict duration startedAt endedAt").lean(),
      MoodNote.find({ author: uid }).select("text emoji createdAt expiresAt").lean(),
    ]);

  const report = {
    title: "Track-Chat Account Data Export",
    exportedAt: new Date().toISOString(),
    account: user,
    summary: {
      directConversations: conversations.length,
      totalDirectMessages: conversations.reduce((s, c) => s + (c.messages?.length || 0), 0),
      groups: groups.length,
      groupMessagesSent: groupMsgs.length,
      statuses: statuses.length,
      audioCalls: audioCalls.length,
      videoCalls: videoCalls.length,
      moodNotes: notes.length,
    },
    conversations,
    groups,
    groupMessagesSent: groupMsgs,
    statuses,
    audioCalls,
    videoCalls,
    moodNotes: notes,
  };

  res.status(200).json({ status: "success", data: report });
});

exports.deleteAccount = catchAsync(async (req, res) => {
  const { confirmation, password } = req.body || {};
  if (confirmation !== "DELETE") {
    return res.status(400).json({
      status: "error",
      message: 'Please type "DELETE" to permanently delete your account.',
    });
  }
  const user = await User.findById(req.user._id).select("+password provider");
  if (!user) {
    return res.status(404).json({ status: "error", message: "Account not found" });
  }
  if (user.provider === "local" && user.password) {
    if (!password || !(await user.correctPassword(password, user.password))) {
      return res.status(400).json({ status: "error", message: "Valid account password is required to delete your account." });
    }
  }

  const uid = user._id;
  await Promise.all([
    Status.deleteMany({ author: uid }),
    MoodNote.deleteMany({ author: uid }),
    ScheduledMessage.deleteMany({ owner: uid }),
    CustomSticker.deleteMany({ owner: uid }),
    ChatMessage.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    GroupMessage.deleteMany({ sender: uid }),
    OneToOneMessage.deleteMany({ participants: uid }),
    AudioCall.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    VideoCall.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    FriendRequest.deleteMany({ $or: [{ sender: uid }, { recipient: uid }] }),
    User.updateMany({ friends: uid }, { $pull: { friends: uid, blocked_users: uid } }),
    Group.updateMany({ members: uid }, { $pull: { members: uid, admins: uid } }),
    CallLink.deleteMany({ creator: uid }),
    User.findByIdAndDelete(uid),
  ]);

  res.status(200).json({
    status: "success",
    message: "Your Track-Chat account and personal data have been permanently deleted.",
  });
});

// ==========================================
// FULL GROUP MANAGEMENT & MESSAGING
// ==========================================
exports.getGroupDetails = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) {
    return res.status(400).json({ status: "error", message: "Invalid group ID" });
  }
  const group = await Group.findById(id)
    .populate("members", "_id firstName lastName avatar status about lastSeen")
    .populate("admins", "_id firstName lastName avatar")
    .populate("createdBy", "_id firstName lastName avatar")
    .populate("pinnedMessages");

  if (!group) {
    return res.status(404).json({ status: "error", message: "Group not found" });
  }
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "You are not a member of this group" });
  }

  res.status(200).json({ status: "success", data: group });
});

exports.updateGroupInfo = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid group ID" });
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can update group info" });
  }

  if (typeof req.body.name === "string" && req.body.name.trim()) group.name = req.body.name.trim().slice(0, 64);
  if (typeof req.body.description === "string") group.description = req.body.description.trim().slice(0, 300);
  if (typeof req.body.avatar === "string") {
    const av = req.body.avatar.trim();
    if (!av || isSafeHttpUrl(av) || /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(av)) {
      group.avatar = av;
    }
  }
  if (typeof req.body.disappearingTimer === "string" && Object.prototype.hasOwnProperty.call(TIMER_MS_MAP, req.body.disappearingTimer)) {
    group.disappearingTimer = req.body.disappearingTimer;
  }
  if (req.body.onlyAdminsCanMessage !== undefined) group.onlyAdminsCanMessage = Boolean(req.body.onlyAdminsCanMessage);
  if (req.body.inviteEnabled !== undefined) group.inviteEnabled = Boolean(req.body.inviteEnabled);

  await group.save();
  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_updated", group);
  res.status(200).json({ status: "success", data: group });
});

exports.addGroupMembers = catchAsync(async (req, res) => {
  const { id } = req.params;
  const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds.filter(isValidId) : [];
  if (!isValidId(id) || memberIds.length === 0) {
    return res.status(400).json({ status: "error", message: "Valid group ID and memberIds required" });
  }
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can add members" });
  }

  const users = await User.find({ _id: { $in: memberIds }, verified: true }).select(
    "_id firstName lastName privacy blocked_users friends"
  );
  const myIdStr = String(req.user._id);
  const myBlockedSet = new Set((req.user.blocked_users || []).map(String));
  const myFriendsSet = new Set((req.user.friends || []).map(String));
  const existingSet = new Set(group.members.map(String));
  const added = [];
  for (const u of users) {
    const uidStr = String(u._id);
    if (existingSet.has(uidStr)) continue;
    if (myBlockedSet.has(uidStr)) continue;
    if ((u.blocked_users || []).some((b) => String(b) === myIdStr)) continue;
    const gPriv = u.privacy?.groups || "Everyone";
    if (gPriv === "Nobody") continue;
    if (gPriv === "My Contacts") {
      const isFriend = myFriendsSet.has(uidStr) || (u.friends || []).some((f) => String(f) === myIdStr);
      if (!isFriend) continue;
    }
    group.members.push(u._id);
    group.memberNames.push(`${u.firstName || ""} ${u.lastName || ""}`.trim());
    existingSet.add(uidStr);
    added.push(u);
  }
  await group.save();

  if (added.length > 0) {
    const names = added.map((u) => u.firstName || "Member").join(", ");
    await GroupMessage.create({
      group: group._id,
      sender: req.user._id,
      type: "System",
      text: `${req.user.firstName || "Admin"} added ${names}`,
    });
  }

  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_updated", group);

  res.status(200).json({ status: "success", addedCount: added.length, data: group });
});

exports.removeGroupMember = catchAsync(async (req, res) => {
  const { id, memberId } = req.params;
  if (!isValidId(id) || !isValidId(memberId)) {
    return res.status(400).json({ status: "error", message: "Invalid IDs" });
  }
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  const isSelf = String(memberId) === String(req.user._id);
  if (!isSelf && !ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can remove members" });
  }
  if (String(group.createdBy) === String(memberId) && !isSelf) {
    return res.status(403).json({ status: "error", message: "The group creator cannot be removed" });
  }
  const removedUser = await User.findById(memberId).select("firstName lastName").lean();
  const removedFullName = `${removedUser?.firstName || ""} ${removedUser?.lastName || ""}`.trim();
  group.members = group.members.filter((m) => String(m) !== String(memberId));
  group.admins = (group.admins || []).filter((a) => String(a) !== String(memberId));
  if (removedFullName && Array.isArray(group.memberNames)) {
    group.memberNames = group.memberNames.filter((n) => n !== removedFullName);
  }
  // If creator leaves voluntarily, transfer ownership to an admin or remaining member
  if (String(group.createdBy) === String(memberId)) {
    const nextOwner = group.admins[0] || group.members[0];
    if (nextOwner) {
      group.createdBy = nextOwner;
      if (!group.admins.some((a) => String(a) === String(nextOwner))) {
        group.admins.push(nextOwner);
      }
    }
  }
  await group.save();

  await GroupMessage.create({
    group: group._id,
    sender: req.user._id,
    type: "System",
    text: isSelf ? `${req.user.firstName || "Member"} left the group` : `${req.user.firstName || "Admin"} removed a member`,
  });

  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_updated", group);

  res.status(200).json({ status: "success", data: group });
});

exports.promoteGroupAdmin = catchAsync(async (req, res) => {
  const { id, memberId } = req.params;
  if (!isValidId(id) || !isValidId(memberId)) {
    return res.status(400).json({ status: "error", message: "Invalid group or member ID" });
  }
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can promote admins" });
  }
  if (!ensureMember(group, memberId)) {
    return res.status(400).json({ status: "error", message: "User is not a group member" });
  }
  if (!(group.admins || []).some((a) => String(a) === String(memberId))) {
    group.admins = [...(group.admins || []), memberId];
    await group.save();
  }
  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_updated", group);
  res.status(200).json({ status: "success", data: group });
});

exports.demoteGroupAdmin = catchAsync(async (req, res) => {
  const { id, memberId } = req.params;
  if (!isValidId(id) || !isValidId(memberId)) {
    return res.status(400).json({ status: "error", message: "Invalid group or member ID" });
  }
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (String(group.createdBy) !== String(req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only the group creator can remove admins" });
  }
  group.admins = (group.admins || []).filter((a) => String(a) !== String(memberId));
  await group.save();
  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_updated", group);
  res.status(200).json({ status: "success", data: group });
});

exports.generateGroupInviteCode = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) {
    return res.status(400).json({ status: "error", message: "Invalid group ID" });
  }
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can manage invite links" });
  }
  group.inviteCode = crypto.randomBytes(6).toString("hex");
  group.inviteEnabled = true;
  await group.save();
  res.status(200).json({ status: "success", data: { inviteCode: group.inviteCode } });
});

exports.joinGroupByInvite = catchAsync(async (req, res) => {
  const inviteCode = String(req.params.inviteCode || "").trim();
  if (!/^[a-f0-9]{6,32}$/i.test(inviteCode)) {
    return res.status(400).json({ status: "error", message: "Invalid invite code" });
  }
  const group = await Group.findOne({ inviteCode, inviteEnabled: true });
  if (!group) {
    return res.status(404).json({ status: "error", message: "Invite link is invalid or disabled" });
  }
  if (!ensureMember(group, req.user._id)) {
    const creator = await User.findById(group.createdBy).select("blocked_users").lean();
    const myIdStr = String(req.user._id);
    const isBlocked =
      (creator?.blocked_users || []).some((b) => String(b) === myIdStr) ||
      (req.user.blocked_users || []).some((b) => String(b) === String(group.createdBy));
    if (isBlocked) {
      return res.status(403).json({ status: "error", message: "Unable to join this group" });
    }
    group.members.push(req.user._id);
    group.memberNames.push(`${req.user.firstName || ""} ${req.user.lastName || ""}`.trim());
    await group.save();
    await GroupMessage.create({
      group: group._id,
      sender: req.user._id,
      type: "System",
      text: `${req.user.firstName || "Someone"} joined via invite link`,
    });
  }
  const io = req.app.get("io");
  if (io) io.to(`group_${group._id}`).emit("group_updated", group);
  res.status(200).json({ status: "success", data: group });
});

exports.getGroupMessages = catchAsync(async (req, res) => {
  const { id } = req.params;
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid group ID" });
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Not a group member" });
  }

  const query = {
    group: id,
    deletedFor: { $ne: req.user._id },
  };
  if (req.query.before) {
    query.createdAt = { $lt: new Date(req.query.before) };
  }

  const docs = await GroupMessage.find(query)
    .populate("sender", "_id firstName lastName avatar")
    .populate("reactions.user", "_id firstName lastName")
    .sort({ createdAt: -1 })
    .limit(limit);

  res.status(200).json({
    status: "success",
    data: docs.reverse(),
  });
});

exports.sendGroupMessage = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid group ID" });
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Not a group member" });
  }
  if (group.onlyAdminsCanMessage && !ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can send messages in this group" });
  }

  const {
    type = "Text",
    text = "",
    file = "",
    fileName = "",
    duration = 0,
    replyTo = null,
    mentions = [],
    poll = null,
    location = null,
    song = null,
    viewOnce = false,
  } = req.body;

  const allowedTypes = ["Text", "Media", "Image", "Video", "Audio", "Voice", "Document", "Doc", "Poll", "Location", "Link", "Sticker"];
  const safeType = allowedTypes.includes(type) ? type : "Text";
  const safeText = String(text || "").slice(0, 4000);
  if (safeType === "Text" && !safeText.trim()) {
    return res.status(400).json({ status: "error", message: "Message text is required" });
  }

  let storedFile = file;
  if (storedFile) {
    const stored = await storeMediaPayload(storedFile, { folder: "trackon/groups" });
    storedFile = stored.url;
  }

  const timerMs = TIMER_MS_MAP[group.disappearingTimer] || 0;
  const expiresAt = timerMs > 0 ? new Date(Date.now() + timerMs) : null;

  const msg = await GroupMessage.create({
    group: id,
    sender: req.user._id,
    type: safeType,
    text: safeText,
    file: storedFile,
    fileName: String(fileName || "").slice(0, 200),
    duration: Number(duration) || 0,
    replyTo: isValidId(replyTo) ? replyTo : undefined,
    mentions: Array.isArray(mentions) ? mentions.filter(isValidId) : [],
    poll:
      safeType === "Poll" && poll?.question && Array.isArray(poll.options)
        ? {
            question: String(poll.question).trim().slice(0, 200),
            options: poll.options
              .slice(0, 12)
              .map((o) => ({ text: String(typeof o === "string" ? o : o?.text || "").trim().slice(0, 100), votes: [] }))
              .filter((o) => o.text),
            multiSelect: Boolean(poll.multiSelect),
          }
        : undefined,
    location: safeType === "Location" && location ? location : undefined,
    song: song || undefined,
    viewOnce: Boolean(viewOnce),
    readBy: [req.user._id],
    expiresAt,
  });

  await msg.populate("sender", "_id firstName lastName avatar");

  const preview =
    type === "Poll"
      ? `📊 Poll: ${poll?.question || "Vote now"}`
      : type === "Location"
      ? `📍 Location shared`
      : type === "Voice"
      ? "🎤 Voice message"
      : text || fileName || "Attachment";

  group.lastMessage = `${req.user.firstName || "User"}: ${preview}`.slice(0, 120);
  group.lastMessageAt = new Date();
  group.lastMessageSender = req.user.firstName || "";
  await group.save();

  const io = req.app.get("io");
  if (io) {
    io.to(`group_${id}`).emit("group_new_message", { groupId: id, message: msg });
  }

  res.status(201).json({ status: "success", data: msg });
});

exports.voteGroupPoll = catchAsync(async (req, res) => {
  const { id, msgId } = req.params;
  const { optionIndex } = req.body;
  if (!isValidId(id) || !isValidId(msgId)) {
    return res.status(400).json({ status: "error", message: "Invalid group or message ID" });
  }
  const group = await Group.findById(id).select("members createdBy").lean();
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Not a member of this group" });
  }
  const msg = await GroupMessage.findOne({ _id: msgId, group: id, type: "Poll" });
  if (!msg || !msg.poll) return res.status(404).json({ status: "error", message: "Poll not found" });

  const idx = Number(optionIndex);
  if (isNaN(idx) || idx < 0 || idx >= msg.poll.options.length) {
    return res.status(400).json({ status: "error", message: "Invalid option" });
  }
  const uid = String(req.user._id);
  if (!msg.poll.multiSelect) {
    msg.poll.options.forEach((opt, i) => {
      if (i !== idx) opt.votes = opt.votes.filter((v) => String(v) !== uid);
    });
  }
  const target = msg.poll.options[idx];
  const exists = target.votes.some((v) => String(v) === uid);
  target.votes = exists ? target.votes.filter((v) => String(v) !== uid) : [...target.votes, req.user._id];
  await msg.save();

  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_message_updated", { groupId: id, message: msg });
  res.status(200).json({ status: "success", data: msg });
});

// ==========================================
// GLOBAL SEARCH (messages, groups, files, links, users)
// ==========================================
exports.globalSearch = catchAsync(async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) {
    return res.status(200).json({
      status: "success",
      data: { messages: [], groupMessages: [], files: [], links: [], contacts: [] },
    });
  }
  const regex = new RegExp(q.slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const uid = req.user._id;
  const myBlocked = req.user.blocked_users || [];

  const [convs, myGroups, blockedMe, contacts] = await Promise.all([
    // Projection omits heavy base64 file payloads from search RAM scan!
    OneToOneMessage.find(
      { participants: uid },
      {
        participants: 1,
        "messages._id": 1,
        "messages.text": 1,
        "messages.fileName": 1,
        "messages.type": 1,
        "messages.created_at": 1,
        "messages.deleted": 1,
        "messages.deleted_for": 1,
      }
    )
      .populate("participants", "_id firstName lastName avatar")
      .lean(),
    Group.find({ members: uid }).select("_id name avatar").lean(),
    User.find({ blocked_users: uid }).select("_id").lean(),
    User.find({
      _id: { $nin: [uid, ...myBlocked] },
      verified: true,
      $or: [{ firstName: regex }, { lastName: regex }],
    })
      .select("_id firstName lastName avatar status about privacy")
      .limit(10)
      .lean(),
  ]);
  const blockedMeSet = new Set(blockedMe.map((u) => String(u._id)));
  const safeContacts = contacts
    .filter((c) => !blockedMeSet.has(String(c._id)))
    .map((c) => ({
      _id: c._id,
      firstName: c.firstName,
      lastName: c.lastName,
      avatar: c.privacy?.profilePhoto === "Nobody" ? "" : c.avatar,
      status: c.privacy?.lastSeen === "Nobody" ? "Offline" : c.status,
      about: c.privacy?.about === "Nobody" ? "" : c.about,
    }));

  const messages = [];
  const files = [];
  const links = [];

  for (const c of convs) {
    const partner = (c.participants || []).find((p) => String(p._id) !== String(uid));
    const partnerName = partner ? `${partner.firstName || ""} ${partner.lastName || ""}`.trim() : "Chat";
    for (const m of c.messages || []) {
      if (m.deleted) continue;
      if ((m.deleted_for || []).some((id) => String(id) === String(uid))) continue;
      const textMatch = m.text && regex.test(m.text);
      const fileMatch = m.fileName && regex.test(m.fileName);
      if (textMatch || fileMatch) {
        const hit = {
          id: m._id,
          conversationId: c._id,
          partnerName,
          partnerAvatar: partner?.avatar || "",
          type: m.type,
          text: m.text || "",
          fileName: m.fileName || "",
          created_at: m.created_at,
        };
        if (messages.length < 40) messages.push(hit);
        if (m.fileName && files.length < 20) files.push(hit);
        if (m.text && /https?:\/\//i.test(m.text) && links.length < 20) links.push(hit);
      }
    }
  }

  const groupIds = myGroups.map((g) => g._id);
  const groupNameMap = new Map(myGroups.map((g) => [String(g._id), g.name]));
  const gMsgs = groupIds.length
    ? await GroupMessage.find({
        group: { $in: groupIds },
        deleted: { $ne: true },
        $or: [{ text: regex }, { fileName: regex }],
      })
        .populate("sender", "_id firstName lastName")
        .sort({ createdAt: -1 })
        .limit(25)
        .lean()
    : [];

  res.status(200).json({
    status: "success",
    data: {
      messages: messages.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
      groupMessages: gMsgs.map((m) => ({
        id: m._id,
        groupId: m.group,
        groupName: groupNameMap.get(String(m.group)) || "Group",
        senderName: `${m.sender?.firstName || ""} ${m.sender?.lastName || ""}`.trim(),
        text: m.text,
        type: m.type,
        fileName: m.fileName,
        createdAt: m.createdAt,
      })),
      files,
      links,
      contacts: safeContacts,
    },
  });
});

// ==========================================
// TIME CHAT (SCHEDULED MESSAGES)
// ==========================================
exports.getScheduledMessages = catchAsync(async (req, res) => {
  const list = await ScheduledMessage.find({ owner: req.user._id })
    .populate("to", "_id firstName lastName avatar")
    .populate("groupId", "_id name avatar")
    .sort({ status: 1, sendAt: 1 })
    .limit(100);
  res.status(200).json({ status: "success", data: list });
});

exports.createScheduledMessage = catchAsync(async (req, res) => {
  const {
    scope = "direct",
    conversationId,
    groupId,
    to,
    text,
    sendAt,
    delayMinutes,
    type = "Text",
    timezone = "UTC",
  } = req.body;

  if (!text || !String(text).trim()) {
    return res.status(400).json({ status: "error", message: "Message text is required" });
  }
  if (scope !== "direct" && scope !== "group") {
    return res.status(400).json({ status: "error", message: "Invalid scheduling scope" });
  }
  if (scope === "direct" && !isValidId(conversationId) && !isValidId(to)) {
    return res.status(400).json({ status: "error", message: "Please select a contact or chat" });
  }
  if (scope === "group" && !isValidId(groupId)) {
    return res.status(400).json({ status: "error", message: "Please select a group" });
  }

  let resolvedTo = isValidId(to) ? to : null;

  // Verify caller is authorized for target conversation/group and not blocked
  if (scope === "group") {
    const grp = await Group.findById(groupId).select("members admins createdBy onlyAdminsCanMessage").lean();
    if (!grp || !ensureMember(grp, req.user._id)) {
      return res.status(403).json({ status: "error", message: "You are not a member of this group" });
    }
    if (grp.onlyAdminsCanMessage && !ensureAdmin(grp, req.user._id)) {
      return res.status(403).json({ status: "error", message: "Only admins can schedule messages in this group" });
    }
  } else if (isValidId(conversationId)) {
    const conv = await OneToOneMessage.findOne({ _id: conversationId, participants: req.user._id })
      .select("_id participants")
      .lean();
    if (!conv) {
      return res.status(403).json({ status: "error", message: "Not authorized for this conversation" });
    }
    const other = (conv.participants || []).find((p) => String(p) !== String(req.user._id));
    if (other) {
      resolvedTo = other;
      const otherUser = await User.findById(other).select("blocked_users").lean();
      const isBlocked =
        (otherUser?.blocked_users || []).some((b) => String(b) === String(req.user._id)) ||
        (req.user.blocked_users || []).some((b) => String(b) === String(other));
      if (isBlocked) {
        return res.status(403).json({ status: "error", message: "Cannot schedule message to a blocked user" });
      }
    }
  } else if (isValidId(to)) {
    const targetUser = await User.findById(to).select("blocked_users").lean();
    if (!targetUser) {
      return res.status(404).json({ status: "error", message: "Recipient not found" });
    }
    const isBlocked =
      (targetUser.blocked_users || []).some((b) => String(b) === String(req.user._id)) ||
      (req.user.blocked_users || []).some((b) => String(b) === String(to));
    if (isBlocked) {
      return res.status(403).json({ status: "error", message: "Cannot schedule message to a blocked user" });
    }
  }

  let sendDate;
  if (delayMinutes !== undefined && delayMinutes !== null && Number(delayMinutes) > 0) {
    const mins = Math.min(Math.max(Number(delayMinutes), 1 / 6), 43200);
    // Use server clock when user picks a relative delay (e.g. 15 min later)
    sendDate = new Date(Date.now() + mins * 60 * 1000);
  } else {
    sendDate = new Date(sendAt);
  }

  const maxFutureMs = 365 * 24 * 60 * 60 * 1000;
  if (isNaN(sendDate.getTime()) || sendDate.getTime() < Date.now() + 10000) {
    return res.status(400).json({
      status: "error",
      message: "Time Chat must be at least 10 seconds in the future",
    });
  }
  if (sendDate.getTime() > Date.now() + maxFutureMs) {
    return res.status(400).json({
      status: "error",
      message: "Time Chat cannot be scheduled more than 1 year in advance",
    });
  }

  const safeType = ["Text", "Link"].includes(type) ? type : "Text";
  const safeTz = String(timezone || "UTC").trim().slice(0, 64) || "UTC";

  const doc = await ScheduledMessage.create({
    owner: req.user._id,
    scope,
    conversationId: isValidId(conversationId) ? conversationId : null,
    groupId: isValidId(groupId) ? groupId : null,
    to: resolvedTo,
    type: safeType,
    text: String(text).trim().slice(0, 4000),
    sendAt: sendDate,
    timezone: safeTz,
    status: "pending",
  });
  await doc.populate("to", "_id firstName lastName avatar");
  await doc.populate("groupId", "_id name avatar");

  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    io.to(uid).to(`user_${uid}`).emit("time_chat_updated", { action: "created", item: doc });
  }
  res.status(201).json({ status: "success", data: doc });
});

exports.updateScheduledMessage = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid ID" });
  const doc = await ScheduledMessage.findOne({
    _id: id,
    owner: req.user._id,
    status: { $in: ["pending", "failed"] },
  });
  if (!doc) {
    return res.status(404).json({ status: "error", message: "Editable Time Chat message not found" });
  }

  if (typeof req.body.text === "string" && req.body.text.trim()) {
    doc.text = req.body.text.trim().slice(0, 4000);
  }
  if (req.body.delayMinutes !== undefined && Number(req.body.delayMinutes) > 0) {
    const mins = Math.min(Math.max(Number(req.body.delayMinutes), 1 / 6), 43200);
    doc.sendAt = new Date(Date.now() + mins * 60 * 1000);
  } else if (req.body.sendAt) {
    const nextDate = new Date(req.body.sendAt);
    const maxFutureMs = 365 * 24 * 60 * 60 * 1000;
    if (isNaN(nextDate.getTime()) || nextDate.getTime() < Date.now() + 10000) {
      return res.status(400).json({
        status: "error",
        message: "New send time must be at least 10 seconds in the future",
      });
    }
    if (nextDate.getTime() > Date.now() + maxFutureMs) {
      return res.status(400).json({
        status: "error",
        message: "Time Chat cannot be scheduled more than 1 year in advance",
      });
    }
    doc.sendAt = nextDate;
  }
  if (typeof req.body.timezone === "string" && req.body.timezone.trim()) {
    doc.timezone = req.body.timezone.trim().slice(0, 64);
  }
  // If rescheduling a previously failed message, return it cleanly to pending
  if (doc.status === "failed") {
    doc.status = "pending";
    doc.error = "";
    doc.deliveryAttempts = 0;
    doc.sendingStartedAt = null;
  }
  await doc.save();
  await doc.populate("to", "_id firstName lastName avatar");
  await doc.populate("groupId", "_id name avatar");

  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    io.to(uid).to(`user_${uid}`).emit("time_chat_updated", { action: "updated", item: doc });
  }
  res.status(200).json({ status: "success", data: doc });
});

exports.sendScheduledMessageNow = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid ID" });
  const doc = await ScheduledMessage.findOneAndUpdate(
    { _id: id, owner: req.user._id, status: "pending" },
    { $set: { status: "sending", sendingStartedAt: new Date() }, $inc: { deliveryAttempts: 1 } },
    { new: true }
  );
  if (!doc) {
    return res.status(404).json({ status: "error", message: "Pending Time Chat message not found" });
  }
  const { deliverScheduledMessage } = require("../socket/backgroundWorkers");
  const io = req.app.get("io");
  try {
    await deliverScheduledMessage(io, doc);
    res.status(200).json({ status: "success", message: "Sent now!", data: doc });
  } catch (err) {
    doc.status = "failed";
    doc.error = String(err?.message || err);
    await doc.save();
    res.status(400).json({ status: "error", message: doc.error });
  }
});

exports.deleteScheduledMessage = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid ID" });
  const updated = await ScheduledMessage.findOneAndUpdate(
    { _id: id, owner: req.user._id, status: { $in: ["pending", "failed"] } },
    { $set: { status: "cancelled" } },
    { new: true }
  );
  if (!updated) {
    return res.status(404).json({ status: "error", message: "Pending Time Chat message not found" });
  }
  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    io.to(uid).to(`user_${uid}`).emit("time_chat_updated", { action: "cancelled", id });
  }
  res.status(200).json({ status: "success", message: "Time Chat message cancelled", data: updated });
});

// ==========================================
// MOOD NOTES (24h bubbles over avatars)
// ==========================================
exports.getMoodNotes = catchAsync(async (req, res) => {
  const myBlockedSet = new Set((req.user.blocked_users || []).map(String));
  const friendIds = (req.user.friends || [])
    .map((f) => String(f?._id || f))
    .filter((fid) => !myBlockedSet.has(fid));
  const blockedMe = await User.find({ blocked_users: req.user._id }).select("_id").lean();
  const blockedMeSet = new Set(blockedMe.map((u) => String(u._id)));
  const visibleIds = friendIds.filter((fid) => !blockedMeSet.has(fid));

  const notes = await MoodNote.find({
    author: { $in: [...visibleIds, req.user._id] },
    expiresAt: { $gt: new Date() },
  })
    .populate("author", "_id firstName lastName avatar")
    .sort({ createdAt: -1 });
  res.status(200).json({ status: "success", data: notes });
});

exports.upsertMoodNote = catchAsync(async (req, res) => {
  const text = String(req.body.text || "").trim().slice(0, 60);
  const emoji = String(req.body.emoji || "💬").slice(0, 8);
  const background = req.body.background || "linear-gradient(135deg, #667eea 0%, #764ba2 100%)";
  if (!text) return res.status(400).json({ status: "error", message: "Note text is required" });

  await MoodNote.deleteMany({ author: req.user._id });
  const note = await MoodNote.create({
    author: req.user._id,
    text,
    emoji,
    background,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  await note.populate("author", "_id firstName lastName avatar");

  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
    let chain = io.to(uid).to(`user_${uid}`);
    friendIds.forEach((fid) => {
      chain = chain.to(fid).to(`user_${fid}`);
    });
    chain.emit("mood_note_updated", note);
  }
  res.status(201).json({ status: "success", data: note });
});

exports.deleteMoodNote = catchAsync(async (req, res) => {
  await MoodNote.deleteMany({ author: req.user._id });
  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
    let chain = io.to(uid).to(`user_${uid}`);
    friendIds.forEach((fid) => {
      chain = chain.to(fid).to(`user_${fid}`);
    });
    chain.emit("mood_note_deleted", { authorId: uid });
  }
  res.status(200).json({ status: "success", message: "Note cleared" });
});

// ==========================================
// STATUS 2.0 (Reactions, Highlights, Privacy)
// ==========================================
exports.reactToStatus = catchAsync(async (req, res) => {
  const { id } = req.params;
  const emoji = String(req.body.emoji || "").trim().slice(0, 8);
  if (!isValidId(id) || !emoji) return res.status(400).json({ status: "error", message: "Status ID and emoji required" });
  const statusDoc = await Status.findById(id);
  if (!statusDoc) return res.status(404).json({ status: "error", message: "Status not found" });

  const authorId = String(statusDoc.author);
  const uid = String(req.user._id);
  if (authorId !== uid) {
    const author = await User.findById(authorId).select("friends blocked_users").lean();
    const isFriend = (author?.friends || []).some((f) => String(f) === uid);
    const isBlocked =
      (author?.blocked_users || []).some((b) => String(b) === uid) ||
      (req.user.blocked_users || []).some((b) => String(b) === authorId);
    if (!isFriend || isBlocked) {
      return res.status(403).json({ status: "error", message: "Not authorized to react to this status" });
    }
  }

  const existingIdx = (statusDoc.reactions || []).findIndex((r) => String(r.user) === uid);
  if (existingIdx >= 0) {
    statusDoc.reactions[existingIdx].emoji = emoji;
    statusDoc.reactions[existingIdx].createdAt = new Date();
  } else {
    statusDoc.reactions.push({ user: req.user._id, emoji, createdAt: new Date() });
  }
  await statusDoc.save({ validateModifiedOnly: true });

  const io = req.app.get("io");
  if (io) {
    io.to(authorId).to(`user_${authorId}`).emit("status_reacted", {
      statusId: statusDoc._id,
      authorId: statusDoc.author,
      user: { _id: req.user._id, firstName: req.user.firstName, lastName: req.user.lastName },
      emoji,
    });
  }
  res.status(200).json({ status: "success", data: statusDoc.reactions });
});

exports.toggleStatusHighlight = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid status ID" });
  const statusDoc = await Status.findById(id);
  if (!statusDoc) return res.status(404).json({ status: "error", message: "Status not found" });
  if (String(statusDoc.author) !== String(req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only the author can highlight a status" });
  }
  statusDoc.isHighlight = !statusDoc.isHighlight;
  if (statusDoc.isHighlight) {
    statusDoc.highlightTitle = String(req.body.title || "Highlight").trim().slice(0, 40);
    statusDoc.expiresAt = null; // Prevents Mongo TTL deletion
  } else {
    statusDoc.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  }
  await statusDoc.save({ validateModifiedOnly: true });
  res.status(200).json({ status: "success", data: statusDoc });
});

exports.getHighlights = catchAsync(async (req, res) => {
  const targetUserId = req.params.userId === "me" ? req.user._id : req.params.userId;
  if (!isValidId(targetUserId)) return res.status(400).json({ status: "error", message: "Invalid user ID" });
  const myId = String(req.user._id);
  if (String(targetUserId) !== myId) {
    const target = await User.findById(targetUserId).select("friends blocked_users").lean();
    if (!target) return res.status(404).json({ status: "error", message: "User not found" });
    const isFriend = (target.friends || []).some((f) => String(f) === myId);
    const isBlocked =
      (target.blocked_users || []).some((b) => String(b) === myId) ||
      (req.user.blocked_users || []).some((b) => String(b) === String(targetUserId));
    if (!isFriend || isBlocked) {
      return res.status(403).json({ status: "error", message: "Not authorized to view highlights" });
    }
  }
  const docs = await Status.find({ author: targetUserId, isHighlight: true })
    .populate("author", "_id firstName lastName avatar")
    .sort({ createdAt: -1 });
  res.status(200).json({ status: "success", data: docs });
});

exports.updateStatusPrivacy = catchAsync(async (req, res) => {
  const { mode = "contacts", excludedIds = [], includedIds = [] } = req.body;
  if (!["contacts", "except", "only"].includes(mode)) {
    return res.status(400).json({ status: "error", message: "Invalid privacy mode" });
  }
  const user = await User.findByIdAndUpdate(
    req.user._id,
    {
      $set: {
        statusPrivacy: {
          mode,
          excludedIds: Array.isArray(excludedIds) ? excludedIds.filter(isValidId) : [],
          includedIds: Array.isArray(includedIds) ? includedIds.filter(isValidId) : [],
        },
      },
    },
    { new: true }
  ).select("statusPrivacy");
  res.status(200).json({ status: "success", data: user.statusPrivacy });
});

// ==========================================
// SHAREABLE CALL LINKS
// ==========================================
exports.getCallLinks = catchAsync(async (req, res) => {
  const links = await CallLink.find({ creator: req.user._id, active: true })
    .sort({ createdAt: -1 })
    .limit(20);
  res.status(200).json({ status: "success", data: links });
});

exports.createCallLink = catchAsync(async (req, res) => {
  const code = crypto.randomBytes(5).toString("hex");
  const link = await CallLink.create({
    code,
    creator: req.user._id,
    title: String(req.body.title || "Track-Chat Call").trim().slice(0, 80),
    callType: req.body.callType === "audio" ? "audio" : "video",
  });
  res.status(201).json({ status: "success", data: link });
});

exports.getCallLinkByCode = catchAsync(async (req, res) => {
  const code = String(req.params.code || "").trim();
  if (!/^[a-f0-9]{6,32}$/i.test(code)) {
    return res.status(400).json({ status: "error", message: "Invalid call link code" });
  }
  const link = await CallLink.findOne({
    code,
    active: true,
    $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false } }],
  })
    .populate("creator", "_id firstName lastName avatar")
    .populate("participants.user", "_id firstName lastName avatar");
  if (!link) return res.status(404).json({ status: "error", message: "Call link not found or expired" });
  res.status(200).json({ status: "success", data: link });
});

exports.joinCallLink = catchAsync(async (req, res) => {
  const code = String(req.params.code || "").trim();
  if (!/^[a-f0-9]{6,32}$/i.test(code)) {
    return res.status(400).json({ status: "error", message: "Invalid call link code" });
  }
  const link = await CallLink.findOne({
    code,
    active: true,
    $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false } }],
  });
  if (!link) return res.status(404).json({ status: "error", message: "Call link not found or expired" });
  const uid = String(req.user._id);
  if (!link.participants.some((p) => String(p.user) === uid)) {
    link.participants.push({ user: req.user._id, joinedAt: new Date() });
    await link.save();
  }
  res.status(200).json({ status: "success", data: link });
});

exports.revokeCallLink = catchAsync(async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ status: "error", message: "Invalid call link ID" });
  }
  await CallLink.findOneAndUpdate(
    { _id: req.params.id, creator: req.user._id },
    { $set: { active: false } }
  );
  res.status(200).json({ status: "success", message: "Call link revoked" });
});

// ==========================================
// CUSTOM STICKERS
// ==========================================
exports.getStickers = catchAsync(async (req, res) => {
  const stickers = await CustomSticker.find({ owner: req.user._id }).sort({ createdAt: -1 }).limit(100);
  res.status(200).json({ status: "success", data: stickers });
});

exports.createSticker = catchAsync(async (req, res) => {
  const { name = "Custom Sticker", pack = "My Stickers", dataUrl } = req.body;
  if (!dataUrl || typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
    return res.status(400).json({ status: "error", message: "Valid image data URL required" });
  }
  const stored = await storeMediaPayload(dataUrl, {
    folder: "trackon/stickers",
    resourceType: "image",
    imageOnly: true,
  });
  const sticker = await CustomSticker.create({
    owner: req.user._id,
    name: String(name).trim().slice(0, 40),
    pack: String(pack).trim().slice(0, 30),
    dataUrl: stored.url,
  });
  res.status(201).json({ status: "success", data: sticker });
});

exports.deleteSticker = catchAsync(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ status: "error", message: "Invalid sticker ID" });
  await CustomSticker.findOneAndDelete({ _id: req.params.id, owner: req.user._id });
  res.status(200).json({ status: "success", message: "Sticker removed" });
});

// ==========================================
// CONVERSATION PINNED & RETENTION
// ==========================================
exports.getPinnedMessages = catchAsync(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ status: "error", message: "Invalid conversation ID" });
  const conv = await OneToOneMessage.findOne({ _id: req.params.id, participants: req.user._id }).lean();
  if (!conv) return res.status(404).json({ status: "error", message: "Conversation not found" });
  const pinned = (conv.messages || []).filter((m) => m.pinned && !m.deleted);
  res.status(200).json({ status: "success", data: pinned });
});

exports.setConversationRetention = catchAsync(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ status: "error", message: "Invalid conversation ID" });
  const timer = String(req.body.timer || "Off");
  if (!Object.prototype.hasOwnProperty.call(TIMER_MS_MAP, timer)) {
    return res.status(400).json({ status: "error", message: "Invalid retention timer value" });
  }
  const conv = await OneToOneMessage.findOneAndUpdate(
    { _id: req.params.id, participants: req.user._id },
    { $set: { disappearingTimer: timer } },
    { new: true }
  );
  if (!conv) return res.status(404).json({ status: "error", message: "Conversation not found" });
  const io = req.app.get("io");
  if (io) {
    let chain = null;
    conv.participants.forEach((pid) => {
      const s = String(pid);
      chain = chain ? chain.to(s).to(`user_${s}`) : io.to(s).to(`user_${s}`);
    });
    if (chain) chain.emit("conversation_retention_updated", { conversation_id: String(conv._id), timer });
  }
  res.status(200).json({ status: "success", data: { disappearingTimer: timer } });
});

// ==========================================
// AI HELPERS (Smart Replies, Summary, Translation)
// Uses GEMINI_API_KEY / OPENAI_API_KEY if configured;
// falls back cleanly to built-in local heuristics / MyMemory HTTPS translate.
// ==========================================
async function callGeminiIfConfigured(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || typeof fetch !== "function") return null;
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }
    );
    if (!resp.ok) return null;
    const json = await resp.json();
    return json?.candidates?.[0]?.content?.parts?.[0]?.text || null;
  } catch {
    return null;
  }
}

exports.getSmartReplies = catchAsync(async (req, res) => {
  const { lastMessage = "", tone = "friendly" } = req.body;
  const text = String(lastMessage).trim().slice(0, 1000);
  const safeTone = ["friendly", "formal", "casual", "short"].includes(tone) ? tone : "friendly";
  const aiRaw = await callGeminiIfConfigured(
    `Give exactly 3 short (${safeTone}) chat reply suggestions to: "${text}". Return them separated by || only, no numbering.`
  );
  if (aiRaw) {
    const suggestions = aiRaw
      .split("||")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean)
      .slice(0, 3);
    if (suggestions.length) {
      return res.status(200).json({ status: "success", provider: "gemini", data: suggestions });
    }
  }

  // Contextual built-in smart replies (zero external key required)
  const lower = text.toLowerCase();
  let suggestions = ["Sounds good! 👍", "Got it, thanks!", "Let me check and get back to you"];
  if (/\?/.test(lower)) {
    if (/when|time|today|tomorrow|meet/.test(lower)) {
      suggestions = ["I'm free later today!", "Let's do tomorrow 👍", "What time works for you?"];
    } else if (/where|location|address/.test(lower)) {
      suggestions = ["I'll share my location 📍", "On my way there!", "Let's meet at the usual spot"];
    } else {
      suggestions = ["Yes, definitely! ✅", "Not sure yet, I'll check", "Good question—one sec"];
    }
  } else if (/happy birthday|congrats|congratulations|🎉|🎂/.test(lower)) {
    suggestions = ["Thank you so much! 🥳", "Aww thanks a lot! ❤️", "Appreciate it! Let's celebrate soon 🎉"];
  } else if (/sorry|my bad|late/.test(lower)) {
    suggestions = ["No worries at all! 😊", "All good, take your time", "Thanks for letting me know 👍"];
  } else if (/thank|thx|ty/.test(lower)) {
    suggestions = ["You're welcome! 😊", "Anytime! 👍", "Happy to help!"];
  } else if (/hi|hello|hey|sup/.test(lower)) {
    suggestions = ["Hey! How's it going? 👋", "Hi there! 😊", "Hey! What's up?"];
  } else if (tone === "formal") {
    suggestions = ["Understood, thank you.", "I will follow up shortly.", "That works well for me."];
  }
  res.status(200).json({ status: "success", provider: "built-in", data: suggestions });
});

exports.summarizeChat = catchAsync(async (req, res) => {
  const { messages = [] } = req.body;
  const lines = (Array.isArray(messages) ? messages : [])
    .slice(-40)
    .map((m) => `${String(m?.sender || "User").slice(0, 40)}: ${String(m?.text || "").trim().slice(0, 500)}`)
    .filter((l) => l.length > 4);

  if (lines.length === 0) {
    return res.status(200).json({
      status: "success",
      provider: "built-in",
      data: { summary: "No recent text messages to summarize.", highlights: [], count: 0 },
    });
  }

  const aiRaw = await callGeminiIfConfigured(
    `Summarize these recent chat messages in 2-3 concise bullet points:\n${lines.join("\n")}`
  );
  if (aiRaw) {
    return res.status(200).json({
      status: "success",
      provider: "gemini",
      data: { summary: aiRaw.trim(), count: lines.length },
    });
  }

  // Extractive summary (zero external key required)
  const questions = lines.filter((l) => l.includes("?")).slice(-3);
  const links = lines.filter((l) => /https?:\/\//i.test(l)).slice(-2);
  const latest = lines.slice(-3);
  const parts = [`${lines.length} recent messages reviewed.`];
  if (questions.length) parts.push(`Open questions: ${questions.join(" • ")}`);
  if (links.length) parts.push(`Shared links detected (${links.length}).`);
  parts.push(`Latest updates: ${latest.join(" | ")}`);

  res.status(200).json({
    status: "success",
    provider: "built-in",
    data: {
      summary: parts.join("\n"),
      questions,
      count: lines.length,
    },
  });
});

exports.translateMessage = catchAsync(async (req, res) => {
  const { text = "", targetLang = "en" } = req.body;
  const clean = String(text).trim().slice(0, 2000);
  if (!clean) return res.status(400).json({ status: "error", message: "Text is required" });
  const rawLang = String(targetLang || "en").trim();
  const lang = /^[a-z]{2}(-[A-Z]{2})?$/i.test(rawLang) ? rawLang : "en";

  const aiRaw = await callGeminiIfConfigured(
    `Translate the following message into language code "${lang}". Output ONLY the translated text:\n${clean}`
  );
  if (aiRaw) {
    return res.status(200).json({ status: "success", provider: "gemini", translated: aiRaw.trim(), targetLang: lang });
  }

  if (typeof fetch === "function") {
    try {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 500))}&langpair=autodetect|${encodeURIComponent(lang)}`;
      const resp = await fetch(url);
      if (resp.ok) {
        const json = await resp.json();
        const translated = json?.responseData?.translatedText;
        if (translated) {
          return res.status(200).json({
            status: "success",
            provider: "mymemory",
            translated,
            targetLang: lang,
          });
        }
      }
    } catch {
      // Fallback below
    }
  }

  res.status(200).json({
    status: "success",
    provider: "offline",
    translated: `[Translation unavailable offline] ${clean}`,
    targetLang: lang,
  });
});
