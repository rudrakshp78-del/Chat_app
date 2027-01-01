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
const { isSafeHttpUrl, signAuthToken } = require("../utils/authTokens");
const { computeCallDurationSeconds } = require("../utils/callHistory");
const PairingSession = require("../models/pairingSession");
const MessageReport = require("../models/messageReport");
const ModerationIncident = require("../models/moderationIncident");
const {
  AUDIENCE_USER_SELECT,
  resolveProfileForViewer,
  resolveMinimalUserForViewer,
  emitEventWithAudienceProfile,
} = require("../utils/audienceProfile");
const { buildDiscoverableUserQuery } = require("../utils/userDiscoveryFilter");
const {
  enforceContentModeration,
  getModerationCapabilities,
} = require("../utils/moderationService");
const { decryptMessageForClient, decryptTextAtRest } = require("../utils/messageCrypto");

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
  if (String(group.createdBy?._id || group.createdBy) === uid) return true;
  return (group.admins || []).some((a) => String(a?._id || a) === uid);
};

const ensureMember = (group, userId) => {
  const uid = String(userId);
  if (String(group.createdBy?._id || group.createdBy) === uid) return true;
  return (group.members || []).some((m) => String(m?._id || m) === uid);
};

const MAX_GROUP_MEMBERS = 256;

const emitGroupsListRefresh = (io, memberIds = [], extra = {}) => {
  if (!io || !Array.isArray(memberIds)) return;
  const seen = new Set();
  memberIds.forEach((rawId) => {
    const mid = String(rawId?._id || rawId || "");
    if (!mid || seen.has(mid)) return;
    seen.add(mid);
    io.to(mid).to(`user_${mid}`).emit("groups_updated", extra);
  });
};

const issueFreshToken = (userId, tokenVersion = 0, sessionId = null) =>
  signAuthToken(userId, tokenVersion, sessionId);

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

async function verifyUserPinWithLockout(userId, rawPin) {
  const pin = String(rawPin || "").trim();
  if (!/^\d{6}$/.test(pin)) {
    return { ok: false, status: 400, message: "PIN must be exactly 6 digits." };
  }
  const user = await User.findById(userId).select(
    "+security.twoStepPinHash +security.pinFailedAttempts +security.pinLockUntil security.twoStepEnabled"
  );
  if (!user?.security?.twoStepEnabled || !user?.security?.twoStepPinHash) {
    return { ok: true, twoStepEnabled: false };
  }
  if (user.security.pinLockUntil && new Date(user.security.pinLockUntil).getTime() > Date.now()) {
    return {
      ok: false,
      status: 429,
      message: "Too many incorrect PIN attempts. Please try again in 15 minutes.",
    };
  }
  const ok = await bcrypt.compare(pin, user.security.twoStepPinHash);
  if (!ok) {
    const nextFails = (Number(user.security.pinFailedAttempts) || 0) + 1;
    const lockUntil = nextFails >= MAX_PIN_ATTEMPTS ? new Date(Date.now() + PIN_LOCK_MS) : null;
    await User.updateOne(
      { _id: userId },
      {
        $set: {
          "security.pinFailedAttempts": nextFails >= MAX_PIN_ATTEMPTS ? 0 : nextFails,
          "security.pinLockUntil": lockUntil,
        },
      }
    );
    return {
      ok: false,
      status: lockUntil ? 429 : 400,
      message: lockUntil
        ? "Too many incorrect PIN attempts. PIN verification locked for 15 minutes."
        : `Incorrect 6-digit PIN (${Math.max(0, MAX_PIN_ATTEMPTS - nextFails)} attempt(s) remaining).`,
    };
  }
  if (user.security.pinFailedAttempts || user.security.pinLockUntil) {
    await User.updateOne(
      { _id: userId },
      { $set: { "security.pinFailedAttempts": 0, "security.pinLockUntil": null } }
    );
  }
  return { ok: true, twoStepEnabled: true };
}

// ==========================================
// STORAGE STATUS
// ==========================================
exports.getStorageStatus = catchAsync(async (req, res) => {
  res.status(200).json({ status: "success", data: getStorageStatus() });
});

exports.getModerationStatus = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select("moderationStrikes moderationRestrictedUntil moderationBanned")
    .lean();
  res.status(200).json({
    status: "success",
    data: {
      ...getModerationCapabilities(),
      accountStatus: {
        strikes: Number(user?.moderationStrikes || 0),
        restrictedUntil: user?.moderationRestrictedUntil || null,
        banned: Boolean(user?.moderationBanned),
      },
    },
  });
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
    { returnDocument: "after" }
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
    { returnDocument: "after" }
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
    const check = await verifyUserPinWithLockout(req.user._id, req.body.currentPin);
    if (!check.ok) {
      return res.status(check.status).json({ status: "error", message: check.message });
    }
  }
  const hash = await bcrypt.hash(pin, 12);
  await User.findByIdAndUpdate(req.user._id, {
    $set: {
      "security.twoStepEnabled": true,
      "security.twoStepPinHash": hash,
      "security.pinFailedAttempts": 0,
      "security.pinLockUntil": null,
    },
  });
  res.status(200).json({
    status: "success",
    message: "Two-step verification PIN enabled on server",
    data: { twoStepEnabled: true },
  });
});

exports.verifyTwoStepPin = catchAsync(async (req, res) => {
  const check = await verifyUserPinWithLockout(req.user._id, req.body.pin);
  if (!check.ok) {
    return res.status(check.status).json({ status: "error", verified: false, message: check.message });
  }
  res.status(200).json({ status: "success", verified: true, twoStepEnabled: check.twoStepEnabled });
});

exports.disableTwoStepPin = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("+security.twoStepPinHash +password security.twoStepEnabled");
  if (user?.security?.twoStepEnabled && user?.security?.twoStepPinHash) {
    const currentPin = String(req.body?.currentPin || "").trim();
    const password = typeof req.body?.password === "string" ? req.body.password.slice(0, 200) : "";
    let verified = false;
    if (currentPin) {
      const pinCheck = await verifyUserPinWithLockout(req.user._id, currentPin);
      if (pinCheck.status === 429 && !password) {
        return res.status(429).json({ status: "error", message: pinCheck.message });
      }
      verified = pinCheck.ok;
    }
    if (!verified && password && user.password) {
      verified = await bcrypt.compare(password, user.password);
    }
    if (!verified) {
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
      "security.pinFailedAttempts": 0,
      "security.pinLockUntil": null,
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
  const safeDeviceName =
    typeof req.body?.deviceName === "string"
      ? req.body.deviceName.replace(/[<>]/g, "").trim().slice(0, 64) || "Current Device"
      : "Current Device";

  user.activeSessions = [
    {
      sessionId: newSessionId,
      deviceName: safeDeviceName,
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
  return { ok: true, publicKey: canonical, canonical, fingerprint: computeKeyFingerprint(canonical) };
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
  const blockedSet = new Set((ownerUser.blocked_users || []).map((b) => String(b)));
  const recipients = new Set([ownerId]);
  (ownerUser.friends || []).forEach((f) => {
    const id = String(f);
    if (!blockedSet.has(id)) recipients.add(id);
  });
  convs.forEach((c) => (c.participants || []).forEach((p) => {
    const id = String(p);
    if (!blockedSet.has(id)) recipients.add(id);
  }));
  groups.forEach((g) => (g.members || []).forEach((m) => {
    const id = String(m);
    if (!blockedSet.has(id)) recipients.add(id);
  }));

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

  const user = await User.findById(req.user._id).select("publicKey publicKeyUpdatedAt e2eeDevices friends blocked_users");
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
  const user = await User.findById(req.user._id).select("publicKey publicKeyUpdatedAt e2eeDevices friends blocked_users");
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
  const [user, conversations, groups, groupMsgs, statuses, audioCalls, videoCalls, notes, friendRequests, scheduledMessages, stickers, callLinks, reports] =
    await Promise.all([
      User.findById(uid).select("firstName lastName email phone signupChannel provider about links avatar status lastSeen privacy statusPrivacy audienceProfiles audienceProfilesEnabled archivedChats pinnedChats mutedChats createdAt friends blocked_users linkedDevices"),
      OneToOneMessage.find({ participants: uid }).select("participants messages.from messages.to messages.type messages.text messages.created_at messages.fileName messages.deleted messages.deleted_for").lean(),
      Group.find({ $or: [{ members: uid }, { createdBy: uid }] }).select("name description members admins createdAt").lean(),
      GroupMessage.find({ sender: uid, deletedFor: { $ne: uid } }).select("group type text fileName createdAt").limit(2000).lean(),
      Status.find({ author: uid }).select("type content createdAt isHighlight highlightTitle viewers").lean(),
      AudioCall.find({ $or: [{ from: uid }, { to: uid }] }).select("from to verdict startedAt acceptedAt endedAt").lean(),
      VideoCall.find({ $or: [{ from: uid }, { to: uid }] }).select("from to verdict startedAt acceptedAt endedAt").lean(),
      MoodNote.find({ author: uid }).select("text emoji createdAt expiresAt").lean(),
      FriendRequest.find({ $or: [{ sender: uid }, { recipient: uid }] }).select("sender recipient createdAt").lean(),
      ScheduledMessage.find({ owner: uid }).select("scope text type sendAt status createdAt").lean(),
      CustomSticker.find({ owner: uid }).select("name pack createdAt").lean(),
      CallLink.find({ creator: uid }).select("code title callType createdAt").lean(),
      MessageReport.find({ reporter: uid }).select("reason status createdAt").lean(),
    ]);

  const uidStr = String(uid);
  const report = {
    title: "Track-Chat Account Data Export",
    exportedAt: new Date().toISOString(),
    account: user,
    summary: {
      directConversations: conversations.length,
      totalDirectMessages: conversations.reduce(
        (s, c) =>
          s +
          (c.messages || []).filter(
            (m) => !(m.deleted_for || []).some((id) => String(id) === uidStr)
          ).length,
        0
      ),
      groups: groups.length,
      groupMessagesSent: groupMsgs.length,
      statuses: statuses.length,
      audioCalls: audioCalls.length,
      videoCalls: videoCalls.length,
      moodNotes: notes.length,
      friendRequests: friendRequests.length,
      scheduledMessages: scheduledMessages.length,
      stickers: stickers.length,
      callLinks: callLinks.length,
    },
    conversations: conversations.map((c) => ({
      ...c,
      messages: Array.isArray(c.messages)
        ? c.messages
            .filter((m) => !(m.deleted_for || []).some((id) => String(id) === uidStr))
            .map(decryptMessageForClient)
        : [],
    })),
    groups,
    groupMessagesSent: groupMsgs.map(decryptMessageForClient),
    statuses,
    audioCalls: audioCalls.map((c) => ({ ...c, duration: computeCallDurationSeconds(c) })),
    videoCalls: videoCalls.map((c) => ({ ...c, duration: computeCallDurationSeconds(c) })),
    moodNotes: notes,
    friendRequests,
    scheduledMessages: scheduledMessages.map(decryptMessageForClient),
    stickers,
    callLinks,
    reportsSubmitted: reports,
  };

  res.status(200).json({ status: "success", data: report });
});

exports.deleteAccount = catchAsync(async (req, res) => {
  const { confirmation, password, idToken } = req.body || {};
  if (confirmation !== "DELETE") {
    return res.status(400).json({
      status: "error",
      message: 'Please type "DELETE" to permanently delete your account.',
    });
  }
  const user = await User.findById(req.user._id).select("+password provider email");
  if (!user) {
    return res.status(404).json({ status: "error", message: "Account not found" });
  }
  if (user.provider === "local" && user.password) {
    if (!password || typeof password !== "string" || !(await user.correctPassword(password, user.password))) {
      return res.status(400).json({ status: "error", message: "Valid account password is required to delete your account." });
    }
  } else if (user.provider === "Google" && idToken && typeof idToken === "string") {
    const expectedClientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
    if (!expectedClientId) {
      return res.status(503).json({ status: "error", message: "Google verification unavailable." });
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    let resp;
    try {
      resp = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, { signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
    const info = resp.ok ? await resp.json() : null;
    if (!info || info.aud !== expectedClientId || String(info.email || "").toLowerCase() !== String(user.email || "").toLowerCase()) {
      return res.status(401).json({ status: "error", message: "Google re-authentication failed." });
    }
  } else if (user.provider !== "local" && process.env.GOOGLE_CLIENT_ID && req.body.requireReauth === true) {
    return res.status(400).json({ status: "error", message: "Fresh Google sign-in token required to delete this account." });
  }

  const uid = user._id;
  const userGroupMsgIds = await GroupMessage.find({ sender: uid }).select("_id").lean();
  const deletedGroupMsgIds = userGroupMsgIds.map((m) => m._id);

  // Reassign ownership or delete single-member groups created by this user
  const ownedGroups = await Group.find({ createdBy: uid }).select("_id members admins").lean();
  const ownedGroupOps = ownedGroups.map((g) => {
    const remainingMembers = (g.members || []).filter((m) => String(m) !== String(uid));
    if (remainingMembers.length === 0) {
      return Promise.all([
        GroupMessage.deleteMany({ group: g._id }),
        Group.findByIdAndDelete(g._id),
      ]);
    }
    const nextOwner = (g.admins || []).find((a) => String(a) !== String(uid)) || remainingMembers[0];
    return Group.updateOne(
      { _id: g._id },
      {
        $set: { createdBy: nextOwner },
        $pull: { members: uid, admins: uid },
        $addToSet: { admins: nextOwner },
      }
    );
  });

  await Promise.all([
    Status.deleteMany({ author: uid }),
    Status.updateMany({}, { $pull: { viewers: { user: uid }, reactions: { user: uid } } }),
    MoodNote.deleteMany({ author: uid }),
    ScheduledMessage.deleteMany({ owner: uid }),
    CustomSticker.deleteMany({ owner: uid }),
    PairingSession.deleteMany({ $or: [{ user: uid }, { verifiedBy: uid }] }),
    MessageReport.deleteMany({ $or: [{ reporter: uid }, { reportedUser: uid }] }),
    ModerationIncident.deleteMany({ user: uid }),
    ChatMessage.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    GroupMessage.deleteMany({ sender: uid }),
    GroupMessage.updateMany(
      {},
      {
        $pull: {
          readBy: uid,
          viewedBy: uid,
          reactions: { user: uid },
          "poll.options.$[].votes": uid,
        },
      }
    ),
    OneToOneMessage.deleteMany({ participants: uid }),
    AudioCall.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    VideoCall.deleteMany({ $or: [{ from: uid }, { to: uid }] }),
    FriendRequest.deleteMany({ $or: [{ sender: uid }, { recipient: uid }] }),
    User.updateMany(
      {},
      {
        $pull: {
          friends: uid,
          blocked_users: uid,
          "statusPrivacy.excludedIds": uid,
          "statusPrivacy.includedIds": uid,
          "audienceProfiles.$[].memberIds": uid,
        },
      }
    ),
    Group.updateMany(
      { members: uid },
      {
        $pull: {
          members: uid,
          admins: uid,
          ...(deletedGroupMsgIds.length > 0 ? { pinnedMessages: { $in: deletedGroupMsgIds } } : {}),
        },
      }
    ),
    ...ownedGroupOps,
    CallLink.deleteMany({ creator: uid }),
    CallLink.updateMany({}, { $pull: { participants: { user: uid } } }),
    User.findByIdAndDelete(uid),
  ]);

  const io = req.app.get("io");
  if (io) {
    const uidStr = String(uid);
    io.to(uidStr).to(`user_${uidStr}`).emit("session_revoked", {
      user_id: uidStr,
      reason: "Account deleted.",
    });
    io.in(uidStr).disconnectSockets(true);
  }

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
    .populate("members", `_id firstName lastName avatar status about lastSeen privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("admins", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("createdBy", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("pinnedMessages");

  if (!group) {
    return res.status(404).json({ status: "error", message: "Group not found" });
  }
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "You are not a member of this group" });
  }

  const viewerId = req.user._id;
  const isViewerAdmin = ensureAdmin(group, viewerId);
  const gObj = group.toObject();
  if (!isViewerAdmin) {
    delete gObj.inviteCode;
  }
  if (Array.isArray(gObj.pinnedMessages)) {
    gObj.pinnedMessages = gObj.pinnedMessages
      .filter((pm) => pm && !pm.deleted && !(pm.deletedFor || []).some((d) => String(d) === String(viewerId)))
      .map(decryptMessageForClient);
  }
  if (Array.isArray(gObj.members)) {
    gObj.members = gObj.members.map((m) =>
      m ? resolveProfileForViewer(m, viewerId, { respectPrivacy: true }) : m
    );
  }
  if (Array.isArray(gObj.admins)) {
    gObj.admins = gObj.admins.map((a) =>
      a ? resolveMinimalUserForViewer(a, viewerId, { respectPrivacy: true }) : a
    );
  }
  if (gObj.createdBy) {
    gObj.createdBy = resolveMinimalUserForViewer(gObj.createdBy, viewerId, { respectPrivacy: true });
  }

  res.status(200).json({ status: "success", data: gObj });
});

exports.updateGroupInfo = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid group ID" });
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureAdmin(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only admins can update group info" });
  }

  const nextName = typeof req.body.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 64) : "";
  const nextDesc = typeof req.body.description === "string" ? req.body.description.trim().slice(0, 300) : "";
  const rawAvatar = typeof req.body.avatar === "string" ? req.body.avatar.trim() : "";
  const isLegacySvgAvatar = /^data:image\/svg\+xml\b/i.test(rawAvatar);
  const nextAvatar =
    !isLegacySvgAvatar && rawAvatar.toLowerCase().startsWith("data:image/")
      ? rawAvatar
      : "";
  if (nextAvatar && nextAvatar.length > 2800000) {
    return res.status(400).json({ status: "error", message: "Group avatar exceeds 2 MB limit." });
  }
  if (nextName || nextDesc || nextAvatar) {
    const grpInfoMod = await enforceContentModeration({
      userId: req.user._id,
      surface: "group_profile",
      contentType: nextAvatar ? "mixed" : "text",
      text: nextName,
      extraTexts: nextDesc ? [nextDesc] : [],
      media: nextAvatar,
      skipBurstCheck: true,
    });
    if (!grpInfoMod.allowed) {
      return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: grpInfoMod.category, message: grpInfoMod.reason });
    }
  }

  if (typeof req.body.name === "string" && req.body.name.trim()) group.name = req.body.name.trim().slice(0, 64);
  if (typeof req.body.description === "string") group.description = req.body.description.trim().slice(0, 300);
  if (typeof req.body.avatar === "string" && !isLegacySvgAvatar) {
    const av = rawAvatar;
    if (!av) {
      group.avatar = "";
    } else if (isSafeHttpUrl(av) || /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(av)) {
      const storedAv = await storeMediaPayload(av, { folder: "trackon/groups", resourceType: "image", imageOnly: true });
      group.avatar = storedAv.url;
    }
  }
  if (typeof req.body.disappearingTimer === "string" && Object.prototype.hasOwnProperty.call(TIMER_MS_MAP, req.body.disappearingTimer)) {
    group.disappearingTimer = req.body.disappearingTimer;
  }
  if (req.body.onlyAdminsCanMessage !== undefined) group.onlyAdminsCanMessage = Boolean(req.body.onlyAdminsCanMessage);
  if (req.body.inviteEnabled !== undefined) group.inviteEnabled = Boolean(req.body.inviteEnabled);

  await group.save();
  const safeGroupBroadcast = group.toObject();
  delete safeGroupBroadcast.inviteCode;
  const io = req.app.get("io");
  if (io) {
    io.to(`group_${id}`).emit("group_updated", safeGroupBroadcast);
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }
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
  const existingSet = new Set(group.members.map(String));
  const added = [];
  for (const u of users) {
    if (existingSet.size >= MAX_GROUP_MEMBERS) break;
    const uidStr = String(u._id);
    if (existingSet.has(uidStr)) continue;
    if (myBlockedSet.has(uidStr)) continue;
    if ((u.blocked_users || []).some((b) => String(b) === myIdStr)) continue;
    const gPriv = u.privacy?.groups || "Everyone";
    if (gPriv === "Nobody") continue;
    if (gPriv === "My Contacts") {
      const isFriend = (u.friends || []).some((f) => String(f) === myIdStr);
      if (!isFriend) continue;
    }
    group.members.push(u._id);
    group.memberNames.push(`${u.firstName || ""} ${u.lastName || ""}`.trim());
    existingSet.add(uidStr);
    added.push(u);
  }
  if (added.length > 0) {
    await group.save();
    await GroupMessage.create({
      group: group._id,
      sender: req.user._id,
      type: "System",
      text:
        added.length === 1
          ? `${req.user.firstName || "Admin"} added ${added[0].firstName || "a member"}`
          : `${req.user.firstName || "Admin"} added ${added.length} members`,
    }).catch(() => {});
  }

  const io = req.app.get("io");
  const safeGrp = group.toObject();
  delete safeGrp.inviteCode;
  if (io && added.length > 0) {
    io.to(`group_${id}`).emit("group_updated", safeGrp);
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }

  res.status(200).json({ status: "success", addedCount: added.length, data: safeGrp });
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
  if (!ensureMember(group, memberId)) {
    return res.status(404).json({ status: "error", message: "Member is not in this group" });
  }

  const midStr = String(memberId);
  group.members = group.members.filter((m) => String(m) !== midStr);
  group.admins = (group.admins || []).filter((a) => String(a) !== midStr);

  // Clean up leaving/removed member's chat state refs
  await User.findByIdAndUpdate(midStr, {
    $pull: {
      archivedChats: String(id),
      pinnedChats: String(id),
      mutedChats: { chatId: String(id) },
    },
  }).catch(() => {});

  const io = req.app.get("io");
  if (group.members.length === 0) {
    await Promise.all([
      Group.findByIdAndDelete(id),
      GroupMessage.deleteMany({ group: id }),
      ScheduledMessage.deleteMany({ groupId: id }),
    ]);
    if (io) {
      io.in(midStr).socketsLeave(`group_${id}`);
      io.in(`user_${midStr}`).socketsLeave(`group_${id}`);
      io.to(midStr).to(`user_${midStr}`).emit("groups_updated", { deletedId: String(id) });
    }
    return res.status(200).json({ status: "success", deleted: true, data: null });
  }

  // Recompute memberNames from actual remaining members so duplicate full names never collide
  const remainingUsers = await User.find({ _id: { $in: group.members } })
    .select("firstName lastName")
    .lean();
  group.memberNames = remainingUsers
    .map((u) => `${u.firstName || ""} ${u.lastName || ""}`.trim())
    .filter(Boolean);

  // If creator leaves voluntarily, transfer ownership to an admin or remaining member
  if (String(group.createdBy) === midStr) {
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

  const safeGrp = group.toObject();
  delete safeGrp.inviteCode;
  if (io) {
    // Evict removed member's sockets from the group room immediately so they stop receiving messages
    io.in(midStr).socketsLeave(`group_${id}`);
    io.in(`user_${midStr}`).socketsLeave(`group_${id}`);
    io.to(`group_${id}`).emit("group_updated", safeGrp);
    io.to(midStr).to(`user_${midStr}`).emit("groups_updated", { deletedId: String(id) });
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }

  const responseData = !isSelf && ensureAdmin(group, req.user._id) ? group : safeGrp;
  res.status(200).json({ status: "success", data: responseData });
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
    await GroupMessage.create({
      group: group._id,
      sender: req.user._id,
      type: "System",
      text: `${req.user.firstName || "Admin"} promoted a member to admin`,
    }).catch(() => {});
  }
  const safeGrp = group.toObject();
  delete safeGrp.inviteCode;
  const io = req.app.get("io");
  if (io) {
    io.to(`group_${id}`).emit("group_updated", safeGrp);
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }
  res.status(200).json({ status: "success", data: safeGrp });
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
  if (String(group.createdBy) === String(memberId)) {
    return res.status(403).json({ status: "error", message: "The group creator cannot be demoted" });
  }
  group.admins = (group.admins || []).filter((a) => String(a) !== String(memberId));
  await group.save();
  await GroupMessage.create({
    group: group._id,
    sender: req.user._id,
    type: "System",
    text: `${req.user.firstName || "Creator"} removed admin rights from a member`,
  }).catch(() => {});
  const safeGrp = group.toObject();
  delete safeGrp.inviteCode;
  const io = req.app.get("io");
  if (io) {
    io.to(`group_${id}`).emit("group_updated", safeGrp);
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }
  res.status(200).json({ status: "success", data: safeGrp });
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
  group.inviteCode = crypto.randomBytes(12).toString("hex");
  group.inviteEnabled = true;
  await group.save();
  res.status(200).json({ status: "success", data: { inviteCode: group.inviteCode, inviteEnabled: true } });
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
    const memberName = `${req.user.firstName || ""} ${req.user.lastName || ""}`.trim();
    const updatedGroup = await Group.findOneAndUpdate(
      { _id: group._id, inviteEnabled: true, members: { $ne: req.user._id }, "members.255": { $exists: false } },
      {
        $addToSet: { members: req.user._id },
        ...(memberName ? { $push: { memberNames: memberName } } : {}),
      },
      { returnDocument: "after" }
    );
    if (!updatedGroup) {
      return res.status(400).json({ status: "error", message: "Could not join group (already a member or group is full)." });
    }
    await GroupMessage.create({
      group: group._id,
      sender: req.user._id,
      type: "System",
      text: `${req.user.firstName || "Someone"} joined via invite link`,
    });
    const safeGrp = updatedGroup.toObject();
    delete safeGrp.inviteCode;
    const io = req.app.get("io");
    if (io) {
      io.to(`group_${group._id}`).emit("group_updated", safeGrp);
      emitGroupsListRefresh(io, [...(updatedGroup.members || []), updatedGroup.createdBy], {
        groupId: String(group._id),
      });
    }
    return res.status(200).json({ status: "success", data: safeGrp });
  }
  const safeExisting = group.toObject();
  if (!ensureAdmin(group, req.user._id)) delete safeExisting.inviteCode;
  res.status(200).json({ status: "success", data: safeExisting });
});

exports.getGroupMessages = catchAsync(async (req, res) => {
  const { id } = req.params;
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 100));
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid group ID" });
  const group = await Group.findById(id);
  if (!group) return res.status(404).json({ status: "error", message: "Group not found" });
  if (!ensureMember(group, req.user._id)) {
    return res.status(403).json({ status: "error", message: "Not a group member" });
  }

  const query = {
    group: id,
    deletedFor: { $ne: req.user._id },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  };
  if (req.query.before) {
    const beforeDate = new Date(req.query.before);
    if (!isNaN(beforeDate.getTime())) {
      query.createdAt = { $lt: beforeDate };
    }
  }

  const docs = await GroupMessage.find(query)
    .populate("sender", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("reactions.user", `_id firstName lastName privacy friends ${AUDIENCE_USER_SELECT}`)
    .sort({ createdAt: -1 })
    .limit(limit);

  const viewerId = req.user._id;
  const resolvedDocs = docs.reverse().map((d) => {
    const obj = decryptMessageForClient(d.toObject());
    if (obj.sender) {
      obj.sender = resolveMinimalUserForViewer(obj.sender, viewerId, { respectPrivacy: true });
    }
    if (Array.isArray(obj.reactions)) {
      obj.reactions = obj.reactions.map((r) => {
        if (!r.user) return r;
        const ru = resolveMinimalUserForViewer(r.user, viewerId, { respectPrivacy: true });
        return { ...r, user: { _id: ru._id, firstName: ru.firstName, lastName: ru.lastName } };
      });
    }
    return obj;
  });

  res.status(200).json({
    status: "success",
    data: resolvedDocs,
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
    moderationFrames = [],
  } = req.body;

  const allowedTypes = ["Text", "Media", "Image", "Video", "Audio", "Voice", "Document", "Doc", "Poll", "Location", "Link", "Sticker"];
  const rawSafeType = allowedTypes.includes(type) ? type : "Text";
  const safeType =
    rawSafeType === "Image" || rawSafeType === "Video"
      ? "Media"
      : rawSafeType === "Doc"
      ? "Document"
      : rawSafeType;
  const safeText = String(text || "").slice(0, 4000);
  if (safeType === "Text" && !safeText.trim()) {
    return res.status(400).json({ status: "error", message: "Message text is required" });
  }
  if (
    safeType === "Location" &&
    (!location ||
      typeof location !== "object" ||
      !Number.isFinite(Number(location.lat)) ||
      !Number.isFinite(Number(location.lng)) ||
      Math.abs(Number(location.lat)) > 90 ||
      Math.abs(Number(location.lng)) > 180)
  ) {
    return res.status(400).json({ status: "error", message: "Valid location coordinates are required" });
  }
  if (safeType === "Poll") {
    const cleanQ = String(poll?.question || "").trim();
    const cleanOpts = Array.isArray(poll?.options)
      ? poll.options
          .map((o) => String(typeof o === "string" ? o : o?.text || "").trim())
          .filter(Boolean)
      : [];
    if (!cleanQ || cleanOpts.length < 2) {
      return res.status(400).json({ status: "error", message: "Poll question and at least 2 options are required" });
    }
  }

  let builtReplyTo = undefined;
  if (isValidId(replyTo)) {
    const refMsg = await GroupMessage.findOne({ _id: replyTo, group: id, deleted: { $ne: true }, deletedFor: { $ne: req.user._id } })
      .populate("sender", "firstName lastName")
      .lean();
    if (refMsg) {
      builtReplyTo = {
        messageId: refMsg._id,
        text: decryptTextAtRest(refMsg.text || "").slice(0, 160),
        senderName: `${refMsg.sender?.firstName || ""} ${refMsg.sender?.lastName || ""}`.trim().slice(0, 60) || "Member",
      };
    }
  }

  const safeLocation =
    safeType === "Location" &&
    location &&
    typeof location === "object" &&
    Number.isFinite(Number(location.lat)) &&
    Number.isFinite(Number(location.lng)) &&
    Math.abs(Number(location.lat)) <= 90 &&
    Math.abs(Number(location.lng)) <= 180
      ? {
          lat: Number(location.lat),
          lng: Number(location.lng),
          label: String(location.label || "Shared Location").trim().slice(0, 120),
        }
      : undefined;

  const safeSong = sanitizeMoodNoteSong(song) || undefined;

  const grpExtras = [];
  if (poll?.question) grpExtras.push(String(poll.question));
  if (Array.isArray(poll?.options)) {
    poll.options.forEach((o) => grpExtras.push(String(typeof o === "string" ? o : o?.text || "")));
  }
  if (location?.label) grpExtras.push(String(location.label));
  if (song?.title) grpExtras.push(String(song.title));
  if (song?.artist) grpExtras.push(String(song.artist));
  const grpKind =
    typeof file === "string" && file.startsWith("data:video/")
      ? "video"
      : typeof file === "string" && file.startsWith("data:image/")
      ? "image"
      : safeType === "Voice" || safeType === "Audio"
      ? "audio"
      : file
      ? "document"
      : "text";
  const msgMod = await enforceContentModeration({
    userId: req.user._id,
    surface: file ? "group_media" : "group_message",
    contentType: grpKind,
    text: safeText,
    extraTexts: grpExtras,
    media: file,
    fileName: String(fileName || ""),
    moderationFrames,
  });
  if (!msgMod.allowed) {
    return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: msgMod.category, message: msgMod.reason });
  }

  let storedFile = file;
  if (storedFile) {
    const stored = await storeMediaPayload(storedFile, { folder: "trackon/groups" });
    storedFile = stored.url;
  }

  const timerMs = TIMER_MS_MAP[group.disappearingTimer] || 0;
  const expiresAt = timerMs > 0 ? new Date(Date.now() + timerMs) : null;

  const groupMemberSet = new Set([
    ...(group.members || []).map((m) => String(m?._id || m)),
    String(group.createdBy?._id || group.createdBy),
  ]);
  const safeMentions = Array.isArray(mentions)
    ? Array.from(new Set(mentions.filter((m) => isValidId(m) && groupMemberSet.has(String(m))).map(String))).slice(0, 50)
    : [];

  const msg = await GroupMessage.create({
    group: id,
    sender: req.user._id,
    type: safeType,
    text: safeText,
    file: storedFile,
    fileName: String(fileName || "").slice(0, 200),
    duration: Number.isFinite(Number(duration)) ? Math.max(0, Math.min(3600, Number(duration))) : 0,
    replyTo: builtReplyTo,
    mentions: safeMentions,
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
    location: safeLocation,
    song: safeSong,
    viewOnce: Boolean(viewOnce),
    readBy: [req.user._id],
    expiresAt,
  });

  await msg.populate("sender", "_id firstName lastName avatar");

  const preview =
    safeType === "Poll"
      ? "📊 Poll"
      : safeType === "Location"
      ? "📍 Location shared"
      : safeType === "Voice"
      ? "🎤 Voice message"
      : safeType === "Media"
      ? "📷 Media"
      : safeType === "Document"
      ? "📄 Document"
      : safeType === "Sticker"
      ? "Sticker"
      : "New message";

  group.lastMessage = preview;
  group.lastMessageAt = new Date();
  group.lastMessageSender = req.user.audienceProfilesEnabled ? "" : req.user.firstName || "";
  await group.save();

  const io = req.app.get("io");
  const safeMsgObj = decryptMessageForClient(msg.toObject());
  if (io) {
    if (req.user.audienceProfilesEnabled) {
      emitEventWithAudienceProfile(
        io,
        req.user,
        (group.members || []).map(String),
        "group_new_message",
        (resolved) => ({
          groupId: id,
          message: {
            ...safeMsgObj,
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
      io.to(`group_${id}`).emit("group_new_message", { groupId: id, message: safeMsgObj });
    }
    emitGroupsListRefresh(io, [...(group.members || []), group.createdBy], { groupId: String(id) });
  }

  res.status(201).json({ status: "success", data: safeMsgObj });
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
  const msg = await GroupMessage.findOne({ _id: msgId, group: id, type: "Poll", deleted: { $ne: true } });
  if (!msg || !msg.poll) return res.status(404).json({ status: "error", message: "Poll not found" });
  if (msg.poll.closed) return res.status(400).json({ status: "error", message: "This poll is closed" });

  const idx = typeof optionIndex === "number" ? optionIndex : Number(String(optionIndex ?? "").trim());
  if (!Number.isInteger(idx) || idx < 0 || idx >= msg.poll.options.length) {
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

  const safePollDelta = { _id: String(msg._id), poll: msg.poll };
  const io = req.app.get("io");
  if (io) io.to(`group_${id}`).emit("group_message_updated", { groupId: id, message: safePollDelta });
  res.status(200).json({ status: "success", data: safePollDelta });
});

// ==========================================
// GLOBAL SEARCH (chats, messages, groups, files, links, users)
// ==========================================
exports.globalSearch = catchAsync(async (req, res) => {
  const q = String(req.query.q || "").trim();
  const hasQuery = q.length >= 1;
  const escapedQ = q.slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = hasQuery ? new RegExp(escapedQ, "i") : null;
  const terms = hasQuery
    ? q
        .slice(0, 80)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 5)
        .map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"))
    : [];
  const matchesAllTerms = (value) => {
    if (!hasQuery) return true;
    const text = String(value || "");
    if (regex.test(text)) return true;
    return terms.length > 0 && terms.every((t) => t.test(text));
  };

  const uid = req.user._id;
  const uidStr = String(uid);
  const myBlocked = req.user.blocked_users || [];

  const contactQuery = hasQuery
    ? buildDiscoverableUserQuery({
        _id: { $nin: [uid, ...myBlocked] },
        $or: terms.flatMap((t) => [{ firstName: t }, { lastName: t }]),
      })
    : buildDiscoverableUserQuery({
        _id: { $in: req.user.friends || [], $nin: [uid, ...myBlocked] },
      });

  const [convs, myGroups, blockedMe, contacts] = await Promise.all([
    // Projection omits heavy base64 file payloads from search RAM scan!
    OneToOneMessage.find(
      { participants: uid },
      {
        participants: 1,
        deleted_for: 1,
        updatedAt: 1,
        "messages._id": 1,
        "messages.text": 1,
        "messages.fileName": 1,
        "messages.type": 1,
        "messages.created_at": 1,
        "messages.deleted": 1,
        "messages.deleted_for": 1,
      }
    )
      .populate("participants", `_id firstName lastName avatar status privacy friends ${AUDIENCE_USER_SELECT}`)
      .lean(),
    Group.find({ $or: [{ createdBy: uid }, { members: uid }] })
      .select("_id name description avatar members memberNames lastMessage lastMessageAt updatedAt createdAt")
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .lean(),
    User.find({ blocked_users: uid }).select("_id").lean(),
    User.find(contactQuery)
      .select(`_id firstName lastName avatar status about privacy friends ${AUDIENCE_USER_SELECT}`)
      .limit(20)
      .lean(),
  ]);

  const blockedMeSet = new Set(blockedMe.map((u) => String(u._id)));
  const safeContacts = contacts
    .filter((c) => !blockedMeSet.has(String(c._id)))
    .map((c) => {
      const resolved = resolveProfileForViewer(c, uid, { respectPrivacy: true });
      return {
        _id: resolved._id,
        firstName: resolved.firstName,
        lastName: resolved.lastName,
        avatar: resolved.avatar,
        status: resolved.status,
        about: resolved.about,
      };
    })
    .filter((c) => matchesAllTerms(`${c.firstName || ""} ${c.lastName || ""}`.trim()));

  const conversations = [];
  const messages = [];
  const files = [];
  const links = [];

  for (const c of convs) {
    const rawPartner = (c.participants || []).find((p) => String(p?._id || p) !== uidStr);
    const partner = rawPartner
      ? resolveProfileForViewer(rawPartner, uid, { respectPrivacy: true })
      : null;
    const partnerName = partner
      ? `${partner.firstName || ""} ${partner.lastName || ""}`.trim() || "Chat"
      : "Chat";

    const visibleMsgs = (c.messages || []).filter(
      (m) => !(m.deleted_for || []).some((id) => String(id) === uidStr)
    );
    const isChatDeleted = (c.deleted_for || []).some((id) => String(id) === uidStr);
    if (isChatDeleted && visibleMsgs.length === 0) continue;

    const latestMsg = visibleMsgs.length > 0 ? visibleMsgs[visibleMsgs.length - 1] : null;
    const latestPlain = latestMsg && !latestMsg.deleted ? decryptTextAtRest(latestMsg.text || "") : "";
    const latestTime = latestMsg?.created_at || c.updatedAt || null;

    if (!hasQuery || matchesAllTerms(partnerName) || matchesAllTerms(latestPlain)) {
      conversations.push({
        id: c._id,
        conversationId: c._id,
        partnerId: partner?._id || "",
        partnerName,
        partnerAvatar: partner?.avatar || "",
        online: partner?.status === "Online",
        lastMessage:
          latestPlain && !latestPlain.startsWith("e2ee:")
            ? latestPlain
            : latestMsg?.fileName || (latestMsg?.type === "Media" ? "Photo" : ""),
        created_at: latestTime,
      });
    }

    if (!hasQuery) continue;

    for (const m of visibleMsgs) {
      if (m.deleted) continue;
      const plainText = decryptTextAtRest(m.text || "");
      const searchableText = plainText.startsWith("e2ee:") ? "" : plainText;
      const textMatch = searchableText && regex.test(searchableText);
      const fileMatch = m.fileName && regex.test(m.fileName);
      if (textMatch || fileMatch) {
        const hit = {
          id: m._id,
          conversationId: c._id,
          partnerName,
          partnerAvatar: partner?.avatar || "",
          type: m.type,
          text: searchableText,
          fileName: m.fileName || "",
          created_at: m.created_at,
        };
        if (messages.length < 40) messages.push(hit);
        if (m.fileName && files.length < 20) files.push(hit);
        if (searchableText && /https?:\/\//i.test(searchableText) && links.length < 20) links.push(hit);
      }
    }
  }

  const matchedGroups = myGroups
    .filter((g) => {
      if (!hasQuery) return true;
      const haystack = [
        g.name || "",
        g.description || "",
        Array.isArray(g.memberNames) ? g.memberNames.join(" ") : "",
        g.lastMessage || "",
      ].join(" ");
      return matchesAllTerms(haystack);
    })
    .map((g) => ({
      id: g._id,
      groupId: g._id,
      name: g.name || "Group",
      description: g.description || "",
      avatar: g.avatar || "",
      memberCount: Array.isArray(g.members) ? g.members.length : 0,
      lastMessage: g.lastMessage || "Group created",
      lastMessageAt: g.lastMessageAt || g.updatedAt || g.createdAt,
    }));

  const groupIds = myGroups.map((g) => g._id);
  const groupNameMap = new Map(myGroups.map((g) => [String(g._id), g.name]));
  const rawGMsgs =
    hasQuery && groupIds.length
      ? await GroupMessage.find({
          group: { $in: groupIds },
          deleted: { $ne: true },
          deletedFor: { $ne: uid },
        })
          .select("-file")
          .populate("sender", `_id firstName lastName privacy friends ${AUDIENCE_USER_SELECT}`)
          .sort({ createdAt: -1 })
          .limit(500)
          .lean()
      : [];
  const gMsgs = rawGMsgs
    .map((m) => ({ ...m, text: decryptTextAtRest(m.text || "") }))
    .filter((m) => (m.text && regex.test(m.text)) || (m.fileName && regex.test(m.fileName)))
    .slice(0, 30);

  conversations.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

  res.status(200).json({
    status: "success",
    data: {
      conversations,
      groups: matchedGroups,
      messages: messages.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)),
      groupMessages: gMsgs.map((m) => {
        const sender = m.sender ? resolveMinimalUserForViewer(m.sender, uid, { respectPrivacy: true }) : null;
        return {
          id: m._id,
          groupId: m.group,
          groupName: groupNameMap.get(String(m.group)) || "Group",
          senderName: `${sender?.firstName || ""} ${sender?.lastName || ""}`.trim(),
          text: m.text,
          type: m.type,
          fileName: m.fileName,
          createdAt: m.createdAt,
        };
      }),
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
    .populate("to", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("groupId", "_id name avatar")
    .sort({ status: 1, sendAt: 1 })
    .limit(100);
  const viewerId = req.user._id;
  const resolved = list.map((item) => {
    const obj = decryptMessageForClient(item.toObject());
    if (obj.to) {
      obj.to = resolveMinimalUserForViewer(obj.to, viewerId, { respectPrivacy: true });
    }
    return obj;
  });
  res.status(200).json({ status: "success", data: resolved });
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
  const schedMod = await enforceContentModeration({
    userId: req.user._id,
    surface: "scheduled_message",
    contentType: "text",
    text: String(text),
    skipBurstCheck: true,
  });
  if (!schedMod.allowed) {
    return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: schedMod.category, message: schedMod.reason });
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
    conversationId: scope === "direct" && isValidId(conversationId) ? conversationId : null,
    groupId: scope === "group" && isValidId(groupId) ? groupId : null,
    to: scope === "direct" ? resolvedTo : null,
    type: safeType,
    text: String(text).trim().slice(0, 4000),
    sendAt: sendDate,
    timezone: safeTz,
    status: "pending",
  });
  await doc.populate("to", "_id firstName lastName avatar");
  await doc.populate("groupId", "_id name avatar");

  const safeSchedDoc = decryptMessageForClient(doc.toObject());
  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    io.to(uid).to(`user_${uid}`).emit("time_chat_updated", { action: "created", item: safeSchedDoc });
  }
  res.status(201).json({ status: "success", data: safeSchedDoc });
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
    const updMod = await enforceContentModeration({
      userId: req.user._id,
      surface: "scheduled_message",
      contentType: "text",
      text: req.body.text.trim(),
      skipBurstCheck: true,
    });
    if (!updMod.allowed) {
      return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: updMod.category, message: updMod.reason });
    }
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

  const safeUpdDoc = decryptMessageForClient(doc.toObject());
  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    io.to(uid).to(`user_${uid}`).emit("time_chat_updated", { action: "updated", item: safeUpdDoc });
  }
  res.status(200).json({ status: "success", data: safeUpdDoc });
});

exports.sendScheduledMessageNow = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid ID" });
  const doc = await ScheduledMessage.findOneAndUpdate(
    { _id: id, owner: req.user._id, status: "pending" },
    { $set: { status: "sending", sendingStartedAt: new Date() }, $inc: { deliveryAttempts: 1 } },
    { returnDocument: "after" }
  );
  if (!doc) {
    return res.status(404).json({ status: "error", message: "Pending Time Chat message not found" });
  }
  const { deliverScheduledMessage } = require("../socket/backgroundWorkers");
  const io = req.app.get("io");
  try {
    await deliverScheduledMessage(io, doc);
    res.status(200).json({ status: "success", message: "Sent now!", data: decryptMessageForClient(doc.toObject()) });
  } catch (err) {
    const safeErr = err?.code === "CONTENT_BLOCKED" ? err.message : "Failed to deliver scheduled message.";
    await ScheduledMessage.updateOne({ _id: doc._id }, { $set: { status: "failed", error: safeErr } }).catch(() => {});
    res.status(400).json({ status: "error", message: safeErr });
  }
});

exports.deleteScheduledMessage = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid ID" });
  const updated = await ScheduledMessage.findOneAndUpdate(
    { _id: id, owner: req.user._id, status: { $in: ["pending", "failed"] } },
    { $set: { status: "cancelled" } },
    { returnDocument: "after" }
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
    .populate("author", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .sort({ createdAt: -1 });
  const viewerId = req.user._id;
  const resolvedNotes = notes.map((n) => {
    const obj = n.toObject();
    if (obj.author) {
      obj.author = resolveMinimalUserForViewer(obj.author, viewerId, { respectPrivacy: true });
    }
    return obj;
  });
  res.status(200).json({ status: "success", data: resolvedNotes });
});

function sanitizeMoodNoteSong(rawSong) {
  if (!rawSong || typeof rawSong !== "object") return null;
  const title = String(rawSong.title || "").trim().slice(0, 120);
  if (!title) return null;
  const rawColor = String(rawSong.color || "").trim();
  const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : "#1DB954";
  const previewUrl = isSafeHttpUrl(rawSong.previewUrl)
    ? String(rawSong.previewUrl).trim().slice(0, 1000)
    : "";
  const coverUrl = isSafeHttpUrl(rawSong.coverUrl)
    ? String(rawSong.coverUrl).trim().slice(0, 1000)
    : "";
  return {
    id: String(rawSong.id || "").trim().slice(0, 120),
    title,
    artist: String(rawSong.artist || "").trim().slice(0, 120),
    category: String(rawSong.category || "").trim().slice(0, 40),
    previewUrl,
    coverUrl,
    emoji: String(rawSong.emoji || "🎵").trim().slice(0, 8) || "🎵",
    color,
    synthId: String(rawSong.synthId || "").trim().slice(0, 60),
  };
}

exports.upsertMoodNote = catchAsync(async (req, res) => {
  const text = String(req.body.text || "").trim().slice(0, 60);
  const emoji = String(req.body.emoji || "💬").slice(0, 8);
  const song = sanitizeMoodNoteSong(req.body.song);
  const rawBg = typeof req.body.background === "string" ? req.body.background.trim().slice(0, 140) : "";
  const background =
    rawBg && (/^#[0-9a-f]{3,8}$/i.test(rawBg) || (/^linear-gradient\([0-9a-zA-Z\s,#%().-]+\)$/.test(rawBg) && !/url\s*\(/i.test(rawBg)))
      ? rawBg
      : "linear-gradient(135deg, #667eea 0%, #764ba2 100%)";
  if (!text && !song) {
    return res
      .status(400)
      .json({ status: "error", message: "Please add note text or choose a song" });
  }

  const noteMod = await enforceContentModeration({
    userId: req.user._id,
    surface: "mood_note",
    contentType: "text",
    text,
    extraTexts: song ? [song.title, song.artist].filter(Boolean) : [],
    skipBurstCheck: true,
  });
  if (!noteMod.allowed) {
    return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: noteMod.category, message: noteMod.reason });
  }

  // Create/validate new note BEFORE deleting previous note so errors never destroy existing note
  const note = await MoodNote.create({
    author: req.user._id,
    text,
    emoji: emoji || (song ? "🎵" : "💬"),
    song,
    background,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  await MoodNote.deleteMany({ author: req.user._id, _id: { $ne: note._id } });
  await note.populate("author", "_id firstName lastName avatar");

  const io = req.app.get("io");
  if (io) {
    const uid = String(req.user._id);
    const friendIds = (req.user.friends || []).map((f) => String(f?._id || f));
    const noteObj = note.toObject();
    emitEventWithAudienceProfile(
      io,
      req.user,
      [uid, ...friendIds],
      "mood_note_updated",
      (resolved) => ({
        ...noteObj,
        author: {
          _id: resolved._id,
          firstName: resolved.firstName,
          lastName: resolved.lastName,
          avatar: resolved.avatar,
        },
      })
    );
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
  if (
    !statusDoc ||
    statusDoc.publishStatus === "scheduled" ||
    statusDoc.publishStatus === "publishing" ||
    (statusDoc.expiresAt && statusDoc.expiresAt <= new Date() && !statusDoc.isHighlight)
  ) {
    return res.status(404).json({ status: "error", message: "Status not found or has expired" });
  }

  const authorId = String(statusDoc.author);
  const uid = String(req.user._id);
  let reactorForAuthor = { _id: req.user._id, firstName: req.user.firstName, lastName: req.user.lastName };
  if (authorId !== uid) {
    const author = await User.findById(authorId).select("friends blocked_users").lean();
    const isFriend = (author?.friends || []).some((f) => String(f) === uid);
    const isBlocked =
      (author?.blocked_users || []).some((b) => String(b) === uid) ||
      (req.user.blocked_users || []).some((b) => String(b) === authorId);
    const mode = statusDoc.privacy?.mode || "contacts";
    const allowedByPrivacy =
      mode === "contacts"
        ? true
        : mode === "except"
        ? !(statusDoc.privacy?.excludedIds || []).some((eid) => String(eid) === uid)
        : (statusDoc.privacy?.includedIds || []).some((iid) => String(iid) === uid);
    if (!isFriend || isBlocked || !allowedByPrivacy) {
      return res.status(403).json({ status: "error", message: "Not authorized to react to this status" });
    }
    const resolvedReactor = resolveMinimalUserForViewer(req.user, authorId, { respectPrivacy: true });
    if (resolvedReactor) reactorForAuthor = resolvedReactor;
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
      user: reactorForAuthor,
      emoji,
    });
  }
  res.status(200).json({ status: "success", data: statusDoc.reactions });
});

exports.toggleStatusHighlight = catchAsync(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) return res.status(400).json({ status: "error", message: "Invalid status ID" });
  const statusDoc = await Status.findById(id);
  if (!statusDoc || statusDoc.publishStatus === "scheduled" || statusDoc.publishStatus === "publishing") {
    return res.status(404).json({ status: "error", message: "Status not found" });
  }
  if (String(statusDoc.author) !== String(req.user._id)) {
    return res.status(403).json({ status: "error", message: "Only the author can highlight a status" });
  }
  statusDoc.isHighlight = !statusDoc.isHighlight;
  if (statusDoc.isHighlight) {
    statusDoc.highlightTitle = String(req.body.title || "Highlight").trim().slice(0, 40);
    statusDoc.expiresAt = null; // Prevents Mongo TTL deletion
  } else {
    // Preserve original 24h window from createdAt rather than re-publishing expired content
    const baseMs = statusDoc.createdAt ? new Date(statusDoc.createdAt).getTime() : Date.now();
    statusDoc.expiresAt = new Date(baseMs + 24 * 60 * 60 * 1000);
  }
  await statusDoc.save({ validateModifiedOnly: true });
  res.status(200).json({ status: "success", data: statusDoc });
});

exports.getHighlights = catchAsync(async (req, res) => {
  const targetUserId = req.params.userId === "me" ? req.user._id : req.params.userId;
  if (!isValidId(targetUserId)) return res.status(400).json({ status: "error", message: "Invalid user ID" });
  const myId = String(req.user._id);
  const isSelf = String(targetUserId) === myId;
  if (!isSelf) {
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
  const docs = await Status.find({
    author: targetUserId,
    isHighlight: true,
    publishStatus: { $nin: ["scheduled", "publishing"] },
  })
    .populate("author", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  const safeDocs = docs
    .filter((d) => {
      if (isSelf) return true;
      const mode = d.privacy?.mode || "contacts";
      if (mode === "except") return !(d.privacy?.excludedIds || []).some((eid) => String(eid) === myId);
      if (mode === "only") return (d.privacy?.includedIds || []).some((iid) => String(iid) === myId);
      return true;
    })
    .map((d) => {
      const out = { ...d };
      if (!isSelf) {
        delete out.privacy;
        delete out.viewers;
      }
      if (out.author) {
        out.author = resolveMinimalUserForViewer(out.author, myId, { respectPrivacy: true });
      }
      return out;
    });
  res.status(200).json({ status: "success", data: safeDocs });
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
          excludedIds: Array.isArray(excludedIds) ? excludedIds.filter(isValidId).slice(0, 500) : [],
          includedIds: Array.isArray(includedIds) ? includedIds.filter(isValidId).slice(0, 500) : [],
        },
      },
    },
    { returnDocument: "after" }
  ).select("statusPrivacy");
  res.status(200).json({ status: "success", data: user.statusPrivacy });
});

// ==========================================
// SHAREABLE CALL LINKS
// ==========================================
function formatPopulatedCallLink(linkDoc, viewerId) {
  if (!linkDoc) return null;
  const obj = typeof linkDoc.toObject === "function" ? linkDoc.toObject() : { ...linkDoc };
  if (obj.creator) {
    const resolvedCreator = resolveMinimalUserForViewer(obj.creator, viewerId, { respectPrivacy: true });
    obj.creator = resolvedCreator || obj.creator;
  }
  if (Array.isArray(obj.participants)) {
    const seen = new Set();
    obj.participants = obj.participants
      .map((p) => ({
        ...p,
        user: p.user ? resolveMinimalUserForViewer(p.user, viewerId, { respectPrivacy: true }) : p.user,
      }))
      .filter((p) => {
        const pid = String(p.user?._id || p.user || "");
        if (!pid || seen.has(pid)) return false;
        seen.add(pid);
        return true;
      });
  }
  obj.isCreator = String(obj.creator?._id || obj.creator || "") === String(viewerId);
  return obj;
}

exports.getCallLinks = catchAsync(async (req, res) => {
  const now = new Date();
  const links = await CallLink.find({
    creator: req.user._id,
    active: true,
    $or: [{ expiresAt: { $gt: now } }, { expiresAt: { $exists: false } }],
  })
    .populate("creator", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("participants.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .sort({ createdAt: -1 })
    .limit(50);
  res.status(200).json({
    status: "success",
    data: links.map((l) => formatPopulatedCallLink(l, req.user._id)),
  });
});

exports.createCallLink = catchAsync(async (req, res) => {
  const code = crypto.randomBytes(5).toString("hex").toLowerCase();
  const cleanTitle = String(req.body.title || "Track-Chat Call").trim().slice(0, 80) || "Track-Chat Call";
  const link = await CallLink.create({
    code,
    creator: req.user._id,
    title: cleanTitle,
    callType: req.body.callType === "audio" ? "audio" : "video",
  });
  await link.populate("creator", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);
  res.status(201).json({
    status: "success",
    data: formatPopulatedCallLink(link, req.user._id),
  });
});

exports.getCallLinkByCode = catchAsync(async (req, res) => {
  const code = String(req.params.code || "").trim().toLowerCase();
  if (!/^[a-f0-9]{6,32}$/.test(code)) {
    return res.status(400).json({ status: "error", message: "Invalid call link code" });
  }
  const link = await CallLink.findOne({
    code,
    active: true,
    $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false } }],
  })
    .populate("creator", `_id firstName lastName avatar privacy friends blocked_users ${AUDIENCE_USER_SELECT}`)
    .populate("participants.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);
  if (!link) return res.status(404).json({ status: "error", message: "Call link not found or expired" });
  const viewerId = req.user._id;
  const creatorId = String(link.creator?._id || link.creator || "");
  const isBlocked =
    (link.creator?.blocked_users || []).some((b) => String(b) === String(viewerId)) ||
    (req.user.blocked_users || []).some((b) => String(b) === creatorId);
  if (isBlocked) return res.status(403).json({ status: "error", message: "Not authorized to access this call link" });
  res.status(200).json({ status: "success", data: formatPopulatedCallLink(link, viewerId) });
});

exports.joinCallLink = catchAsync(async (req, res) => {
  const code = String(req.params.code || "").trim().toLowerCase();
  if (!/^[a-f0-9]{6,32}$/.test(code)) {
    return res.status(400).json({ status: "error", message: "Invalid call link code" });
  }
  const link = await CallLink.findOne({
    code,
    active: true,
    $or: [{ expiresAt: { $gt: new Date() } }, { expiresAt: { $exists: false } }],
  });
  if (!link) return res.status(404).json({ status: "error", message: "Call link not found or expired" });
  const uid = String(req.user._id);
  const creator = await User.findById(link.creator).select("blocked_users").lean();
  const isBlocked =
    (creator?.blocked_users || []).some((b) => String(b) === uid) ||
    (req.user.blocked_users || []).some((b) => String(b) === String(link.creator));
  if (isBlocked) return res.status(403).json({ status: "error", message: "Not authorized to join this call link" });

  let updated = await CallLink.findOneAndUpdate(
    { _id: link._id, "participants.user": { $ne: req.user._id }, "participants.50": { $exists: false } },
    { $push: { participants: { user: req.user._id, joinedAt: new Date() } } },
    { returnDocument: "after" }
  )
    .populate("creator", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("participants.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);

  if (!updated) {
    updated = await CallLink.findById(link._id)
      .populate("creator", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
      .populate("participants.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);
  }

  const formatted = formatPopulatedCallLink(updated || link, req.user._id);
  const io = req.app.get("io");
  if (io) {
    io.to(`call_link_${code}`).emit("call_link_updated", {
      code,
      participantsCount: formatted?.participants?.length || 0,
      action: "joined",
      userId: uid,
    });
  }
  res.status(200).json({ status: "success", data: formatted });
});

exports.leaveCallLink = catchAsync(async (req, res) => {
  const code = String(req.params.code || "").trim().toLowerCase();
  if (!/^[a-f0-9]{6,32}$/.test(code)) {
    return res.status(400).json({ status: "error", message: "Invalid call link code" });
  }
  const updated = await CallLink.findOneAndUpdate(
    { code, active: true },
    { $pull: { participants: { user: req.user._id } } },
    { returnDocument: "after" }
  )
    .populate("creator", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`)
    .populate("participants.user", `_id firstName lastName avatar privacy friends ${AUDIENCE_USER_SELECT}`);

  if (!updated) {
    return res.status(404).json({ status: "error", message: "Call link not found or expired" });
  }
  const formatted = formatPopulatedCallLink(updated, req.user._id);
  const io = req.app.get("io");
  if (io) {
    io.to(`call_link_${code}`).emit("call_link_updated", {
      code,
      participantsCount: formatted?.participants?.length || 0,
      action: "left",
      userId: String(req.user._id),
    });
  }
  res.status(200).json({ status: "success", data: formatted });
});

exports.revokeCallLink = catchAsync(async (req, res) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ status: "error", message: "Invalid call link ID" });
  }
  const revoked = await CallLink.findOneAndUpdate(
    { _id: req.params.id, creator: req.user._id, active: true },
    { $set: { active: false } },
    { returnDocument: "after" }
  );
  if (!revoked) {
    return res.status(404).json({ status: "error", message: "Call link not found" });
  }
  const io = req.app.get("io");
  if (io && revoked.code) {
    io.to(`call_link_${String(revoked.code).toLowerCase()}`).emit("call_link_revoked", {
      code: String(revoked.code).toLowerCase(),
      id: String(revoked._id),
    });
  }
  res.status(200).json({ status: "success", message: "Call link revoked" });
});

// ==========================================
// CUSTOM STICKERS
// ==========================================
exports.getStickers = catchAsync(async (req, res) => {
  const stickers = await CustomSticker.find({ owner: req.user._id }).sort({ createdAt: -1 }).limit(50);
  res.status(200).json({ status: "success", data: stickers });
});

exports.createSticker = catchAsync(async (req, res) => {
  const { name = "Custom Sticker", pack = "My Stickers", dataUrl } = req.body;
  if (!dataUrl || typeof dataUrl !== "string" || !dataUrl.trim().toLowerCase().startsWith("data:image/")) {
    return res.status(400).json({ status: "error", message: "Valid image data URL required" });
  }
  const existingCount = await CustomSticker.countDocuments({ owner: req.user._id });
  if (existingCount >= 50) {
    return res.status(400).json({ status: "error", message: "Maximum of 50 custom stickers reached." });
  }
  const stickerMod = await enforceContentModeration({
    userId: req.user._id,
    surface: "sticker",
    contentType: "image",
    text: String(name || ""),
    extraTexts: [String(pack || "")],
    media: dataUrl,
    skipBurstCheck: true,
  });
  if (!stickerMod.allowed) {
    return res.status(400).json({ status: "error", code: "CONTENT_BLOCKED", category: stickerMod.category, message: stickerMod.reason });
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
  const pinned = (conv.messages || [])
    .filter((m) => m.pinned && !m.deleted && !(m.deleted_for || []).some((d) => String(d) === String(req.user._id)))
    .map(decryptMessageForClient);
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
    { returnDocument: "after" }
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
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key || typeof fetch !== "function") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: controller.signal,
      }
    );
    if (!resp.ok) return null;
    const json = await resp.json();
    return json?.candidates?.[0]?.content?.parts?.[0]?.text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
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
  } else if (safeTone === "formal") {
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 500))}&langpair=autodetect|${encodeURIComponent(lang)}`;
      const resp = await fetch(url, { signal: controller.signal });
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
    } finally {
      clearTimeout(timer);
    }
  }

  res.status(200).json({
    status: "success",
    provider: "offline",
    translated: `[Translation unavailable offline] ${clean}`,
    targetLang: lang,
  });
});
