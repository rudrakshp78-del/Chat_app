const mongoose = require("mongoose");

const pairingSessionSchema = new mongoose.Schema({
  pairingId: {
    type: String,
    required: true,
    unique: true,
  },
  pollSecretHash: {
    type: String,
    default: "",
    select: false,
  },
  code: {
    type: String,
    required: true,
    index: true,
  },
  status: {
    type: String,
    enum: ["pending", "scanned", "authorized", "rejected", "expired"],
    default: "pending",
  },
  clientInfo: {
    deviceName: { type: String, default: "Laptop" },
    browser: { type: String, default: "Web Browser" },
    os: { type: String, default: "Desktop" },
    ipAddress: { type: String, default: "" },
    userAgent: { type: String, default: "" },
  },
  user: {
    type: mongoose.Schema.ObjectId,
    ref: "User",
  },
  verifiedBy: {
    type: mongoose.Schema.ObjectId,
    ref: "User",
    default: null,
  },
  verifyAttempts: {
    type: Number,
    default: 0,
  },
  sessionId: {
    type: String,
    default: "",
  },
  token: {
    type: String,
    select: false,
  },
  tokenConsumed: {
    type: Boolean,
    default: false,
  },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 5 * 60 * 1000),
  },
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 300, // Document automatically removed from MongoDB after 5 minutes (300 seconds)
  },
});

const PairingSession = mongoose.model("PairingSession", pairingSessionSchema);
module.exports = PairingSession;
