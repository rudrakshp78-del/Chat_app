const crypto = require("crypto");
const PairingSession = require("../models/pairingSession");
const User = require("../models/user");
const catchAsync = require("../utils/catchAsync");
const { signAuthToken, getSafeTokenVersion } = require("../utils/authTokens");

function parseUserAgent(userAgentString) {
  const ua = String(userAgentString || "").slice(0, 300);
  let browser = "Web Browser";
  let os = "Laptop";

  if (/edg/i.test(ua)) {
    browser = "Microsoft Edge";
  } else if (/opr\/|opera/i.test(ua)) {
    browser = "Opera";
  } else if (/chrome|crios/i.test(ua)) {
    browser = "Google Chrome";
  } else if (/firefox|fxios/i.test(ua)) {
    browser = "Mozilla Firefox";
  } else if (/safari/i.test(ua)) {
    browser = "Apple Safari";
  }

  if (/windows nt 10\.0/i.test(ua)) {
    os = "Windows 10/11";
  } else if (/windows/i.test(ua)) {
    os = "Windows";
  } else if (/macintosh|mac os x/i.test(ua)) {
    os = "macOS";
  } else if (/cros/i.test(ua)) {
    os = "ChromeOS";
  } else if (/linux/i.test(ua)) {
    os = "Linux";
  }

  const deviceName = `${browser} (${os})`;
  return { browser, os, deviceName };
}

function sanitizeLabel(val, fallback, maxLen = 64) {
  if (typeof val !== "string") return fallback;
  const clean = val.replace(/[^a-zA-Z0-9\s().,_\/-]/g, "").trim().slice(0, maxLen);
  return clean || fallback;
}

function hashSecret(raw) {
  return crypto.createHash("sha256").update(String(raw || ""), "utf8").digest("hex");
}

function safeEqualHex(a, b) {
  if (!a || !b || typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// 1. Laptop initiates pairing -> receives pairingId, secret pollSecret & CSPRNG 6-digit code
exports.initiatePairing = catchAsync(async (req, res) => {
  const pairingId = crypto.randomBytes(24).toString("hex");
  const pollSecret = crypto.randomBytes(24).toString("hex");
  const pollSecretHash = hashSecret(pollSecret);
  const code = String(crypto.randomInt(100000, 1000000));

  const userAgent = String(req.headers["user-agent"] || "").slice(0, 300);
  const parsed = parseUserAgent(userAgent);
  const ipAddress = String(req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");

  const clientInfo = {
    deviceName: sanitizeLabel(req.body?.deviceName, parsed.deviceName),
    browser: sanitizeLabel(req.body?.browser, parsed.browser, 40),
    os: sanitizeLabel(req.body?.os, parsed.os, 40),
    ipAddress,
    userAgent,
  };

  await PairingSession.create({
    pairingId,
    pollSecretHash,
    code,
    status: "pending",
    clientInfo,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });

  const qrData = JSON.stringify({
    type: "trackon_link",
    id: pairingId,
    code,
  });

  res.status(200).json({
    status: "success",
    pairingId,
    pollSecret,
    code,
    qrData,
    clientInfo,
    expiresIn: 300,
  });
});

// 2. Laptop checks status (requires initiating pollSecret + one-time token consumption)
exports.checkPairingStatus = catchAsync(async (req, res) => {
  const pairingId = typeof req.query?.pairingId === "string" ? req.query.pairingId.trim() : "";
  const rawSecret =
    typeof req.headers["x-pairing-secret"] === "string"
      ? req.headers["x-pairing-secret"].trim()
      : typeof req.query?.secret === "string"
      ? req.query.secret.trim()
      : "";

  if (!pairingId || !/^[a-f0-9]{16,64}$/i.test(pairingId)) {
    return res.status(400).json({
      status: "error",
      message: "Valid Pairing ID is required",
    });
  }

  const session = await PairingSession.findOne({ pairingId })
    .select("+token +pollSecretHash")
    .populate("user", "firstName lastName avatar about");

  if (!session || (session.expiresAt && session.expiresAt <= new Date())) {
    return res.status(200).json({
      status: "expired",
      message: "Pairing session has expired or is invalid.",
    });
  }

  if (session.pollSecretHash) {
    if (!rawSecret || !safeEqualHex(hashSecret(rawSecret), session.pollSecretHash)) {
      return res.status(403).json({
        status: "error",
        message: "Invalid pairing secret.",
      });
    }
  }

  if (session.status === "authorized" && session.token && !session.tokenConsumed && session.user) {
    const claimed = await PairingSession.findOneAndUpdate(
      { _id: session._id, tokenConsumed: false },
      { $set: { token: "", tokenConsumed: true } },
      { returnDocument: "before" }
    ).select("+token");

    if (!claimed?.token) {
      return res.status(200).json({ status: "authorized" });
    }

    return res.status(200).json({
      status: "authorized",
      token: claimed.token,
      user_id: session.user._id,
      user: session.user,
    });
  }

  res.status(200).json({
    status: session.status,
  });
});

// 3. Phone verifies QR code or manual 6-digit code before authorizing (atomic pending->scanned)
exports.verifyPairing = catchAsync(async (req, res) => {
  const pairingId = typeof req.body?.pairingId === "string" ? req.body.pairingId.trim() : "";
  const rawCode = req.body?.code !== undefined ? String(req.body.code).trim().replace(/\D/g, "") : "";

  if (pairingId) {
    if (!/^[a-f0-9]{16,64}$/i.test(pairingId)) {
      return res.status(400).json({ status: "error", message: "Invalid pairingId" });
    }
    if (rawCode.length !== 6) {
      return res.status(400).json({
        status: "error",
        message: "Valid 6-digit pairing code is required.",
      });
    }
    const existing = await PairingSession.findOne({
      pairingId,
      expiresAt: { $gt: new Date() },
    });
    if (!existing) {
      return res.status(404).json({
        status: "error",
        message: "Pairing code is invalid or has expired.",
      });
    }
    if (existing.status !== "pending") {
      return res.status(400).json({
        status: "error",
        message: "This pairing code has already been scanned or used.",
      });
    }
    if ((existing.verifyAttempts || 0) >= 5) {
      existing.status = "expired";
      await existing.save();
      return res.status(429).json({
        status: "error",
        message: "Too many verification attempts. Generate a new QR code.",
      });
    }
    if (!safeEqualHex(rawCode, String(existing.code || ""))) {
      existing.verifyAttempts = (existing.verifyAttempts || 0) + 1;
      if (existing.verifyAttempts >= 5) existing.status = "expired";
      await existing.save();
      return res.status(400).json({
        status: "error",
        message: "Pairing code is invalid or has expired.",
      });
    }
  } else if (rawCode.length !== 6) {
    return res.status(400).json({
      status: "error",
      message: "Please provide a valid 6-digit code.",
    });
  }

  const session = await PairingSession.findOneAndUpdate(
    {
      ...(pairingId ? { pairingId } : {}),
      code: rawCode,
      status: "pending",
      verifyAttempts: { $lt: 5 },
      expiresAt: { $gt: new Date() },
    },
    {
      $set: { status: "scanned", verifiedBy: req.user._id },
      $inc: { verifyAttempts: 1 },
    },
    { returnDocument: "after" }
  );

  if (!session) {
    return res.status(404).json({
      status: "error",
      message: "Pairing code is invalid, already used, or has expired.",
    });
  }

  const io = req.app.get("io");
  if (io) {
    io.to(`pairing_${session.pairingId}`).emit("device_pair_scanned", {
      pairingId: session.pairingId,
    });
  }

  res.status(200).json({
    status: "success",
    pairingId: session.pairingId,
    code: session.code,
    clientInfo: session.clientInfo,
  });
});

// 4. Phone user confirms and authorizes linking (strictly bound to scanned session & same verifiedBy user)
exports.authorizePairing = catchAsync(async (req, res) => {
  const pairingId = typeof req.body?.pairingId === "string" ? req.body.pairingId.trim() : "";

  if (!pairingId || !/^[a-f0-9]{16,64}$/i.test(pairingId)) {
    return res.status(400).json({
      status: "error",
      message: "Valid Pairing ID is required",
    });
  }

  const session = await PairingSession.findOne({
    pairingId,
    expiresAt: { $gt: new Date() },
  });

  if (!session) {
    return res.status(404).json({
      status: "error",
      message: "Pairing session not found or expired.",
    });
  }

  if (session.status !== "scanned") {
    return res.status(400).json({
      status: "error",
      message: "Please scan or verify this pairing code before authorizing.",
    });
  }

  if (!session.verifiedBy || String(session.verifiedBy) !== String(req.user._id)) {
    return res.status(403).json({
      status: "error",
      message: "This pairing session was scanned by a different account.",
    });
  }

  const user = await User.findById(req.user._id).select("+security.tokenVersion");
  if (!user) {
    return res.status(404).json({ status: "error", message: "User not found" });
  }

  const sessionId = crypto.randomBytes(12).toString("hex");
  const deviceToken = signAuthToken(user._id, getSafeTokenVersion(user), sessionId);

  const newDevice = {
    deviceId: session.pairingId,
    sessionId,
    deviceName: session.clientInfo?.deviceName || "Laptop Web",
    browser: session.clientInfo?.browser || "Web Browser",
    os: session.clientInfo?.os || "Laptop",
    ipAddress: session.clientInfo?.ipAddress || "",
    linkedAt: new Date(),
    lastActive: new Date(),
  };

  user.linkedDevices = (user.linkedDevices || []).filter(
    (d) => d.deviceId !== session.pairingId
  );
  user.linkedDevices.push(newDevice);
  if (user.linkedDevices.length > 25) {
    user.linkedDevices = user.linkedDevices.slice(-25);
  }

  user.activeSessions = (user.activeSessions || []).filter((s) => !s.revoked);
  user.activeSessions.push({
    sessionId,
    deviceName: newDevice.deviceName,
    userAgent: session.clientInfo?.userAgent || "",
    ipAddress: newDevice.ipAddress,
    createdAt: new Date(),
    lastActive: new Date(),
    revoked: false,
  });
  if (user.activeSessions.length > 30) {
    user.activeSessions = user.activeSessions.slice(-30);
  }
  await user.save({ validateBeforeSave: false });

  session.status = "authorized";
  session.user = user._id;
  session.sessionId = sessionId;
  session.token = deviceToken;
  session.tokenConsumed = false;
  await session.save();

  // Signal the secret-verified laptop socket to immediately redeem its one-time token over HTTPS
  const io = req.app.get("io");
  if (io) {
    io.to(`pairing_${session.pairingId}`).emit("device_pair_success", {
      status: "authorized",
      ready: true,
    });
  }

  res.status(200).json({
    status: "success",
    message: "Laptop connected successfully!",
    device: {
      deviceId: newDevice.deviceId,
      deviceName: newDevice.deviceName,
      browser: newDevice.browser,
      os: newDevice.os,
      ipAddress: newDevice.ipAddress,
      linkedAt: newDevice.linkedAt,
      lastActive: newDevice.lastActive,
    },
  });
});

// 5. Get list of linked devices for logged-in user (strip internal sessionId)
exports.getLinkedDevices = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("linkedDevices").lean();
  const safeDevices = (user?.linkedDevices || []).map((d) => ({
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    browser: d.browser,
    os: d.os,
    ipAddress: d.ipAddress,
    location: d.location,
    linkedAt: d.linkedAt,
    lastActive: d.lastActive,
  }));
  res.status(200).json({
    status: "success",
    linkedDevices: safeDevices,
  });
});

// 6. Revoke / Log out a specific linked device (AND revoke its underlying JWT session even after 5m TTL!)
exports.removeLinkedDevice = catchAsync(async (req, res) => {
  const deviceId = typeof req.params?.deviceId === "string" ? req.params.deviceId.trim() : "";
  if (!deviceId || !/^[a-f0-9]{16,64}$/i.test(deviceId)) {
    return res.status(400).json({ status: "error", message: "Invalid device identifier." });
  }

  const user = await User.findById(req.user._id).select("+security.tokenVersion linkedDevices activeSessions");
  if (!user) {
    return res.status(404).json({ status: "error", message: "User not found" });
  }

  const targetDevice = (user.linkedDevices || []).find((d) => d.deviceId === deviceId);
  let targetSessionId = targetDevice?.sessionId || "";
  if (!targetSessionId) {
    const pairing = await PairingSession.findOne({ pairingId: deviceId, user: user._id }).select("sessionId").lean();
    targetSessionId = pairing?.sessionId || "";
  }

  user.linkedDevices = (user.linkedDevices || []).filter(
    (d) => d.deviceId !== deviceId
  );

  if (targetSessionId && Array.isArray(user.activeSessions)) {
    user.activeSessions.forEach((s) => {
      if (s.sessionId === targetSessionId) s.revoked = true;
    });
  }
  await user.save({ validateBeforeSave: false });

  const io = req.app.get("io");
  if (io) {
    const uid = user._id.toString();
    io.to(uid).to(`user_${uid}`).emit("device_logged_out", { deviceId });
    if (targetSessionId) {
      try {
        const sockets = await io.in(uid).fetchSockets();
        for (const s of sockets) {
          if (s.data?.sessionId === targetSessionId) {
            s.emit("session_revoked", { reason: "This device was logged out." });
            s.disconnect(true);
          }
        }
      } catch {
        // Best-effort socket disconnect
      }
    }
  }

  res.status(200).json({
    status: "success",
    message: "Device logged out and revoked successfully.",
  });
});
