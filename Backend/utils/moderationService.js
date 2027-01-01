const mongoose = require("mongoose");
const ModerationIncident = require("../models/moderationIncident");
const BlockedMediaHash = require("../models/blockedMediaHash");
const { CATEGORY_MESSAGES, moderateText, moderateTextFields, moderateFileName } = require("./contentModeration");
const {
  computeSha256,
  inspectMediaBuffer,
  validateModerationFrames,
  getConfiguredExternalProviders,
  moderateWithExternalProviders,
} = require("./mediaModeration");

// Real-time sliding-window spam burst tracker (per user, in-memory, capped LRU)
const userBurstBuckets = new Map();
const MAX_BURST_BUCKETS = 10000;
const BURST_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const URL_COUNT_REGEX = /https?:\/\/[^\s<>()]+/gi;

let onUserBannedHook = null;
function setBanDisconnectHook(fn) {
  onUserBannedHook = typeof fn === "function" ? fn : null;
}

// Escalating enforcement thresholds (rolling 24h)
const HIGH_STRIKE_WINDOW_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_STRIKE_THRESHOLD = 5;
const COOLDOWN_DURATION_MS = 24 * 60 * 60 * 1000;
const BAN_STRIKE_THRESHOLD = 10;

// Non-strike signals: still blocked in real time, but never restrict/ban a user's account
// (prevents false lockouts from client placeholder SVGs, corrupt/unsupported files, noisy EXIF/metadata bytes, or bursts).
const NON_STRIKE_PROVIDERS = ["spam_burst", "db_restriction", "local_metadata"];
const NON_STRIKE_CATEGORIES = ["unsafe_media"];

// Periodically prune stale in-memory burst records so RAM stays flat
const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - 60 * 1000;
  for (const [uid, bucket] of userBurstBuckets.entries()) {
    bucket.events = bucket.events.filter((e) => e.ts >= cutoff);
    if (bucket.events.length === 0) userBurstBuckets.delete(uid);
  }
}, BURST_CLEANUP_INTERVAL_MS);
if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();

function checkSpamBurst(userId, text = "") {
  const uid = String(userId || "");
  if (!uid) return { allowed: true };

  const now = Date.now();
  let bucket = userBurstBuckets.get(uid);
  if (!bucket) {
    if (userBurstBuckets.size >= MAX_BURST_BUCKETS) {
      const oldestKey = userBurstBuckets.keys().next().value;
      userBurstBuckets.delete(oldestKey);
    }
    bucket = { events: [] };
    userBurstBuckets.set(uid, bucket);
  }

  // Retain last 25 seconds of history
  bucket.events = bucket.events.filter((e) => now - e.ts <= 25000);

  const normalized = String(text || "").trim().toLowerCase().slice(0, 300);
  const hash = normalized ? computeSha256(normalized).slice(0, 16) : "";
  const hasUrl = URL_COUNT_REGEX.test(normalized);
  URL_COUNT_REGEX.lastIndex = 0;

  bucket.events.push({ ts: now, hash, hasUrl });

  const last10s = bucket.events.filter((e) => now - e.ts <= 10000);
  if (last10s.length >= 16) {
    return {
      allowed: false,
      category: "spam_scam",
      severity: "low",
      provider: "spam_burst",
      reason: "Slow down — you are sending messages too quickly (anti-spam protection).",
    };
  }

  if (hash) {
    const dupLast20s = bucket.events.filter((e) => now - e.ts <= 20000 && e.hash === hash).length;
    if (dupLast20s >= 6) {
      return {
        allowed: false,
        category: "spam_scam",
        severity: "medium",
        provider: "spam_burst",
        reason: "Repeated identical messages were blocked as spam.",
      };
    }
  }

  if (hasUrl) {
    const urlsLast15s = bucket.events.filter((e) => now - e.ts <= 15000 && e.hasUrl).length;
    if (urlsLast15s >= 5) {
      return {
        allowed: false,
        category: "spam_scam",
        severity: "medium",
        provider: "spam_burst",
        reason: "Sending too many links rapidly was blocked as spam.",
      };
    }
  }

  return { allowed: true };
}

async function getUserModel() {
  return mongoose.models.User || require("../models/user");
}

async function checkUserRestriction(userId) {
  if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) {
    return { allowed: true };
  }
  const User = await getUserModel();
  const u = await User.findById(userId)
    .select("moderationBanned moderationRestrictedUntil moderationStrikes")
    .lean();
  if (!u) return { allowed: true };
  if (u.moderationBanned) {
    return {
      allowed: false,
      category: "restricted_user",
      severity: "critical",
      provider: "db_restriction",
      reason: "Your account has been suspended due to severe safety policy violations.",
    };
  }
  if (u.moderationRestrictedUntil && new Date(u.moderationRestrictedUntil).getTime() > Date.now()) {
    const untilIso = new Date(u.moderationRestrictedUntil).toISOString();
    return {
      allowed: false,
      category: "restricted_user",
      severity: "high",
      provider: "db_restriction",
      restrictedUntil: untilIso,
      reason: CATEGORY_MESSAGES.restricted_user,
    };
  }
  return { allowed: true };
}

async function recordIncidentAndApplyStrike({
  userId,
  surface = "unknown",
  contentType = "text",
  result,
  textSnippet = "",
  contentHash = "",
  mediaSha256 = "",
}) {
  const category = result?.category || "other";
  const severity = result?.severity || "high";
  const provider = result?.provider || "local";
  const reason = String(result?.reason || CATEGORY_MESSAGES[category] || "Blocked by moderation").slice(0, 300);

  // NEVER persist raw CSAM, media data, or plaintext message snippets in audit logs!
  const safeSnippet = "";

  let action = "blocked";
  let restrictedUntil = null;

  try {
    if (mediaSha256 && (severity === "critical" || (severity === "high" && ["csam", "nudity_sexual", "violence_disturbing"].includes(category)))) {
      await BlockedMediaHash.findOneAndUpdate(
        { sha256: mediaSha256 },
        {
          $setOnInsert: { category, severity, provider },
          $inc: { hits: 1 },
        },
        { upsert: true }
      );
    }

    if (
      userId &&
      mongoose.Types.ObjectId.isValid(String(userId)) &&
      !NON_STRIKE_PROVIDERS.includes(provider) &&
      !NON_STRIKE_CATEGORIES.includes(category)
    ) {
      const User = await getUserModel();
      if (category === "csam") {
        // Zero-tolerance immediate account suspension on confirmed CSAM block + revoke sessions
        action = "banned";
        await User.findByIdAndUpdate(userId, {
          $inc: { moderationStrikes: 1, "security.tokenVersion": 1 },
          $set: {
            moderationLastStrikeAt: new Date(),
            moderationBanned: true,
            activeSessions: [],
          },
        });
        if (onUserBannedHook) {
          Promise.resolve(onUserBannedHook(String(userId), "Account suspended due to severe safety policy violation.")).catch(() => {});
        }
      } else if (severity === "high" || severity === "critical") {
        const since = new Date(Date.now() - HIGH_STRIKE_WINDOW_MS);
        const recentSevereCount = await ModerationIncident.countDocuments({
          user: userId,
          severity: { $in: ["high", "critical"] },
          provider: { $nin: NON_STRIKE_PROVIDERS },
          category: { $nin: NON_STRIKE_CATEGORIES },
          createdAt: { $gte: since },
        });
        const totalAfter = recentSevereCount + 1;
        const update = {
          $inc: { moderationStrikes: 1 },
          $set: { moderationLastStrikeAt: new Date() },
        };
        if (totalAfter >= BAN_STRIKE_THRESHOLD) {
          action = "banned";
          update.$set.moderationBanned = true;
          update.$set.activeSessions = [];
          update.$inc["security.tokenVersion"] = 1;
        } else if (totalAfter >= COOLDOWN_STRIKE_THRESHOLD) {
          action = "restricted";
          restrictedUntil = new Date(Date.now() + COOLDOWN_DURATION_MS);
          update.$set.moderationRestrictedUntil = restrictedUntil;
        }
        await User.findByIdAndUpdate(userId, update);
        if (action === "banned" && onUserBannedHook) {
          Promise.resolve(onUserBannedHook(String(userId), "Account suspended due to repeated safety policy violations.")).catch(() => {});
        }
      }
    }

    await ModerationIncident.create({
      user: userId && mongoose.Types.ObjectId.isValid(String(userId)) ? userId : null,
      surface,
      contentType,
      category,
      severity,
      provider,
      reason,
      snippet: safeSnippet,
      contentHash: contentHash || mediaSha256 || (textSnippet ? computeSha256(textSnippet) : ""),
      action,
    });
  } catch (err) {
    console.error("Moderation incident logging error:", err?.message || err);
  }

  return { action, restrictedUntil: restrictedUntil ? restrictedUntil.toISOString() : null };
}

/**
 * Unified real-time content moderation pipeline across text, image, video, audio & documents.
 * Checks: user restriction -> burst spam -> text/captions/metadata -> media magic bytes ->
 * SHA-256 blocklist -> optional AI vision/text providers (Gemini / OpenAI / Sightengine).
 */
async function enforceContentModeration({
  userId = null,
  surface = "unknown",
  contentType = "text",
  text = "",
  extraTexts = [],
  media = "",
  fileName = "",
  transcript = "",
  moderationFrames = [],
  skipTextIfEncrypted = false,
  skipBurstCheck = false,
  skipRestrictionCheck = false,
} = {}) {
  // 1. Account restriction check
  if (!skipRestrictionCheck && userId) {
    const restCheck = await checkUserRestriction(userId);
    if (!restCheck.allowed) {
      return {
        allowed: false,
        code: "CONTENT_BLOCKED",
        ...restCheck,
      };
    }
  }

  // 2. Real-time anti-spam burst check (always apply rate limit even on encrypted envelopes)
  if (!skipBurstCheck && userId) {
    const burstText = text || fileName;
    const burstCheck = checkSpamBurst(userId, burstText);
    if (!burstCheck.allowed) {
      await recordIncidentAndApplyStrike({
        userId,
        surface,
        contentType,
        result: burstCheck,
        textSnippet: burstText,
      });
      return {
        allowed: false,
        code: "CONTENT_BLOCKED",
        ...burstCheck,
      };
    }
  }

  // 3. Text, caption, filename, transcript & extra fields moderation
  const combinedTexts = [];
  if (!skipTextIfEncrypted && text) {
    combinedTexts.push(String(text));
  }
  if (transcript) {
    combinedTexts.push(String(transcript));
  }
  if (Array.isArray(extraTexts)) {
    extraTexts.forEach((t) => {
      if (typeof t === "string" && t.trim()) combinedTexts.push(t);
    });
  }

  if (fileName) {
    const fnRes = moderateFileName(fileName);
    if (!fnRes.allowed) {
      const meta = await recordIncidentAndApplyStrike({
        userId,
        surface,
        contentType,
        result: fnRes,
        textSnippet: fileName,
      });
      return { allowed: false, code: "CONTENT_BLOCKED", ...fnRes, ...meta };
    }
  }

  const textRes = moderateTextFields(combinedTexts);
  if (!textRes.allowed) {
    const meta = await recordIncidentAndApplyStrike({
      userId,
      surface,
      contentType,
      result: textRes,
      textSnippet: combinedTexts[0] || "",
    });
    return { allowed: false, code: "CONTENT_BLOCKED", ...textRes, ...meta };
  }

  // 4. Media inspection (magic bytes, metadata text, SHA-256 blocklist, AI vision/video frames)
  let mediaBuffer = null;
  let mediaMime = "";
  let mediaSha256 = "";

  if (media && typeof media === "string" && media.trim().toLowerCase().startsWith("data:")) {
    const inspected = inspectMediaBuffer(media);
    if (!inspected.ok) {
      const meta = await recordIncidentAndApplyStrike({
        userId,
        surface,
        contentType: contentType === "text" ? "image" : contentType,
        result: inspected.result,
        mediaSha256: inspected.sha256 || "",
      });
      return { allowed: false, code: "CONTENT_BLOCKED", ...inspected.result, ...meta };
    }
    mediaBuffer = inspected.buffer;
    mediaMime = inspected.mime;
    mediaSha256 = inspected.sha256;

    if (mediaSha256) {
      const blockedHash = await BlockedMediaHash.findOne({ sha256: mediaSha256 }).lean();
      if (blockedHash) {
        await BlockedMediaHash.updateOne({ _id: blockedHash._id }, { $inc: { hits: 1 } }).catch(() => {});
        const hashRes = {
          allowed: false,
          category: blockedHash.category || "unsafe_media",
          severity: blockedHash.severity || "high",
          provider: "hash_blocklist",
          reason: CATEGORY_MESSAGES[blockedHash.category] || CATEGORY_MESSAGES.unsafe_media,
        };
        const meta = await recordIncidentAndApplyStrike({
          userId,
          surface,
          contentType: inspected.kind || contentType,
          result: hashRes,
          mediaSha256,
        });
        return { allowed: false, code: "CONTENT_BLOCKED", ...hashRes, ...meta };
      }
    }
  }

  const validFrames = validateModerationFrames(moderationFrames);

  // 5. Optional external AI multimodal moderation (Gemini / OpenAI / Sightengine)
  const extRes = await moderateWithExternalProviders({
    text: skipTextIfEncrypted ? "" : combinedTexts.join("\n"),
    mediaBuffer,
    mimeType: mediaMime,
    frames: validFrames,
  });

  if (extRes && extRes.allowed === false) {
    const meta = await recordIncidentAndApplyStrike({
      userId,
      surface,
      contentType: mediaMime.startsWith("video/")
        ? "video"
        : mediaMime.startsWith("image/")
        ? "image"
        : contentType,
      result: extRes,
      textSnippet: combinedTexts[0] || "",
      mediaSha256,
    });
    return { allowed: false, code: "CONTENT_BLOCKED", ...extRes, ...meta };
  }

  return { allowed: true };
}

function emitBlockedEvent(socket, meta = {}, callback = null) {
  const payload = {
    code: "CONTENT_BLOCKED",
    category: meta.category || "unsafe_media",
    severity: meta.severity || "high",
    message: meta.reason || "This content was blocked by safety moderation.",
    reason: meta.reason || "This content was blocked by safety moderation.",
    temp_id: meta.temp_id || null,
    conversation_id: meta.conversation_id ? String(meta.conversation_id) : null,
    group_id: meta.group_id ? String(meta.group_id) : null,
    message_id: meta.message_id ? String(meta.message_id) : null,
    restrictedUntil: meta.restrictedUntil || null,
  };
  if (socket && typeof socket.emit === "function") {
    socket.emit("content_blocked", payload);
  }
  if (typeof callback === "function") {
    callback({ status: "error", ...payload });
  }
}

/**
 * Mongoose Database Protection guard — blocks unsafe content at the DB write layer
 * even if a future route or script bypasses controller/socket moderation.
 * Only inspects NEW or MODIFIED text fields so legacy records/receipts stay fast & safe.
 */
function attachModerationDbGuard(schema, { fields = [], surface = "db_guard", subdocArrayField = null } = {}) {
  schema.pre("validate", function () {
    // 1. Check top-level string fields
    for (const f of fields) {
      if (!this.isNew && !this.isModified(f)) continue;
      const val = this[f];
      if (typeof val !== "string" || !val.trim()) continue;
      // Skip encrypted ciphertext envelopes
      if (this.encrypted === true && f === "text") continue;
      if (f === "text" && val.startsWith("e2ee:")) continue;
      const res = f === "fileName" ? moderateFileName(val) : moderateText(val);
      if (!res.allowed) {
        const err = new Error(res.reason || "Blocked by database safety moderation.");
        err.name = "ModerationBlockedError";
        err.code = "CONTENT_BLOCKED";
        err.category = res.category;
        err.severity = res.severity;
        err.statusCode = 400;
        err.surface = surface;
        throw err;
      }
    }

    // 2. Check embedded message subdocuments (e.g., OneToOneMessage.messages)
    if (subdocArrayField && Array.isArray(this[subdocArrayField]) && (this.isNew || this.isModified(subdocArrayField))) {
      for (const sub of this[subdocArrayField]) {
        if (!sub || sub.deleted === true || sub.type === "Call") continue;
        // Only inspect new or text/fileName-modified subdocs
        const isSubNew = Boolean(sub.isNew);
        const textMod = typeof sub.isModified === "function" && sub.isModified("text");
        const fnMod = typeof sub.isModified === "function" && sub.isModified("fileName");
        if (!this.isNew && !isSubNew && !textMod && !fnMod) continue;

        if (typeof sub.text === "string" && sub.text.trim() && !sub.encrypted && !sub.text.startsWith("e2ee:")) {
          const res = moderateText(sub.text);
          if (!res.allowed) {
            const err = new Error(res.reason || "Blocked by database safety moderation.");
            err.name = "ModerationBlockedError";
            err.code = "CONTENT_BLOCKED";
            err.category = res.category;
            err.severity = res.severity;
            err.statusCode = 400;
            err.surface = surface;
            throw err;
          }
        }
        if (typeof sub.fileName === "string" && sub.fileName.trim()) {
          const fnRes = moderateFileName(sub.fileName);
          if (!fnRes.allowed) {
            const err = new Error(fnRes.reason || "Blocked by database safety moderation.");
            err.name = "ModerationBlockedError";
            err.code = "CONTENT_BLOCKED";
            err.category = fnRes.category;
            err.severity = fnRes.severity;
            err.statusCode = 400;
            err.surface = surface;
            throw err;
          }
        }
      }
    }
  });
}

function getModerationCapabilities() {
  const ext = getConfiguredExternalProviders();
  return {
    textModeration: true,
    imageModeration: {
      magicByteValidation: true,
      metadataTextScan: true,
      sha256Blocklist: true,
      aiVisionEnabled: Boolean(ext.gemini || ext.openai || ext.sightengine),
      providers: {
        gemini: ext.gemini,
        openai: ext.openai,
        sightengine: ext.sightengine,
      },
    },
    videoModeration: {
      containerValidation: true,
      metadataTextScan: true,
      sha256Blocklist: true,
      multiFrameAiScanEnabled: Boolean(ext.gemini || ext.openai || ext.sightengine),
    },
    realtimeModeration: true,
    databaseProtection: true,
    antiSpamBurst: true,
    failClosedExternal: ext.failClosed,
    categories: Object.keys(CATEGORY_MESSAGES).filter((k) => k !== "restricted_user" && k !== "unsafe_media"),
  };
}

module.exports = {
  checkSpamBurst,
  checkUserRestriction,
  enforceContentModeration,
  emitBlockedEvent,
  attachModerationDbGuard,
  getModerationCapabilities,
  recordIncidentAndApplyStrike,
  setBanDisconnectHook,
};
