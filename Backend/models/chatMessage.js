const mongoose = require("mongoose");

const chatMessageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.ObjectId,
      ref: "OneToOneMessage",
      required: true,
      index: true,
    },
    legacyMessageId: {
      type: String,
      index: true,
      sparse: true,
    },
    from: { type: mongoose.Schema.ObjectId, ref: "User", required: true },
    to: { type: mongoose.Schema.ObjectId, ref: "User", required: true },
    type: { type: String, default: "Text" },
    text: { type: String, default: "" },
    textHash: { type: String, default: "" },
    hashAlgorithm: { type: String, default: "" },
    atRestEncrypted: { type: Boolean, default: false },
    file: { type: String, default: "" },
    fileName: { type: String, default: "" },
    duration: { type: Number, default: 0 },
    transcript: { type: String, default: "" },
    encrypted: { type: Boolean, default: false },
    deleted: { type: Boolean, default: false },
    deletedFor: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    pinned: { type: Boolean, default: false },
    edited: { type: Boolean, default: false },
    editedAt: { type: Date },
    viewOnce: { type: Boolean, default: false },
    viewedBy: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    expiresAt: { type: Date, default: null },
    status: { type: String, enum: ["sent", "delivered", "seen"], default: "sent" },
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

chatMessageSchema.index({ conversationId: 1, createdAt: -1 });
chatMessageSchema.index({ from: 1, to: 1, createdAt: -1 });
chatMessageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, sparse: true });
chatMessageSchema.index({ fileName: "text" });

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(chatMessageSchema, {
  fields: ["text", "fileName", "transcript"],
  surface: "db_guard",
});
const { attachMessageCryptoHooks } = require("../utils/messageCrypto");
attachMessageCryptoHooks(chatMessageSchema, {
  fields: ["text"],
});

module.exports = mongoose.model("ChatMessage", chatMessageSchema);
