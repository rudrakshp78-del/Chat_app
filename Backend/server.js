const mongoose = require("mongoose");
const http = require("http");
const dns = require("dns");

const path = require("path");

// Load environment variables
const fs = require("fs");
const envPath = path.join(__dirname, "config.env");
if (fs.existsSync(envPath)) {
  require("dotenv").config({ path: envPath });
} else {
  require("dotenv").config();
}

const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const sgMail = require("@sendgrid/mail");

const app = require("./app");
const User = require("./models/user");
const FriendRequest = require("./models/friendRequest");
const OneToOneMessage = require("./models/OneToOneMessage");
const AudioCall = require("./models/audioCall");
const VideoCall = require("./models/videoCall");
const ChatMessage = require("./models/chatMessage");
const { storeMediaPayload } = require("./utils/mediaStorage");
const registerFeatureHandlers = require("./socket/registerFeatureHandlers");
const { startBackgroundWorkers, stopBackgroundWorkers } = require("./socket/backgroundWorkers");
const { signAuthToken, getSafeTokenVersion, isTokenRevokedForUser } = require("./utils/authTokens");
const MessageReport = require("./models/messageReport");
const PairingSession = require("./models/pairingSession");
const { fetchDirectConversationsForUser } = require("./controllers/user");
const {
  emitToUser: emitToUserHelper,
  resolveCallRecipient,
  hasBlockBetweenUsers,
  dispatchIncomingCallNotification,
  deliverPendingIncomingCalls,
  extractIdString,
} = require("./utils/callNotifier");
const {
  recordCallHistoryToChat,
  syncUnloggedCallsToChat,
} = require("./utils/callHistory");

const { getEmailConfigStatus } = require("./services/mailer");
const { getSmsConfigStatus } = require("./services/sms");

// ================================
// EMAIL & SMS CONFIGURATION DEBUG
// ================================

const mailConfig = getEmailConfigStatus();
console.log("=== EMAIL CONFIG DEBUG ===");
console.log("Resend API:", mailConfig.hasResend ? "CONFIGURED" : "NOT SET");
console.log("Brevo API:", mailConfig.hasBrevo ? "CONFIGURED" : "NOT SET");
console.log("Custom SMTP:", mailConfig.hasCustomSmtp ? "CONFIGURED" : "NOT SET");
console.log("Gmail SMTP:", mailConfig.hasGmail ? "CONFIGURED" : "NOT SET");
console.log("SendGrid API:", mailConfig.hasSendGrid ? "CONFIGURED" : "NOT SET");
console.log("==========================");

const smsConfig = getSmsConfigStatus();
console.log("=== SMS CONFIG DEBUG ===");
console.log("Fast2SMS:", smsConfig.hasFast2SMS ? "CONFIGURED" : "NOT SET");
console.log("Twilio:", smsConfig.hasTwilio ? "CONFIGURED" : "NOT SET");
console.log("MSG91:", smsConfig.hasMsg91 ? "CONFIGURED" : "NOT SET");
console.log("Textbelt:", smsConfig.hasTextbelt ? "CONFIGURED" : "NOT SET");
console.log("========================");

if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY.trim());
}

// ================================
// DNS
// ================================

try {
  dns.setServers(["8.8.8.8", "8.8.4.4"]);
  dns.setDefaultResultOrder("ipv4first");
} catch (err) {
  console.log("DNS config warning:", err.message);
}

// ================================
// PROCESS ERROR HANDLERS
// ================================

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION!");
  console.error(err);
  process.exit(1);
});

process.on("unhandledRejection", (err) => {
  console.error("UNHANDLED REJECTION!");
  console.error(err);
  process.exit(1);
});

// ================================
// ENVIRONMENT VARIABLES
// ================================

console.log("DBURI:", process.env.DBURI ? "FOUND" : "MISSING");
console.log("DBPASSWORD:", process.env.DBPASSWORD ? "FOUND" : "MISSING");

if (!process.env.DBURI) {
  throw new Error("DBURI is missing");
}

if (!process.env.DBPASSWORD) {
  throw new Error("DBPASSWORD is missing");
}

// ================================
// MONGODB CONNECTION
// ================================

const DB = process.env.DBURI.replace("<DBPASSWORD>", process.env.DBPASSWORD);

// Don't expose password
console.log("MongoDB URI:", DB.replace(process.env.DBPASSWORD, "********"));

// ================================
// START SERVER
// ================================

async function startServer() {
  try {
    try { dns.setServers(["8.8.8.8", "8.8.4.4"]); } catch (e) {}
    console.log("Connecting to MongoDB...");

    await mongoose.connect(DB, {
      serverSelectionTimeoutMS: 25000,
    });

    console.log("✅ MongoDB connection successful!");

    const port = process.env.PORT || 5000;

    const server = http.createServer(app);

    // ================================
    // SOCKET.IO
    // ================================

    const socketAllowedOrigins = new Set([
      "http://localhost:3000",
      "http://localhost:3001",
      "http://localhost:5000",
      "http://127.0.0.1:3000",
      "capacitor://localhost",
      "https://localhost",
      "http://localhost",
      "https://trackon.netlify.app",
      ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL.trim().replace(/\/+$/, "")] : []),
      ...(process.env.ALLOWED_ORIGINS
        ? process.env.ALLOWED_ORIGINS.split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean)
        : []),
    ]);

    const io = new Server(server, {
      maxHttpBufferSize: 12 * 1024 * 1024,
      cors: {
        origin: (origin, callback) => {
          if (!origin || process.env.NODE_ENV === "development") return callback(null, true);
          const clean = String(origin).replace(/\/+$/, "");
          if (socketAllowedOrigins.has(clean)) return callback(null, true);
          return callback(new Error("Origin not allowed by Socket.IO CORS"));
        },
        methods: ["GET", "POST"],
        credentials: true,
      },
    });

    app.set("io", io);
    startBackgroundWorkers(io);

    server.listen(port, () => {
      console.log(`✅ App running on port ${port}`);
    });

    // Graceful shutdown
    const gracefulShutdown = () => {
      try {
        stopBackgroundWorkers();
        io.close();
        server.close(() => {
          mongoose.connection.close(false).finally(() => process.exit(0));
        });
      } catch {
        process.exit(0);
      }
    };
    process.on("SIGTERM", gracefulShutdown);
    process.on("SIGINT", gracefulShutdown);

    // ================================
    // SOCKET AUTHENTICATION MIDDLEWARE
    // ================================

    io.use(async (socket, next) => {
      try {
        const clientType =
          socket.handshake.query?.client_type ||
          socket.handshake.auth?.client_type;
        const pairingId =
          socket.handshake.query?.pairing_id ||
          socket.handshake.auth?.pairing_id;

        // Allow temporary pairing socket ONLY for an existing, unexpired pending/scanned session
        if (clientType === "qr_pairing" && pairingId) {
          const cleanPid = String(pairingId).trim();
          if (!/^[a-f0-9]{16,64}$/i.test(cleanPid)) {
            return next(new Error("Invalid pairing session ID"));
          }
          const session = await PairingSession.findOne({
            pairingId: cleanPid,
            status: { $in: ["pending", "scanned"] },
            expiresAt: { $gt: new Date() },
          }).select("_id").lean();
          if (!session) {
            return next(new Error("Pairing session not found or expired"));
          }
          socket.isPairingSocket = true;
          socket.pairingId = cleanPid;
          return next();
        }

        const token =
          socket.handshake.auth?.token ||
          socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, "") ||
          socket.handshake.query?.token;

        if (token) {
          let decoded;
          try {
            decoded = jwt.verify(token, process.env.JWT_SECRET);
          } catch (err) {
            return next(
              new Error(err.name === "TokenExpiredError" ? "jwt expired" : "Authentication error: Invalid token")
            );
          }
          const user = await User.findById(decoded.userId).select(
            "+passwordChangedAt +security.tokenVersion activeSessions verified"
          );
          if (!user || !user.verified) {
            return next(new Error("Authentication error: User not found or unverified"));
          }
          const rev = isTokenRevokedForUser(user, decoded);
          if (rev.revoked) {
            return next(new Error(rev.reason));
          }
          if (user.changedPasswordAfter(decoded.iat)) {
            return next(new Error("Authentication error: Password changed"));
          }
          socket.user_id = String(user._id);
          socket.tokenVersion = getSafeTokenVersion(user);
          socket.sessionId = decoded.sid || null;
          return next();
        }

        // SECURITY: Require valid cryptographic JWT token for socket access
        return next(new Error("Authentication error: Valid token required"));
      } catch (err) {
        console.error("Socket authentication error:", err);
        return next(new Error("Authentication error"));
      }
    });

    // ================================
    // SOCKET CONNECTION
    // ================================

    io.on("connection", async (socket) => {
      try {
        // If temporary QR pairing socket, join dedicated pairing room and listen for pair status
        if (socket.isPairingSocket && socket.pairingId) {
          socket.join(`pairing_${socket.pairingId}`);
          console.log(`📡 QR pairing socket joined room: pairing_${socket.pairingId}`);
          socket.on("disconnect", () => {
            console.log(`📡 QR pairing socket disconnected: ${socket.pairingId}`);
          });
          return;
        }

        // Strictly use user_id from JWT token verification
        const user_id = socket.user_id;
        const client_type = socket.handshake.query["client_type"] || "interactive";
        const socket_id = socket.id;

        console.log(`User connected: ${socket_id} (client_type: ${client_type})`);
        console.log(`User ID: ${user_id}`);

        // Remove fallback to handshake query user_id which can be spoofed
        socket.client_type = client_type;

        // Register extended feature socket handlers (typing, editing, pinning, polls, location, groups, listen together)
        registerFeatureHandlers(io, socket);

        const broadcastUserStatus = async (userId, status) => {
          if (!userId) return;
          try {
            const uidStr = userId.toString();
            const privacyDoc = await User.findById(uidStr)
              .select("privacy.lastSeen friends blocked_users")
              .lean()
              .catch(() => null);
            if (!privacyDoc || privacyDoc?.privacy?.lastSeen === "Nobody") return;
            const isOnline = status === "Online";
            const payload = {
              user_id: uidStr,
              status: isOnline ? "Online" : "Offline",
              online: isOnline,
              lastSeen: new Date(),
            };
            // Scope presence strictly to non-blocked friends (no global io.emit leak!)
            const blockedSet = new Set((privacyDoc.blocked_users || []).map(String));
            const friendIds = (privacyDoc.friends || []).map(String).filter((fid) => !blockedSet.has(fid));
            if (friendIds.length === 0) return;
            let chain = null;
            friendIds.forEach((fid) => {
              chain = chain ? chain.to(fid).to(`user_${fid}`) : io.to(fid).to(`user_${fid}`);
            });
            if (chain) chain.emit("user_status_changed", payload);
          } catch (err) {
            console.error("broadcastUserStatus error:", err);
          }
        };

        socket.on("update_socket_token", async (data) => {
          try {
            const t = data?.token;
            if (!t || typeof t !== "string") return;
            const dec = jwt.verify(t, process.env.JWT_SECRET);
            if (String(dec.userId) !== String(socket.user_id)) return; // Never let a socket change user identity!
            const u = await User.findById(dec.userId).select("+passwordChangedAt +security.tokenVersion activeSessions");
            if (!u || isTokenRevokedForUser(u, dec).revoked || u.changedPasswordAfter(dec.iat)) {
              socket.disconnect(true);
              return;
            }
            socket.tokenVersion = getSafeTokenVersion(u);
            socket.sessionId = dec.sid || null;
          } catch {}
        });

        let initializedUserId = null;

        const deliverPendingMessages = async (targetUserId) => {
          try {
            if (!targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId)) {
              return;
            }
            const targetIdStr = targetUserId.toString();
            const targetObjId = new mongoose.Types.ObjectId(targetIdStr);

            const pendingChats = await OneToOneMessage.find({
              participants: targetObjId,
              messages: {
                $elemMatch: {
                  to: targetObjId,
                  status: "sent",
                },
              },
            })
              .select("_id participants")
              .lean();

            if (!pendingChats.length) return;

            const chatIds = pendingChats.map((c) => c._id);

            await OneToOneMessage.updateMany(
              { _id: { $in: chatIds } },
              { $set: { "messages.$[elem].status": "delivered" } },
              {
                arrayFilters: [
                  { "elem.to": targetObjId, "elem.status": "sent" },
                ],
              }
            );

            for (const chat of pendingChats) {
              (chat.participants || []).forEach((pId) => {
                const pStr = (pId?._id || pId)?.toString();
                if (pStr && pStr !== targetIdStr) {
                  io.to(pStr).to(`user_${pStr}`).emit("messages_delivered", {
                    conversation_id: chat._id,
                    user_id: targetIdStr,
                  });
                }
              });
            }
          } catch (err) {
            console.error("deliverPendingMessages error:", err);
          }
        };

        const deliverPendingNotifications = async (targetSocket, targetUserId) => {
          try {
            if (!targetSocket || !targetUserId || !mongoose.Types.ObjectId.isValid(targetUserId)) {
              return;
            }
            const targetIdStr = targetUserId.toString();
            const targetObjId = new mongoose.Types.ObjectId(targetIdStr);
            const recentMsgCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);

            const pendingChats = await OneToOneMessage.find(
              {
                participants: targetObjId,
                messages: {
                  $elemMatch: {
                    to: targetObjId,
                    status: "sent",
                    seen: { $ne: true },
                  },
                },
              },
              {
                participants: 1,
                messages: { $slice: -25 },
              }
            )
              .populate("participants", "firstName lastName avatar")
              .lean();

            if (!pendingChats.length) return;

            const alerts = [];
            for (const chat of pendingChats) {
              const otherParticipant = (chat.participants || []).find(
                (p) => (p?._id || p)?.toString() !== targetIdStr
              );
              const fallbackSenderName = otherParticipant
                ? `${otherParticipant.firstName || ""} ${otherParticipant.lastName || ""}`.trim() || "Trackon"
                : "Trackon";

              const unreadMsgs = (chat.messages || []).filter((m) => {
                const toStr = (m?.to?._id || m?.to)?.toString();
                if (toStr !== targetIdStr) return false;
                if (m.seen || m.status !== "sent") return false;
                const msgType = String(m.type || "Text").toLowerCase();
                if (msgType === "call" && m.callVerdict !== "Missed") return false;
                const createdAtMs = m.created_at ? new Date(m.created_at).getTime() : 0;
                return !createdAtMs || createdAtMs >= recentMsgCutoff.getTime();
              });

              if (unreadMsgs.length === 0) continue;
              const latestMsg = unreadMsgs[unreadMsgs.length - 1];
              const fromIdStr = (latestMsg.from?._id || latestMsg.from || otherParticipant?._id || "").toString();

              alerts.push({
                conversation_id: chat._id.toString(),
                unread_count: unreadMsgs.length,
                message: latestMsg,
                sender: {
                  _id: fromIdStr,
                  name: fallbackSenderName,
                  avatar: otherParticipant?.avatar || "",
                },
              });
            }

            if (alerts.length > 0) {
              targetSocket.emit("pending_notifications", { alerts });
            }
          } catch (err) {
            console.warn("deliverPendingNotifications warning:", err?.message || err);
          }
        };

        // Join personal rooms synchronously so all socket.on listeners below register immediately without awaiting DB
        if (Boolean(user_id)) {
          const uidStr = user_id.toString();
          socket.join(uidStr);
          socket.join(`user_${uidStr}`);
          if (mongoose.Types.ObjectId.isValid(uidStr)) {
            initializedUserId = uidStr;

            // Background service sockets are for native notifications only and must NOT mark user Online
            if (client_type !== "background") {
              User.findByIdAndUpdate(uidStr, {
                socket_id,
                status: "Online",
                lastSeen: new Date(),
              })
                .then(() => {
                  deliverPendingMessages(uidStr);
                  broadcastUserStatus(uidStr, "Online");
                })
                .catch((err) => console.error("Initial status update error:", err));

              fetchDirectConversationsForUser(uidStr)
                .then((convs) => {
                  socket.emit("direct_conversations", convs);
                })
                .catch((err) =>
                  console.error("Proactive direct_conversations error:", err)
                );
            } else {
              console.log(`Background service connected for user: ${uidStr}`);
              deliverPendingNotifications(socket, uidStr).catch(() => {});
            }

            deliverPendingIncomingCalls(socket, uidStr).catch((err) =>
              console.warn("deliverPendingIncomingCalls error:", err?.message || err)
            );
          }
        }

        socket.on("user_connected", async (data) => {
          try {
            // Strictly use socket.user_id derived from JWT verification
            const uid = socket.user_id;
            const clientType = data?.client_type || socket.client_type || "interactive";
            socket.client_type = clientType;

            if (uid && mongoose.Types.ObjectId.isValid(uid)) {
              socket.join(uid);
              socket.join(`user_${uid}`);

              if (clientType === "background") {
                console.log(`Background service registered for user: ${uid}`);
                deliverPendingIncomingCalls(socket, uid).catch(() => {});
                deliverPendingNotifications(socket, uid).catch(() => {});
                return;
              }

              if (initializedUserId === uid) {
                deliverPendingIncomingCalls(socket, uid).catch(() => {});
                return;
              }
              initializedUserId = uid;
              User.findByIdAndUpdate(uid, {
                socket_id: socket.id,
                status: "Online",
                lastSeen: new Date(),
              })
                .then(() => {
                  deliverPendingMessages(uid);
                  broadcastUserStatus(uid, "Online");
                })
                .catch((e) => console.error("user_connected update error:", e));
              deliverPendingIncomingCalls(socket, uid).catch(() => {});
              console.log(`User connected and joined room: ${uid}`);
            }
          } catch (e) {
            console.error("user_connected error:", e);
          }
        });

        socket.on("background_client_connected", (data) => {
          // Strictly use socket.user_id derived from JWT verification
          const uid = socket.user_id;
          if (uid && mongoose.Types.ObjectId.isValid(uid)) {
            socket.client_type = "background";
            socket.join(uid);
            socket.join(`user_${uid}`);
            console.log(`Native background client registered for alerts: ${uid}`);
            deliverPendingIncomingCalls(socket, uid).catch(() => {});
            deliverPendingNotifications(socket, uid).catch(() => {});
          }
        });

        socket.on("app_presence_changed", async (data) => {
          try {
            // SECURITY: strictly use authenticated socket.user_id
            const uid = String(socket.user_id || "");
            const requestedStatus = data?.status === "Online" ? "Online" : "Offline";
            if (!uid || !mongoose.Types.ObjectId.isValid(uid)) return;

            if (requestedStatus === "Offline") {
              const allSockets = await io.in(uid).fetchSockets();
              const remainingInteractive = allSockets.filter(
                (s) => s.id !== socket.id && s.client_type !== "background"
              );
              if (remainingInteractive.length === 0) {
                await User.findByIdAndUpdate(uid, {
                  status: "Offline",
                  lastSeen: new Date(),
                  $unset: { socket_id: 1 },
                });
                broadcastUserStatus(uid, "Offline");
                console.log(`User ${uid} marked Offline via app_presence_changed`);
              }
            } else {
              await User.findByIdAndUpdate(uid, {
                status: "Online",
                socket_id: socket.id,
                lastSeen: new Date(),
              });
              broadcastUserStatus(uid, "Online");
              console.log(`User ${uid} marked Online via app_presence_changed`);
            }
          } catch (err) {
            console.error("app_presence_changed error:", err);
          }
        });

        socket.on("heartbeat", () => {
          const uid = String(socket.user_id || "");
          if (uid) {
            socket.emit("heartbeat_ack", { time: Date.now() });
          }
        });

        // ========================================
        // FRIEND REQUEST
        // ========================================

        socket.on("friend_request", async (data) => {
          try {
            // SECURITY: Sender MUST be the authenticated socket user!
            const fromId = String(socket.user_id || "");
            const toId = data?.to ? String(data.to) : "";
            if (!fromId || !toId || fromId === toId || !mongoose.Types.ObjectId.isValid(toId)) {
              return;
            }

            const [to, fromUser] = await Promise.all([
              User.findById(toId).select("socket_id friends blocked_users verified"),
              User.findById(fromId).select("socket_id firstName lastName avatar friends blocked_users"),
            ]);

            if (!to || !to.verified || !fromUser) {
              return;
            }

            // Block protection
            if (
              (to.blocked_users || []).some((b) => String(b) === fromId) ||
              (fromUser.blocked_users || []).some((b) => String(b) === toId)
            ) {
              return;
            }

            // Check if already friends
            if (fromUser.friends && fromUser.friends.some((f) => f.toString() === toId)) {
              io.to(fromId).to(`user_${fromId}`).emit("request_sent", {
                message: "You are already friends!",
              });
              return;
            }

            // Prevent duplicate pending requests in either direction
            const existingRequest = await FriendRequest.findOne({
              $or: [
                { sender: fromId, recipient: toId },
                { sender: toId, recipient: fromId },
              ],
            });

            if (existingRequest) {
              io.to(fromId).to(`user_${fromId}`).emit("request_sent", {
                message: "Friend request is already pending",
                request_id: existingRequest._id,
              });
              return;
            }

            const request = await FriendRequest.create({
              sender: fromId,
              recipient: toId,
            });

            const requesterName =
              `${fromUser.firstName || ""} ${fromUser.lastName || ""}`.trim() ||
              "Someone";
            const requestPayload = {
              message: `${requesterName} sent you a friend request`,
              request_id: request._id,
              sender: {
                _id: fromUser._id,
                firstName: fromUser.firstName,
                lastName: fromUser.lastName,
                avatar: fromUser.avatar,
              },
            };

            io.to(toId).to(`user_${toId}`).emit("new_friend_request", requestPayload);
            io.to(fromId).to(`user_${fromId}`).emit("request_sent", {
              message: "Request sent successfully!",
              request_id: request._id,
            });
          } catch (err) {
            console.error("friend_request error:", err);
          }
        });

        // ========================================
        // ACCEPT FRIEND REQUEST (STRICT recipient check!)
        // ========================================

        socket.on("accept_request", async (data) => {
          try {
            const authUid = String(socket.user_id || "");
            const requestId = data?.request_id ? String(data.request_id) : "";
            if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) return;

            const requestDoc = await FriendRequest.findById(requestId);
            if (!requestDoc) return;

            // SECURITY: ONLY the recipient of the request can accept it!
            if (String(requestDoc.recipient) !== authUid) {
              console.warn(`Unauthorized accept_request attempt by ${authUid} on ${requestId}`);
              return;
            }

            const [sender, receiver] = await Promise.all([
              User.findById(requestDoc.sender),
              User.findById(requestDoc.recipient),
            ]);
            if (!sender || !receiver) return;

            const recipientIdStr = requestDoc.recipient.toString();
            const senderIdStr = requestDoc.sender.toString();

            // Block check
            if (
              (sender.blocked_users || []).some((b) => String(b) === recipientIdStr) ||
              (receiver.blocked_users || []).some((b) => String(b) === senderIdStr)
            ) {
              await FriendRequest.findByIdAndDelete(requestId);
              return;
            }

            if (!sender.friends.some((id) => id.toString() === recipientIdStr)) {
              sender.friends.push(requestDoc.recipient);
            }
            if (!receiver.friends.some((id) => id.toString() === senderIdStr)) {
              receiver.friends.push(requestDoc.sender);
            }

            await Promise.all([sender.save(), receiver.save()]);
            await FriendRequest.findByIdAndDelete(requestId);

            let conversation = await OneToOneMessage.findOne(
              { participants: { $size: 2, $all: [sender._id, receiver._id] } },
              { messages: { $slice: -25 } }
            ).populate("participants", "firstName lastName _id status avatar about links");

            if (!conversation) {
              const newChat = await OneToOneMessage.create({
                participants: [sender._id, receiver._id],
                messages: [],
              });
              conversation = await OneToOneMessage.findById(newChat._id).populate(
                "participants",
                "firstName lastName _id status avatar about links"
              );
            } else if (Array.isArray(conversation.deleted_for) && conversation.deleted_for.length > 0) {
              conversation.deleted_for = [];
              await conversation.save();
            }

            const conversationObj = conversation
              ? conversation.toObject
                ? conversation.toObject()
                : JSON.parse(JSON.stringify(conversation))
              : null;

            const senderName = `${sender.firstName || ""} ${sender.lastName || ""}`.trim() || "User";
            const receiverName = `${receiver.firstName || ""} ${receiver.lastName || ""}`.trim() || "User";

            const acceptedBy = {
              _id: receiver._id,
              firstName: receiver.firstName,
              lastName: receiver.lastName,
              avatar: receiver.avatar,
            };

            io.to(senderIdStr).to(`user_${senderIdStr}`).emit("request_accepted", {
              message: `${receiverName} accepted your friend request!`,
              request_id: requestId,
              friend_id: receiver._id,
              accepted_by: acceptedBy,
              conversation: conversationObj,
            });

            io.to(recipientIdStr).to(`user_${recipientIdStr}`).emit("request_accepted", {
              message: `You and ${senderName} are now connected in chats!`,
              request_id: requestId,
              friend_id: sender._id,
              accepted_by: acceptedBy,
              conversation: conversationObj,
            });
          } catch (err) {
            console.error("accept_request error:", err);
          }
        });

        // Reject Friend Request (STRICT authorization: caller must be sender or recipient)
        socket.on("reject_request", async (data) => {
          try {
            const authUid = String(socket.user_id || "");
            const { request_id } = data || {};
            if (!request_id || !mongoose.Types.ObjectId.isValid(String(request_id))) return;
            const reqDoc = await FriendRequest.findById(request_id);
            if (!reqDoc) return;
            if (String(reqDoc.recipient) !== authUid && String(reqDoc.sender) !== authUid) return;
            const { sender, recipient } = reqDoc;
            await FriendRequest.findByIdAndDelete(request_id);
            io.to(sender.toString()).to(`user_${sender}`).emit("request_rejected", { request_id });
            io.to(recipient.toString()).to(`user_${recipient}`).emit("request_rejected", { request_id });
          } catch (e) {
            console.error("reject_request error:", e);
          }
        });

        // Cancel Friend Request (STRICT sender authorization)
        socket.on("cancel_request", async (data) => {
          try {
            const authUid = String(socket.user_id || "");
            const { request_id, to } = data || {};
            let reqDoc = null;
            if (request_id && mongoose.Types.ObjectId.isValid(String(request_id))) {
              reqDoc = await FriendRequest.findOne({ _id: request_id, sender: authUid });
            } else if (to && mongoose.Types.ObjectId.isValid(String(to))) {
              reqDoc = await FriendRequest.findOne({ sender: authUid, recipient: to });
            }
            if (reqDoc) {
              const { sender, recipient } = reqDoc;
              await FriendRequest.findByIdAndDelete(reqDoc._id);
              io.to(sender.toString()).to(`user_${sender}`).emit("request_cancelled", { request_id: reqDoc._id });
              io.to(recipient.toString()).to(`user_${recipient}`).emit("request_cancelled", { request_id: reqDoc._id });
            }
          } catch (e) {
            console.error("cancel_request error:", e);
          }
        });

        // Remove Friend (STRICT socket.user_id authorization + clean FriendRequest docs)
        socket.on("remove_friend", async (data) => {
          try {
            const uid1 = String(socket.user_id || "");
            const uid2 = data?.user_id ? String(data.user_id) : "";
            if (!uid1 || !uid2 || !mongoose.Types.ObjectId.isValid(uid2)) return;
            await Promise.all([
              User.findByIdAndUpdate(uid1, { $pull: { friends: uid2 } }),
              User.findByIdAndUpdate(uid2, { $pull: { friends: uid1 } }),
              FriendRequest.deleteMany({
                $or: [
                  { sender: uid1, recipient: uid2 },
                  { sender: uid2, recipient: uid1 },
                ],
              }),
            ]);
            io.to(uid1).to(`user_${uid1}`).emit("friend_removed", { friend_id: uid2 });
            io.to(uid2).to(`user_${uid2}`).emit("friend_removed", { friend_id: uid1 });
          } catch (e) {
            console.error("remove_friend error:", e);
          }
        });

        // Block User (unfriends both sides + deletes pending requests)
        socket.on("block_user", async (data) => {
          try {
            const target_user_id = data?.target_user_id ? String(data.target_user_id) : "";
            const myId = String(socket.user_id || "");
            if (myId && target_user_id && myId !== target_user_id && mongoose.Types.ObjectId.isValid(target_user_id)) {
              await Promise.all([
                User.findByIdAndUpdate(myId, {
                  $addToSet: { blocked_users: target_user_id },
                  $pull: { friends: target_user_id },
                }),
                User.findByIdAndUpdate(target_user_id, {
                  $pull: { friends: myId },
                }),
                FriendRequest.deleteMany({
                  $or: [
                    { sender: myId, recipient: target_user_id },
                    { sender: target_user_id, recipient: myId },
                  ],
                }),
              ]);
              socket.emit("user_blocked", { target_user_id });
            }
          } catch (e) {
            console.error("block_user error:", e);
          }
        });

        // Unblock User
        socket.on("unblock_user", async (data) => {
          try {
            const { target_user_id } = data || {};
            const myId = socket.user_id;
            if (myId && target_user_id) {
              await User.findByIdAndUpdate(myId, { $pull: { blocked_users: target_user_id } });
              socket.emit("user_unblocked", { target_user_id });
            }
          } catch (e) {
            console.error("unblock_user error:", e);
          }
        });

        // ========================================
        // DISCONNECT
        // ========================================

        socket.on("disconnect", async () => {
          try {
            console.log(`User disconnected: ${socket.id} (client_type: ${socket.client_type})`);

            const uid = (socket.user_id || user_id)?.toString();
            if (uid && mongoose.Types.ObjectId.isValid(uid)) {
              const remainingSockets = await io.in(uid).fetchSockets();
              const remainingInteractive = remainingSockets.filter(
                (s) => s.client_type !== "background"
              );

              if (remainingInteractive.length > 0) {
                await User.findByIdAndUpdate(uid, {
                  status: "Online",
                  socket_id: remainingInteractive[0].id,
                  lastSeen: new Date(),
                });
                broadcastUserStatus(uid, "Online");
              } else {
                await User.findByIdAndUpdate(uid, {
                  status: "Offline",
                  lastSeen: new Date(),
                  $unset: {
                    socket_id: 1,
                  },
                });
                broadcastUserStatus(uid, "Offline");
                console.log(`User ${uid} marked Offline (all interactive sockets closed)`);

                // Grace period: if user does not reconnect within 12s, finalize any active Ongoing calls & log to chat
                const disconnectTimer = setTimeout(async () => {
                  try {
                    const latestSockets = await io.in(uid).fetchSockets();
                    const latestInteractive = latestSockets.filter(
                      (s) => s.client_type !== "background"
                    );
                    if (latestInteractive.length > 0) return;

                    const recentCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000);
                    const uidObjId = new mongoose.Types.ObjectId(uid);
                    const [ongoingAudio, ongoingVideo] = await Promise.all([
                      AudioCall.find({
                        participants: uidObjId,
                        status: "Ongoing",
                        startedAt: { $gte: recentCutoff },
                      }).lean(),
                      VideoCall.find({
                        participants: uidObjId,
                        status: "Ongoing",
                        startedAt: { $gte: recentCutoff },
                      }).lean(),
                    ]);

                    const activeCalls = [
                      ...ongoingAudio.map((c) => ({ doc: c, callType: "audio", CallModel: AudioCall })),
                      ...ongoingVideo.map((c) => ({ doc: c, callType: "video", CallModel: VideoCall })),
                    ];

                    for (const { doc, callType, CallModel } of activeCalls) {
                      const nextVerdict =
                        doc.verdict === "Accepted"
                          ? "Accepted"
                          : doc.verdict || (doc.from?.toString() === uid ? "Missed" : "Denied");

                      const endedDoc = await CallModel.findOneAndUpdate(
                        { _id: doc._id, status: { $ne: "Ended" } },
                        {
                          $set: {
                            verdict: nextVerdict,
                            status: "Ended",
                            endedAt: Date.now(),
                          },
                        },
                        { new: true }
                      ).lean();

                      if (endedDoc) {
                        await recordCallHistoryToChat({ io, callDoc: endedDoc, callType });
                        const endedRoom = endedDoc._id.toString();
                        const endedEvent = callType === "video" ? "video_call_denied" : "audio_call_denied";
                        const endPayload = {
                          roomID: endedRoom,
                          call_id: endedRoom,
                          callType,
                        };
                        io.to(`call_${endedRoom}`).emit(endedEvent, endPayload);
                        io.to(`call_${endedRoom}`).emit("webrtc_call_ended", endPayload);
                        for (const p of endedDoc.participants || []) {
                          if (p && p.toString() !== uid) {
                            await emitToUserHelper(io, p.toString(), endedEvent, endPayload);
                            await emitToUserHelper(io, p.toString(), "webrtc_call_ended", endPayload);
                          }
                        }
                      }
                    }
                  } catch (err) {
                    console.warn("Disconnect call cleanup warning:", err?.message || err);
                  }
                }, 12000);
                if (typeof disconnectTimer.unref === "function") {
                  disconnectTimer.unref();
                }
              }
            }
          } catch (err) {
            console.error("disconnect error:", err);
          }
        });

        // ========================================
        // END CONNECTION & CHAT HANDLERS
        // ========================================

        socket.on("get_direct_conversations", async (_data, callback) => {
          try {
            // SECURITY: Always use authenticated socket.user_id (never trust client-supplied user_id!)
            const currentUserId = String(socket.user_id || "");
            if (!currentUserId) {
              if (typeof callback === "function") callback([]);
              return;
            }

            const filteredConversations = await fetchDirectConversationsForUser(currentUserId);
            if (typeof callback === "function") {
              callback(filteredConversations);
            }
          } catch (err) {
            console.error("get_direct_conversations error:", err);
            if (typeof callback === "function") {
              callback([]);
            }
          }
        });

        socket.on("start_conversation", async (data) => {
          try {
            const { to } = data || {};
            // SECURITY: Sender MUST be the authenticated socket user!
            const from = String(socket.user_id || "");
            if (!to || !from || !mongoose.Types.ObjectId.isValid(String(to))) {
              return;
            }

            // Keep sender's socket_id up-to-date
            await User.findByIdAndUpdate(from, {
              socket_id: socket.id,
              status: "Online",
            });

            // Check block status before opening/creating conversation
            const [toDoc, fromDoc] = await Promise.all([
              User.findById(to).select("blocked_users").lean(),
              User.findById(from).select("blocked_users").lean(),
            ]);
            if (
              (toDoc?.blocked_users || []).some((b) => String(b) === from) ||
              (fromDoc?.blocked_users || []).some((b) => String(b) === String(to))
            ) {
              return;
            }

            let existing_conversation = await OneToOneMessage.findOne(
              { participants: { $size: 2, $all: [to, from] } },
              { messages: { $slice: -30 } }
            ).populate("participants", "firstName lastName _id status avatar about links");

            console.log("Existing Conversation:", existing_conversation ? existing_conversation._id : null);

            // if no existing conversation, create one
            if (!existing_conversation) {
              let new_chat = await OneToOneMessage.create({
                participants: [to, from],
                messages: [],
              });

              existing_conversation = await OneToOneMessage.findById(new_chat._id).populate(
                "participants",
                "firstName lastName _id status avatar about links"
              );

              console.log("Created new chat:", existing_conversation._id);
            }

            const formatForUser = (conv, targetUserId) => {
              const obj = conv.toObject ? conv.toObject() : JSON.parse(JSON.stringify(conv));
              if (obj.messages && Array.isArray(obj.messages)) {
                obj.messages = obj.messages.filter((msg) => {
                  if (msg.deleted_for && Array.isArray(msg.deleted_for)) {
                    return !msg.deleted_for.some(
                      (uid) => (uid?._id || uid)?.toString() === targetUserId?.toString()
                    );
                  }
                  return true;
                });
                if (obj.messages.length > 25) {
                  obj.messages = obj.messages.slice(-25);
                }
              }
              obj.initiated_by = from.toString();
              return obj;
            };

            const fromPayload = formatForUser(existing_conversation, from);
            io.to(from.toString()).to(`user_${from}`).emit("start_chat", fromPayload);
            io.to(from.toString()).to(`user_${from}`).emit("open_chat", fromPayload);

            const toPayload = formatForUser(existing_conversation, to);
            io.to(to.toString()).to(`user_${to}`).emit("start_chat", toPayload);
            io.to(to.toString()).to(`user_${to}`).emit("open_chat", toPayload);
          } catch (err) {
            console.error("start_conversation error:", err);
          }
        });

        socket.on("get_messages", async (data, callback) => {
          try {
            if (!data?.conversation_id || !mongoose.Types.ObjectId.isValid(data.conversation_id)) {
              if (typeof callback === "function") {
                callback({ messages: [], has_more: false, cursor: null, before_id: null });
              }
              return;
            }

            const currentUserId = (socket.user_id || user_id)?.toString();
            const matchId = new mongoose.Types.ObjectId(data.conversation_id);
            const userObjId = currentUserId && mongoose.Types.ObjectId.isValid(currentUserId)
              ? new mongoose.Types.ObjectId(currentUserId)
              : null;

            if (!userObjId) {
              if (typeof callback === "function") {
                callback({ messages: [], has_more: false, cursor: null, before_id: null });
              }
              return;
            }

            // Clamp limit between 1 and 50 (default: 25)
            const limit = Math.min(Math.max(parseInt(data?.limit, 10) || 25, 1), 50);

            // Parse cursor (before created_at timestamp and/or before_id)
            const before = data?.before;
            const before_id = data?.before_id;

            // Ensure any ended/stale unlogged calls for this chat are synced to OneToOneMessage on initial load
            if (!before && !before_id) {
              await syncUnloggedCallsToChat({
                userId: currentUserId,
                chatId: matchId.toString(),
              });
            }
            let beforeDate = null;
            if (before && !isNaN(new Date(before).getTime())) {
              beforeDate = new Date(before);
            }
            let beforeObjId = null;
            if (before_id && mongoose.Types.ObjectId.isValid(before_id)) {
              beforeObjId = new mongoose.Types.ObjectId(before_id);
            } else if (before && mongoose.Types.ObjectId.isValid(before)) {
              beforeObjId = new mongoose.Types.ObjectId(before);
            }

            // Build filter condition for MongoDB aggregation
            const filterConditions = [];
            if (userObjId) {
              filterConditions.push({
                $not: {
                  $in: [userObjId, { $ifNull: ["$$msg.deleted_for", []] }],
                },
              });
            }

            if (beforeDate) {
              if (beforeObjId) {
                filterConditions.push({
                  $or: [
                    { $lt: ["$$msg.created_at", beforeDate] },
                    {
                      $and: [
                        { $eq: ["$$msg.created_at", beforeDate] },
                        { $lt: ["$$msg._id", beforeObjId] },
                      ],
                    },
                  ],
                });
              } else {
                filterConditions.push({ $lt: ["$$msg.created_at", beforeDate] });
              }
            } else if (beforeObjId) {
              filterConditions.push({ $lt: ["$$msg._id", beforeObjId] });
            }

            const cond = filterConditions.length > 1
              ? { $and: filterConditions }
              : (filterConditions[0] || { $literal: true });

            // Efficient aggregation pipeline: verify user is participant, filter deleted_for & cursor, count total, and slice last N
            const aggResult = await OneToOneMessage.aggregate([
              { $match: { _id: matchId, participants: userObjId } },
              {
                $project: {
                  participants: 1,
                  filtered_messages: {
                    $filter: {
                      input: { $ifNull: ["$messages", []] },
                      as: "msg",
                      cond: cond,
                    },
                  },
                },
              },
              {
                $project: {
                  participants: 1,
                  total_count: { $size: "$filtered_messages" },
                  messages: { $slice: ["$filtered_messages", -limit] },
                },
              },
            ]);

            if (!aggResult || aggResult.length === 0) {
              if (typeof callback === "function") {
                callback({ messages: [], has_more: false, cursor: null, before_id: null });
              }
              return;
            }

            const convDoc = aggResult[0];
            const messages = convDoc.messages || [];
            const totalCount = convDoc.total_count || 0;
            const hasMore = totalCount > messages.length;
            const oldestMsg = messages.length > 0 ? messages[0] : null;
            const nextCursor = oldestMsg
              ? (oldestMsg.created_at ? new Date(oldestMsg.created_at).toISOString() : oldestMsg._id?.toString())
              : null;
            const nextBeforeId = oldestMsg?._id ? oldestMsg._id.toString() : null;

            // Background non-blocking atomic update to mark unseen messages for recipient
            if (userObjId) {
              OneToOneMessage.updateOne(
                { _id: matchId },
                {
                  $set: {
                    "messages.$[elem].seen": true,
                    "messages.$[elem].status": "seen",
                    "messages.$[elem].seen_at": new Date(),
                  },
                },
                {
                  arrayFilters: [
                    {
                      "elem.to": userObjId,
                      "elem.seen": { $ne: true },
                    },
                  ],
                }
              )
                .then(async (updateRes) => {
                  if (updateRes.modifiedCount > 0) {
                    // Enforce privacy.readReceipts in get_messages too!
                    const readerUser = await User.findById(currentUserId)
                      .select("privacy.readReceipts")
                      .lean()
                      .catch(() => null);
                    const allowReceipt = readerUser?.privacy?.readReceipts !== false;
                    if (allowReceipt) {
                      (convDoc.participants || []).forEach((pId) => {
                        const pStr = (pId?._id || pId)?.toString();
                        if (pStr && pStr !== currentUserId) {
                          io.to(pStr).to(`user_${pStr}`).emit("messages_seen", {
                            conversation_id: matchId.toString(),
                            reader_id: currentUserId,
                          });
                        }
                      });
                    }
                    io.to(currentUserId).to(`user_${currentUserId}`).emit("messages_seen", {
                      conversation_id: matchId.toString(),
                      reader_id: currentUserId,
                    });
                  }
                })
                .catch((err) => {
                  console.error("Background mark seen error in get_messages:", err);
                });
            }

            const responsePayload = {
              messages,
              has_more: hasMore,
              cursor: nextCursor,
              before_id: nextBeforeId,
            };

            if (typeof callback === "function") {
              callback(responsePayload);
            }
          } catch (err) {
            console.error("get_messages error:", err);
            if (typeof callback === "function") {
              callback({ messages: [], has_more: false, cursor: null, before_id: null });
            }
          }
        });

        // Dedicated socket listener to mark messages as seen (STRICT participant check!)
        socket.on("mark_messages_seen", async (data) => {
          try {
            const { conversation_id } = data || {};
            const currentUserId = String(socket.user_id || "");
            if (
              !conversation_id ||
              !currentUserId ||
              !mongoose.Types.ObjectId.isValid(conversation_id) ||
              !mongoose.Types.ObjectId.isValid(currentUserId)
            ) {
              return;
            }

            const readerObjId = new mongoose.Types.ObjectId(currentUserId);
            const chat = await OneToOneMessage.findOne({
              _id: conversation_id,
              participants: readerObjId,
            })
              .select("_id participants")
              .lean();
            if (!chat) return;

            const result = await OneToOneMessage.updateOne(
              { _id: conversation_id },
              {
                $set: {
                  "messages.$[elem].seen": true,
                  "messages.$[elem].status": "seen",
                  "messages.$[elem].seen_at": new Date(),
                },
              },
              {
                arrayFilters: [
                  {
                    "elem.to": readerObjId,
                    "elem.seen": { $ne: true },
                  },
                ],
              }
            );

            if (result.modifiedCount > 0) {
              // Server-enforced Read Receipts privacy
              const readerUser = await User.findById(currentUserId).select("privacy.readReceipts").lean();
              const allowReadReceipt = readerUser?.privacy?.readReceipts !== false;

              if (allowReadReceipt) {
                (chat.participants || []).forEach((pId) => {
                  const pStr = (pId?._id || pId)?.toString();
                  if (pStr && pStr !== currentUserId) {
                    io.to(pStr).emit("messages_seen", {
                      conversation_id: chat._id,
                      reader_id: currentUserId,
                    });
                  }
                });
              }

              // Echo to reader's room so any other open devices/tabs clear unread badge
              io.to(currentUserId).emit("messages_seen", {
                conversation_id: chat._id,
                reader_id: currentUserId,
              });
            }
          } catch (err) {
            console.error("mark_messages_seen error:", err);
          }
        });

        // handle text and link message
        socket.on("text_message", async (data) => {
          try {
            // data: {to, message, conversation_id, type, reply, temp_id}
            let { to, message, conversation_id, type, reply, temp_id } = data || {};
            // SECURITY: Sender MUST be the authenticated socket user!
            const from = String(socket.user_id || "");
            if (typeof message !== "string" || !message.trim()) return;
            message = message.slice(0, 8000);

            let chat = null;
            if (conversation_id && mongoose.Types.ObjectId.isValid(String(conversation_id))) {
              chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: from });
              if (!chat) return;
            }

            if (!to && chat && Array.isArray(chat.participants) && from) {
              const other = chat.participants.find(
                (p) => (p?._id || p)?.toString() !== from
              );
              if (other) to = (other?._id || other)?.toString();
            }

            if (!to || !from) {
              console.log("text_message missing 'to' or 'from':", data);
              return;
            }

            // Fetch to_user and from_user in parallel for maximum speed
            const [to_user, from_user] = await Promise.all([
              User.findById(to).select("firstName lastName avatar socket_id status blocked_users"),
              User.findById(from).select("firstName lastName avatar socket_id status blocked_users"),
            ]);

            // Privacy & Block protection: drop message if blocked
            if (
              to_user?.blocked_users?.some((b) => b.toString() === from.toString()) ||
              from_user?.blocked_users?.some((b) => b.toString() === to.toString())
            ) {
              console.log(`Message dropped: blocked between ${from} and ${to}`);
              return;
            }

            const isRecipientOnline = to_user?.status === "Online" && Boolean(to_user?.socket_id);

            const timerLookup = {
              "24 Hours": 24 * 60 * 60 * 1000,
              "24h": 24 * 60 * 60 * 1000,
              "7 Days": 7 * 24 * 60 * 60 * 1000,
              "7d": 7 * 24 * 60 * 60 * 1000,
              "90 Days": 90 * 24 * 60 * 60 * 1000,
              "90d": 90 * 24 * 60 * 60 * 1000,
            };
            const chatTimerMs = timerLookup[chat?.disappearingTimer] || 0;

            const new_message = {
              to,
              from,
              type: type || (reply ? "Reply" : "Text"),
              text: message,
              reply: reply || "",
              forwarded: Boolean(data?.forwarded),
              encrypted: Boolean(data?.encrypted),
              encryptionMeta: data?.encryptionMeta || undefined,
              expiresAt: chatTimerMs > 0 ? new Date(Date.now() + chatTimerMs) : null,
              status: isRecipientOnline ? "delivered" : "sent",
              seen: false,
              created_at: Date.now(),
            };

            if (!chat) {
              chat = await OneToOneMessage.findOne({
                participants: { $size: 2, $all: [to, from] },
              });
            }

            if (!chat) {
              chat = await OneToOneMessage.create({
                participants: [to, from],
                messages: [],
              });
            }

            // If the chat was marked deleted for either user, unmark it so the new message appears
            if (chat.deleted_for && Array.isArray(chat.deleted_for)) {
              chat.deleted_for = chat.deleted_for.filter(
                (uid) => uid.toString() !== to.toString() && uid.toString() !== from.toString()
              );
            }

            chat.messages.push(new_message);
            await chat.save({ validateModifiedOnly: true });

            const raw_saved = chat.messages[chat.messages.length - 1];
            const saved_message = raw_saved.toObject ? raw_saved.toObject() : JSON.parse(JSON.stringify(raw_saved));
            if (temp_id) {
              saved_message.temp_id = temp_id;
            }

            // Dual-write normalized message mirror for scalability & global indexing
            ChatMessage.create({
              conversationId: chat._id,
              legacyMessageId: saved_message._id ? String(saved_message._id) : undefined,
              from,
              to,
              type: saved_message.type || "Text",
              text: saved_message.text || "",
              encrypted: Boolean(saved_message.encrypted),
              expiresAt: saved_message.expiresAt || null,
              status: saved_message.status || "sent",
              createdAt: saved_message.created_at || new Date(),
            }).catch(() => {});

            const senderInfo = {
              _id: from,
              name: `${from_user?.firstName || ""} ${from_user?.lastName || ""}`.trim() || "User",
              avatar: from_user?.avatar || "",
            };

            const payload = {
              conversation_id: chat._id,
              message: saved_message,
              sender: senderInfo,
            };

            // EMIT ONCE TO SENDER AND RECIPIENT (deduped via chained rooms)
            io.to(from.toString()).to(`user_${from}`).emit("new_message", payload);
            io.to(to.toString()).to(`user_${to}`).emit("new_message", payload);

            if (from) {
              User.findByIdAndUpdate(from, {
                socket_id: socket.id,
                status: "Online",
              }).catch((e) => console.error("Update sender status error:", e));
            }
          } catch (err) {
            console.error("text_message error:", err);
          }
        });

        socket.on("file_message", async (data, callback) => {
          try {
            // data: {to, text, file, url, fileName, song, conversation_id, type, temp_id}
            let { to, text, file, url, fileName, song, conversation_id, type, temp_id } = data || {};
            // SECURITY: Sender MUST be the authenticated socket user!
            const from = String(socket.user_id || "");

            let chat = null;
            if (conversation_id && mongoose.Types.ObjectId.isValid(String(conversation_id))) {
              chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: from });
              if (!chat) return;
            }

            if (!to && chat && Array.isArray(chat.participants) && from) {
              const other = chat.participants.find(
                (p) => (p?._id || p)?.toString() !== from
              );
              if (other) to = (other?._id || other)?.toString();
            }

            if (!to || !from) {
              console.log("file_message missing 'to' or 'from':", data);
              return;
            }

            // Fetch to_user and from_user in parallel for maximum speed
            const [to_user, from_user] = await Promise.all([
              User.findById(to).select("firstName lastName avatar socket_id status blocked_users"),
              User.findById(from).select("firstName lastName avatar socket_id status blocked_users"),
            ]);

            // Privacy & Block protection: drop message if blocked
            if (
              to_user?.blocked_users?.some((b) => b.toString() === from.toString()) ||
              from_user?.blocked_users?.some((b) => b.toString() === to.toString())
            ) {
              console.log(`Message dropped: blocked between ${from} and ${to}`);
              return;
            }

            const isRecipientOnline = to_user?.status === "Online" && Boolean(to_user?.socket_id);

            const rawFilePayload = file || url || "";
            let storedFileUrl = rawFilePayload;
            if (rawFilePayload && typeof rawFilePayload === "string" && rawFilePayload.startsWith("data:")) {
              const stored = await storeMediaPayload(rawFilePayload, {
                folder: "trackon/messages",
                resourceType: type === "Voice" || type === "Audio" ? "video" : "auto",
              });
              storedFileUrl = stored.url;
            } else if (rawFilePayload && typeof rawFilePayload === "string" && !/^https?:\/\//i.test(rawFilePayload.trim())) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Invalid media URL" });
              }
              return;
            }

            const fileTimerLookup = {
              "24 Hours": 24 * 60 * 60 * 1000,
              "24h": 24 * 60 * 60 * 1000,
              "7 Days": 7 * 24 * 60 * 60 * 1000,
              "7d": 7 * 24 * 60 * 60 * 1000,
              "90 Days": 90 * 24 * 60 * 60 * 1000,
              "90d": 90 * 24 * 60 * 60 * 1000,
            };
            const fileChatTimerMs = fileTimerLookup[chat?.disappearingTimer] || 0;

            const new_message = {
              to,
              from,
              type: type || "Media",
              text: text || "",
              file: storedFileUrl,
              fileName: fileName || "",
              duration: data.duration || 0,
              transcript: data.transcript || "",
              viewOnce: Boolean(data.viewOnce),
              song: song || undefined,
              expiresAt: fileChatTimerMs > 0 ? new Date(Date.now() + fileChatTimerMs) : null,
              status: isRecipientOnline ? "delivered" : "sent",
              seen: false,
              created_at: Date.now(),
            };

            if (!chat) {
              chat = await OneToOneMessage.findOne({
                participants: { $size: 2, $all: [to, from] },
              });
            }

            if (!chat) {
              chat = await OneToOneMessage.create({
                participants: [to, from],
                messages: [],
              });
            }

            // If the chat was marked deleted for either user, unmark it so the new message appears
            if (chat.deleted_for && Array.isArray(chat.deleted_for)) {
              chat.deleted_for = chat.deleted_for.filter(
                (uid) => uid.toString() !== to.toString() && uid.toString() !== from.toString()
              );
            }

            chat.messages.push(new_message);
            await chat.save({ validateModifiedOnly: true });

            const raw_saved = chat.messages[chat.messages.length - 1];
            const saved_message = raw_saved.toObject ? raw_saved.toObject() : JSON.parse(JSON.stringify(raw_saved));
            if (temp_id) {
              saved_message.temp_id = temp_id;
            }

            // Dual-write normalized message mirror for scalability & global indexing
            ChatMessage.create({
              conversationId: chat._id,
              legacyMessageId: saved_message._id ? String(saved_message._id) : undefined,
              from,
              to,
              type: saved_message.type || "Text",
              text: saved_message.text || "",
              encrypted: Boolean(saved_message.encrypted),
              expiresAt: saved_message.expiresAt || null,
              status: saved_message.status || "sent",
              createdAt: saved_message.created_at || new Date(),
            }).catch(() => {});

            const senderInfo = {
              _id: from,
              name: `${from_user?.firstName || ""} ${from_user?.lastName || ""}`.trim() || "User",
              avatar: from_user?.avatar || "",
            };

            const payload = {
              conversation_id: chat._id,
              message: saved_message,
              sender: senderInfo,
            };

            // EMIT ONCE TO SENDER AND RECIPIENT (deduped via chained rooms)
            io.to(from.toString()).to(`user_${from}`).emit("new_message", payload);
            io.to(to.toString()).to(`user_${to}`).emit("new_message", payload);

            if (typeof callback === "function") {
              callback({ status: "success", message_id: saved_message._id });
            }

            if (from) {
              User.findByIdAndUpdate(from, {
                socket_id: socket.id,
                status: "Online",
              }).catch((e) => console.error("Update sender status error:", e));
            }
          } catch (err) {
            console.error("file_message error:", err);
            if (typeof callback === "function") {
              callback({ status: "error", message: err?.message || "Media upload failed" });
            }
          }
        });

        // Delete Message (WhatsApp style: Delete for Me vs Delete for Everyone — STRICT participant auth)
        socket.on("delete_message", async (data, callback) => {
          try {
            const { conversation_id, message_id, delete_for = "me" } = data || {};
            if (!conversation_id || !message_id || !mongoose.Types.ObjectId.isValid(String(conversation_id))) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Invalid conversation_id or message_id" });
              }
              return;
            }

            const currentUserId = String(socket.user_id || "");
            if (!currentUserId) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "User not authenticated" });
              }
              return;
            }

            const chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: currentUserId });
            if (!chat) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Conversation not found or access denied" });
              }
              return;
            }

            const msgIndex = chat.messages.findIndex(
              (m) => m._id.toString() === message_id.toString()
            );
            if (msgIndex === -1) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Message not found" });
              }
              return;
            }

            const msg = chat.messages[msgIndex];

            if (delete_for === "everyone") {
              const senderId = (msg.from?._id || msg.from)?.toString();
              if (senderId !== currentUserId) {
                if (typeof callback === "function") {
                  callback({
                    status: "error",
                    message: "You can only delete your own sent messages for everyone.",
                  });
                }
                return;
              }

              msg.deleted = true;
              msg.text = "";
              msg.file = "";
              msg.reply = "";
              msg.reaction = "";
              msg.poll = undefined;
              msg.location = undefined;
              msg.song = undefined;
              chat.markModified("messages");
              await chat.save();

              let chain = null;
              for (const participantId of chat.participants) {
                const pIdStr = (participantId?._id || participantId)?.toString();
                if (pIdStr) {
                  chain = chain ? chain.to(pIdStr).to(`user_${pIdStr}`) : io.to(pIdStr).to(`user_${pIdStr}`);
                }
              }
              if (chain) {
                chain.emit("message_deleted", {
                  conversation_id,
                  message_id,
                  delete_for: "everyone",
                  deleted_by: currentUserId,
                });
              }

              if (typeof callback === "function") {
                callback({ status: "success", delete_for: "everyone" });
              }
            } else {
              if (!msg.deleted_for) msg.deleted_for = [];

              const alreadyDeleted = msg.deleted_for.some(
                (uid) => (uid?._id || uid)?.toString() === currentUserId
              );
              if (!alreadyDeleted) {
                msg.deleted_for.push(currentUserId);
              }

              const allParticipantsDeleted =
                chat.participants &&
                chat.participants.length > 0 &&
                chat.participants.every((pId) =>
                  msg.deleted_for.some(
                    (uid) => (uid?._id || uid)?.toString() === (pId?._id || pId)?.toString()
                  )
                );

              if (allParticipantsDeleted) {
                chat.messages.splice(msgIndex, 1);
              }

              chat.markModified("messages");
              await chat.save();

              io.to(currentUserId).to(`user_${currentUserId}`).emit("message_deleted", {
                conversation_id,
                message_id,
                delete_for: "me",
              });

              if (typeof callback === "function") {
                callback({ status: "success", delete_for: "me" });
              }
            }
          } catch (err) {
            console.error("delete_message error:", err);
            if (typeof callback === "function") {
              callback({ status: "error", message: "Could not delete message" });
            }
          }
        });

        // ========================================
        // DELETE CHAT (Deletes entire chat for requesting user ONLY — STRICT participant auth)
        // ========================================
        socket.on("delete_chat", async (data, callback) => {
          try {
            const { conversation_id } = data || {};
            if (!conversation_id || !mongoose.Types.ObjectId.isValid(String(conversation_id))) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Invalid conversation_id" });
              }
              return;
            }

            const currentUserId = String(socket.user_id || "");
            if (!currentUserId) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "User not authenticated" });
              }
              return;
            }

            let chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: currentUserId });
            if (!chat && mongoose.Types.ObjectId.isValid(currentUserId)) {
              chat = await OneToOneMessage.findOne({
                participants: { $size: 2, $all: [conversation_id, currentUserId] },
              });
            }
            if (!chat) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Conversation not found or access denied" });
              }
              return;
            }

            if (!chat.deleted_for) chat.deleted_for = [];
            if (!chat.deleted_for.some((uid) => (uid?._id || uid)?.toString() === currentUserId)) {
              chat.deleted_for.push(currentUserId);
            }

            if (chat.messages && Array.isArray(chat.messages)) {
              chat.messages.forEach((msg) => {
                if (!msg.deleted_for) msg.deleted_for = [];
                if (!msg.deleted_for.some((uid) => (uid?._id || uid)?.toString() === currentUserId)) {
                  msg.deleted_for.push(currentUserId);
                }
              });
            }

            const allParticipantsDeleted =
              chat.participants &&
              chat.participants.length > 0 &&
              chat.participants.every((pId) =>
                chat.deleted_for.some((uid) => (uid?._id || uid)?.toString() === (pId?._id || pId)?.toString())
              );
            if (allParticipantsDeleted) {
              chat.messages = [];
            }

            chat.markModified("messages");
            chat.markModified("deleted_for");
            await chat.save();

            const convIdStr = chat._id.toString();
            const pullIds = Array.from(new Set([convIdStr, conversation_id.toString()].filter(Boolean)));
            await User.findByIdAndUpdate(currentUserId, {
              $pull: {
                archivedChats: { $in: pullIds },
                pinnedChats: { $in: pullIds },
                mutedChats: { chatId: { $in: pullIds } },
              },
            }).catch(() => {});

            io.to(currentUserId).to(`user_${currentUserId}`).emit("chat_deleted", {
              conversation_id: convIdStr,
            });

            if (typeof callback === "function") {
              callback({ status: "success" });
            }
          } catch (err) {
            console.error("delete_chat error:", err);
            if (typeof callback === "function") {
              callback({ status: "error", message: "Could not delete chat" });
            }
          }
        });

        // ========================================
        // CLEAR CHAT (Clears messages for requesting user ONLY — STRICT participant auth)
        // ========================================
        socket.on("clear_chat", async (data, callback) => {
          try {
            const { conversation_id } = data || {};
            if (!conversation_id || !mongoose.Types.ObjectId.isValid(String(conversation_id))) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Invalid conversation_id" });
              }
              return;
            }

            const currentUserId = String(socket.user_id || "");
            if (!currentUserId) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "User not authenticated" });
              }
              return;
            }

            let chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: currentUserId });
            if (!chat && mongoose.Types.ObjectId.isValid(currentUserId)) {
              chat = await OneToOneMessage.findOne({
                participants: { $size: 2, $all: [conversation_id, currentUserId] },
              });
            }
            if (!chat) {
              if (typeof callback === "function") {
                callback({ status: "error", message: "Conversation not found or access denied" });
              }
              return;
            }

            if (chat.messages && Array.isArray(chat.messages)) {
              chat.messages.forEach((msg) => {
                if (!msg.deleted_for) msg.deleted_for = [];
                if (!msg.deleted_for.some((uid) => (uid?._id || uid)?.toString() === currentUserId)) {
                  msg.deleted_for.push(currentUserId);
                }
              });
            }

            chat.markModified("messages");
            await chat.save();

            const convIdStr = chat._id.toString();
            io.to(currentUserId).to(`user_${currentUserId}`).emit("chat_cleared", {
              conversation_id: convIdStr,
            });

            if (typeof callback === "function") {
              callback({ status: "success" });
            }
          } catch (err) {
            console.error("clear_chat error:", err);
            if (typeof callback === "function") {
              callback({ status: "error", message: "Could not clear chat" });
            }
          }
        });

        // React to Message (STRICT participant check + deduped single chained emit)
        socket.on("react_message", async (data, callback) => {
          try {
            const authUid = String(socket.user_id || "");
            const { conversation_id, message_id, reaction } = data || {};
            if (!conversation_id || !message_id || !mongoose.Types.ObjectId.isValid(String(conversation_id))) return;

            const chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: authUid });
            if (!chat) return;

            const msg = chat.messages.id(message_id);
            if (!msg) return;

            const safeReaction = String(reaction || "").slice(0, 8);
            msg.reaction = msg.reaction === safeReaction ? "" : safeReaction;
            await chat.save({ validateModifiedOnly: true });

            const payload = { conversation_id, message_id, reaction: msg.reaction };
            let chain = null;
            for (const participantId of chat.participants) {
              const pStr = (participantId?._id || participantId)?.toString();
              if (pStr) chain = chain ? chain.to(pStr).to(`user_${pStr}`) : io.to(pStr).to(`user_${pStr}`);
            }
            if (chain) {
              chain.emit("message_reacted", payload);
            }

            if (typeof callback === "function") {
              callback({ status: "success", reaction: msg.reaction });
            }
          } catch (err) {
            console.error("react_message error:", err);
          }
        });

        // Star Message (STRICT participant check + deduped emit)
        socket.on("star_message", async (data, callback) => {
          try {
            const authUid = String(socket.user_id || "");
            const { conversation_id, message_id } = data || {};
            if (!conversation_id || !message_id || !mongoose.Types.ObjectId.isValid(String(conversation_id))) return;

            const chat = await OneToOneMessage.findOne({ _id: conversation_id, participants: authUid });
            if (!chat) return;

            const msg = chat.messages.id(message_id);
            if (!msg) return;

            msg.starred = !msg.starred;
            await chat.save({ validateModifiedOnly: true });

            const payload = { conversation_id, message_id, starred: msg.starred };
            let chain = null;
            for (const participantId of chat.participants) {
              const pStr = (participantId?._id || participantId)?.toString();
              if (pStr) chain = chain ? chain.to(pStr).to(`user_${pStr}`) : io.to(pStr).to(`user_${pStr}`);
            }
            if (chain) chain.emit("message_starred", payload);

            if (typeof callback === "function") {
              callback({ status: "success", starred: msg.starred });
            }
          } catch (err) {
            console.error("star_message error:", err);
          }
        });

        // Report Message (Persisted to MongoDB MessageReport collection!)
        socket.on("report_message", async (data, callback) => {
          try {
            const authUid = String(socket.user_id || "");
            const { conversation_id, message_id, reason = "Reported by user", reported_user_id } = data || {};
            await MessageReport.create({
              reporter: authUid,
              conversationId: mongoose.Types.ObjectId.isValid(String(conversation_id || "")) ? conversation_id : null,
              messageId: String(message_id || "").slice(0, 80),
              reportedUser: mongoose.Types.ObjectId.isValid(String(reported_user_id || "")) ? reported_user_id : null,
              reason: String(reason || "Reported by user").trim().slice(0, 500),
            });
            if (typeof callback === "function") {
              callback({
                status: "success",
                message: "Report saved and queued for review. Thank you.",
              });
            }
          } catch (err) {
            console.error("report_message error:", err);
            if (typeof callback === "function") {
              callback({ status: "error", message: "Could not save report." });
            }
          }
        });

        // ========================================
        // CALL & WEBRTC EVENT HANDLERS
        // ========================================

        const emitToUser = (targetUserId, eventName, payload, excludeSocketId = null) =>
          emitToUserHelper(io, targetUserId, eventName, payload, excludeSocketId);

        const isCallParticipant = async (roomID, uidStr) => {
          if (!roomID || !uidStr || !mongoose.Types.ObjectId.isValid(roomID)) return { allowed: false, callDoc: null, callType: null };
          const [ac, vc] = await Promise.all([
            AudioCall.findById(roomID).select("_id from to participants status verdict chatLogged").lean(),
            VideoCall.findById(roomID).select("_id from to participants status verdict chatLogged").lean(),
          ]);
          const callDoc = ac || vc;
          const callType = ac ? "audio" : vc ? "video" : null;
          if (!callDoc) return { allowed: false, callDoc: null, callType: null };
          const allowed =
            String(callDoc.from) === uidStr ||
            String(callDoc.to) === uidStr ||
            (callDoc.participants || []).some((p) => String(p) === uidStr);
          return { allowed, callDoc, callType };
        };

        // Join dedicated WebRTC call signaling room (STRICT participant check!)
        socket.on("webrtc_join_room", async ({ roomID }) => {
          try {
            const uidToJoin = String(socket.user_id || "");
            if (uidToJoin && mongoose.Types.ObjectId.isValid(uidToJoin)) {
              socket.join(uidToJoin);
              socket.join(`user_${uidToJoin}`);
            }
            const cleanRoom = extractIdString(roomID);
            if (cleanRoom && uidToJoin) {
              const { allowed } = await isCallParticipant(cleanRoom, uidToJoin);
              if (allowed) {
                socket.join(`call_${cleanRoom}`);
              } else {
                console.warn(`Blocked unauthorized webrtc_join_room by ${uidToJoin} for room ${cleanRoom}`);
              }
            }
          } catch (err) {
            console.error("webrtc_join_room error:", err);
          }
        });

        const insertCallMessageToChat = async (callDoc, callType) => {
          return recordCallHistoryToChat({ io, callDoc, callType });
        };

        /**
         * Atomically transition a call to Ended without overwriting an existing Accepted/final verdict.
         */
        const finalizeCallAtomic = async (CallModel, roomID, fallbackVerdict) => {
          if (!roomID || !mongoose.Types.ObjectId.isValid(roomID)) return null;
          const nowTs = Date.now();

          // 1. Preserve Accepted verdict if the call was already answered
          let updated = await CallModel.findOneAndUpdate(
            { _id: roomID, status: { $ne: "Ended" }, verdict: "Accepted" },
            { $set: { status: "Ended", endedAt: nowTs } },
            { new: true }
          ).lean();
          if (updated) return updated;

          // 2. Preserve any already-recorded terminal verdict
          updated = await CallModel.findOneAndUpdate(
            {
              _id: roomID,
              status: { $ne: "Ended" },
              verdict: { $in: ["Denied", "Missed", "Busy"] },
            },
            { $set: { status: "Ended", endedAt: nowTs } },
            { new: true }
          ).lean();
          if (updated) return updated;

          // 3. Otherwise apply fallback verdict atomically
          updated = await CallModel.findOneAndUpdate(
            { _id: roomID, status: { $ne: "Ended" } },
            {
              $set: {
                verdict: fallbackVerdict || "Denied",
                status: "Ended",
                endedAt: nowTs,
              },
            },
            { new: true }
          ).lean();
          if (updated) return updated;

          // 4. Already Ended (e.g. concurrent event won) — return it so chatLogged can still be ensured
          return CallModel.findById(roomID).lean();
        };

        // Relay WebRTC SDP Offer / Answer / ICE Candidate / Media State (STRICT participant check!)
        socket.on("webrtc_signal", async (data) => {
          try {
            const authUid = String(socket.user_id || "");
            const cleanRoom = extractIdString(data?.roomID);
            const targetId = extractIdString(data?.to);
            if (!authUid || !cleanRoom) return;

            const check = await isCallParticipant(cleanRoom, authUid);
            if (!check.allowed) return;
            const callDoc = check.callDoc;

            const payload = { ...data, roomID: cleanRoom, from: authUid };
            socket.to(`call_${cleanRoom}`).emit("webrtc_signal", payload);

            const peerIds = new Set((callDoc.participants || []).map((p) => String(p)));
            if (callDoc.from) peerIds.add(String(callDoc.from));
            if (callDoc.to) peerIds.add(String(callDoc.to));
            if (targetId && peerIds.has(targetId) && targetId !== authUid) {
              await emitToUser(targetId, "webrtc_signal", payload, socket.id);
            }
          } catch (err) {
            console.error("webrtc_signal error:", err);
          }
        });

        // Relay explicit call ended event (STRICT participant check!)
        socket.on("webrtc_call_ended", async (data) => {
          try {
            const authUid = String(socket.user_id || "");
            const { callType, cancelledByCaller } = data || {};
            const roomID = extractIdString(data?.roomID || data?.call_id);
            if (!authUid || !roomID || !mongoose.Types.ObjectId.isValid(roomID)) return;

            const check = await isCallParticipant(roomID, authUid);
            if (!check.allowed) return;

            const resolvedType = check.callType || (callType === "video" ? "video" : "audio");
            const existing = check.callDoc;
            if (existing && (!existing.chatLogged || existing.status !== "Ended")) {
              const TargetModel = resolvedType === "video" ? VideoCall : AudioCall;
              const endedDoc = await finalizeCallAtomic(
                TargetModel,
                roomID,
                cancelledByCaller ? "Missed" : "Denied"
              );
              if (endedDoc && !endedDoc.chatLogged) {
                await insertCallMessageToChat(endedDoc, resolvedType);
              }
            }

            const safeEndPayload = { ...data, roomID, call_id: roomID, from: authUid };
            socket.to(`call_${roomID}`).emit("webrtc_call_ended", safeEndPayload);
            for (const p of existing?.participants || []) {
              const pStr = String(p);
              if (pStr !== authUid) {
                await emitToUser(pStr, "webrtc_call_ended", safeEndPayload, socket.id);
              }
            }
          } catch (err) {
            console.error("webrtc_call_ended error:", err);
          }
        });

        const handleStartCallSocket = async (callType, data) => {
          const isVideo = callType === "video";
          const CallModel = isVideo ? VideoCall : AudioCall;
          const busyEvent = isVideo ? "user_is_busy_video_call" : "user_is_busy_audio_call";

          const from = String(socket.user_id || "");
          const roomID = extractIdString(data?.roomID || data?.call_id);
          const toCandidate = data?.to;

          if (!from || (!toCandidate && !roomID)) return;

          let existingCall = null;
          if (roomID && mongoose.Types.ObjectId.isValid(roomID)) {
            existingCall = await CallModel.findById(roomID).lean();
            if (existingCall) {
              const isPart =
                String(existingCall.from) === from ||
                String(existingCall.to) === from ||
                (existingCall.participants || []).some((p) => String(p) === from);
              if (!isPart || existingCall.status === "Ended") {
                return;
              }
            }
            socket.join(`call_${roomID}`);
          }

          const [from_user, resolved] = await Promise.all([
            User.findById(from)
              .select("_id firstName lastName avatar socket_id status blocked_users")
              .lean(),
            resolveCallRecipient(from, toCandidate, existingCall),
          ]);

          const { targetTo, toUser: to_user } = resolved;
          if (!from_user || !to_user || !targetTo || targetTo === from) {
            return;
          }

          if (hasBlockBetweenUsers(to_user, from_user)) {
            socket.emit(busyEvent, { ...data });
            return;
          }

          await dispatchIncomingCallNotification({
            io,
            callType,
            roomID: roomID || existingCall?._id?.toString(),
            fromUserId: from,
            toUserId: targetTo,
            fromUser: from_user,
            toUser: to_user,
            excludeSocketId: socket.id,
          });
        };

        const handleCallAcceptedSocket = async (callType, data) => {
          const isVideo = callType === "video";
          const CallModel = isVideo ? VideoCall : AudioCall;
          const acceptedEvent = isVideo ? "video_call_accepted" : "audio_call_accepted";
          const deniedEvent = isVideo ? "video_call_denied" : "audio_call_denied";

          const roomID = extractIdString(data?.call_id || data?.roomID);
          const currentUid = String(socket.user_id || "");
          if (!roomID || !mongoose.Types.ObjectId.isValid(roomID) || !currentUid) return;

          const existingCheck = await CallModel.findById(roomID).lean();
          if (!existingCheck) return;
          const isPart =
            String(existingCheck.from) === currentUid ||
            String(existingCheck.to) === currentUid ||
            (existingCheck.participants || []).some((p) => String(p) === currentUid);
          if (!isPart) return;

          socket.join(`call_${roomID}`);

          let callDoc = existingCheck;
          if (!data?.webrtc_signal) {
            if (existingCheck.status === "Ended" && existingCheck.verdict !== "Accepted") {
              socket.emit(deniedEvent, { roomID, call_id: roomID });
              return;
            }
            callDoc = await CallModel.findByIdAndUpdate(
              roomID,
              {
                verdict: "Accepted",
                status: "Ongoing",
                acceptedAt: existingCheck.acceptedAt || Date.now(),
              },
              { new: true }
            ).lean();
          }

          let targetId = extractIdString(data?.streamID || data?.to || data?.from_user?._id);
          if (!targetId && callDoc && Array.isArray(callDoc.participants)) {
            const other = callDoc.participants.find(
              (p) => p && p.toString() !== currentUid
            );
            if (other) targetId = other.toString();
          }

          if (roomID) {
            socket.to(`call_${roomID}`).emit(acceptedEvent, data);
          }
          if (targetId && targetId !== currentUid) {
            await emitToUser(targetId, acceptedEvent, data, socket.id);
          }
        };

        const handleCallDeniedSocket = async (callType, data) => {
          const isVideo = callType === "video";
          const CallModel = isVideo ? VideoCall : AudioCall;
          const deniedEvent = isVideo ? "video_call_denied" : "audio_call_denied";

          const authUid = String(socket.user_id || "");
          const roomID = extractIdString(data?.call_id || data?.roomID);
          if (!authUid || !roomID || !mongoose.Types.ObjectId.isValid(roomID)) return;

          const existingCheck = await CallModel.findById(roomID).select("from to participants").lean();
          if (!existingCheck) return;
          const isPart =
            String(existingCheck.from) === authUid ||
            String(existingCheck.to) === authUid ||
            (existingCheck.participants || []).some((p) => String(p) === authUid);
          if (!isPart) return;

          const call = await finalizeCallAtomic(
            CallModel,
            roomID,
            data?.cancelledByCaller ? "Missed" : "Denied"
          );

          socket.to(`call_${roomID}`).emit(deniedEvent, { ...data, roomID, call_id: roomID, from: authUid });

          if (call && !call.chatLogged) {
            await insertCallMessageToChat(call, callType);
          }

          const targetIds = new Set();
          if (call && Array.isArray(call.participants)) {
            call.participants.forEach((p) => {
              if (p) targetIds.add(p.toString());
            });
          } else {
            const fallbackId = extractIdString(
              data?.streamID || data?.to || data?.from_user?._id || data?.from
            );
            if (fallbackId) targetIds.add(fallbackId);
          }

          for (const pid of targetIds) {
            await emitToUser(pid, deniedEvent, data, socket.id);
          }
        };

        const handleCallMissedSocket = async (callType, data) => {
          const isVideo = callType === "video";
          const CallModel = isVideo ? VideoCall : AudioCall;
          const missedEvent = isVideo ? "video_call_missed" : "audio_call_missed";

          const authUid = String(socket.user_id || "");
          const roomID = extractIdString(data?.call_id || data?.roomID);
          if (!authUid || !roomID || !mongoose.Types.ObjectId.isValid(roomID)) return;

          const existingCheck = await CallModel.findById(roomID).select("from to participants").lean();
          if (!existingCheck) return;
          const isPart =
            String(existingCheck.from) === authUid ||
            String(existingCheck.to) === authUid ||
            (existingCheck.participants || []).some((p) => String(p) === authUid);
          if (!isPart) return;

          socket.to(`call_${roomID}`).emit(missedEvent, data);
          const peerIds = new Set((existingCheck.participants || []).map((p) => String(p)));
          if (existingCheck.to) peerIds.add(String(existingCheck.to));
          if (existingCheck.from) peerIds.add(String(existingCheck.from));
          for (const pid of peerIds) {
            if (pid !== authUid) await emitToUser(pid, missedEvent, data, socket.id);
          }
          const call = await finalizeCallAtomic(CallModel, roomID, "Missed");
          if (call && !call.chatLogged) {
            await insertCallMessageToChat(call, callType);
          }
        };

        const handleCallBusySocket = async (callType, data) => {
          const isVideo = callType === "video";
          const CallModel = isVideo ? VideoCall : AudioCall;
          const deniedEvent = isVideo ? "video_call_denied" : "audio_call_denied";

          const currentUid = String(socket.user_id || "");
          const callDetails = data?.call || data;
          const roomID = extractIdString(callDetails?.roomID || callDetails?.call_id);
          if (!currentUid || !roomID || !mongoose.Types.ObjectId.isValid(roomID)) return;

          const existingCheck = await CallModel.findById(roomID).select("from to participants").lean();
          if (!existingCheck) return;
          const isPart =
            String(existingCheck.from) === currentUid ||
            String(existingCheck.to) === currentUid ||
            (existingCheck.participants || []).some((p) => String(p) === currentUid);
          if (!isPart) return;

          const call = await finalizeCallAtomic(CallModel, roomID, "Busy");

          if (call && !call.chatLogged) {
            await insertCallMessageToChat(call, callType);
          }

          let callerId = call?.from?.toString() || "";
          if (!callerId) {
            const rawFrom = extractIdString(callDetails?.from);
            const rawTo = extractIdString(callDetails?.to);
            callerId = extractIdString(
              callDetails?.streamID ||
                callDetails?.from_user?._id ||
                (rawFrom && currentUid && rawFrom === currentUid ? rawTo : rawFrom)
            );
          }

          if (callerId && callerId !== currentUid) {
            await emitToUser(
              callerId,
              deniedEvent,
              {
                ...callDetails,
                ...(roomID ? { roomID, call_id: roomID } : {}),
                busy: true,
              },
              socket.id
            );
          }
        };

        // Start Audio / Video Call
        socket.on("start_audio_call", (data) =>
          handleStartCallSocket("audio", data).catch((err) =>
            console.error("start_audio_call error:", err)
          )
        );
        socket.on("start_video_call", (data) =>
          handleStartCallSocket("video", data).catch((err) =>
            console.error("start_video_call error:", err)
          )
        );

        // Audio / Video Call Accepted
        socket.on("audio_call_accepted", (data) =>
          handleCallAcceptedSocket("audio", data).catch((err) =>
            console.error("audio_call_accepted error:", err)
          )
        );
        socket.on("video_call_accepted", (data) =>
          handleCallAcceptedSocket("video", data).catch((err) =>
            console.error("video_call_accepted error:", err)
          )
        );

        // Audio / Video Call Denied / Ended
        socket.on("audio_call_denied", (data) =>
          handleCallDeniedSocket("audio", data).catch((err) =>
            console.error("audio_call_denied error:", err)
          )
        );
        socket.on("video_call_denied", (data) =>
          handleCallDeniedSocket("video", data).catch((err) =>
            console.error("video_call_denied error:", err)
          )
        );

        // Audio / Video Call Not Picked / Missed
        socket.on("audio_call_not_picked", (data) =>
          handleCallMissedSocket("audio", data).catch((err) =>
            console.error("audio_call_not_picked error:", err)
          )
        );
        socket.on("video_call_not_picked", (data) =>
          handleCallMissedSocket("video", data).catch((err) =>
            console.error("video_call_not_picked error:", err)
          )
        );

        // User Busy
        socket.on("user_is_busy_audio_call", (data) =>
          handleCallBusySocket("audio", data).catch((err) =>
            console.error("user_is_busy_audio_call error:", err)
          )
        );
        socket.on("user_is_busy_video_call", (data) =>
          handleCallBusySocket("video", data).catch((err) =>
            console.error("user_is_busy_video_call error:", err)
          )
        );

        socket.on("end", async () => {
          try {
            // SECURITY: strictly use authenticated socket.user_id (never disconnect/offline another user!)
            const uid = String(socket.user_id || "");
            if (uid && mongoose.Types.ObjectId.isValid(uid)) {
              await User.findByIdAndUpdate(uid, {
                status: "Offline",
                lastSeen: new Date(),
                $unset: {
                  socket_id: 1,
                },
              });
              broadcastUserStatus(uid, "Offline");
            }

            console.log("Closing connection for user:", uid);
            socket.disconnect(true);
          } catch (err) {
            console.error("end error:", err);
          }
        });
      } catch (err) {
        console.error("Socket connection error:", err);
      }
    });
  } catch (err) {
    console.error("❌ MONGODB CONNECTION FAILED");

    console.error("Name:", err.name);
    console.error("Message:", err.message);
    console.error("Code:", err.code);
    console.error("Syscall:", err.syscall);
    console.error("Hostname:", err.hostname);

    process.exit(1);
  }
}

startServer();
