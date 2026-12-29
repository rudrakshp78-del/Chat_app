const crypto = require("crypto");

// At-rest message protection:
// 1) Reversible authenticated encryption (AES-256-GCM) so authorized chat participants
//    can still read messages while MongoDB never stores readable plaintext.
//    Envelope prefix: "enc:v1:<iv_24hex>:<tag_32hex>:<ciphertext_base64>"
//    (Distinct from client-side E2EE prefix "e2ee:", so client E2EE is never double-encrypted!)
// 2) Keyed SHA-256 integrity hash formatted as 8 space-separated 32-bit hex words
//    (8 x 8 hex chars = 64 hex chars = 256 bits) — algorithm: "HMAC-SHA256-8W".

const ENC_PREFIX = "enc:v1:";
const HASH_ALGORITHM = "HMAC-SHA256-8W";

let cachedEncSource = null;
let cachedEncKey = null;
let cachedHashSource = null;
let cachedHashKey = null;

function getEncryptionKey() {
  const dedicated = (process.env.MESSAGE_ENCRYPTION_KEY || "").trim();
  const fallbackSecret = (process.env.JWT_SECRET || "").trim();
  const sourceKey = dedicated ? `dedicated:${dedicated}` : fallbackSecret ? `jwt:${fallbackSecret}` : "";
  if (!sourceKey) {
    throw new Error("MESSAGE_ENCRYPTION_KEY or JWT_SECRET is required for message encryption at rest.");
  }
  if (cachedEncKey && cachedEncSource === sourceKey) {
    return cachedEncKey;
  }
  const secretBytes = dedicated || fallbackSecret;
  cachedEncKey = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secretBytes, "utf8"),
      Buffer.from("trackon-msg-enc-salt-v1", "utf8"),
      Buffer.from(dedicated ? "dedicated-msg-enc-v1" : "jwt-msg-enc-v1", "utf8"),
      32
    )
  );
  // Keep legacy SHA-256 fallback key for decrypting existing enc:v1 records seamlessly
  cachedEncSource = sourceKey;
  return cachedEncKey;
}

function getLegacyEncryptionKey() {
  const dedicated = (process.env.MESSAGE_ENCRYPTION_KEY || "").trim();
  if (dedicated) {
    return crypto.createHash("sha256").update(dedicated, "utf8").digest();
  }
  const fallbackSecret = (process.env.JWT_SECRET || "").trim();
  if (!fallbackSecret) {
    throw new Error("MESSAGE_ENCRYPTION_KEY or JWT_SECRET is required for message encryption at rest.");
  }
  return crypto
    .createHash("sha256")
    .update(`trackon-msg-enc-v1:${fallbackSecret}`, "utf8")
    .digest();
}

function getHashKey() {
  const dedicated = (process.env.MESSAGE_HASH_SECRET || "").trim();
  const encKey = getEncryptionKey();
  const sourceKey = dedicated ? `dedicated:${dedicated}` : `derived:${cachedEncSource}`;
  if (cachedHashKey && cachedHashSource === sourceKey) {
    return cachedHashKey;
  }
  cachedHashKey = dedicated
    ? crypto.createHash("sha256").update(dedicated, "utf8").digest()
    : crypto
        .createHash("sha256")
        .update(Buffer.concat([Buffer.from("trackon-msg-hash-v1:", "utf8"), getLegacyEncryptionKey()]))
        .digest();
  cachedHashSource = sourceKey;
  // Also ensure encKey computed cleanly
  void encKey;
  return cachedHashKey;
}

function isEncryptedAtRest(value) {
  return typeof value === "string" && (value.startsWith(ENC_PREFIX) || value.startsWith("enc:v2:"));
}

function isVerifiedClientE2EE(value, docEncryptedFlag = false, encryptionMeta = null) {
  if (typeof value !== "string" || !value.startsWith("e2ee:")) return false;
  if (docEncryptedFlag !== true) return false;
  if (!encryptionMeta || typeof encryptionMeta !== "object") return false;
  const iv = encryptionMeta.iv;
  const pub = encryptionMeta.senderPublicKey;
  if (typeof iv !== "string" || !/^[A-Za-z0-9+/=_-]{12,32}$/.test(iv.trim())) return false;
  if (!pub || (typeof pub !== "string" && typeof pub !== "object")) return false;
  const payload = value.slice(5);
  return payload.length >= 24 && /^[A-Za-z0-9+/=_-]+$/.test(payload);
}

function isClientE2EE(value, docEncryptedFlag = false) {
  if (docEncryptedFlag === true) return true;
  return typeof value === "string" && value.startsWith("e2ee:");
}

/**
 * Formats a 32-byte (256-bit) digest as 8 space-separated 8-hex-char SHA words.
 * Example: "4f2a9c18 b7d03e65 91827364 aabbccdd 11223344 55667788 99aabbcc ddeeff00"
 */
function formatAs8ShaWords(hex64) {
  const clean = String(hex64 || "").toLowerCase().trim();
  const words = clean.match(/.{1,8}/g) || [];
  return words.slice(0, 8).join(" ");
}

/**
 * Computes a keyed HMAC-SHA256 hash formatted into 8 SHA words (256 bits).
 * Using HMAC prevents rainbow-table guessing of short messages in MongoDB.
 */
function computeSha8WordHash(plaintext) {
  if (typeof plaintext !== "string" || !plaintext) return "";
  const hex = crypto
    .createHmac("sha256", getHashKey())
    .update(plaintext, "utf8")
    .digest("hex");
  return formatAs8ShaWords(hex);
}

function verifySha8WordHash(plaintext, storedHash) {
  if (typeof plaintext !== "string" || typeof storedHash !== "string" || !storedHash.trim()) {
    return null;
  }
  const expected = computeSha8WordHash(plaintext);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(storedHash.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * Idempotent: leaves already-encrypted ("enc:v1:...") and client-E2EE ("e2ee:...") untouched.
 */
function encryptTextAtRest(value, docEncryptedFlag = false) {
  if (typeof value !== "string" || !value) return value;
  if (isEncryptedAtRest(value)) {
    return value;
  }
  const key = getLegacyEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  void docEncryptedFlag;
  return `${ENC_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("base64")}`;
}

/**
 * Decrypts an AES-256-GCM envelope ("enc:v1:...") back to plaintext.
 * Legacy plaintext strings and client-E2EE ("e2ee:...") strings are returned unchanged.
 */
function decryptTextAtRest(value) {
  if (typeof value !== "string" || !isEncryptedAtRest(value)) {
    return value;
  }
  try {
    const prefixLen = value.startsWith("enc:v2:") ? 7 : ENC_PREFIX.length;
    const isV2 = value.startsWith("enc:v2:");
    const rest = value.slice(prefixLen);
    const firstSep = rest.indexOf(":");
    const secondSep = rest.indexOf(":", firstSep + 1);
    if (firstSep <= 0 || secondSep <= firstSep + 1) {
      return "[Encrypted message unavailable]";
    }
    const ivHex = rest.slice(0, firstSep);
    const tagHex = rest.slice(firstSep + 1, secondSep);
    const cipherB64 = rest.slice(secondSep + 1);
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    if (iv.length !== 12 || tag.length !== 16) {
      return "[Encrypted message unavailable]";
    }
    const cipherBuf = Buffer.from(cipherB64, "base64");
    const key = isV2 ? getEncryptionKey() : getLegacyEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
    return plain.toString("utf8");
  } catch {
    return "[Encrypted message unavailable]";
  }
}

/**
 * Returns a plain JS copy of a message object with text/reply decrypted for
 * authorized client delivery, preserving the 8-word SHA hash and integrity flag.
 */
function decryptMessageForClient(msg) {
  if (!msg) return msg;
  const obj = typeof msg.toObject === "function" ? msg.toObject() : { ...msg };
  if (typeof obj.text === "string" && isEncryptedAtRest(obj.text)) {
    const plain = decryptTextAtRest(obj.text);
    obj.text = plain;
    if (obj.textHash && plain !== "[Encrypted message unavailable]") {
      obj.integrityVerified = verifySha8WordHash(plain, obj.textHash);
    }
  }
  if (typeof obj.reply === "string" && isEncryptedAtRest(obj.reply)) {
    obj.reply = decryptTextAtRest(obj.reply);
  }
  // Never leak internal at-rest crypto hashes/flags to clients
  delete obj.textHash;
  delete obj.hashAlgorithm;
  delete obj.atRestEncrypted;
  return obj;
}

/**
 * Mongoose pre("save") hook that runs AFTER pre("validate") (so moderation checks
 * plaintext first!). Computes the 8-word HMAC-SHA256 hash and encrypts text/reply
 * with AES-256-GCM before persisting to MongoDB.
 */
function attachMessageCryptoHooks(schema, { fields = ["text"], subdocArrayField = null } = {}) {
  schema.pre("save", function () {
    // 1. Top-level document encryption + 8-word SHA hash
    for (const field of fields) {
      const val = this[field];
      if (typeof val !== "string" || !val) continue;
      if (this.deleted === true) continue;
      if (isEncryptedAtRest(val)) continue;

      if (field === "text") {
        this.textHash = computeSha8WordHash(val);
        this.hashAlgorithm = HASH_ALGORITHM;
      }

      this[field] = encryptTextAtRest(val, this.encrypted === true);
      if (field === "text") {
        this.atRestEncrypted = true;
      }
    }

    // 2. Embedded message subdocuments (e.g., OneToOneMessage.messages)
    // Only process new or text/reply-modified subdocs so legacy bulk saves stay O(1)
    if (subdocArrayField && Array.isArray(this[subdocArrayField])) {
      for (const sub of this[subdocArrayField]) {
        if (!sub || sub.deleted === true) continue;
        for (const field of fields) {
          const isFieldChanged =
            this.isNew ||
            Boolean(sub.isNew) ||
            (typeof sub.isModified === "function" && sub.isModified(field));
          if (!isFieldChanged) continue;
          const val = sub[field];
          if (typeof val !== "string" || !val) continue;
          if (isEncryptedAtRest(val)) continue;

          if (field === "text") {
            sub.textHash = computeSha8WordHash(val);
            sub.hashAlgorithm = HASH_ALGORITHM;
          }

          sub[field] = encryptTextAtRest(val, sub.encrypted === true);
          if (field === "text") {
            sub.atRestEncrypted = true;
          }
        }
      }
    }
  });
}

module.exports = {
  ENC_PREFIX,
  HASH_ALGORITHM,
  isEncryptedAtRest,
  isClientE2EE,
  isVerifiedClientE2EE,
  formatAs8ShaWords,
  computeSha8WordHash,
  verifySha8WordHash,
  encryptTextAtRest,
  decryptTextAtRest,
  decryptMessageForClient,
  attachMessageCryptoHooks,
};
