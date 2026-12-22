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
  const clean = val.replace(/[<>]/g, "").trim().slice(0, maxLen);
  return clean || fallback;
}

// 1. Laptop initiates pairing -> receives pairingId & CSPRNG 6-digit code
exports.initiatePairing = catchAsync(async (req, res) => {
  const pairingId = crypto.randomBytes(24).toString("hex");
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
    code,
    qrData,
    clientInfo,
    expiresIn: 300,
  });
});

// 2. Laptop checks status (one-time token consumption so JWT is never exposed repeatedly)
exports.checkPairingStatus = catchAsync(async (req, res) => {
  const pairingId = typeof req.query?.pairingId === "string" ? req.query.pairingId.trim() : "";

  if (!pairingId || !/^[a-f0-9]{16,64}$/i.test(pairingId)) {
    return res.status(400).json({
      status: "error",
      message: "Valid Pairing ID is required",
    });
  }

  const session = await PairingSession.findOne({ pairingId })
    .select("+token")
    .populate("user", "firstName lastName avatar about");

  if (!session || (session.expiresAt && session.expiresAt <= new Date())) {
    return res.status(200).json({
      status: "expired",
      message: "Pairing session has expired or is invalid.",
    });
  }

  if (session.status === "authorized" && session.token && !session.tokenConsumed && session.user) {
    const tokenToReturn = session.token;
    session.token = "";
    session.tokenConsumed = true;
    await session.save();

    return res.status(200).json({
      status: "authorized",
      token: tokenToReturn,
      user_id: session.user._id,
      user: session.user,
    });
  }

  res.status(200).json({
    status: session.status,
  });
});

// 3. Phone verifies QR code or manual 6-digit code before authorizing (binds verifiedBy user)
exports.verifyPairing = catchAsync(async (req, res) => {
  const pairingId = typeof req.body?.pairingId === "string" ? req.body.pairingId.trim() : "";
  const rawCode = req.body?.code !== undefined ? String(req.body.code).trim().replace(/\D/g, "") : "";

  let query = {};
  if (pairingId) {
    if (!/^[a-f0-9]{16,64}$/i.test(pairingId)) {
      return res.status(400).json({ status: "error", message: "Invalid pairingId" });
    }
    query.pairingId = pairingId;
  } else if (rawCode && rawCode.length === 6) {
    query.code = rawCode;
    query.status = "pending";
  } else {
    return res.status(400).json({
      status: "error",
      message: "Please provide either a valid pairingId or 6-digit code",
    });
  }

  const session = await PairingSession.findOne({
    ...query,
    expiresAt: { $gt: new Date() },
  });

  if (!session) {
    return res.status(404).json({
      status: "error",
      message: "Pairing code is invalid or has expired.",
    });
  }

  if (session.status === "authorized") {
    return res.status(400).json({
      status: "error",
      message: "This device has already been paired.",
    });
  }

  if ((session.verifyAttempts || 0) >= 5) {
    session.status = "expired";
    await session.save();
    return res.status(429).json({
      status: "error",
      message: "Too many verification attempts. Generate a new QR code.",
    });
  }

  session.status = "scanned";
  session.verifiedBy = req.user._id;
  session.verifyAttempts = (session.verifyAttempts || 0) + 1;
  await session.save();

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

  if (!pairingId) {
    return res.status(400).json({
      status: "error",
      message: "Pairing ID is required",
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

  user.activeSessions = user.activeSessions || [];
  user.activeSessions.push({
    sessionId,
    deviceName: newDevice.deviceName,
    userAgent: session.clientInfo?.userAgent || "",
    ipAddress: newDevice.ipAddress,
    createdAt: new Date(),
    lastActive: new Date(),
    revoked: false,
  });
  await user.save({ validateBeforeSave: false });

  session.status = "authorized";
  session.user = user._id;
  session.sessionId = sessionId;
  session.token = deviceToken;
  session.tokenConsumed = false;
  await session.save();

  // Push immediate auth event ONLY to this secret pairing room
  const io = req.app.get("io");
  if (io) {
    io.to(`pairing_${session.pairingId}`).emit("device_pair_success", {
      status: "authorized",
      token: deviceToken,
      user_id: user._id,
      user: {
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        avatar: user.avatar,
        about: user.about,
      },
    });
  }

  res.status(200).json({
    status: "success",
    message: "Laptop connected successfully!",
    device: newDevice,
  });
});

// 5. Get list of linked devices for logged-in user
exports.getLinkedDevices = catchAsync(async (req, res) => {
  const user = await User.findById(req.user._id).select("linkedDevices");
  res.status(200).json({
    status: "success",
    linkedDevices: user?.linkedDevices || [],
  });
});

// 6. Revoke / Log out a specific linked device (AND revoke its underlying JWT session!)
exports.removeLinkedDevice = catchAsync(async (req, res) => {
  const { deviceId } = req.params;
  const user = await User.findById(req.user._id).select("+security.tokenVersion linkedDevices activeSessions");
  if (!user) {
    return res.status(404).json({ status: "error", message: "User not found" });
  }

  const pairing = await PairingSession.findOne({ pairingId: deviceId, user: user._id }).select("sessionId").lean();
  user.linkedDevices = (user.linkedDevices || []).filter(
    (d) => d.deviceId !== deviceId
  );

  // Mark matching active session revoked if known; otherwise bump tokenVersion only if explicitly asked
  if (pairing?.sessionId && Array.isArray(user.activeSessions)) {
    user.activeSessions.forEach((s) => {
      if (s.sessionId === pairing.sessionId) s.revoked = true;
    });
  }
  await user.save({ validateBeforeSave: false });

  const io = req.app.get("io");
  if (io) {
    io.to(user._id.toString()).to(`user_${user._id}`).emit("device_logged_out", { deviceId });
  }

  res.status(200).json({
    status: "success",
    message: "Device logged out and revoked successfully.",
  });
});
