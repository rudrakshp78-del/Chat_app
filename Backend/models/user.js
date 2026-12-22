const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const userSchema = new mongoose.Schema({
  firstName: {
    type: String,
    required: [true, "First Name is required"],
  },
  lastName: {
    type: String,
    required: [true, "Last Name is required"],
  },
  about: {
    type: String,
  },
  avatar: {
    type: String,
  },
  links: [
    {
      title: {
        type: String,
        default: "",
      },
      url: {
        type: String,
        default: "",
      },
    },
  ],
  email: {
    type: String,
    required: false,
    lowercase: true,
    trim: true,
    default: undefined,
    validate: {
      validator: function (email) {
        if (!email) return true;
        return Boolean(
          String(email)
            .toLowerCase()
            .match(
              /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
            )
        );
      },
      message: (props) => `Email (${props.value}) is invalid!`,
    },
  },
  phone: {
    type: String,
    trim: true,
    default: undefined,
    validate: {
      validator: function (phone) {
        if (!phone) return true;
        return /^\+[1-9]\d{7,14}$/.test(String(phone));
      },
      message: (props) => `Phone number (${props.value}) is invalid!`,
    },
  },
  signupChannel: {
    type: String,
    enum: ["email", "phone"],
    default: "email",
  },
  password: {
    type: String,
    select: false,
  },
  passwordChangedAt: {
    type: Date,
    select: false,
  },
  passwordResetToken: {
    type: String,
    select: false,
  },
  passwordResetExpires: {
    type: Date,
    select: false,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    select: false,
  },
  verified: {
    type: Boolean,
    default: false,
  },
  provider: {
    type: String,
    default: "local",
    enum: ["local", "Google", "GitHub", "Twitter", "Social"],
  },
  otp: {
    type: String,
    select: false,
  },
  otp_expiry_time: {
    type: Date,
    select: false,
  },
  otp_attempts: {
    type: Number,
    default: 0,
    select: false,
  },
  socket_id: {
    type: String,
  },
  friends: [
    {
      type: mongoose.Schema.ObjectId,
      ref: "User",
    },
  ],
  blocked_users: [
    {
      type: mongoose.Schema.ObjectId,
      ref: "User",
    },
  ],
  status: {
    type: String,
    enum: ["Online", "Offline"],
    default: "Offline",
  },
  lastSeen: {
    type: Date,
    default: Date.now,
  },
  archivedChats: [
    {
      type: String,
      trim: true,
    },
  ],
  pinnedChats: [
    {
      type: String,
      trim: true,
    },
  ],
  mutedChats: [
    {
      chatId: {
        type: String,
        required: true,
        trim: true,
      },
      mutedUntil: {
        type: mongoose.Schema.Types.Mixed,
        default: "always",
      },
      duration: {
        type: String,
        default: "always",
      },
      label: {
        type: String,
        default: "Always",
      },
      mutedAt: {
        type: Number,
        default: Date.now,
      },
    },
  ],
  linkedDevices: [
    {
      deviceId: {
        type: String,
        required: true,
      },
      deviceName: {
        type: String,
        default: "Web Browser",
      },
      browser: {
        type: String,
        default: "Browser",
      },
      os: {
        type: String,
        default: "Desktop",
      },
      ipAddress: {
        type: String,
        default: "",
      },
      location: {
        type: String,
        default: "",
      },
      linkedAt: {
        type: Date,
        default: Date.now,
      },
      lastActive: {
        type: Date,
        default: Date.now,
      },
    },
  ],
  privacy: {
    lastSeen: {
      type: String,
      enum: ["Everyone", "My Contacts", "Nobody"],
      default: "Everyone",
    },
    profilePhoto: {
      type: String,
      enum: ["Everyone", "My Contacts", "Nobody"],
      default: "Everyone",
    },
    about: {
      type: String,
      enum: ["Everyone", "My Contacts", "Nobody"],
      default: "Everyone",
    },
    readReceipts: {
      type: Boolean,
      default: true,
    },
    groups: {
      type: String,
      enum: ["Everyone", "My Contacts", "Nobody"],
      default: "Everyone",
    },
    disappearingTimer: {
      type: String,
      default: "Off",
    },
    screenSecurity: {
      type: Boolean,
      default: true,
    },
    lockedChats: [
      {
        type: String,
        trim: true,
      },
    ],
  },
  security: {
    twoStepEnabled: {
      type: Boolean,
      default: false,
    },
    twoStepPinHash: {
      type: String,
      select: false,
      default: "",
    },
    appLockTimeout: {
      type: String,
      default: "15 minutes",
    },
    securityNotifications: {
      type: Boolean,
      default: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  activeSessions: [
    {
      sessionId: { type: String, required: true },
      deviceName: { type: String, default: "Device" },
      userAgent: { type: String, default: "" },
      ipAddress: { type: String, default: "" },
      createdAt: { type: Date, default: Date.now },
      lastActive: { type: Date, default: Date.now },
      revoked: { type: Boolean, default: false },
    },
  ],
  publicKey: {
    type: String,
    default: "",
  },
  publicKeyUpdatedAt: {
    type: Date,
    default: null,
  },
  e2eeDevices: [
    {
      deviceId: { type: String, required: true },
      deviceName: { type: String, default: "Device" },
      publicKey: { type: String, required: true },
      fingerprint: { type: String, required: true },
      createdAt: { type: Date, default: Date.now },
      lastSeenAt: { type: Date, default: Date.now },
      revoked: { type: Boolean, default: false },
    },
  ],
  statusPrivacy: {
    mode: {
      type: String,
      enum: ["contacts", "except", "only"],
      default: "contacts",
    },
    excludedIds: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
    includedIds: [{ type: mongoose.Schema.ObjectId, ref: "User" }],
  },
});

userSchema.pre("save", async function () {
  if (!this.isModified("otp") || !this.otp) return;

  this.otp = await bcrypt.hash(this.otp.toString(), 12);
});

userSchema.pre("save", async function () {
  if (!this.isModified("password") || !this.password) return;

  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.pre("save", function () {
  if (!this.isModified("password") || this.isNew || !this.password) {
    return;
  }

  this.passwordChangedAt = Date.now() - 1000;
});


userSchema.methods.correctPassword = async function (
  candidatePassword,
  userPassword
) {
  return await bcrypt.compare(candidatePassword, userPassword);
};

userSchema.methods.correctOTP = async function (candidateOTP, userOTP) {
  return await bcrypt.compare(candidateOTP, userOTP);
};

userSchema.methods.changedPasswordAfter = function (JWTTimeStamp) {
  if (this.passwordChangedAt) {
    const changedTimeStamp = parseInt(
      this.passwordChangedAt.getTime() / 1000,
      10
    );
    return JWTTimeStamp < changedTimeStamp;
  }

  // FALSE MEANS NOT CHANGED
  return false;
};

userSchema.methods.createPasswordResetToken = function () {
  const resetToken = crypto.randomBytes(32).toString("hex");

  this.passwordResetToken = crypto
    .createHash("sha256")
    .update(resetToken)
    .digest("hex");

  this.passwordResetExpires = Date.now() + 10 * 60 * 1000;

  return resetToken;
};

userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.passwordChangedAt;
  delete obj.otp;
  delete obj.otp_expiry_time;
  delete obj.otp_attempts;
  delete obj.passwordResetToken;
  delete obj.passwordResetExpires;
  delete obj.activeSessions;
  delete obj.socket_id;
  if (Array.isArray(obj.e2eeDevices)) {
    obj.e2eeDevices = obj.e2eeDevices.filter((d) => !d.revoked);
  }
  if (obj.security) {
    delete obj.security.twoStepPinHash;
    delete obj.security.tokenVersion;
  }
  return obj;
};

userSchema.index({ verified: 1 });
userSchema.index({ email: 1 }, { sparse: true });
userSchema.index({ phone: 1 }, { sparse: true });
userSchema.index({ passwordResetToken: 1 }, { sparse: true });
userSchema.index({ socket_id: 1 }, { sparse: true });

userSchema.pre("validate", function () {
  if (!this.email && !this.phone) {
    this.invalidate("email", "Either an email address or a mobile number is required.");
  }
});

const User = new mongoose.model("User", userSchema);
module.exports = User;