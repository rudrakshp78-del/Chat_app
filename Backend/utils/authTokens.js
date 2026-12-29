const jwt = require("jsonwebtoken");

const DEFAULT_EXPIRES_IN = () => process.env.JWT_EXPIRES_IN || "30d";

/**
 * Centralized JWT issuer that ALWAYS embeds tokenVersion (tv) and optional sessionId (sid)
 * so session revocation / logout-all-devices works cleanly across login, verify, reset, refresh, and pairing.
 */
function signAuthToken(userId, tokenVersion = 0, sessionId = null) {
  const payload = {
    userId: String(userId),
    tv: Number(tokenVersion) || 0,
  };
  if (sessionId) {
    payload.sid = String(sessionId);
  }
  return jwt.sign(payload, process.env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: DEFAULT_EXPIRES_IN(),
  });
}

function getSafeTokenVersion(user) {
  return Number(user?.security?.tokenVersion || 0);
}

function isTokenRevokedForUser(user, decoded) {
  if (user?.moderationBanned) {
    return { revoked: true, reason: "This account has been suspended for safety violations." };
  }
  const currentTv = getSafeTokenVersion(user);
  const tokenTv = Number(decoded?.tv || 0);
  if (currentTv > 0 && tokenTv < currentTv) {
    return { revoked: true, reason: "Your session was signed out from another device. Please log in again." };
  }
  if (decoded?.sid) {
    const sessions = Array.isArray(user?.activeSessions) ? user.activeSessions : [];
    const sess = sessions.find((s) => s.sessionId === decoded.sid);
    // Fail closed if a sid-bound token is missing from activeSessions or explicitly revoked
    if (!sess || sess.revoked) {
      return { revoked: true, reason: "This device session was revoked. Please log in again." };
    }
  }
  return { revoked: false };
}

function verifyAuthToken(token, options = {}) {
  return jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: ["HS256"],
    ...options,
  });
}

function parseBearerToken(authHeader) {
  if (!authHeader || typeof authHeader !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

function isSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

module.exports = {
  signAuthToken,
  verifyAuthToken,
  parseBearerToken,
  getSafeTokenVersion,
  isTokenRevokedForUser,
  isSafeHttpUrl,
  escapeHtml,
};
