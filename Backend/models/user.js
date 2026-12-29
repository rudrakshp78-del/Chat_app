const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const userSchema = new mongoose.Schema({
  firstName: {
    type: String,
    required: [true, "First Name is required"],
    trim: true,
    maxlength: 60,
  },
  lastName: {
    type: String,
    required: [true, "Last Name is required"],
    trim: true,
    maxlength: 60,
  },
  about: {
    type: String,
    maxlength: 300,
  },
  avatar: {
    type: String,
    maxlength: 3500000,
  },
  links: [
    {
      title: {
        type: String,
        default: "",
        maxlength: 60,
      },
      url: {
        type: String,
        default: "",
        maxlength: 500,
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
  isTestAccount: {
    type: Boolean,
    default: false,
  },
  hiddenFromExplore: {
    type: Boolean,
    default: false,
  },
  moderationStrikes: {
    type: Number,
    default: 0,
  },
  moderationLastStrikeAt: {
    type: Date,
    default: null,
  },
  moderationRestrictedUntil: {
    type: Date,
    default: null,
  },
  moderationBanned: {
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
      sessionId: {
        type: String,
        default: "",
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
    pinFailedAttempts: {
      type: Number,
      select: false,
      default: 0,
    },
    pinLockUntil: {
      type: Date,
      select: false,
      default: null,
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
  audienceProfilesEnabled: {
    type: Boolean,
    default: false,
  },
  audienceProfiles: [
    {
      key: {
        type: String,
        required: true,
        trim: true,
        maxlength: 32,
      },
      label: {
        type: String,
        required: true,
        trim: true,
        maxlength: 40,
      },
      enabled: {
        type: Boolean,
        default: false,
      },
      firstName: {
        type: String,
        trim: true,
        maxlength: 50,
        default: "",
      },
      lastName: {
        type: String,
        trim: true,
        maxlength: 50,
        default: "",
      },
      about: {
        type: String,
        trim: true,
        maxlength: 200,
        default: "",
      },
      avatar: {
        type: String,
        default: "",
      },
      useCustomAvatar: {
        type: Boolean,
        default: false,
      },
      useCustomLinks: {
        type: Boolean,
        default: false,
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
      memberIds: [
        {
          type: mongoose.Schema.ObjectId,
          ref: "User",
        },
      ],
      updatedAt: {
        type: Date,
        default: Date.now,
      },
    },
  ],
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
  delete obj.audienceProfiles;
  delete obj.audienceProfilesEnabled;
  delete obj.isTestAccount;
  delete obj.hiddenFromExplore;
  delete obj.moderationStrikes;
  delete obj.moderationLastStrikeAt;
  delete obj.moderationRestrictedUntil;
  delete obj.moderationBanned;
  if (Array.isArray(obj.e2eeDevices)) {
    obj.e2eeDevices = obj.e2eeDevices.filter((d) => !d.revoked);
  }
  if (obj.security) {
    delete obj.security.twoStepPinHash;
    delete obj.security.pinFailedAttempts;
    delete obj.security.pinLockUntil;
    delete obj.security.tokenVersion;
  }
  return obj;
};

userSchema.index({ verified: 1 });
userSchema.index({ verified: 1, isTestAccount: 1, hiddenFromExplore: 1 });
userSchema.index({ blocked_users: 1 });
userSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: "string" } } }
);
userSchema.index(
  { phone: 1 },
  { unique: true, partialFilterExpression: { phone: { $type: "string" } } }
);
userSchema.index({ passwordResetToken: 1 }, { sparse: true });
userSchema.index({ socket_id: 1 }, { sparse: true });

userSchema.pre("validate", function () {
  if (!this.email && !this.phone) {
    this.invalidate("email", "Either an email address or a mobile number is required.");
  }
});

const User = mongoose.model("User", userSchema);
module.exports = User;