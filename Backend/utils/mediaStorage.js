const crypto = require("crypto");
const { isSafeHttpUrl } = require("./authTokens");

/**
 * Pluggable media storage adapter with MIME allowlist & decoded size validation.
 * Supports Cloudinary HTTPS upload when configured; otherwise safely validates
 * and falls back to inline data URLs (blocking dangerous MIME types like SVG/HTML).
 */

const ALLOWED_DATA_MIME_PREFIXES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/webm",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/wav",
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.",
  "application/zip",
];

const MAX_INLINE_BYTES = 8 * 1024 * 1024; // 8 MB decoded max

const isCloudinaryConfigured = () =>
  Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      (process.env.CLOUDINARY_UPLOAD_PRESET ||
        (process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET))
  );

const getStorageStatus = () => {
  if (isCloudinaryConfigured()) {
    return { provider: "cloudinary", configured: true };
  }
  return {
    provider: "inline-mongodb",
    configured: false,
    note: "Set CLOUDINARY_CLOUD_NAME + CLOUDINARY_UPLOAD_PRESET in Backend/config.env to offload media to cloud storage.",
  };
};

function hasValidMagicHeader(mime, buf) {
  if (!buf || buf.length < 4) return false;
  if (mime === "image/jpeg" || mime === "image/jpg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === "image/png") {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === "image/gif") {
    const sig = buf.subarray(0, 6).toString("ascii");
    return sig === "GIF87a" || sig === "GIF89a";
  }
  if (mime === "image/webp") {
    return buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mime === "application/pdf") {
    return buf.subarray(0, 4).toString("ascii") === "%PDF";
  }
  if (mime === "application/zip" || mime.startsWith("application/vnd.openxmlformats-officedocument.")) {
    return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  }
  if (mime === "video/webm" || mime === "audio/webm") {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (mime === "video/mp4" || mime === "video/quicktime" || mime === "audio/mp4") {
    return buf.length >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp";
  }
  if (mime === "audio/ogg") {
    return buf.subarray(0, 4).toString("ascii") === "OggS";
  }
  if (mime === "audio/wav") {
    return buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE";
  }
  // Reject HTML/script polyglots inside plain text or other allowed formats
  if (mime === "text/plain") {
    const head = buf.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
    return !head.startsWith("<script") && !head.startsWith("<!doctype html") && !head.startsWith("<html") && !head.startsWith("<svg");
  }
  return true;
}

function validateDataUrl(dataUrl, { imageOnly = false } = {}) {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) {
    return { ok: false, error: "Invalid base64 media payload." };
  }
  const mime = match[1].toLowerCase().trim();
  if (mime === "image/svg+xml" || mime.includes("html") || mime.includes("javascript")) {
    return { ok: false, error: `MIME type "${mime}" is not permitted.` };
  }
  if (imageOnly && !mime.startsWith("image/")) {
    return { ok: false, error: `Expected an image MIME type, got "${mime}".` };
  }
  const allowed = ALLOWED_DATA_MIME_PREFIXES.some((p) => mime === p || mime.startsWith(p));
  if (!allowed) {
    return { ok: false, error: `Unsupported media MIME type: "${mime}".` };
  }
  const cleanB64 = match[2].replace(/\s+/g, "");
  const approxBytes = Math.floor((cleanB64.length * 3) / 4);
  if (approxBytes > MAX_INLINE_BYTES) {
    return { ok: false, error: "File exceeds maximum allowed size (8 MB)." };
  }
  const sampleBuf = Buffer.from(cleanB64.slice(0, 128), "base64");
  if (!hasValidMagicHeader(mime, sampleBuf)) {
    return { ok: false, error: `File content does not match declared MIME type "${mime}".` };
  }
  return { ok: true, mime, bytes: approxBytes };
}

async function storeMediaPayload(
  dataUrl,
  { folder = "trackon", resourceType = "auto", imageOnly = false } = {}
) {
  if (!dataUrl || typeof dataUrl !== "string") {
    return { url: "", provider: "none" };
  }
  const trimmed = dataUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isSafeHttpUrl(trimmed)) {
      throw new Error("Invalid media URL.");
    }
    return { url: trimmed, provider: "external" };
  }
  if (!trimmed.toLowerCase().startsWith("data:")) {
    // Reject javascript: / vbscript: / protocol-relative / relative paths
    const err = new Error("Unsupported media URL format.");
    err.statusCode = 400;
    throw err;
  }

  const check = validateDataUrl(trimmed, { imageOnly });
  if (!check.ok) {
    const err = new Error(check.error);
    err.statusCode = 400;
    throw err;
  }

  if (isCloudinaryConfigured() && typeof fetch === "function") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
      const endpoint = `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`;
      const form = new FormData();
      form.append("file", trimmed);
      form.append("folder", folder);

      if (process.env.CLOUDINARY_UPLOAD_PRESET) {
        form.append("upload_preset", process.env.CLOUDINARY_UPLOAD_PRESET.trim());
      } else {
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const sigBase = `folder=${folder}&timestamp=${timestamp}${process.env.CLOUDINARY_API_SECRET.trim()}`;
        const signature = crypto.createHash("sha1").update(sigBase).digest("hex");
        form.append("api_key", process.env.CLOUDINARY_API_KEY.trim());
        form.append("timestamp", timestamp);
        form.append("signature", signature);
      }

      const resp = await fetch(endpoint, { method: "POST", body: form, signal: controller.signal });
      if (resp.ok) {
        const json = await resp.json();
        if (json.secure_url) {
          return { url: json.secure_url, provider: "cloudinary", publicId: json.public_id };
        }
      } else {
        console.warn("Cloudinary upload failed:", resp.status);
      }
    } catch (err) {
      console.warn("Cloudinary upload fallback to inline:", err?.message || err);
    } finally {
      clearTimeout(timer);
    }
  }

  return { url: trimmed, provider: "inline-mongodb" };
}

async function deleteMediaFromCloudinary(publicId, resourceType = "image") {
  if (
    !publicId ||
    typeof publicId !== "string" ||
    !process.env.CLOUDINARY_CLOUD_NAME ||
    !process.env.CLOUDINARY_API_KEY ||
    !process.env.CLOUDINARY_API_SECRET ||
    typeof fetch !== "function"
  ) {
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sigBase = `public_id=${publicId}&timestamp=${timestamp}${process.env.CLOUDINARY_API_SECRET.trim()}`;
    const signature = crypto.createHash("sha1").update(sigBase).digest("hex");
    const form = new FormData();
    form.append("public_id", publicId);
    form.append("api_key", process.env.CLOUDINARY_API_KEY.trim());
    form.append("timestamp", timestamp);
    form.append("signature", signature);
    const resp = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`,
      { method: "POST", body: form, signal: controller.signal }
    );
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getStorageStatus,
  storeMediaPayload,
  deleteMediaFromCloudinary,
  validateDataUrl,
  isCloudinaryConfigured,
};
