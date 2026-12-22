/**
 * Real End-to-End Encryption helper using browser Web Crypto API
 * - Key pair: ECDH P-256 (stored locally in localStorage as JWK)
 * - Message cipher: AES-GCM 256-bit derived per contact pair
 * - Safety number: SHA-256 fingerprint of sorted public keys
 */

const PRIVATE_KEY_PREFIX = "trackon_e2ee_priv_";
const PUBLIC_KEY_PREFIX = "trackon_e2ee_pub_";
const REMOTE_PUB_PREFIX = "trackon_e2ee_remote_";
const DEVICE_ID_PREFIX = "trackon_e2ee_device_id_";
const PEER_PIN_PREFIX = "trackon_e2ee_pin_";
const CHAT_E2EE_FLAG_PREFIX = "trackon_e2ee_enabled_";
const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi"];

export function getOrCreateE2EEDeviceId(userId) {
  if (!userId || typeof window === "undefined") return "default";
  const key = `${DEVICE_ID_PREFIX}${userId}`;
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const randBytes = new Uint8Array(8);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(randBytes);
    } else {
      throw new Error("Secure random generator unavailable");
    }
    const id = `dev_${Array.from(randBytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")}`;
    window.localStorage.setItem(key, id);
    return id;
  } catch {
    return "default";
  }
}

export function getCurrentDeviceName() {
  if (typeof navigator === "undefined") return "Device";
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) return "Android App";
  if (/iPhone|iPad/i.test(ua)) return "iOS Device";
  if (/Windows/i.test(ua)) return "Windows Browser";
  if (/Mac/i.test(ua)) return "Mac Browser";
  if (/Linux/i.test(ua)) return "Linux Browser";
  return "Web Device";
}

export function validatePublicJwk(pubJwkString) {
  if (!pubJwkString || typeof pubJwkString !== "string") {
    return { ok: false, message: "Missing public key" };
  }
  let parsed;
  try {
    parsed = JSON.parse(pubJwkString);
  } catch {
    return { ok: false, message: "Invalid JSON public key" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, message: "Malformed public key" };
  }
  if (PRIVATE_JWK_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(parsed, k))) {
    return { ok: false, message: "Unsafe key: private material detected in public key" };
  }
  if (parsed.kty !== "EC" || parsed.crv !== "P-256" || typeof parsed.x !== "string" || typeof parsed.y !== "string") {
    return { ok: false, message: "Unsupported key format (requires ECDH P-256)" };
  }
  return { ok: true, parsed };
}

export function getPeerVerificationPin(myUserId, partnerUserId) {
  if (!myUserId || !partnerUserId || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${PEER_PIN_PREFIX}${myUserId}_${partnerUserId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function savePeerVerificationPin(myUserId, partnerUserId, pinData) {
  if (!myUserId || !partnerUserId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${PEER_PIN_PREFIX}${myUserId}_${partnerUserId}`,
      JSON.stringify({
        ...pinData,
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {}
}

export function clearPeerVerificationPin(myUserId, partnerUserId) {
  if (!myUserId || !partnerUserId || typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${PEER_PIN_PREFIX}${myUserId}_${partnerUserId}`);
  } catch {}
}

export function isChatE2EEEnabled(conversationId) {
  if (!conversationId || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(`${CHAT_E2EE_FLAG_PREFIX}${conversationId}`) === "true";
  } catch {
    return false;
  }
}

export function setChatE2EEEnabled(conversationId, enabled) {
  if (!conversationId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${CHAT_E2EE_FLAG_PREFIX}${conversationId}`, enabled ? "true" : "false");
    window.dispatchEvent(
      new CustomEvent("e2ee_mode_changed", { detail: { conversationId: String(conversationId), enabled: Boolean(enabled) } })
    );
  } catch {}
}

export function isWebCryptoAvailable() {
  return isSubtleAvailable();
}

const isSubtleAvailable = () =>
  typeof window !== "undefined" &&
  window.crypto &&
  window.crypto.subtle;

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
};

const fromBase64 = (b64) => {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
};

export async function ensureLocalKeyPair(userId) {
  if (!isSubtleAvailable() || !userId) return null;
  const privStorage = `${PRIVATE_KEY_PREFIX}${userId}`;
  const pubStorage = `${PUBLIC_KEY_PREFIX}${userId}`;
  try {
    const savedPriv = window.localStorage.getItem(privStorage);
    const savedPub = window.localStorage.getItem(pubStorage);
    if (savedPriv && savedPub) {
      const privateKey = await window.crypto.subtle.importKey(
        "jwk",
        JSON.parse(savedPriv),
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveKey"]
      );
      return { privateKey, publicKeyJwk: savedPub };
    }

    const pair = await window.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveKey"]
    );
    const privJwk = await window.crypto.subtle.exportKey("jwk", pair.privateKey);
    const pubJwk = await window.crypto.subtle.exportKey("jwk", pair.publicKey);
    const pubString = JSON.stringify(pubJwk);
    window.localStorage.setItem(privStorage, JSON.stringify(privJwk));
    window.localStorage.setItem(pubStorage, pubString);
    return { privateKey: pair.privateKey, publicKeyJwk: pubString };
  } catch (err) {
    console.warn("E2EE keypair error:", err);
    return null;
  }
}

export function cacheRemotePublicKey(userId, pubJwkString) {
  if (!userId || !pubJwkString) return;
  try {
    window.localStorage.setItem(`${REMOTE_PUB_PREFIX}${userId}`, pubJwkString);
  } catch {}
}

export function getCachedRemotePublicKey(userId) {
  try {
    return window.localStorage.getItem(`${REMOTE_PUB_PREFIX}${userId}`) || "";
  } catch {
    return "";
  }
}

async function deriveSharedAesKey(privateKey, remotePubJwkString) {
  const valid = validatePublicJwk(remotePubJwkString);
  if (!valid.ok) {
    throw new Error(valid.message);
  }
  const remoteKey = await window.crypto.subtle.importKey(
    "jwk",
    valid.parsed,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  return window.crypto.subtle.deriveKey(
    { name: "ECDH", public: remoteKey },
    privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function verifyImportablePublicKey(pubJwkString) {
  if (!isSubtleAvailable()) return { ok: false, message: "Web Crypto unavailable" };
  const valid = validatePublicJwk(pubJwkString);
  if (!valid.ok) return valid;
  try {
    await window.crypto.subtle.importKey(
      "jwk",
      valid.parsed,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      []
    );
    return { ok: true };
  } catch {
    return { ok: false, message: "Public key failed cryptographic import check" };
  }
}

export async function evaluatePeerKeyStatus({
  myUserId,
  partnerUserId,
  peerPub,
  peerDevices = [],
  localPub,
}) {
  if (!peerPub) {
    return { status: "pending", safetyNumber: "", fingerprint: "" };
  }
  const check = await verifyImportablePublicKey(peerPub);
  if (!check.ok) {
    return { status: "verification_failed", error: check.message, safetyNumber: "", fingerprint: "" };
  }
  const fingerprint = await computeDeviceFingerprint(peerPub);
  const safetyNumber = localPub ? await computeSafetyNumber(localPub, peerPub) : "";
  if (!safetyNumber || safetyNumber === "Unavailable") {
    return { status: "verification_failed", error: "Failed to compute safety number", safetyNumber: "", fingerprint };
  }

  const deviceMap = {};
  (peerDevices || []).forEach((d) => {
    if (d?.deviceId && d?.fingerprint) deviceMap[d.deviceId] = d.fingerprint;
  });

  const existingPin = getPeerVerificationPin(myUserId, partnerUserId);
  if (existingPin) {
    const primaryChanged =
      existingPin.primaryFingerprint && existingPin.primaryFingerprint !== fingerprint;
    const verifiedDeviceChanged = Object.entries(existingPin.devices || {}).some(
      ([devId, oldFp]) => deviceMap[devId] && deviceMap[devId] !== oldFp
    );
    if (primaryChanged || verifiedDeviceChanged) {
      return {
        status: "key_changed",
        fingerprint,
        previousFingerprint: existingPin.primaryFingerprint || "",
        safetyNumber,
        previousVerifiedAt: existingPin.verifiedAt || null,
        devices: deviceMap,
      };
    }
    if (
      existingPin.verifiedManually &&
      existingPin.primaryFingerprint === fingerprint &&
      existingPin.safetyNumber === safetyNumber
    ) {
      return {
        status: "verified",
        fingerprint,
        safetyNumber,
        verifiedAt: existingPin.verifiedAt || null,
        devices: deviceMap,
      };
    }
  }

  // First seen or not yet manually compared by user — NEVER auto-mark "verified"!
  return {
    status: "unverified",
    fingerprint,
    safetyNumber,
    devices: deviceMap,
  };
}

export async function encryptTextForPeer(userId, peerPubJwkString, plaintext) {
  if (!isSubtleAvailable() || !peerPubJwkString || !plaintext) return null;
  try {
    const local = await ensureLocalKeyPair(userId);
    if (!local) return null;
    const aesKey = await deriveSharedAesKey(local.privateKey, peerPubJwkString);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const cipherBuf = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      encoded
    );
    return {
      ciphertext: `e2ee:${toBase64(cipherBuf)}`,
      encrypted: true,
      encryptionMeta: {
        iv: toBase64(iv),
        senderPublicKey: local.publicKeyJwk,
        recipientPublicKey: peerPubJwkString,
      },
    };
  } catch (err) {
    console.warn("E2EE encrypt fallback:", err);
    return null;
  }
}

export async function decryptTextMessage(
  userId,
  ciphertext,
  encryptionMeta,
  fallbackPeerPub,
  isOutgoing = false
) {
  if (!ciphertext || typeof ciphertext !== "string" || !ciphertext.startsWith("e2ee:")) {
    return ciphertext;
  }
  if (!isSubtleAvailable() || !encryptionMeta?.iv) return "🔒 Encrypted message";
  try {
    const local = await ensureLocalKeyPair(userId);
    if (!local) return "🔒 Encrypted message";
    const remotePub = isOutgoing
      ? encryptionMeta.recipientPublicKey || fallbackPeerPub || encryptionMeta.senderPublicKey
      : encryptionMeta.senderPublicKey || fallbackPeerPub;
    if (!remotePub) return "🔒 Encrypted message (missing key)";
    const aesKey = await deriveSharedAesKey(local.privateKey, remotePub);
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(fromBase64(encryptionMeta.iv)) },
      aesKey,
      fromBase64(ciphertext.slice(5))
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return "🔒 Encrypted message (unable to decrypt on this device)";
  }
}

export async function computeDeviceFingerprint(pubKeyJwkString) {
  if (!isSubtleAvailable() || !pubKeyJwkString) return "Unavailable";
  try {
    const hash = await window.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(pubKeyJwkString)
    );
    return Array.from(new Uint8Array(hash))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
      .join(":");
  } catch {
    return "Unavailable";
  }
}

export async function computeSafetyNumber(pubKeyA, pubKeyB) {
  if (!isSubtleAvailable() || !pubKeyA || !pubKeyB) return "Not verified yet";
  try {
    const combined = [pubKeyA, pubKeyB].sort().join("|");
    const hash = await window.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(combined)
    );
    const bytes = Array.from(new Uint8Array(hash)).slice(0, 12);
    return bytes
      .map((b) => String(b).padStart(3, "0"))
      .join(" ")
      .replace(/(.{12})/g, "$1 ")
      .trim();
  } catch {
    return "Unavailable";
  }
}
