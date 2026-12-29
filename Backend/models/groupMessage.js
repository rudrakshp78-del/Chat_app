const mongoose = require("mongoose");

const pollOptionSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true, maxlength: 160 },
    votes: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
  },
  { _id: true }
);

const groupMessageSchema = new mongoose.Schema(
  {
    group: {
      type: mongoose.Schema.ObjectId,
      ref: "Group",
      required: true,
      index: true,
    },
    sender: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
    },
    type: {
      type: String,
      enum: [
        "Text",
        "Media",
        "Document",
        "Link",
        "Sticker",
        "Voice",
        "Audio",
        "Poll",
        "Location",
        "System",
        "Call",
      ],
      default: "Text",
    },
    text: { type: String, default: "" },
    textHash: { type: String, default: "" },
    hashAlgorithm: { type: String, default: "" },
    atRestEncrypted: { type: Boolean, default: false },
    file: { type: String, default: "" },
    fileName: { type: String, default: "" },
    duration: { type: Number, default: 0 },
    transcript: { type: String, default: "" },
    song: {
      title: String,
      artist: String,
      previewUrl: String,
      coverUrl: String,
      synthId: String,
    },
    location: {
      lat: Number,
      lng: Number,
      label: String,
    },
    poll: {
      question: String,
      options: [pollOptionSchema],
      multiSelect: { type: Boolean, default: false },
      closed: { type: Boolean, default: false },
    },
    replyTo: {
      messageId: { type: mongoose.Schema.ObjectId, ref: "GroupMessage" },
      text: String,
      senderName: String,
    },
    mentions: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    reactions: [
      {
        user: { type: mongoose.Schema.ObjectId, ref: "User" },
        emoji: { type: String, default: "" },
      },
    ],
    pinned: { type: Boolean, default: false },
    edited: { type: Boolean, default: false },
    editedAt: { type: Date },
    deleted: { type: Boolean, default: false },
    deletedFor: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    readBy: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    viewOnce: { type: Boolean, default: false },
    viewedBy: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    expiresAt: { type: Date, default: null },
    scheduledMessageId: { type: String, default: undefined },
  },
  { timestamps: true }
);

groupMessageSchema.index({ group: 1, createdAt: -1 });
groupMessageSchema.index({ group: 1, pinned: 1 });
groupMessageSchema.index({ expiresAt: 1 }, { sparse: true });
groupMessageSchema.index({ sender: 1, createdAt: -1 });
groupMessageSchema.index({ fileName: "text" });
groupMessageSchema.index({ scheduledMessageId: 1 }, { sparse: true });

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(groupMessageSchema, {
  fields: ["text", "fileName", "transcript"],
  surface: "db_guard",
});
const { attachMessageCryptoHooks } = require("../utils/messageCrypto");
attachMessageCryptoHooks(groupMessageSchema, {
  fields: ["text"],
});

module.exports = mongoose.model("GroupMessage", groupMessageSchema);
