const DEFAULT_AUDIENCE_CIRCLES = [
  { key: "family", label: "Family", isDefault: true },
  { key: "friends", label: "Friends", isDefault: true },
  { key: "boss_teacher", label: "Boss / Teacher", isDefault: true },
];

const DEFAULT_CIRCLE_KEYS = new Set(DEFAULT_AUDIENCE_CIRCLES.map((c) => c.key));

const AUDIENCE_USER_SELECT = "audienceProfilesEnabled audienceProfiles";
const MAX_AUDIENCE_CIRCLES = 10;
const MAX_LINKS_PER_CIRCLE = 10;

const extractId = (val) => {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "object" && val._id) return String(val._id).trim();
  return String(val).trim();
};

const toPlainUser = (user) => {
  if (!user) return null;
  return typeof user.toObject === "function" ? user.toObject() : user;
};

const slugifyCircleKey = (label) => {
  const base = String(label || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  return base || `group_${Date.now().toString(36).slice(-4)}`;
};

const isDefaultCircleKey = (key) => DEFAULT_CIRCLE_KEYS.has(String(key || ""));

const normalizeCircleForOwner = (raw = {}, fallbackMeta = {}) => ({
  key: String(raw.key || fallbackMeta.key || "").trim(),
  label: String(raw.label || fallbackMeta.label || "Group").trim().slice(0, 40),
  isDefault: isDefaultCircleKey(raw.key || fallbackMeta.key),
  enabled: Boolean(raw.enabled),
  firstName: typeof raw.firstName === "string" ? raw.firstName : "",
  lastName: typeof raw.lastName === "string" ? raw.lastName : "",
  about: typeof raw.about === "string" ? raw.about : "",
  avatar: typeof raw.avatar === "string" ? raw.avatar : "",
  useCustomAvatar: Boolean(raw.useCustomAvatar),
  useCustomLinks: Boolean(raw.useCustomLinks),
  links: Array.isArray(raw.links)
    ? raw.links.map((l) => ({
        title: String(l?.title || l?.label || "").trim().slice(0, 40),
        url: String(l?.url || "").trim().slice(0, 500),
      }))
    : [],
  memberIds: Array.isArray(raw.memberIds)
    ? Array.from(new Set(raw.memberIds.map(extractId).filter(Boolean)))
    : [],
  updatedAt: raw.updatedAt || null,
});

/**
 * Returns the owner's full list of circles, always ensuring Family, Friends,
 * and Boss / Teacher exist alongside any user-created custom circles.
 */
const buildOwnerAudiencePayload = (userDoc) => {
  const u = toPlainUser(userDoc) || {};
  const existing = Array.isArray(u.audienceProfiles) ? u.audienceProfiles : [];
  const byKey = new Map(existing.map((c) => [String(c.key), c]));

  const circles = [];
  for (const def of DEFAULT_AUDIENCE_CIRCLES) {
    circles.push(normalizeCircleForOwner(byKey.get(def.key) || {}, def));
    byKey.delete(def.key);
  }
  for (const custom of byKey.values()) {
    if (custom?.key) {
      circles.push(normalizeCircleForOwner(custom));
    }
  }

  return {
    enabled: Boolean(u.audienceProfilesEnabled),
    normalProfile: {
      firstName: u.firstName || "",
      lastName: u.lastName || "",
      about: u.about || "",
      avatar: u.avatar || "",
      links: Array.isArray(u.links)
        ? u.links.map((l) => ({
            title: String(l?.title || l?.label || "").trim(),
            url: String(l?.url || "").trim(),
          }))
        : [],
    },
    circles,
  };
};

/**
 * Find the active circle assigned to `viewerId`, if the owner has enabled
 * audience profiles and that specific circle is enabled.
 */
const findMatchingCircle = (targetUser, viewerId) => {
  const u = toPlainUser(targetUser);
  const viewerIdStr = extractId(viewerId);
  if (!u || !viewerIdStr) return null;
  if (extractId(u._id) === viewerIdStr) return null;
  if (!u.audienceProfilesEnabled) return null;
  if (!Array.isArray(u.audienceProfiles) || u.audienceProfiles.length === 0) {
    return null;
  }

  for (const circle of u.audienceProfiles) {
    if (!circle || !circle.enabled) continue;
    if (
      Array.isArray(circle.memberIds) &&
      circle.memberIds.some((mid) => extractId(mid) === viewerIdStr)
    ) {
      return circle;
    }
  }
  return null;
};

/**
 * Resolve a target user's visible profile fields for a specific viewer.
 * Never returns audienceProfiles, audienceProfilesEnabled, memberIds, or circle metadata.
 */
const resolveProfileForViewer = (
  targetUser,
  viewerId,
  { respectPrivacy = false } = {}
) => {
  const u = toPlainUser(targetUser);
  if (!u) return null;

  const ownerIdStr = extractId(u._id);
  const viewerIdStr = extractId(viewerId);
  const isSelf = Boolean(ownerIdStr && viewerIdStr && ownerIdStr === viewerIdStr);

  let firstName = u.firstName || "";
  let lastName = u.lastName || "";
  let about = u.about || "";
  let avatar = u.avatar || "";
  let links = Array.isArray(u.links)
    ? u.links.map((l) => ({
        title: String(l?.title || l?.label || ""),
        url: String(l?.url || ""),
      }))
    : [];

  if (!isSelf) {
    const circle = findMatchingCircle(u, viewerIdStr);
    if (circle) {
      const cFirst = typeof circle.firstName === "string" ? circle.firstName.trim() : "";
      const cLast = typeof circle.lastName === "string" ? circle.lastName.trim() : "";
      const cAbout = typeof circle.about === "string" ? circle.about.trim() : "";
      const cAvatar = typeof circle.avatar === "string" ? circle.avatar.trim() : "";

      if (cFirst) {
        firstName = cFirst;
        lastName = cLast;
      } else if (cLast) {
        lastName = cLast;
      }

      if (cAbout) {
        about = cAbout;
      }

      if (circle.useCustomAvatar) {
        avatar = cAvatar;
      }

      if (circle.useCustomLinks) {
        links = Array.isArray(circle.links)
          ? circle.links.map((l) => ({
              title: String(l?.title || l?.label || ""),
              url: String(l?.url || ""),
            }))
          : [];
      }
    }
  }

  let status = u.status || "Offline";
  let lastSeen = u.lastSeen || null;

  if (respectPrivacy && !isSelf) {
    const priv = u.privacy || {};
    const isFriend = Array.isArray(u.friends)
      ? u.friends.some((fid) => extractId(fid) === viewerIdStr)
      : false;
    const canSee = (setting) =>
      !setting ||
      setting === "Everyone" ||
      (setting === "My Contacts" && isFriend);

    if (!canSee(priv.lastSeen)) {
      status = "Offline";
      lastSeen = null;
    }
    if (!canSee(priv.profilePhoto)) {
      avatar = "";
    }
    if (!canSee(priv.about)) {
      about = "";
      links = [];
    }
  }

  return {
    _id: u._id,
    firstName,
    lastName,
    avatar,
    about,
    links,
    status,
    lastSeen,
  };
};

/**
 * Resolve a participant object while keeping only safe public fields.
 */
const sanitizeParticipantForViewer = (
  participant,
  viewerId,
  { respectPrivacy = true } = {}
) => {
  const p = toPlainUser(participant);
  if (!p) return null;
  const ownerIdStr = extractId(p._id);
  const viewerIdStr = extractId(viewerId);
  if (ownerIdStr && viewerIdStr && ownerIdStr === viewerIdStr) {
    const safeSelf = { ...p };
    delete safeSelf.audienceProfiles;
    delete safeSelf.audienceProfilesEnabled;
    delete safeSelf.password;
    delete safeSelf.passwordChangedAt;
    delete safeSelf.passwordResetToken;
    delete safeSelf.passwordResetExpires;
    delete safeSelf.otp;
    delete safeSelf.otp_expiry_time;
    delete safeSelf.otp_attempts;
    delete safeSelf.activeSessions;
    delete safeSelf.socket_id;
    delete safeSelf.security;
    delete safeSelf.moderationStrikes;
    delete safeSelf.moderationBanned;
    delete safeSelf.moderationRestrictedUntil;
    return safeSelf;
  }
  return resolveProfileForViewer(p, viewerIdStr, { respectPrivacy });
};

/**
 * Resolve minimal sender/author info ({ _id, firstName, lastName, avatar }).
 */
const resolveMinimalUserForViewer = (targetUser, viewerId, options = {}) => {
  const resolved = resolveProfileForViewer(targetUser, viewerId, options);
  if (!resolved) return null;
  return {
    _id: resolved._id,
    firstName: resolved.firstName,
    lastName: resolved.lastName,
    avatar: resolved.avatar,
  };
};

/**
 * Emit real-time `contact_profile_updated` individually to each affected viewer,
 * sending only what THAT viewer is allowed to see (never leaking circle info).
 */
const emitProfileRefreshToViewers = (io, ownerDoc, viewerIds = []) => {
  if (!io || !ownerDoc) return;
  const owner = toPlainUser(ownerDoc);
  const ownerIdStr = extractId(owner._id);
  if (!ownerIdStr) return;

  const uniqueViewers = Array.from(
    new Set(
      (viewerIds || [])
        .map(extractId)
        .filter((vid) => vid && vid !== ownerIdStr)
    )
  );

  for (const viewerId of uniqueViewers) {
    const resolved = resolveProfileForViewer(owner, viewerId, {
      respectPrivacy: true,
    });
    if (!resolved) continue;
    io.to(viewerId)
      .to(`user_${viewerId}`)
      .emit("contact_profile_updated", {
        user_id: ownerIdStr,
        profile: {
          _id: ownerIdStr,
          firstName: resolved.firstName,
          lastName: resolved.lastName,
          avatar: resolved.avatar,
          about: resolved.about,
          links: resolved.links,
        },
      });
  }
};

/**
 * Emit a socket event to multiple recipients with per-viewer profile resolution
 * only when the owner has audience profiles enabled (fast single-broadcast path otherwise).
 */
const emitEventWithAudienceProfile = (
  io,
  ownerDoc,
  recipientIds,
  eventName,
  buildPayload
) => {
  if (!io || !ownerDoc || !Array.isArray(recipientIds) || recipientIds.length === 0) {
    return;
  }
  const uniqueIds = Array.from(new Set(recipientIds.map(extractId).filter(Boolean)));
  if (uniqueIds.length === 0) return;

  const owner = toPlainUser(ownerDoc);
  if (!owner.audienceProfilesEnabled) {
    const payload = buildPayload(resolveMinimalUserForViewer(owner, "", { respectPrivacy: true }));
    let chain = null;
    uniqueIds.forEach((rid) => {
      chain = chain ? chain.to(rid).to(`user_${rid}`) : io.to(rid).to(`user_${rid}`);
    });
    if (chain) chain.emit(eventName, payload);
    return;
  }

  for (const rid of uniqueIds) {
    const resolved = resolveProfileForViewer(owner, rid, { respectPrivacy: true });
    const payload = buildPayload(resolved, rid);
    io.to(rid).to(`user_${rid}`).emit(eventName, payload);
  }
};

/**
 * Collect all user IDs currently listed across any circle of an owner doc.
 */
const collectAudienceMemberIds = (userDoc) => {
  const u = toPlainUser(userDoc);
  const ids = new Set();
  if (Array.isArray(u?.audienceProfiles)) {
    u.audienceProfiles.forEach((circle) => {
      (circle?.memberIds || []).forEach((mid) => {
        const id = extractId(mid);
        if (id) ids.add(id);
      });
    });
  }
  return Array.from(ids);
};

module.exports = {
  DEFAULT_AUDIENCE_CIRCLES,
  DEFAULT_CIRCLE_KEYS,
  AUDIENCE_USER_SELECT,
  MAX_AUDIENCE_CIRCLES,
  MAX_LINKS_PER_CIRCLE,
  slugifyCircleKey,
  isDefaultCircleKey,
  buildOwnerAudiencePayload,
  findMatchingCircle,
  resolveProfileForViewer,
  sanitizeParticipantForViewer,
  resolveMinimalUserForViewer,
  emitProfileRefreshToViewers,
  emitEventWithAudienceProfile,
  collectAudienceMemberIds,
};
