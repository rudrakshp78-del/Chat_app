const mongoose = require("mongoose");

const moderationIncidentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    surface: {
      type: String,
      enum: [
        "direct_message",
        "direct_media",
        "direct_edit",
        "poll",
        "location",
        "group_message",
        "group_media",
        "group_edit",
        "status",
        "mood_note",
        "scheduled_message",
        "sticker",
        "group_profile",
        "user_profile",
        "db_guard",
        "worker",
        "unknown",
      ],
      default: "unknown",
    },
    contentType: {
      type: String,
      enum: ["text", "image", "video", "audio", "document", "mixed"],
      default: "text",
    },
    category: {
      type: String,
      enum: [
        "csam",
        "nudity_sexual",
        "religious_hate",
        "caste_hate",
        "threats_harassment",
        "violence_disturbing",
        "spam_scam",
        "unsafe_media",
        "restricted_user",
        "other",
      ],
      required: true,
      index: true,
    },
    severity: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "high",
      index: true,
    },
    provider: {
      type: String,
      default: "local",
      maxlength: 40,
    },
    reason: {
      type: String,
      default: "Content violates community safety guidelines.",
      maxlength: 300,
    },
    // Never store raw CSAM or media bytes — keep empty for critical/media blocks
    snippet: {
      type: String,
      default: "",
      maxlength: 140,
    },
    contentHash: {
      type: String,
      default: "",
      index: true,
    },
    action: {
      type: String,
      enum: ["blocked", "muted", "restricted", "banned"],
      default: "blocked",
    },
    createdAt: {
      type: Date,
      default: Date.now,
      index: { expires: "180d" },
    },
  },
  { timestamps: false }
);

moderationIncidentSchema.index({ user: 1, severity: 1, createdAt: -1 });
moderationIncidentSchema.index({ category: 1, severity: 1, createdAt: -1 });

module.exports = mongoose.model("ModerationIncident", moderationIncidentSchema);
