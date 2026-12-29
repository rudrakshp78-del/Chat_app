const mongoose = require("mongoose");

const customStickerSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    name: {
      type: String,
      trim: true,
      default: "Custom Sticker",
      maxlength: 40,
    },
    pack: {
      type: String,
      trim: true,
      default: "My Stickers",
      maxlength: 30,
    },
    dataUrl: {
      type: String,
      required: true,
      maxlength: 3000000,
    },
  },
  { timestamps: true }
);

customStickerSchema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model("CustomSticker", customStickerSchema);
