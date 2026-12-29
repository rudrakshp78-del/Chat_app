const mongoose = require("mongoose");

const statusSchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: [true, "Status must have an author"],
    },
    // Type of status: "text", "image", "video", or "voice"
    type: {
      type: String,
      enum: ["text", "image", "video", "voice"],
      default: "text",
    },
    // Text message or caption for media
    content: {
      type: String,
      trim: true,
      default: "",
    },
    // Media URL or base64 data string
    media: {
      type: String,
      default: "",
    },
    // Background color or gradient for text statuses
    background: {
      type: String,
      default: "#00a884",
    },
    // Font style for text statuses
    fontFamily: {
      type: String,
      default: "sans-serif",
    },
    duration: {
      type: Number,
      default: 0,
    },
    filter: {
      type: String,
      default: "none",
    },
    music: {
      title: { type: String, default: "" },
      artist: { type: String, default: "" },
      previewUrl: { type: String, default: "" },
      coverUrl: { type: String, default: "" },
      synthId: { type: String, default: "" },
    },
    reactions: [
      {
        user: {
          type: mongoose.Schema.ObjectId,
          ref: "User",
        },
        emoji: {
          type: String,
          default: "",
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    privacy: {
      mode: {
        type: String,
        enum: ["contacts", "except", "only"],
        default: "contacts",
      },
      excludedIds: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
      includedIds: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    },
    isHighlight: {
      type: Boolean,
      default: false,
    },
    highlightTitle: {
      type: String,
      trim: true,
      default: "",
      maxlength: 40,
    },
    // List of users who have viewed this status
    viewers: [
      {
        user: {
          type: mongoose.Schema.ObjectId,
          ref: "User",
        },
        viewedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    // Status expiration: 24 hours from publish; null for Highlights or Scheduled statuses so TTL does not delete them
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
      index: { expires: "1s" }, // MongoDB TTL index skips null/missing values
    },
    publishStatus: {
      type: String,
      enum: ["published", "scheduled", "publishing"],
      default: "published",
      index: true,
    },
    scheduledAt: {
      type: Date,
      default: null,
      index: true,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
    publishingStartedAt: {
      type: Date,
      default: null,
    },
    timezone: {
      type: String,
      default: "UTC",
      maxlength: 64,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for fast friend feed, highlights & scheduled publisher queries
statusSchema.index({ author: 1, expiresAt: 1, createdAt: -1 });
statusSchema.index({ author: 1, isHighlight: 1, createdAt: -1 });
statusSchema.index({ publishStatus: 1, scheduledAt: 1 });
statusSchema.index({ author: 1, publishStatus: 1, scheduledAt: 1 });

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(statusSchema, {
  fields: ["content", "highlightTitle"],
  surface: "db_guard",
});

const Status = mongoose.model("Status", statusSchema);

module.exports = Status;
