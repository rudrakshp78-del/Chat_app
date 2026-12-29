const mongoose = require("mongoose");

const groupSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Group title is required"],
      trim: true,
      maxlength: 64,
    },
    avatar: {
      type: String,
      default: "",
    },
    createdBy: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      required: true,
    },
    members: [
      {
        type: mongoose.Schema.ObjectId,
        ref: "User",
      },
    ],
    memberNames: [
      {
        type: String,
        trim: true,
      },
    ],
    lastMessage: {
      type: String,
      default: "Group created",
    },
    description: {
      type: String,
      trim: true,
      maxlength: 300,
      default: "",
    },
    admins: [
      {
        type: mongoose.Schema.ObjectId,
        ref: "User",
      },
    ],
    inviteCode: {
      type: String,
      unique: true,
      sparse: true,
    },
    inviteEnabled: {
      type: Boolean,
      default: true,
    },
    pinnedMessages: [
      {
        type: mongoose.Schema.ObjectId,
        ref: "GroupMessage",
      },
    ],
    disappearingTimer: {
      type: String,
      default: "Off",
    },
    onlyAdminsCanMessage: {
      type: Boolean,
      default: false,
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
    },
    lastMessageSender: {
      type: String,
      default: "",
    },
  },
  { timestamps: true }
);

groupSchema.index({ members: 1, updatedAt: -1 });
groupSchema.index({ createdBy: 1, updatedAt: -1 });

const { attachModerationDbGuard } = require("../utils/moderationService");
attachModerationDbGuard(groupSchema, {
  fields: ["name", "description"],
  surface: "db_guard",
});

const Group = mongoose.model("Group", groupSchema);
module.exports = Group;
