const mongoose = require("mongoose");

const moodNoteSchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    emoji: {
      type: String,
      default: "💬",
      maxlength: 8,
    },
    background: {
      type: String,
      default: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
      index: { expires: "1s" },
    },
  },
  { timestamps: true }
);

moodNoteSchema.index({ author: 1, expiresAt: 1 });

module.exports = mongoose.model("MoodNote", moodNoteSchema);
