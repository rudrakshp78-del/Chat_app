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

function validateDataUrl(dataUrl, { imageOnly = false } = {}) {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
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
  if (!trimmed.startsWith("data:")) {
    // Reject javascript: / vbscript: / unexpected schemes
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      throw new Error("Unsupported media URL scheme.");
    }
    return { url: trimmed, provider: "inline" };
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

module.exports = {
  getStorageStatus,
  storeMediaPayload,
  validateDataUrl,
  isCloudinaryConfigured,
};
