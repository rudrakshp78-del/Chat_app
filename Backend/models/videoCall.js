const mongoose = require("mongoose");

const videoCallSchema = new mongoose.Schema({
  participants: [
    {
      type: mongoose.Schema.ObjectId,
      ref: "User",
    },
  ],
  from: {
    type: mongoose.Schema.ObjectId,
    ref: "User",
  },
  to: {
    type: mongoose.Schema.ObjectId,
    ref: "User",
  },
  verdict: {
    type: String,
    enum: ["Accepted", "Denied", "Missed", "Busy"],
  },
  status: {
    type: String,
    enum: ["Ongoing", "Ended"],
  },
  startedAt: {
    type: Date,
    default: Date.now,
  },
  acceptedAt: {
    type: Date,
  },
  endedAt: {
    type: Date,
  },
  chatLogged: {
    type: Boolean,
    default: false,
  },
});

videoCallSchema.index({ participants: 1, status: 1, startedAt: -1 });
videoCallSchema.index({ chatLogged: 1, status: 1, startedAt: -1 });
videoCallSchema.index({ to: 1, status: 1, startedAt: -1 });
videoCallSchema.index({ from: 1, startedAt: -1 });

const VideoCall = mongoose.model("VideoCall", videoCallSchema);
module.exports = VideoCall;