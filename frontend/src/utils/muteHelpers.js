/**
 * Mute Notifications Utility (MongoDB-backed via chatStatesStore)
 * Manages muted conversations per WhatsApp specifications:
 * - 8 Hours
 * - 1 Week
 * - Always
 */

import { isChatMuted, muteChat, unmuteChat } from "./chatStatesStore";

export const isConversationMuted = (conversationId) => isChatMuted(conversationId);

export const muteConversation = (conversationId, duration = "always") =>
  muteChat(conversationId, duration);

export const unmuteConversation = (conversationId) => unmuteChat(conversationId);
