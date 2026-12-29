const router = require("express").Router();

const authController = require("../controllers/auth");
const userController = require("../controllers/user");
const devicePairController = require("../controllers/devicePair");

router.patch(
  "/update-me",
  authController.protect,
  userController.updateMe
);

router.get(
  "/get-users",
  authController.protect,
  userController.getUsers
);

router.get(
  "/get-all-verified-users",
  authController.protect,
  userController.getAllVerifiedUsers
);

router.get(
  "/get-friends",
  authController.protect,
  userController.getfriends
);

router.get(
  "/get-requests",
  authController.protect,
  userController.getRequests
);

router.get(
  "/get-me",
  authController.protect,
  authController.getMe
);

router.get(
  "/get-direct-conversations",
  authController.protect,
  userController.getDirectConversations
);

// Call routes
router.post(
  "/start-audio-call",
  authController.protect,
  userController.startAudioCall
);

router.post(
  "/start-video-call",
  authController.protect,
  userController.startVideoCall
);

router.post(
  "/generate-zego-token",
  authController.protect,
  userController.generateZegoToken
);

router.get(
  "/turn-credentials",
  authController.protect,
  userController.getTurnCredentials
);

router.get(
  "/get-call-logs",
  authController.protect,
  userController.getCallLogs
);

router.get(
  "/chat-call-history/:id",
  authController.protect,
  userController.getChatCallHistory
);

router.post(
  "/decline-call",
  authController.protect,
  userController.declineCall
);

// Friendship & Privacy Management routes
router.post(
  "/block-user",
  authController.protect,
  userController.blockUser
);

router.post(
  "/unblock-user",
  authController.protect,
  userController.unblockUser
);

router.post(
  "/remove-friend",
  authController.protect,
  userController.removeFriend
);

router.post(
  "/reject-request",
  authController.protect,
  userController.rejectFriendRequest
);

router.post(
  "/cancel-request",
  authController.protect,
  userController.cancelFriendRequest
);

// Linked Devices routes (WhatsApp Web style)
router.get(
  "/linked-devices",
  authController.protect,
  devicePairController.getLinkedDevices
);

router.delete(
  "/linked-devices/:deviceId",
  authController.protect,
  devicePairController.removeLinkedDevice
);

// Chat States (Archived, Pinned, Muted) persisted in MongoDB
router.get(
  "/chat-states",
  authController.protect,
  userController.getChatStates
);

router.post(
  "/chat-states/archive",
  authController.protect,
  userController.toggleArchiveChat
);

router.post(
  "/chat-states/pin",
  authController.protect,
  userController.togglePinChat
);

router.post(
  "/chat-states/mute",
  authController.protect,
  userController.updateMuteChat
);

// Groups persisted in MongoDB
router.get(
  "/groups",
  authController.protect,
  userController.getGroups
);

router.post(
  "/groups",
  authController.protect,
  userController.createGroup
);

router.delete(
  "/groups/:id",
  authController.protect,
  userController.deleteGroup
);

// Audience Profiles (optional per-group profile customization: Family / Friends / Boss-Teacher / Custom)
router.get(
  "/audience-profiles",
  authController.protect,
  userController.getAudienceProfiles
);

router.patch(
  "/audience-profiles/toggle",
  authController.protect,
  userController.toggleAudienceProfiles
);

router.post(
  "/audience-profiles/assign",
  authController.protect,
  userController.assignContactToAudienceCircle
);

router.put(
  "/audience-profiles/:key",
  authController.protect,
  userController.upsertAudienceProfileCircle
);

router.delete(
  "/audience-profiles/:key",
  authController.protect,
  userController.deleteAudienceProfileCircle
);

module.exports = router;
