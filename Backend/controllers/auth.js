const jwt = require("jsonwebtoken");
const otpGenerator = require("otp-generator");
const crypto = require("crypto");

const mailService = require("../services/mailer");
const smsService = require("../services/sms");
const { normalizePhone, isValidPhone } = require("../utils/phone");
const {
  signAuthToken,
  getSafeTokenVersion,
  isTokenRevokedForUser,
  verifyAuthToken,
  parseBearerToken,
  isSafeHttpUrl,
} = require("../utils/authTokens");

// Dummy bcrypt hash for timing equalization when login user doesn't exist
const DUMMY_PASSWORD_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO9Y7q8fM4gU2bN9q3t8nL7pR2wX5yZ0a";

function createUserSession(user, req, label = "Web / App Session") {
  const sessionId = crypto.randomBytes(12).toString("hex");
  const ua = String(req?.headers?.["user-agent"] || "").slice(0, 300);
  const ip = String(req?.ip || req?.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  user.activeSessions = (user.activeSessions || []).filter((s) => !s.revoked);
  user.activeSessions.push({
    sessionId,
    deviceName: label,
    userAgent: ua,
    ipAddress: ip,
    createdAt: new Date(),
    lastActive: new Date(),
    revoked: false,
  });
  if (user.activeSessions.length > 25) {
    user.activeSessions = user.activeSessions.slice(-25);
  }
  return sessionId;
}

// Model
const User = require("../models/user");
const otpTemplate = require("../Templates/Mail/otp");
const resetPasswordTemplate = require("../Templates/Mail/resetPassword");
const catchAsync = require("../utils/catchAsync");

const OTP_COOLDOWN_MS = 30 * 1000;

const isStrongPasswordValue = (password) =>
  typeof password === "string" &&
  password.length >= 8 &&
  /[a-zA-Z]/.test(password) &&
  /[0-9]/.test(password) &&
  /[^a-zA-Z0-9]/.test(password);

// Public capability flags (booleans only — never exposes credentials)
exports.getAuthCapabilities = (req, res) => {
  const emailCfg = mailService.getEmailConfigStatus();
  const hasSms = smsService.hasAnySmsProvider();
  const isDev = process.env.NODE_ENV === "development";
  return res.status(200).json({
    status: "success",
    data: {
      emailSignup: Boolean(emailCfg.hasAnyProvider || isDev),
      phoneSignup: Boolean(hasSms || isDev),
      smsConfigured: Boolean(hasSms),
      googleLogin: Boolean((process.env.GOOGLE_CLIENT_ID || "").trim()),
    },
  });
};

// Centralized token helper wrapper
const signToken = (userId, tokenVersion = 0, sessionId = null) =>
  signAuthToken(userId, tokenVersion, sessionId);

// ==========================================
// REGISTER NEW USER (Email OR Mobile Number)
// ==========================================
exports.register = catchAsync(async (req, res, next) => {
  const {
    firstName,
    lastName,
    email,
    phone,
    countryCode = "+91",
    signupChannel,
    password,
  } = req.body || {};

  const trimmedFirst = typeof firstName === "string" ? firstName.trim().slice(0, 60) : "";
  const trimmedLast = typeof lastName === "string" ? lastName.trim().slice(0, 60) : "";
  if (!trimmedFirst || !trimmedLast) {
    return res.status(400).json({
      status: "error",
      message: "First name and last name are required",
    });
  }

  const trimmedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const normalizedPhone = typeof phone === "string" ? normalizePhone(phone, countryCode) : "";
  const channel =
    signupChannel === "phone" || (!trimmedEmail && normalizedPhone) ? "phone" : "email";

  if (channel === "email") {
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({
        status: "error",
        message: "Please provide a valid email address",
      });
    }
  } else if (!normalizedPhone || !isValidPhone(normalizedPhone)) {
    return res.status(400).json({
      status: "error",
      message: "Please provide a valid mobile number",
    });
  }

  if (!isStrongPasswordValue(password)) {
    return res.status(400).json({
      status: "error",
      message:
        "Password must be strong: at least 8 characters with letters, numbers, and special characters (!@#$%...).",
    });
  }

  const isDev = process.env.NODE_ENV === "development";
  if (channel === "phone" && !smsService.hasAnySmsProvider() && !isDev) {
    return res.status(503).json({
      status: "error",
      code: "SMS_NOT_CONFIGURED",
      message:
        "SMS OTP service is not configured on the server yet. Please create your account with Email Address instead.",
    });
  }
  if (channel === "email" && !mailService.getEmailConfigStatus().hasAnyProvider && !isDev) {
    return res.status(503).json({
      status: "error",
      code: "EMAIL_NOT_CONFIGURED",
      message:
        "Email OTP service is not configured on the server right now. Please try again later.",
    });
  }

  const lookupQuery = channel === "phone" ? { phone: normalizedPhone } : { email: trimmedEmail };
  const existing_user = await User.findOne(lookupQuery).select("+otp_expiry_time");

  if (existing_user && existing_user.verified) {
    return res.status(400).json({
      status: "error",
      message:
        channel === "phone"
          ? "Mobile number already registered. Please log in."
          : "Email already registered. Please log in.",
    });
  }

  // Prevent rapid overwrite of an active unverified account's profile/password
  if (existing_user) {
    const expiryMs = existing_user.otp_expiry_time ? new Date(existing_user.otp_expiry_time).getTime() : 0;
    const isFresh = expiryMs > Date.now() + 9 * 60 * 1000;
    if (isFresh) {
      return res.status(429).json({
        status: "error",
        message: "An OTP was just sent for this account. Please wait a moment and try again.",
      });
    }
    existing_user.firstName = trimmedFirst;
    existing_user.lastName = trimmedLast;
    existing_user.password = password;
    existing_user.signupChannel = channel;
    if (channel === "email") existing_user.email = trimmedEmail;
    else existing_user.phone = normalizedPhone;
    await existing_user.save();

    req.userId = existing_user._id;
    req.otpChannel = channel;
    return next();
  }

  const new_user = await User.create({
    firstName: trimmedFirst,
    lastName: trimmedLast,
    password,
    signupChannel: channel,
    ...(channel === "email" ? { email: trimmedEmail } : { phone: normalizedPhone }),
  });
  req.userId = new_user._id;
  req.otpChannel = channel;
  return next();
});

// ==========================================
// SEND OTP (Email OR SMS)
// ==========================================
exports.sendOTP = catchAsync(async (req, res) => {
  let { userId, otpChannel } = req;

  if (!userId) {
    const reqEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const reqPhone = rawPhone ? normalizePhone(rawPhone, req.body?.countryCode) : "";
    if (rawPhone && (!reqPhone || !isValidPhone(reqPhone))) {
      return res.status(400).json({ status: "error", message: "Invalid mobile number." });
    }
    const lookup = reqPhone ? { phone: reqPhone } : reqEmail ? { email: reqEmail } : null;
    if (!lookup) {
      return res.status(400).json({
        status: "error",
        message: "Please provide an email address or mobile number.",
      });
    }
    const found = await User.findOne(lookup).select("+otp_expiry_time verified");
    if (!found || found.verified) {
      // Generic response prevents account enumeration and protects verified users from SMS/email bombing
      return res.status(200).json({
        status: "success",
        message: "If an unverified account matches, a verification code has been sent.",
      });
    }
    userId = found._id;
    otpChannel = reqPhone ? "phone" : "email";
  }

  const user = await User.findById(userId).select("+otp_expiry_time +otp_attempts");
  if (!user || user.verified) {
    return res.status(200).json({
      status: "success",
      message: "If an unverified account matches, a verification code has been sent.",
    });
  }

  // Cooldown check (30s)
  if (user.otp_expiry_time) {
    const issuedAtMs = new Date(user.otp_expiry_time).getTime() - 10 * 60 * 1000;
    if (Date.now() - issuedAtMs < OTP_COOLDOWN_MS && !req.otpChannel) {
      return res.status(429).json({
        status: "error",
        message: "Please wait 30 seconds before requesting another OTP.",
      });
    }
  }

  const channel =
    otpChannel ||
    (user.signupChannel === "phone" || (!user.email && user.phone) ? "phone" : "email");

  const new_otp = otpGenerator.generate(6, {
    upperCaseAlphabets: false,
    specialChars: false,
    lowerCaseAlphabets: false,
  });

  user.otp = new_otp;
  user.otp_expiry_time = new Date(Date.now() + 10 * 60 * 1000);
  user.otp_attempts = 0;
  await user.save();

  let emailSent = false;
  let smsSent = false;
  const isDev = process.env.NODE_ENV === "development";

  if (channel === "phone") {
    try {
      await smsService.sendOtpSMS({
        to: user.phone,
        otp: new_otp,
        firstName: user.firstName || "there",
      });
      smsSent = true;
    } catch (err) {
      console.error("Failed to send OTP SMS:", err?.message || err);
    }
  } else {
    try {
      await mailService.sendEmail({
        from:
          process.env.MAIL_FROM ||
          process.env.GMAIL_USER ||
          process.env.SENDGRID_FROM_EMAIL ||
          "support@trackon.app",
        to: user.email,
        subject: "Verification OTP",
        html: otpTemplate(user.firstName, new_otp),
      });
      emailSent = true;
    } catch (err) {
      console.error("Failed to send OTP email:", err?.message || err);
    }
  }

  // If delivery failed outside development, clear OTP timestamp so immediate retry is not blocked by 429 cooldown
  const delivered = channel === "phone" ? smsSent : emailSent;
  if (!delivered && !isDev) {
    await User.updateOne(
      { _id: user._id },
      { $unset: { otp: 1, otp_expiry_time: 1 }, $set: { otp_attempts: 0 } }
    );
    return res.status(503).json({
      status: "error",
      channel,
      emailSent,
      smsSent,
      message:
        channel === "phone"
          ? "Could not send verification SMS right now. Please use Email Address to create your account or try again later."
          : "Could not send verification email right now. Please check your email address or try again shortly.",
    });
  }

  const message =
    channel === "phone"
      ? smsSent
        ? "OTP sent to your mobile number via SMS!"
        : "Account registered! SMS gateway not configured — check dev OTP."
      : emailSent
      ? "OTP sent successfully to your email!"
      : "Account registered! Mail delivery fallback active — check dev OTP.";

  return res.status(200).json({
    status: "success",
    message,
    channel,
    target: channel === "phone" ? user.phone : user.email,
    emailSent,
    smsSent,
    ...(isDev ? { dev_otp: new_otp } : {}),
  });
});

// ==========================================
// RESEND OTP (with cooldown & enumeration guard)
// ==========================================
exports.resendOTP = catchAsync(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const normalizedPhone = rawPhone ? normalizePhone(rawPhone, req.body?.countryCode || "+91") : "";
  const isPhone = req.body?.channel === "phone" || (!email && Boolean(normalizedPhone));

  if (isPhone ? !normalizedPhone || !isValidPhone(normalizedPhone) : !email) {
    return res.status(400).json({
      status: "error",
      message: isPhone ? "Please provide a valid mobile number" : "Please provide an email address",
    });
  }

  const query = isPhone ? { phone: normalizedPhone } : { email };
  const user = await User.findOne(query).select("+otp +otp_expiry_time +otp_attempts");

  if (!user || user.verified) {
    return res.status(200).json({
      status: "success",
      channel: isPhone ? "phone" : "email",
      message: "If an unverified account matches, a new OTP has been sent.",
    });
  }

  if (user.otp_expiry_time) {
    const issuedAtMs = new Date(user.otp_expiry_time).getTime() - 10 * 60 * 1000;
    if (Date.now() - issuedAtMs < OTP_COOLDOWN_MS) {
      return res.status(429).json({
        status: "error",
        message: "Please wait 30 seconds before requesting another OTP.",
      });
    }
  }

  const new_otp = otpGenerator.generate(6, {
    upperCaseAlphabets: false,
    specialChars: false,
    lowerCaseAlphabets: false,
  });

  user.otp = new_otp;
  user.otp_expiry_time = new Date(Date.now() + 10 * 60 * 1000);
  user.otp_attempts = 0;
  await user.save();

  let emailSent = false;
  let smsSent = false;

  if (isPhone) {
    try {
      await smsService.sendOtpSMS({
        to: user.phone,
        otp: new_otp,
        firstName: user.firstName || "there",
      });
      smsSent = true;
    } catch (err) {
      console.error("Failed to resend OTP SMS:", err?.message || err);
    }
  } else {
    try {
      await mailService.sendEmail({
        from:
          process.env.MAIL_FROM ||
          process.env.GMAIL_USER ||
          process.env.SENDGRID_FROM_EMAIL ||
          "support@trackon.app",
        to: user.email,
        subject: "Verification OTP",
        html: otpTemplate(user.firstName, new_otp),
      });
      emailSent = true;
    } catch (err) {
      console.error("Failed to resend OTP email:", err?.message || err);
    }
  }

  const isDev = process.env.NODE_ENV === "development";
  const delivered = isPhone ? smsSent : emailSent;
  if (!delivered && !isDev) {
    await User.updateOne(
      { _id: user._id },
      { $unset: { otp: 1, otp_expiry_time: 1 }, $set: { otp_attempts: 0 } }
    );
    return res.status(503).json({
      status: "error",
      channel: isPhone ? "phone" : "email",
      emailSent,
      smsSent,
      message: isPhone
        ? "Could not send verification SMS right now. Please try again later or sign up with Email Address."
        : "Could not send verification email right now. Please try again shortly.",
    });
  }

  return res.status(200).json({
    status: "success",
    channel: isPhone ? "phone" : "email",
    emailSent,
    smsSent,
    message: isPhone
      ? smsSent
        ? "New OTP sent to your mobile number via SMS!"
        : "New dev OTP generated (SMS gateway not configured)."
      : emailSent
      ? "New OTP sent successfully to your email!"
      : "New dev OTP generated (email delivery fallback active).",
    ...(isDev ? { dev_otp: new_otp } : {}),
  });
});

// ==========================================
// VERIFY OTP (Atomic attempt counter)
// ==========================================
exports.verifyOTP = catchAsync(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const normalizedPhone = rawPhone ? normalizePhone(rawPhone, req.body?.countryCode || "+91") : "";
  const isPhone = req.body?.channel === "phone" || (!email && Boolean(normalizedPhone));

  const otpCode = Array.isArray(req.body?.otp)
    ? req.body.otp.join("").replace(/\D/g, "")
    : String(req.body?.otp || "").replace(/\D/g, "");

  if ((!isPhone && !email) || (isPhone && !normalizedPhone) || otpCode.length !== 6) {
    return res.status(400).json({
      status: "error",
      message: isPhone
        ? "Please provide a valid mobile number and 6-digit OTP"
        : "Please provide a valid email and 6-digit OTP",
    });
  }

  const query = isPhone ? { phone: normalizedPhone } : { email };
  const user = await User.findOne(query).select(
    "+otp +otp_expiry_time +otp_attempts +security.tokenVersion"
  );

  if (!user || user.verified || !user.otp || !user.otp_expiry_time || user.otp_expiry_time <= new Date()) {
    return res.status(400).json({
      status: "error",
      message: "Invalid or expired verification code.",
    });
  }

  // Atomic check-and-increment to prevent concurrent brute-force race conditions
  const lockedCheck = await User.findOneAndUpdate(
    { _id: user._id, otp_attempts: { $lt: 5 } },
    { $inc: { otp_attempts: 1 } },
    { returnDocument: "after" }
  ).select("+otp_attempts");

  if (!lockedCheck) {
    await User.updateOne(
      { _id: user._id },
      { $unset: { otp: 1, otp_expiry_time: 1 }, $set: { otp_attempts: 0 } }
    );
    return res.status(429).json({
      status: "error",
      message: "Too many failed attempts. Please request a new OTP.",
    });
  }

  const isCorrect = await user.correctOTP(otpCode, user.otp);
  if (!isCorrect) {
    const remaining = Math.max(0, 5 - (lockedCheck.otp_attempts || 5));
    if (remaining === 0) {
      await User.updateOne(
        { _id: user._id },
        { $unset: { otp: 1, otp_expiry_time: 1 }, $set: { otp_attempts: 0 } }
      );
      return res.status(400).json({
        status: "error",
        message: "Too many failed attempts. This OTP has been invalidated.",
      });
    }
    return res.status(400).json({
      status: "error",
      message: `OTP is incorrect (${remaining} attempt(s) remaining)`,
    });
  }

  user.verified = true;
  user.otp = undefined;
  user.otp_expiry_time = undefined;
  user.otp_attempts = 0;
  const sessionId = createUserSession(user, req, "Primary Device");
  await user.save({ validateBeforeSave: false });

  const token = signToken(user._id, getSafeTokenVersion(user), sessionId);

  return res.status(200).json({
    status: "success",
    message: "OTP verified successfully!",
    token,
    user_id: user._id,
  });
});

// ==========================================
// LOGIN (Email OR Mobile Number + Password; requires verified account)
// ==========================================
exports.login = catchAsync(async (req, res) => {
  const { email, phone, countryCode = "+91", identifier, password } = req.body || {};

  if (!password || typeof password !== "string") {
    return res.status(400).json({
      status: "error",
      message: "Password is required",
    });
  }

  const rawId = String(phone || email || identifier || "").trim();
  if (!rawId) {
    return res.status(400).json({
      status: "error",
      message: "Email address or mobile number is required",
    });
  }

  const isEmailInput = rawId.includes("@");
  const normalizedPhone = isEmailInput ? "" : normalizePhone(rawId, countryCode);
  if (!isEmailInput && (!normalizedPhone || !isValidPhone(normalizedPhone))) {
    return res.status(400).json({
      status: "error",
      message: "Please enter a valid email address or mobile number",
    });
  }

  const query = isEmailInput ? { email: rawId.toLowerCase() } : { phone: normalizedPhone };
  const user = await User.findOne(query).select("+password +security.tokenVersion moderationBanned activeSessions");

  const passwordValid = user && user.password
    ? await user.correctPassword(password, user.password)
    : await require("bcryptjs").compare(password, DUMMY_PASSWORD_HASH).then(() => false);

  if (!user || !user.password || !passwordValid) {
    return res.status(401).json({
      status: "error",
      message: isEmailInput
        ? "Email or password is incorrect"
        : "Mobile number or password is incorrect",
    });
  }

  if (user.moderationBanned) {
    return res.status(403).json({
      status: "error",
      message: "This account has been suspended for safety policy violations.",
    });
  }

  if (!user.verified) {
    return res.status(403).json({
      status: "error",
      message: "Please verify your account using the OTP sent to your email or mobile number first.",
      requiresVerification: true,
      channel: user.signupChannel || (user.phone && !user.email ? "phone" : "email"),
    });
  }

  const sessionId = createUserSession(user, req, "Login Session");
  await user.save({ validateBeforeSave: false });
  const token = signToken(user._id, getSafeTokenVersion(user), sessionId);

  return res.status(200).json({
    status: "success",
    message: "Logged in successfully!",
    token,
    user_id: user._id,
  });
});

// ==========================================
// LOGOUT (Invalidates active session if sid present)
// ==========================================
exports.logout = catchAsync(async (req, res) => {
  if (req.user) {
    if (req.sessionId) {
      await User.updateOne(
        { _id: req.user._id, "activeSessions.sessionId": req.sessionId },
        { $set: { "activeSessions.$.revoked": true } }
      );
    } else {
      // Legacy token without sid: bump tokenVersion so stolen token is revoked server-side
      await User.updateOne(
        { _id: req.user._id },
        { $inc: { "security.tokenVersion": 1 } }
      );
    }
  }
  return res.status(200).json({
    status: "success",
    message: "Logged out successfully",
  });
});

// ==========================================
// SOCIAL LOGIN (STRICTLY VERIFIED OAuth ID Token ONLY)
// ==========================================
exports.socialLogin = catchAsync(async (req, res) => {
  const { idToken, provider = "Google" } = req.body || {};

  if (provider !== "Google" || !idToken || typeof idToken !== "string") {
    return res.status(403).json({
      status: "error",
      message:
        "Social sign-in requires a verified Google ID token. Please sign in with your email/mobile and password.",
    });
  }

  const expectedClientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  if (!expectedClientId) {
    return res.status(503).json({
      status: "error",
      message: "Google Sign-In is not configured on the server yet.",
    });
  }

  // Verify ID token directly with Google's tokeninfo endpoint (with timeout)
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let resp;
  try {
    resp = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      { signal: controller.signal }
    );
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) {
    return res.status(401).json({
      status: "error",
      message: "Invalid or expired Google sign-in token.",
    });
  }
  const info = await resp.json();
  const validIss =
    info.iss === "accounts.google.com" ||
    info.iss === "https://accounts.google.com";
  if (
    info.aud !== expectedClientId ||
    !validIss ||
    info.email_verified !== "true" ||
    !info.email
  ) {
    return res.status(401).json({
      status: "error",
      message: "Google token audience, issuer, or email verification check failed.",
    });
  }

  const normalizedEmail = String(info.email).trim().toLowerCase();
  let user = await User.findOne({ email: normalizedEmail }).select("+security.tokenVersion moderationBanned activeSessions");

  const safeGoogleAvatar =
    typeof info.picture === "string" && isSafeHttpUrl(info.picture) && info.picture.startsWith("https://")
      ? info.picture
      : "";

  if (!user) {
    user = await User.create({
      firstName: String(info.given_name || normalizedEmail.split("@")[0] || "User").slice(0, 60),
      lastName: String(info.family_name || "Google").slice(0, 60),
      email: normalizedEmail,
      password: crypto.randomBytes(24).toString("hex"),
      avatar: safeGoogleAvatar,
      verified: true,
      provider: "Google",
    });
  } else if (user.moderationBanned) {
    return res.status(403).json({
      status: "error",
      message: "This account has been suspended for safety policy violations.",
    });
  } else if (user.provider !== "Google") {
    return res.status(400).json({
      status: "error",
      message: "This email is already registered with another sign-in method.",
    });
  }

  const sessionId = createUserSession(user, req, "Google Sign-In");
  await user.save({ validateBeforeSave: false });
  const token = signToken(user._id, getSafeTokenVersion(user), sessionId);
  return res.status(200).json({
    status: "success",
    message: "Logged in with Google successfully!",
    token,
    user_id: user._id,
  });
});

// ==========================================
// PROTECT MIDDLEWARE (Strict JWT Expiry + Revocation Check)
// ==========================================
exports.protect = catchAsync(async (req, res, next) => {
  let token = parseBearerToken(req.headers.authorization);
  if (!token && req.cookies?.jwt) {
    token = req.cookies.jwt;
  }

  if (!token) {
    return res.status(401).json({
      status: "error",
      message: "You are not logged in! Please log in to get access.",
    });
  }

  let decoded;
  try {
    decoded = verifyAuthToken(token);
  } catch (err) {
    return res.status(401).json({
      status: "error",
      message: err.name === "TokenExpiredError" ? "jwt expired" : "Invalid token. Please log in again.",
    });
  }

  const this_user = await User.findById(decoded.userId).select(
    "+passwordChangedAt +security.tokenVersion moderationBanned"
  );
  if (!this_user) {
    return res.status(401).json({
      status: "error",
      message: "The user belonging to this token no longer exists.",
    });
  }

  const rev = isTokenRevokedForUser(this_user, decoded);
  if (rev.revoked) {
    return res.status(rev.reason?.includes("suspended") ? 403 : 401).json({
      status: "error",
      message: rev.reason,
    });
  }

  if (this_user.changedPasswordAfter(decoded.iat)) {
    return res.status(401).json({
      status: "error",
      message: "User recently changed password! Please log in again.",
    });
  }

  if (!this_user.verified) {
    return res.status(403).json({
      status: "error",
      message: "Account not verified yet.",
    });
  }

  // Rolling renewal ONLY while token is still valid and near expiry (< 5 days left)
  const nowInSec = Math.floor(Date.now() / 1000);
  if ((decoded.exp || 0) - nowInSec < 5 * 24 * 3600) {
    const refreshedToken = signToken(
      this_user._id,
      getSafeTokenVersion(this_user),
      decoded.sid || null
    );
    res.setHeader("x-new-token", refreshedToken);
    res.setHeader("Access-Control-Expose-Headers", "x-new-token");
  }

  req.user = this_user;
  req.sessionId = decoded.sid || null;
  next();
});

// ==========================================
// REFRESH TOKEN (Checks tokenVersion, sid, passwordChangedAt, 7-day max expired grace)
// ==========================================
exports.refreshToken = catchAsync(async (req, res) => {
  let token = req.body?.token;
  if (!token) {
    token = parseBearerToken(req.headers.authorization);
  }
  if (!token || typeof token !== "string") {
    return res.status(400).json({ status: "error", message: "Token is required for refresh" });
  }

  let decoded;
  try {
    decoded = verifyAuthToken(token, { ignoreExpiration: true });
  } catch {
    return res.status(401).json({ status: "error", message: "Invalid token signature" });
  }

  // Require exp claim and reject tokens expired more than 7 days ago
  const nowSec = Math.floor(Date.now() / 1000);
  if (!decoded.exp || nowSec - decoded.exp > 7 * 24 * 3600) {
    return res.status(401).json({
      status: "error",
      message: "Session expired. Please log in again.",
    });
  }

  const user = await User.findById(decoded.userId).select(
    "+passwordChangedAt +security.tokenVersion moderationBanned"
  );
  if (!user || !user.verified) {
    return res.status(401).json({ status: "error", message: "User no longer exists" });
  }

  const rev = isTokenRevokedForUser(user, decoded);
  if (rev.revoked) {
    return res.status(rev.reason?.includes("suspended") ? 403 : 401).json({
      status: "error",
      message: rev.reason,
    });
  }

  if (user.changedPasswordAfter(decoded.iat)) {
    return res.status(401).json({
      status: "error",
      message: "Password was changed recently. Please log in again.",
    });
  }

  const newToken = signToken(user._id, getSafeTokenVersion(user), decoded.sid || null);
  res.setHeader("x-new-token", newToken);
  res.setHeader("Access-Control-Expose-Headers", "x-new-token");

  return res.status(200).json({
    status: "success",
    message: "Token refreshed successfully",
    token: newToken,
    user_id: user._id,
  });
});

// ==========================================
// FORGOT PASSWORD (No Origin Poisoning, No Dev Token Leak, No Enumeration)
// ==========================================
exports.forgotPassword = catchAsync(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!email) {
    return res.status(400).json({ status: "error", message: "Please enter your email address." });
  }

  const genericOk = {
    status: "success",
    message: "If an account is registered with that email, a password reset link has been sent.",
  };

  let user = await User.findOne({ email }).select("+passwordResetExpires");
  if (!user) {
    return res.status(200).json(genericOk);
  }

  // Per-email cooldown (60s) to prevent inbox bombing across IPs
  if (user.passwordResetExpires) {
    const issuedAtMs = new Date(user.passwordResetExpires).getTime() - 10 * 60 * 1000;
    if (Date.now() - issuedAtMs < 60 * 1000) {
      return res.status(200).json(genericOk);
    }
  }

  const resetToken = user.createPasswordResetToken();
  await user.save({ validateBeforeSave: false });

  const isDev = process.env.NODE_ENV === "development";
  const configuredOrigin = (process.env.FRONTEND_URL || "").trim().replace(/\/+$/, "");
  const frontendOrigin =
    configuredOrigin || (isDev ? "http://localhost:3000" : "https://trackon.netlify.app");
  const resetURL = `${frontendOrigin}/auth/new-password?token=${resetToken}`;

  try {
    await mailService.sendEmail({
      from:
        process.env.MAIL_FROM ||
        process.env.SMTP_FROM ||
        process.env.BREVO_FROM_EMAIL ||
        process.env.RESEND_FROM_EMAIL ||
        process.env.GMAIL_USER ||
        process.env.SENDGRID_FROM_EMAIL ||
        "Trackon Support <support@trackon.app>",
      to: user.email,
      subject: "Reset your Trackon password",
      html: resetPasswordTemplate(user.firstName || "there", resetURL),
      text: `Hello ${user.firstName || "there"},\n\nReset your Trackon password here (valid 10 min):\n\n${resetURL}`,
    });
    return res.status(200).json(genericOk);
  } catch (err) {
    console.error("Failed to send password reset email:", err?.message || err);
    if (isDev && process.env.ALLOW_DEV_RESET_URL === "true") {
      return res.status(200).json({
        status: "success",
        message: "Password reset link generated (local development mode).",
        dev_reset_url: resetURL,
      });
    }
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await user.save({ validateBeforeSave: false });
    return res.status(503).json({
      status: "error",
      message: "Unable to send reset email right now. Please try again later.",
    });
  }
});

// ==========================================
// RESET PASSWORD (Atomic token claim + Revokes & disconnects all old sessions)
// ==========================================
exports.resetPassword = catchAsync(async (req, res) => {
  const token = req.body?.token ? String(req.body.token).trim() : "";
  if (!token) {
    return res.status(400).json({
      status: "error",
      message: "Reset token is missing or invalid.",
    });
  }

  const { password, passwordConfirm } = req.body || {};
  if (!passwordConfirm || password !== passwordConfirm) {
    return res.status(400).json({
      status: "error",
      message: "Passwords do not match.",
    });
  }

  if (!isStrongPasswordValue(password)) {
    return res.status(400).json({
      status: "error",
      message:
        "Password must be strong: at least 8 characters with letters, numbers, and special characters (!@#$%...).",
    });
  }

  const hashedToken = crypto.createHash("sha256").update(token).digest("hex");
  // Atomically claim and consume the reset token so concurrent requests cannot reuse it
  const user = await User.findOneAndUpdate(
    {
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: Date.now() },
    },
    {
      $unset: { passwordResetToken: 1, passwordResetExpires: 1 },
    },
    { returnDocument: "after" }
  ).select("+security.tokenVersion");

  if (!user) {
    return res.status(400).json({
      status: "error",
      message: "Password reset token is invalid or has expired.",
    });
  }

  const nextTv = getSafeTokenVersion(user) + 1;
  user.password = password;
  user.security = user.security || {};
  user.security.tokenVersion = nextTv;
  user.activeSessions = [];
  user.linkedDevices = [];
  user.socket_id = "";
  const sessionId = createUserSession(user, req, "Password Reset Session");
  await user.save();

  const authToken = signToken(user._id, nextTv, sessionId);

  const io = req.app.get("io");
  if (io) {
    const uid = user._id.toString();
    io.to(uid).to(`user_${uid}`).emit("session_revoked", {
      user_id: uid,
      reason: "Password was reset. Please sign in again.",
    });
    io.in(uid).disconnectSockets(true);
  }

  res.status(200).json({
    status: "success",
    message: "Password reset successfully. Other sessions have been signed out.",
    token: authToken,
    user_id: user._id,
  });
});

exports.getMe = catchAsync(async (req, res) => {
  res.status(200).json({
    status: "success",
    data: req.user,
  });
});
