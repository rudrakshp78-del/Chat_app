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
      // Sized to hold AES-256-GCM envelope of up to 4000 UTF-8 characters on re-saves
      maxlength: 25000,
      validate: {
        validator: function (val) {
          if (typeof val !== "string") return false;
          if (val.startsWith("enc:v1:") || val.startsWith("enc:v2:")) return true;
          return val.length <= 4000;
        },
        message: "Scheduled message text cannot exceed 4000 characters.",
      },
    },
    textHash: { type: String, default: "" },
    hashAlgorithm: { type: String, default: "" },
    atRestEncrypted: { type: Boolean, default: false },
    file: { type: String, default: "" },
    fileName: { type: String, default: "" },
    sendAt: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "sending", "sent", "cancelled", "failed"],
      default: "pending",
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

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(scheduledMessageSchema, {
  fields: ["text", "fileName"],
  surface: "db_guard",
});
const { attachMessageCryptoHooks } = require("../utils/messageCrypto");
attachMessageCryptoHooks(scheduledMessageSchema, {
  fields: ["text"],
});

module.exports = mongoose.model("ScheduledMessage", scheduledMessageSchema);
