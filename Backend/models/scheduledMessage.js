const mongoose = require("mongoose");

const scheduledMessageSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    scope: {
      type: String,
      enum: ["direct", "group"],
      default: "direct",
    },
    conversationId: {
      type: mongoose.Schema.ObjectId,
      ref: "OneToOneMessage",
      default: null,
    },
    groupId: {
      type: mongoose.Schema.ObjectId,
      ref: "Group",
      default: null,
    },
    to: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      default: null,
    },
    type: {
      type: String,
      default: "Text",
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    file: { type: String, default: "" },
    fileName: { type: String, default: "" },
    sendAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "sending", "sent", "cancelled", "failed"],
      default: "pending",
      index: true,
    },
    error: { type: String, default: "" },
    sentAt: { type: Date, default: null },
    sendingStartedAt: { type: Date, default: null },
    deliveryAttempts: { type: Number, default: 0 },
    deliveredMessageId: { type: String, default: "" },
    timezone: { type: String, default: "UTC", maxlength: 64 },
  },
  { timestamps: true }
);

scheduledMessageSchema.index({ status: 1, sendAt: 1 });
scheduledMessageSchema.index({ status: 1, sendingStartedAt: 1 });
scheduledMessageSchema.index({ owner: 1, status: 1, sendAt: 1 });

module.exports = mongoose.model("ScheduledMessage", scheduledMessageSchema);
