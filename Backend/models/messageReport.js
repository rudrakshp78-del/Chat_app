const mongoose = require("mongoose");

const messageReportSchema = new mongoose.Schema(
  {
    reporter: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
      index: true,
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
    messageId: {
      type: String,
      default: "",
    },
    reportedUser: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      default: null,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "Reported by user",
    },
    status: {
      type: String,
      enum: ["open", "reviewed", "resolved"],
      default: "open",
    },
  },
  { timestamps: true }
);

messageReportSchema.index({ status: 1, createdAt: -1 });
messageReportSchema.index({ reportedUser: 1, createdAt: -1 });
messageReportSchema.index(
  { reporter: 1, conversationId: 1, groupId: 1, messageId: 1 },
  {
    unique: true,
    partialFilterExpression: { messageId: { $gt: "" } },
  }
);

module.exports = mongoose.model("MessageReport", messageReportSchema);
