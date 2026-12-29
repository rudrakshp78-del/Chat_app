const mongoose = require("mongoose");

const oneToOneMessageSchema = new mongoose.Schema({
  participants: [
    {
      type: mongoose.Schema.ObjectId,
      ref: "User",
    },
  ],
  messages: [
    {
      to: {
        type: mongoose.Schema.ObjectId,
        ref: "User",
      },
      from: {
        type: mongoose.Schema.ObjectId,
        ref: "User",
      },
      type: {
        type: String,
        enum: [
          "Text",
          "Media",
          "Document",
          "Doc",
          "Link",
          "Reply",
          "Sticker",
          "Voice",
          "Audio",
          "Call",
          "Poll",
          "Location",
        ],
      },
      duration: { type: Number, default: 0 },
      callType: {
        type: String,
        enum: ["audio", "video"],
      },
      callVerdict: {
        type: String,
        enum: ["Accepted", "Missed", "Denied", "Busy"],
      },
      callId: {
        type: String,
      },
      created_at: {
        type: Date,
        default: Date.now,
      },
      text: {
        type: String,
      },
      textHash: {
        type: String,
        default: "",
      },
      hashAlgorithm: {
        type: String,
        default: "",
      },
      atRestEncrypted: {
        type: Boolean,
        default: false,
      },
      file: {
        type: String,
      },
      fileName: {
        type: String,
      },
      song: {
        title: { type: String },
        artist: { type: String },
        previewUrl: { type: String },
        coverUrl: { type: String },
        synthId: { type: String },
      },
      reply: {
        type: String,
      },
      starred: {
        type: Boolean,
        default: false,
      },
      reaction: {
        type: String,
        default: "",
      },
      deleted: {
        type: Boolean,
        default: false,
      },
      deleted_for: [
        {
          type: mongoose.Schema.ObjectId,
          ref: "User",
        },
      ],
      status: {
        type: String,
        enum: ["sent", "delivered", "seen"],
        default: "sent",
      },
      seen: {
        type: Boolean,
        default: false,
      },
      seen_at: {
        type: Date,
      },
      edited: {
        type: Boolean,
        default: false,
      },
      editedAt: {
        type: Date,
      },
      pinned: {
        type: Boolean,
        default: false,
      },
      viewOnce: {
        type: Boolean,
        default: false,
      },
      viewedBy: [
        {
          type: mongoose.Schema.ObjectId,
          ref: "User",
        },
      ],
      expiresAt: {
        type: Date,
        default: null,
      },
      encrypted: {
        type: Boolean,
        default: false,
      },
      encryptionMeta: {
        iv: { type: String },
        senderPublicKey: { type: String },
        recipientPublicKey: { type: String },
      },
      forwarded: {
        type: Boolean,
        default: false,
      },
      scheduledMessageId: {
        type: String,
        default: "",
      },
      transcript: {
        type: String,
        default: "",
      },
      location: {
        lat: { type: Number },
        lng: { type: Number },
        label: { type: String },
      },
      poll: {
        question: { type: String },
        options: [
          {
            text: { type: String },
            votes: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
          },
        ],
        multiSelect: { type: Boolean, default: false },
        closed: { type: Boolean, default: false },
      },
      reactions: [
        {
          user: { type: mongoose.Schema.ObjectId, ref: "User" },
          emoji: { type: String, default: "" },
        },
      ],
    },
  ],
  deleted_for: [
    {
      type: mongoose.Schema.ObjectId,
      ref: "User",
    },
  ],
  disappearingTimer: {
    type: String,
    default: "Off",
  },
  pinnedMessageIds: [
    {
      type: String,
    },
  ],
  activeListenTrack: {
    title: { type: String, default: "" },
    artist: { type: String, default: "" },
    previewUrl: { type: String, default: "" },
    coverUrl: { type: String, default: "" },
    synthId: { type: String, default: "" },
    startedAt: { type: Date, default: null },
    startedBy: { type: mongoose.Schema.ObjectId, ref: "User", default: null },
    isPlaying: { type: Boolean, default: false },
    positionSec: { type: Number, default: 0 },
  },
}, { timestamps: true });

oneToOneMessageSchema.index({ participants: 1 });
oneToOneMessageSchema.index({ _id: 1, "messages.created_at": -1 });
oneToOneMessageSchema.index({ "messages._id": 1 });
oneToOneMessageSchema.index({ "messages.to": 1, "messages.status": 1 });
oneToOneMessageSchema.index({ "messages.expiresAt": 1 }, { sparse: true });

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(oneToOneMessageSchema, {
  subdocArrayField: "messages",
  surface: "db_guard",
});
const { attachMessageCryptoHooks } = require("../utils/messageCrypto");
attachMessageCryptoHooks(oneToOneMessageSchema, {
  fields: ["text", "reply"],
  subdocArrayField: "messages",
});

const OneToOneMessage = mongoose.model(
  "OneToOneMessage",
  oneToOneMessageSchema
);
module.exports = OneToOneMessage;
