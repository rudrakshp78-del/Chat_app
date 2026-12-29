const mongoose = require("mongoose");

const moodNoteSongSchema = new mongoose.Schema(
  {
    id: { type: String, trim: true, maxlength: 120, default: "" },
    title: { type: String, trim: true, maxlength: 120, default: "" },
    artist: { type: String, trim: true, maxlength: 120, default: "" },
    category: { type: String, trim: true, maxlength: 40, default: "" },
    previewUrl: { type: String, trim: true, maxlength: 1000, default: "" },
    coverUrl: { type: String, trim: true, maxlength: 1000, default: "" },
    emoji: { type: String, trim: true, maxlength: 8, default: "🎵" },
    color: { type: String, trim: true, maxlength: 32, default: "#1DB954" },
    synthId: { type: String, trim: true, maxlength: 60, default: "" },
  },
  { _id: false }
);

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
      trim: true,
      maxlength: 60,
      default: "",
    },
    emoji: {
      type: String,
      default: "💬",
      maxlength: 8,
    },
    song: {
      type: moodNoteSongSchema,
      default: null,
    },
    background: {
      type: String,
      maxlength: 160,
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
// Note: author single-field index removed by dropping inline index below if needed

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(moodNoteSchema, {
  fields: ["text"],
  surface: "db_guard",
});

module.exports = mongoose.model("MoodNote", moodNoteSchema);
