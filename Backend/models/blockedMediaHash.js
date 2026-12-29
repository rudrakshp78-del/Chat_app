const mongoose = require("mongoose");

const blockedMediaHashSchema = new mongoose.Schema(
  {
    sha256: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    category: {
      type: String,
      required: true,
      enum: ["csam", "nudity_sexual", "violence_disturbing", "unsafe_media", "other"],
    },
    severity: {
      type: String,
      enum: ["high", "critical"],
      default: "high",
    },
    provider: {
      type: String,
      default: "local",
    },
    hits: {
      type: Number,
      default: 1,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: false }
);

module.exports = mongoose.model("BlockedMediaHash", blockedMediaHashSchema);
