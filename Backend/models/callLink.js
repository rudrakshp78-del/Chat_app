const mongoose = require("mongoose");

const callLinkSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    creator: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
    },
    title: {
      type: String,
      trim: true,
      default: "Track-Chat Call",
      maxlength: 80,
    },
    callType: {
      type: String,
      enum: ["audio", "video"],
      default: "video",
    },
    active: {
      type: Boolean,
      default: true,
    },
    participants: [
      {
        user: { type: mongoose.Schema.ObjectId, ref: "User" },
        joinedAt: { type: Date, default: Date.now },
      },
    ],
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      index: { expires: "1s" },
    },
  },
  { timestamps: true }
);

callLinkSchema.index({ creator: 1, active: 1, createdAt: -1 });

module.exports = mongoose.model("CallLink", callLinkSchema);
