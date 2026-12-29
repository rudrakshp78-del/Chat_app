const mongoose = require("mongoose");

const audioCallSchema = new mongoose.Schema({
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

audioCallSchema.index({ participants: 1, status: 1, startedAt: -1 });
audioCallSchema.index({ chatLogged: 1, status: 1, startedAt: -1 });
audioCallSchema.index({ to: 1, status: 1, startedAt: -1 });
audioCallSchema.index({ from: 1, startedAt: -1 });

const AudioCall = mongoose.model("AudioCall", audioCallSchema);
module.exports = AudioCall;