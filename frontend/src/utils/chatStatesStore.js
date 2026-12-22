import axios from "./axios";

const state = {
  archivedChats: new Set(),
  pinnedChats: new Set(),
  mutedChats: new Map(), // chatId -> { chatId, mutedUntil, duration, label, mutedAt }
  groups: [],
  loadedStates: false,
  loadedGroups: false,
};

let pendingStatesPromise = null;
let pendingGroupsPromise = null;

const emitEvent = (name, detail) => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
};

export function hydrateChatStates(payload) {
  if (!payload || typeof payload !== "object") return;
  state.loadedStates = true;

  if (Array.isArray(payload.archivedChats)) {
    state.archivedChats = new Set(payload.archivedChats.map(String));
    emitEvent("archived_chats_updated", {
      archivedChats: Array.from(state.archivedChats),
    });
  }

  if (Array.isArray(payload.pinnedChats)) {
    state.pinnedChats = new Set(payload.pinnedChats.map(String));
    emitEvent("friendship_updated", {
      pinnedChats: Array.from(state.pinnedChats),
    });
  }

  if (Array.isArray(payload.mutedChats)) {
    const nextMap = new Map();
    const now = Date.now();
    payload.mutedChats.forEach((entry) => {
      if (!entry || !entry.chatId) return;
      if (typeof entry.mutedUntil === "number" && entry.mutedUntil <= now) return;
      const key = String(entry.chatId);
      nextMap.set(key, { ...entry, chatId: key });
    });
    state.mutedChats = nextMap;
    emitEvent("conversation_mute_changed", { bulk: true });
  }
}

export function clearMongoChatStores() {
  state.archivedChats = new Set();
  state.pinnedChats = new Set();
  state.mutedChats = new Map();
  state.groups = [];
  state.loadedStates = false;
  state.loadedGroups = false;
  pendingStatesPromise = null;
  pendingGroupsPromise = null;
  emitEvent("archived_chats_updated", { archivedChats: [] });
  emitEvent("friendship_updated", { pinnedChats: [] });
  emitEvent("conversation_mute_changed", { bulk: true });
  emitEvent("groups_updated", { groups: [] });
}

export async function fetchChatStatesFromServer() {
  if (pendingStatesPromise) return pendingStatesPromise;
  pendingStatesPromise = axios
    .get("/user/chat-states")
    .then((res) => {
      if (res?.data?.data) {
        hydrateChatStates(res.data.data);
      }
      return res?.data?.data || null;
    })
    .catch((err) => {
      console.warn("fetchChatStatesFromServer warning:", err?.message || err);
      return null;
    })
    .finally(() => {
      pendingStatesPromise = null;
    });
  return pendingStatesPromise;
}

// ---------------- ARCHIVED CHATS ----------------

export function getArchivedChatIds() {
  return Array.from(state.archivedChats);
}

export function isChatArchived(chatId) {
  if (!chatId) return false;
  return state.archivedChats.has(String(chatId));
}

export function toggleChatArchived(chatId) {
  if (!chatId) return false;
  const key = String(chatId);
  const nextArchived = !state.archivedChats.has(key);

  if (nextArchived) {
    state.archivedChats.add(key);
  } else {
    state.archivedChats.delete(key);
  }
  emitEvent("archived_chats_updated", {
    conversation_id: key,
    archived: nextArchived,
    archivedChats: getArchivedChatIds(),
  });

  axios
    .post("/user/chat-states/archive", { chatId: key, archived: nextArchived })
    .then((res) => {
      if (res?.data?.data) {
        hydrateChatStates(res.data.data);
      }
    })
    .catch((err) => {
      console.error("Failed to persist archive state in MongoDB:", err);
      if (nextArchived) {
        state.archivedChats.delete(key);
      } else {
        state.archivedChats.add(key);
      }
      emitEvent("archived_chats_updated", { archivedChats: getArchivedChatIds() });
    });

  return nextArchived;
}

// ---------------- PINNED CHATS / FRIENDS ----------------

export function isChatPinned(chatId) {
  if (!chatId) return false;
  return state.pinnedChats.has(String(chatId));
}

export function toggleChatPinned(chatId) {
  if (!chatId) return false;
  const key = String(chatId);
  const nextPinned = !state.pinnedChats.has(key);

  if (nextPinned) {
    state.pinnedChats.add(key);
  } else {
    state.pinnedChats.delete(key);
  }
  emitEvent("friendship_updated", { conversation_id: key, pinned: nextPinned });

  axios
    .post("/user/chat-states/pin", { chatId: key, pinned: nextPinned })
    .then((res) => {
      if (res?.data?.data) {
        hydrateChatStates(res.data.data);
      }
    })
    .catch((err) => {
      console.error("Failed to persist pin state in MongoDB:", err);
      if (nextPinned) {
        state.pinnedChats.delete(key);
      } else {
        state.pinnedChats.add(key);
      }
      emitEvent("friendship_updated", { conversation_id: key, pinned: !nextPinned });
    });

  return nextPinned;
}

// ---------------- MUTED CHATS ----------------

export function isChatMuted(chatId) {
  if (!chatId) return false;
  const key = String(chatId);
  const entry = state.mutedChats.get(key);
  if (!entry) return false;

  if (entry.mutedUntil === "always") return true;
  if (typeof entry.mutedUntil === "number") {
    if (Date.now() < entry.mutedUntil) {
      return true;
    }
    state.mutedChats.delete(key);
    axios
      .post("/user/chat-states/mute", { chatId: key, muted: false })
      .catch(() => {});
    return false;
  }
  return false;
}

export function muteChat(chatId, duration = "always") {
  if (!chatId) return;
  const key = String(chatId);
  let mutedUntil = "always";
  let label = "Always";

  if (duration === "8_hours") {
    mutedUntil = Date.now() + 8 * 60 * 60 * 1000;
    label = "8 Hours";
  } else if (duration === "1_week") {
    mutedUntil = Date.now() + 7 * 24 * 60 * 60 * 1000;
    label = "1 Week";
  }

  state.mutedChats.set(key, {
    chatId: key,
    mutedUntil,
    duration,
    label,
    mutedAt: Date.now(),
  });
  emitEvent("conversation_mute_changed", { conversation_id: key, isMuted: true });

  axios
    .post("/user/chat-states/mute", { chatId: key, muted: true, duration })
    .then((res) => {
      if (res?.data?.data) {
        hydrateChatStates(res.data.data);
      }
    })
    .catch((err) => {
      console.error("Failed to persist mute state in MongoDB:", err);
    });
}

export function unmuteChat(chatId) {
  if (!chatId) return;
  const key = String(chatId);
  state.mutedChats.delete(key);
  emitEvent("conversation_mute_changed", { conversation_id: key, isMuted: false });

  axios
    .post("/user/chat-states/mute", { chatId: key, muted: false })
    .then((res) => {
      if (res?.data?.data) {
        hydrateChatStates(res.data.data);
      }
    })
    .catch((err) => {
      console.error("Failed to persist unmute state in MongoDB:", err);
    });
}

// ---------------- GROUPS ----------------

export function getGroupsSnapshot() {
  return state.groups;
}

export function hasGroupId(groupId) {
  if (!groupId) return false;
  const key = String(groupId);
  return state.groups.some((g) => String(g?.id || g?._id) === key);
}

export async function fetchGroupsFromServer() {
  if (pendingGroupsPromise) return pendingGroupsPromise;
  pendingGroupsPromise = axios
    .get("/user/groups")
    .then((res) => {
      const list = Array.isArray(res?.data?.data) ? res.data.data : [];
      state.groups = list;
      state.loadedGroups = true;
      emitEvent("groups_updated", { groups: list });
      return list;
    })
    .catch((err) => {
      console.warn("fetchGroupsFromServer warning:", err?.message || err);
      return state.groups;
    })
    .finally(() => {
      pendingGroupsPromise = null;
    });
  return pendingGroupsPromise;
}

export async function createGroupInDb({ title, members = [], memberIds = [], avatar = "" }) {
  const res = await axios.post("/user/groups", {
    name: title,
    memberNames: members,
    memberIds,
    avatar,
  });
  const created = res?.data?.data;
  if (created) {
    const id = String(created.id || created._id);
    state.groups = [
      created,
      ...state.groups.filter((g) => String(g?.id || g?._id) !== id),
    ];
    state.loadedGroups = true;
    emitEvent("groups_updated", { groups: state.groups, created });
  }
  return created;
}

export async function deleteGroupInDb(groupId) {
  if (!groupId) return;
  const key = String(groupId);
  state.groups = state.groups.filter((g) => String(g?.id || g?._id) !== key);
  state.archivedChats.delete(key);
  state.pinnedChats.delete(key);
  state.mutedChats.delete(key);
  emitEvent("groups_updated", { groups: state.groups, deletedId: key });

  try {
    await axios.delete(`/user/groups/${encodeURIComponent(key)}`);
  } catch (err) {
    console.error("Failed to delete group in MongoDB:", err);
  }
}
