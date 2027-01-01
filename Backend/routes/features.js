const router = require("express").Router();
const authController = require("../controllers/auth");
const features = require("../controllers/features");

// Public/read-safe or protected routes
router.get("/storage-status", authController.protect, features.getStorageStatus);
router.get("/moderation/status", authController.protect, features.getModerationStatus);

// Privacy (server-enforced)
router.get("/privacy", authController.protect, features.getPrivacy);
router.patch("/privacy", authController.protect, features.updatePrivacy);

// Security, 2FA PIN, Session Revocation, Locked Chats
router.get("/security", authController.protect, features.getSecurity);
router.patch("/security", authController.protect, features.updateSecurity);
router.post("/security/2fa/set", authController.protect, features.setTwoStepPin);
router.post("/security/2fa/verify", authController.protect, features.verifyTwoStepPin);
router.post("/security/2fa/disable", authController.protect, features.disableTwoStepPin);
router.post("/security/sessions/revoke-others", authController.protect, features.revokeOtherSessions);
router.get("/security/locked-chats", authController.protect, features.getLockedChats);
router.post("/security/locked-chats/toggle", authController.protect, features.toggleLockedChat);

// E2EE Public Key Directory (multi-device)
router.post("/e2ee/public-key", authController.protect, features.publishPublicKey);
router.get("/e2ee/public-key/:userId", authController.protect, features.getPublicKey);
router.delete("/e2ee/devices/:deviceId", authController.protect, features.revokeE2EEDevice);

// Real Account Data Export & Deletion
router.get("/account/export", authController.protect, features.exportAccountData);
router.delete("/account/delete", authController.protect, features.deleteAccount);

// Full Group Management & Messaging
router.get("/groups/:id", authController.protect, features.getGroupDetails);
router.patch("/groups/:id", authController.protect, features.updateGroupInfo);
router.post("/groups/:id/members", authController.protect, features.addGroupMembers);
router.delete("/groups/:id/members/:memberId", authController.protect, features.removeGroupMember);
router.post("/groups/:id/admins/:memberId", authController.protect, features.promoteGroupAdmin);
router.delete("/groups/:id/admins/:memberId", authController.protect, features.demoteGroupAdmin);
router.post("/groups/:id/invite-code", authController.protect, features.generateGroupInviteCode);
router.post("/groups/join/:inviteCode", authController.protect, features.joinGroupByInvite);
router.get("/groups/:id/messages", authController.protect, features.getGroupMessages);
router.post("/groups/:id/messages", authController.protect, features.sendGroupMessage);
router.post("/groups/:id/polls/:msgId/vote", authController.protect, features.voteGroupPoll);

// Global Search
router.get("/search", authController.protect, features.globalSearch);

// Time Chat (Scheduled Messages)
router.get("/scheduled", authController.protect, features.getScheduledMessages);
router.post("/scheduled", authController.protect, features.createScheduledMessage);
router.patch("/scheduled/:id", authController.protect, features.updateScheduledMessage);
router.post("/scheduled/:id/send-now", authController.protect, features.sendScheduledMessageNow);
router.delete("/scheduled/:id", authController.protect, features.deleteScheduledMessage);

// Mood Notes (24h bubbles)
router.get("/notes", authController.protect, features.getMoodNotes);
router.post("/notes", authController.protect, features.upsertMoodNote);
router.delete("/notes", authController.protect, features.deleteMoodNote);

// Status 2.0 (Reactions, Highlights, Privacy)
router.post("/status/:id/react", authController.protect, features.reactToStatus);
router.post("/status/:id/highlight", authController.protect, features.toggleStatusHighlight);
router.get("/status/highlights/:userId", authController.protect, features.getHighlights);
router.patch("/status/privacy", authController.protect, features.updateStatusPrivacy);

// Call Links
router.get("/call-links", authController.protect, features.getCallLinks);
router.post("/call-links", authController.protect, features.createCallLink);
router.get("/call-links/:code", authController.protect, features.getCallLinkByCode);
router.post("/call-links/:code/join", authController.protect, features.joinCallLink);
router.post("/call-links/:code/leave", authController.protect, features.leaveCallLink);
router.delete("/call-links/:id", authController.protect, features.revokeCallLink);

// Custom Stickers
router.get("/stickers", authController.protect, features.getStickers);
router.post("/stickers", authController.protect, features.createSticker);
router.delete("/stickers/:id", authController.protect, features.deleteSticker);

// Pinned & Retention for 1:1 conversations
router.get("/conversations/:id/pinned", authController.protect, features.getPinnedMessages);
router.post("/conversations/:id/retention", authController.protect, features.setConversationRetention);

// AI Helpers (Smart Replies, Summary, Translation)
router.post("/ai/smart-replies", authController.protect, features.getSmartReplies);
router.post("/ai/summarize", authController.protect, features.summarizeChat);
router.post("/ai/translate", authController.protect, features.translateMessage);

module.exports = router;
