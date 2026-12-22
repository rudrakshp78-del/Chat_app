import axios from "./axios";

const getAuthConfig = () => {
  const token =
    typeof window !== "undefined" ? window.localStorage.getItem("token") : "";
  return {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  };
};

export const featuresApi = {
  // Storage
  getStorageStatus: () => axios.get("/features/storage-status", getAuthConfig()),

  // Privacy
  getPrivacy: () => axios.get("/features/privacy", getAuthConfig()),
  updatePrivacy: (payload) => axios.patch("/features/privacy", payload, getAuthConfig()),

  // Security & 2FA & Sessions & Chat Lock
  getSecurity: () => axios.get("/features/security", getAuthConfig()),
  updateSecurity: (payload) => axios.patch("/features/security", payload, getAuthConfig()),
  setTwoStepPin: (pin, currentPin) =>
    axios.post("/features/security/2fa/set", { pin, ...(currentPin ? { currentPin } : {}) }, getAuthConfig()),
  verifyTwoStepPin: (pin) => axios.post("/features/security/2fa/verify", { pin }, getAuthConfig()),
  disableTwoStepPin: ({ currentPin, password } = {}) =>
    axios.post(
      "/features/security/2fa/disable",
      { ...(currentPin ? { currentPin } : {}), ...(password ? { password } : {}) },
      getAuthConfig()
    ),
  revokeOtherSessions: (deviceName) =>
    axios.post("/features/security/sessions/revoke-others", { deviceName }, getAuthConfig()),
  getLockedChats: () => axios.get("/features/security/locked-chats", getAuthConfig()),
  toggleLockedChat: (chatId) =>
    axios.post("/features/security/locked-chats/toggle", { chatId }, getAuthConfig()),

  // E2EE (multi-device public key directory)
  publishPublicKey: (publicKey, deviceId, deviceName) =>
    axios.post(
      "/features/e2ee/public-key",
      { publicKey, ...(deviceId ? { deviceId } : {}), ...(deviceName ? { deviceName } : {}) },
      getAuthConfig()
    ),
  getPublicKey: (userId) => axios.get(`/features/e2ee/public-key/${userId}`, getAuthConfig()),
  revokeE2EEDevice: (deviceId) =>
    axios.delete(`/features/e2ee/devices/${encodeURIComponent(deviceId)}`, getAuthConfig()),

  // Account export & delete
  exportAccountData: () => axios.get("/features/account/export", getAuthConfig()),
  deleteAccount: (confirmation, password) =>
    axios.delete("/features/account/delete", {
      ...getAuthConfig(),
      data: { confirmation, password },
    }),

  // Groups
  getGroupDetails: (id) => axios.get(`/features/groups/${id}`, getAuthConfig()),
  updateGroupInfo: (id, payload) => axios.patch(`/features/groups/${id}`, payload, getAuthConfig()),
  addGroupMembers: (id, memberIds) =>
    axios.post(`/features/groups/${id}/members`, { memberIds }, getAuthConfig()),
  removeGroupMember: (id, memberId) =>
    axios.delete(`/features/groups/${id}/members/${memberId}`, getAuthConfig()),
  promoteAdmin: (id, memberId) =>
    axios.post(`/features/groups/${id}/admins/${memberId}`, {}, getAuthConfig()),
  demoteAdmin: (id, memberId) =>
    axios.delete(`/features/groups/${id}/admins/${memberId}`, getAuthConfig()),
  generateInviteCode: (id) =>
    axios.post(`/features/groups/${id}/invite-code`, {}, getAuthConfig()),
  joinGroupByInvite: (inviteCode) =>
    axios.post(`/features/groups/join/${inviteCode}`, {}, getAuthConfig()),
  getGroupMessages: (id, before) =>
    axios.get(`/features/groups/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ""}`, getAuthConfig()),
  sendGroupMessage: (id, payload) =>
    axios.post(`/features/groups/${id}/messages`, payload, getAuthConfig()),
  voteGroupPoll: (id, msgId, optionIndex) =>
    axios.post(`/features/groups/${id}/polls/${msgId}/vote`, { optionIndex }, getAuthConfig()),

  // Global Search
  globalSearch: (q) =>
    axios.get(`/features/search?q=${encodeURIComponent(q)}`, getAuthConfig()),

  // Time Chat (Scheduled Messages)
  getScheduled: () => axios.get("/features/scheduled", getAuthConfig()),
  createScheduled: (payload) => axios.post("/features/scheduled", payload, getAuthConfig()),
  updateScheduled: (id, payload) =>
    axios.patch(`/features/scheduled/${id}`, payload, getAuthConfig()),
  sendScheduledNow: (id) =>
    axios.post(`/features/scheduled/${id}/send-now`, {}, getAuthConfig()),
  cancelScheduled: (id) => axios.delete(`/features/scheduled/${id}`, getAuthConfig()),

  // Mood Notes
  getNotes: () => axios.get("/features/notes", getAuthConfig()),
  saveNote: (payload) => axios.post("/features/notes", payload, getAuthConfig()),
  deleteNote: () => axios.delete("/features/notes", getAuthConfig()),

  // Status 2.0
  reactToStatus: (id, emoji) =>
    axios.post(`/features/status/${id}/react`, { emoji }, getAuthConfig()),
  toggleStatusHighlight: (id, title) =>
    axios.post(`/features/status/${id}/highlight`, { title }, getAuthConfig()),
  getHighlights: (userId = "me") =>
    axios.get(`/features/status/highlights/${userId}`, getAuthConfig()),
  updateStatusPrivacy: (payload) =>
    axios.patch("/features/status/privacy", payload, getAuthConfig()),

  // Call Links
  getCallLinks: () => axios.get("/features/call-links", getAuthConfig()),
  createCallLink: (payload) => axios.post("/features/call-links", payload, getAuthConfig()),
  getCallLinkByCode: (code) => axios.get(`/features/call-links/${code}`, getAuthConfig()),
  joinCallLink: (code) => axios.post(`/features/call-links/${code}/join`, {}, getAuthConfig()),
  revokeCallLink: (id) => axios.delete(`/features/call-links/${id}`, getAuthConfig()),

  // Stickers
  getStickers: () => axios.get("/features/stickers", getAuthConfig()),
  createSticker: (payload) => axios.post("/features/stickers", payload, getAuthConfig()),
  deleteSticker: (id) => axios.delete(`/features/stickers/${id}`, getAuthConfig()),

  // Conversation Pinned & Retention
  getPinnedMessages: (convId) =>
    axios.get(`/features/conversations/${convId}/pinned`, getAuthConfig()),
  setConversationRetention: (convId, timer) =>
    axios.post(`/features/conversations/${convId}/retention`, { timer }, getAuthConfig()),

  // AI Helpers
  getSmartReplies: (lastMessage, tone = "friendly") =>
    axios.post("/features/ai/smart-replies", { lastMessage, tone }, getAuthConfig()),
  summarizeChat: (messages) =>
    axios.post("/features/ai/summarize", { messages }, getAuthConfig()),
  translateMessage: (text, targetLang) =>
    axios.post("/features/ai/translate", { text, targetLang }, getAuthConfig()),
};

export default featuresApi;
