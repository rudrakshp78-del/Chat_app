import { createSlice } from "@reduxjs/toolkit";
import axios from "../../utils/axios";
import getAvatarUrl from "../../utils/getAvatarUrl";
import { fChatListTime } from "../../utils/formatTime";

const getInitialCachedConversations = () => {
  if (typeof window === "undefined") return [];
  try {
    const uid = window.localStorage.getItem("user_id");
    if (!uid) return [];
    const raw = window.localStorage.getItem(`trackon_cached_conversations_${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((c) => ({
      ...c,
      time: c.raw_time ? fChatListTime(c.raw_time) : c.time || "",
    }));
  } catch {
    return [];
  }
};

const sanitizeConvForCache = (c) => {
  if (!c) return c;
  const img =
    typeof c.img === "string" && c.img.startsWith("data:") && c.img.length > 4096
      ? ""
      : c.img;
  const lastFile =
    typeof c.last_msg_file === "string" && c.last_msg_file.startsWith("data:")
      ? null
      : c.last_msg_file;
  return { ...c, img, last_msg_file: lastFile };
};

let saveCacheTimer = null;
const saveCachedConversations = (conversations) => {
  if (typeof window === "undefined") return;
  try {
    const uid = window.localStorage.getItem("user_id");
    if (!uid || !Array.isArray(conversations)) return;
    // Strip heavy base64 data URLs before persisting to localStorage to avoid 5MB quota overflow
    const snapshot = conversations.map(sanitizeConvForCache);
    if (saveCacheTimer) clearTimeout(saveCacheTimer);
    saveCacheTimer = setTimeout(() => {
      try {
        window.localStorage.setItem(
          `trackon_cached_conversations_${uid}`,
          JSON.stringify(snapshot)
        );
      } catch {
        // Ignore storage quota errors
      }
    }, 100);
  } catch {
    // Ignore storage quota errors
  }
};

const formatMessageItem = (el, current_user_id) => {
  const fromId = (el.from?._id || el.from)?.toString();
  const outgoing = fromId === current_user_id?.toString();
  const incoming = !outgoing;
  const rawType = el.type || el.subtype || "Text";
  const isCall =
    String(rawType).toLowerCase() === "call" ||
    String(el.subtype || "").toLowerCase() === "call";
  const inferredCallType =
    el.callType ||
    (String(el.text || el.message || "")
      .toLowerCase()
      .includes("video")
      ? "video"
      : "audio");
  return {
    id: el._id || el.id,
    type: isCall ? "Call" : "msg",
    subtype: isCall ? "Call" : rawType,
    message: el.text !== undefined ? el.text : el.message,
    file: el.file,
    fileName: el.fileName || "",
    duration: el.duration || 0,
    callType: isCall ? inferredCallType : el.callType,
    callVerdict: el.callVerdict || "",
    callId: el.callId || "",
    song: el.song || null,
    reply: el.reply || "",
    starred: !!el.starred,
    reaction: el.reaction || "",
    reactions: el.reactions || [],
    deleted: !!el.deleted,
    edited: !!el.edited,
    editedAt: el.editedAt || null,
    pinned: !!el.pinned,
    viewOnce: !!el.viewOnce,
    viewedBy: el.viewedBy || [],
    expiresAt: el.expiresAt || null,
    encrypted: !!el.encrypted,
    encryptionMeta: el.encryptionMeta || null,
    forwarded: !!el.forwarded,
    transcript: el.transcript || "",
    location: el.location || null,
    poll: el.poll || null,
    status: el.status || (el.seen ? "seen" : "sent"),
    seen: Boolean(el.seen || el.status === "seen"),
    incoming,
    outgoing,
    from: fromId,
    to: (el.to?._id || el.to)?.toString(),
    created_at: el.created_at || el.createdAt || new Date().toISOString(),
  };
};

const getMessagePreview = (lastMsg, lastMsgOutgoing) => {
  if (!lastMsg) return "No messages yet";
  if (lastMsg.deleted) {
    return lastMsgOutgoing ? "You deleted this message" : "This message was deleted";
  }
  const msgType = (lastMsg.type || lastMsg.subtype || "").toLowerCase();
  if (msgType === "call") {
    const isVideo =
      lastMsg.callType === "video" ||
      String(lastMsg.text || lastMsg.message || "")
        .toLowerCase()
        .includes("video");
    const icon = isVideo ? "📹" : "📞";
    const label =
      lastMsg.text || lastMsg.message || (isVideo ? "Video call" : "Voice call");
    return `${icon} ${label}`;
  }
  if (msgType === "voice" || msgType === "audio") {
    return "🎤 Voice message";
  }
  if (
    (typeof lastMsg.text === "string" && lastMsg.text.startsWith("e2ee:")) ||
    (typeof lastMsg.message === "string" && lastMsg.message.startsWith("e2ee:"))
  ) {
    return "🔒 Encrypted message";
  }
  if (lastMsg.text) return lastMsg.text;
  if (lastMsg.message) return lastMsg.message;
  if (lastMsg.fileName) return `📎 ${lastMsg.fileName}`;
  if (
    lastMsg.file ||
    ["Media", "Document", "Doc", "Sticker", "Img"].includes(lastMsg.type)
  ) {
    return "Attachment";
  }
  return "No messages yet";
};

const initialState = {
  direct_chat: {
    conversations: getInitialCachedConversations(),
    current_conversation: null,
    current_messages: [],
    messages_by_conversation: {},
    pagination_by_conversation: {},
    search_query: "",
    open_search: false,
    replying_to: null,
  },
  group_chat: {},
};

const slice = createSlice({
  name: "conversation",
  initialState,
  reducers: {
    fetchDirectConversations(state, action) {
      const current_user_id = window.localStorage.getItem("user_id");
      if (!state.direct_chat.messages_by_conversation) {
        state.direct_chat.messages_by_conversation = {};
      }
      const existingMap = new Map(
        (state.direct_chat.conversations || []).map((c) => [String(c.id), c])
      );

      const list = (action.payload.conversations || []).map((el) => {
        const convIdStr = String(el._id || el.id);
        const existingConv = existingMap.get(convIdStr);
        const this_user = (el.participants || []).find(
          (elm) => (elm._id || elm)?.toString() !== current_user_id?.toString()
        );
        const msgs = Array.isArray(el.messages) ? el.messages : [];
        const lastMsg =
          el.last_message || (msgs.length > 0 ? msgs[msgs.length - 1] : null);
        const lastMsgOutgoing = lastMsg
          ? (lastMsg.from?._id || lastMsg.from)?.toString() ===
            current_user_id?.toString()
          : false;
        const lastMsgStatus = lastMsg
          ? lastMsg.status || (lastMsg.seen ? "seen" : "sent")
          : null;
        const unreadCount =
          typeof el.unread_count === "number"
            ? el.unread_count
            : msgs.filter(
                (m) =>
                  (m.to?._id || m.to)?.toString() ===
                    current_user_id?.toString() &&
                  !m.seen &&
                  m.status !== "seen"
              ).length;

        const rawTime =
          lastMsg?.created_at ||
          lastMsg?.createdAt ||
          el.updatedAt ||
          el.createdAt ||
          existingConv?.raw_time ||
          null;

        // Pre-populate message cache if backend returned messages and we don't have full messages cached yet
        if (
          msgs.length > 0 &&
          (!state.direct_chat.messages_by_conversation[convIdStr] ||
            state.direct_chat.messages_by_conversation[convIdStr].length === 0)
        ) {
          state.direct_chat.messages_by_conversation[convIdStr] = msgs.map(
            (m) => formatMessageItem(m, current_user_id)
          );
        }

        return {
          id: el._id || el.id,
          user_id: (this_user?._id || this_user)?.toString(),
          name: this_user
            ? `${this_user.firstName || ""} ${this_user.lastName || ""}`.trim()
            : existingConv?.name || "Unknown",
          online: this_user?.status === "Online",
          img: getAvatarUrl(this_user?.avatar, this_user?.firstName),
          msg: getMessagePreview(lastMsg, lastMsgOutgoing),
          raw_time: rawTime,
          time: rawTime
            ? fChatListTime(rawTime)
            : existingConv?.time || "",
          unread: unreadCount,
          last_msg_outgoing: lastMsgOutgoing,
          last_msg_status: lastMsgStatus,
          last_msg_file: lastMsg?.file || lastMsg?.img || lastMsg?.url || null,
          last_msg_type: lastMsg?.type || lastMsg?.subtype || null,
          pinned: false,
          about: this_user?.about,
          links: this_user?.links || [],
        };
      });

      // Sort by latest message time descending
      list.sort((a, b) => {
        const tA = a.raw_time ? new Date(a.raw_time).getTime() : 0;
        const tB = b.raw_time ? new Date(b.raw_time).getTime() : 0;
        return (isNaN(tB) ? 0 : tB) - (isNaN(tA) ? 0 : tA);
      });

      state.direct_chat.conversations = list;
      saveCachedConversations(list);
    },
    updateDirectConversation(state, action) {
      const current_user_id = window.localStorage.getItem("user_id");
      const this_conversation = action.payload.conversation;
      if (!this_conversation) return;
      let matchedUpdated = null;
      state.direct_chat.conversations = state.direct_chat.conversations.map(
        (el) => {
          if (el?.id?.toString() !== this_conversation._id?.toString()) {
            return el;
          } else {
            const user = this_conversation.participants?.find(
              (elm) => (elm._id || elm)?.toString() !== current_user_id?.toString(),
            );
            const lastMsg = this_conversation.messages && this_conversation.messages.length > 0
              ? this_conversation.messages[this_conversation.messages.length - 1]
              : null;
            const lastMsgOutgoing = lastMsg
              ? (lastMsg.from?._id || lastMsg.from)?.toString() === current_user_id?.toString()
              : el.last_msg_outgoing;
            const unreadCount = (this_conversation.messages || []).filter(
              (m) =>
                (m.to?._id || m.to)?.toString() === current_user_id?.toString() &&
                !m.seen &&
                m.status !== "seen"
            ).length;
            const rawTime =
              lastMsg?.created_at ||
              lastMsg?.createdAt ||
              el.raw_time ||
              new Date().toISOString();
            const updated = {
              id: this_conversation._id,
              user_id: (user?._id || user)?.toString() || el.user_id,
              name: user ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : el.name,
              online: user?.status === "Online",
              img: getAvatarUrl(user?.avatar, user?.firstName),
              msg: lastMsg ? getMessagePreview(lastMsg, lastMsgOutgoing) : el.msg,
              raw_time: rawTime,
              time: rawTime ? fChatListTime(rawTime) : (el.time || fChatListTime(new Date())),
              unread: unreadCount,
              last_msg_outgoing: lastMsgOutgoing,
              last_msg_status: lastMsg ? (lastMsg.status || (lastMsg.seen ? "seen" : "sent")) : el.last_msg_status,
              last_msg_file: lastMsg ? (lastMsg.file || lastMsg.img || lastMsg.url || null) : el.last_msg_file,
              last_msg_type: lastMsg ? (lastMsg.type || lastMsg.subtype || null) : el.last_msg_type,
              pinned: false,
              about: user?.about || el.about,
              links: user?.links || el.links || [],
            };
            matchedUpdated = updated;
            return updated;
          }
        },
      );
      saveCachedConversations(state.direct_chat.conversations);
      if (
        matchedUpdated &&
        state.direct_chat.current_conversation?.id?.toString() === this_conversation._id?.toString()
      ) {
        state.direct_chat.current_conversation = matchedUpdated;
      }
    },
    addDirectConversation(state, action) {
      const current_user_id = window.localStorage.getItem("user_id");
      const this_conversation = action.payload.conversation;
      if (!this_conversation) return;

      const exists = state.direct_chat.conversations.some(
        (el) => el.id?.toString() === this_conversation._id?.toString()
      );

      const user = this_conversation.participants?.find(
        (elm) => (elm._id || elm)?.toString() !== current_user_id?.toString(),
      );

      const lastMsg = this_conversation.messages && this_conversation.messages.length > 0
        ? this_conversation.messages[this_conversation.messages.length - 1]
        : null;
      const lastMsgOutgoing = lastMsg
        ? (lastMsg.from?._id || lastMsg.from)?.toString() === current_user_id?.toString()
        : false;

      const unreadCount = (this_conversation.messages || []).filter(
        (m) =>
          (m.to?._id || m.to)?.toString() === current_user_id?.toString() &&
          !m.seen &&
          m.status !== "seen"
      ).length;

      const rawTime =
        lastMsg?.created_at ||
        lastMsg?.createdAt ||
        new Date().toISOString();

      const newConv = {
        id: this_conversation._id,
        user_id: (user?._id || user)?.toString(),
        name: user ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : "Unknown",
        online: user?.status === "Online",
        img: getAvatarUrl(user?.avatar, user?.firstName),
        msg: getMessagePreview(lastMsg, lastMsgOutgoing),
        raw_time: rawTime,
        time: fChatListTime(rawTime),
        unread: unreadCount,
        last_msg_outgoing: lastMsgOutgoing,
        last_msg_status: lastMsg ? (lastMsg.status || (lastMsg.seen ? "seen" : "sent")) : null,
        last_msg_file: lastMsg?.file || lastMsg?.img || lastMsg?.url || null,
        last_msg_type: lastMsg?.type || lastMsg?.subtype || null,
        pinned: false,
        about: user?.about,
        links: user?.links || [],
      };

      if (!exists) {
        state.direct_chat.conversations.unshift(newConv);
      } else {
        state.direct_chat.conversations = state.direct_chat.conversations.map(
          (el) => el.id?.toString() === this_conversation._id?.toString() ? newConv : el
        );
      }
      saveCachedConversations(state.direct_chat.conversations);
      if (action.payload.setCurrent !== false) {
        state.direct_chat.current_conversation = newConv;
      }
    },
    setCurrentConversation(state, action) {
      state.direct_chat.current_conversation = action.payload;
      const convId = (action.payload?.id || action.payload?._id)?.toString();
      if (convId) {
        if (state.direct_chat.conversations) {
          const target = state.direct_chat.conversations.find(
            (c) => c.id?.toString() === convId || c._id?.toString() === convId
          );
          if (target && target.unread > 0) {
            target.unread = 0;
            saveCachedConversations(state.direct_chat.conversations);
          }
        }
        // Immediately populate messages from per-conversation cache if available
        const cachedMsgs = state.direct_chat.messages_by_conversation?.[convId];
        if (Array.isArray(cachedMsgs)) {
          state.direct_chat.current_messages = cachedMsgs;
        } else {
          state.direct_chat.current_messages = [];
        }
        if (!state.direct_chat.pagination_by_conversation) {
          state.direct_chat.pagination_by_conversation = {};
        }
        if (!state.direct_chat.pagination_by_conversation[convId]) {
          state.direct_chat.pagination_by_conversation[convId] = {
            has_more: true,
            cursor: null,
            before_id: null,
            isLoadingOlder: false,
          };
        }
      }
    },
    fetchCurrentMessages(state, action) {
      const current_user_id = window.localStorage.getItem("user_id");
      const messages = action.payload.messages || [];
      const has_more = action.payload.has_more;
      const cursor = action.payload.cursor;
      const before_id = action.payload.before_id;
      const convId = (
        action.payload.conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();
      const formatted_messages = messages.map((el) =>
        formatMessageItem(el, current_user_id)
      );

      // Maintain correct message ordering (Requirement 9)
      formatted_messages.sort((a, b) => {
        const tA = new Date(a.created_at).getTime();
        const tB = new Date(b.created_at).getTime();
        return (isNaN(tA) ? 0 : tA) - (isNaN(tB) ? 0 : tB);
      });

      state.direct_chat.current_messages = formatted_messages;
      if (convId) {
        if (!state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation = {};
        }
        state.direct_chat.messages_by_conversation[convId] = formatted_messages;

        if (!state.direct_chat.pagination_by_conversation) {
          state.direct_chat.pagination_by_conversation = {};
        }
        state.direct_chat.pagination_by_conversation[convId] = {
          has_more: typeof has_more === "boolean" ? has_more : formatted_messages.length >= 25,
          cursor: cursor || (formatted_messages.length > 0 ? (formatted_messages[0].created_at || formatted_messages[0].id) : null),
          before_id: before_id || (formatted_messages.length > 0 ? formatted_messages[0].id : null),
          isLoadingOlder: false,
        };
      }
    },
    prependOlderMessages(state, action) {
      const { conversation_id, messages, has_more, cursor, before_id } = action.payload;
      const current_user_id = window.localStorage.getItem("user_id");
      const convId = (
        conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();

      const formatted_older = (messages || []).map((el) =>
        formatMessageItem(el, current_user_id)
      );

      // Collect existing message IDs to prevent any duplicate messages (Requirement 8)
      const existingIds = new Set();
      (state.direct_chat.current_messages || []).forEach((m) => {
        if (m.id) existingIds.add(String(m.id));
        if (m._id) existingIds.add(String(m._id));
        if (m.temp_id) existingIds.add(String(m.temp_id));
      });

      const uniqueOlder = formatted_older.filter((m) => {
        const idMatch = m.id && existingIds.has(String(m.id));
        const tempMatch = m.temp_id && existingIds.has(String(m.temp_id));
        return !idMatch && !tempMatch;
      });

      // Merge and sort chronologically (Requirement 9)
      const merged = [...uniqueOlder, ...state.direct_chat.current_messages];
      merged.sort((a, b) => {
        const tA = new Date(a.created_at).getTime();
        const tB = new Date(b.created_at).getTime();
        return (isNaN(tA) ? 0 : tA) - (isNaN(tB) ? 0 : tB);
      });

      state.direct_chat.current_messages = merged;

      if (convId) {
        if (!state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation = {};
        }
        state.direct_chat.messages_by_conversation[convId] = merged;

        if (!state.direct_chat.pagination_by_conversation) {
          state.direct_chat.pagination_by_conversation = {};
        }
        state.direct_chat.pagination_by_conversation[convId] = {
          has_more: Boolean(has_more),
          cursor: cursor || (uniqueOlder.length > 0 ? (uniqueOlder[0].created_at || uniqueOlder[0].id) : null),
          before_id: before_id || (uniqueOlder.length > 0 ? uniqueOlder[0].id : null),
          isLoadingOlder: false,
        };
      }
    },
    setLoadingOlder(state, action) {
      const { conversation_id, isLoading } = action.payload;
      const convId = (
        conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();
      if (convId) {
        if (!state.direct_chat.pagination_by_conversation) {
          state.direct_chat.pagination_by_conversation = {};
        }
        state.direct_chat.pagination_by_conversation[convId] = {
          ...(state.direct_chat.pagination_by_conversation[convId] || {}),
          isLoadingOlder: Boolean(isLoading),
        };
      }
    },
    addDirectMessage(state, action) {
      const msg = action.payload?.message || action.payload;
      if (!msg) return;
      const current_user_id =
        typeof window !== "undefined" ? window.localStorage.getItem("user_id") : null;
      const fromId = (msg.from?._id || msg.from)?.toString();
      const toId = (msg.to?._id || msg.to)?.toString();
      const computedOutgoing =
        typeof msg.outgoing === "boolean"
          ? msg.outgoing
          : Boolean(fromId && current_user_id && fromId === current_user_id.toString());
      const computedIncoming =
        typeof msg.incoming === "boolean" ? msg.incoming : !computedOutgoing;

      const rawType = msg.type || msg.subtype || "Text";
      const isCall =
        String(rawType).toLowerCase() === "call" ||
        String(msg.subtype || "").toLowerCase() === "call";
      const inferredCallType =
        msg.callType ||
        (String(msg.text || msg.message || "")
          .toLowerCase()
          .includes("video")
          ? "video"
          : "audio");
      const formattedMsg = {
        ...msg,
        id: msg._id || msg.id,
        type: isCall ? "Call" : "msg",
        subtype: isCall ? "Call" : msg.subtype || rawType || "Text",
        message: msg.message !== undefined ? msg.message : msg.text,
        duration: msg.duration || 0,
        callType: isCall ? inferredCallType : msg.callType,
        callVerdict: msg.callVerdict || "",
        callId: msg.callId || "",
        incoming: computedIncoming,
        outgoing: computedOutgoing,
        from: fromId,
        to: toId,
        status: msg.status || (msg.seen ? "seen" : "sent"),
        seen: Boolean(msg.seen || msg.status === "seen"),
        created_at: msg.created_at || msg.createdAt || new Date().toISOString(),
      };

      const targetConvId = (
        action.payload?.conversation_id ||
        msg.conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();

      const activeConvId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();
      const isCurrentChat =
        Boolean(action.payload?.is_current_chat) ||
        Boolean(targetConvId && activeConvId && targetConvId === activeConvId) ||
        (!targetConvId && !action.payload?.conversation_id);

      const upsertIntoList = (list) => {
        const arr = Array.isArray(list) ? [...list] : [];
        const existsIndex = arr.findIndex(
          (m) =>
            (m.id && formattedMsg.id && String(m.id) === String(formattedMsg.id)) ||
            (formattedMsg.temp_id && m.temp_id && m.temp_id === formattedMsg.temp_id) ||
            (formattedMsg.temp_id && String(m.id) === String(formattedMsg.temp_id)) ||
            (isCall && formattedMsg.callId && m.callId && String(m.callId) === String(formattedMsg.callId))
        );
        if (existsIndex !== -1) {
          arr[existsIndex] = {
            ...arr[existsIndex],
            ...formattedMsg,
            id: formattedMsg.id || formattedMsg._id || arr[existsIndex].id,
            status: formattedMsg.status || "sent",
          };
        } else {
          arr.push(formattedMsg);
        }
        return arr;
      };

      if (isCurrentChat) {
        const nextCurrent = upsertIntoList(state.direct_chat.current_messages);
        state.direct_chat.current_messages = nextCurrent;
        if (targetConvId) {
          if (!state.direct_chat.messages_by_conversation) {
            state.direct_chat.messages_by_conversation = {};
          }
          state.direct_chat.messages_by_conversation[targetConvId] = nextCurrent;
        }
      } else if (targetConvId) {
        if (!state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation = {};
        }
        const existingCached = state.direct_chat.messages_by_conversation[targetConvId];
        if (Array.isArray(existingCached)) {
          state.direct_chat.messages_by_conversation[targetConvId] = upsertIntoList(existingCached);
        }
      }
    },
    mergeCallHistoryMessages(state, action) {
      const { conversation_id, callMessages } = action.payload || {};
      const convId = (
        conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();
      if (!convId || !Array.isArray(callMessages) || callMessages.length === 0) return;

      const current_user_id =
        typeof window !== "undefined" ? window.localStorage.getItem("user_id") : null;
      const formattedCalls = callMessages.map((el) =>
        formatMessageItem(el, current_user_id)
      );

      const mergeList = (existingList) => {
        const merged = Array.isArray(existingList) ? [...existingList] : [];
        let changed = false;

        for (const callItem of formattedCalls) {
          const callTime = new Date(callItem.created_at).getTime();
          const alreadyExists = merged.some((m) => {
            if (callItem.id && m.id && String(m.id) === String(callItem.id)) {
              return true;
            }
            if (callItem.callId && m.callId && String(m.callId) === String(callItem.callId)) {
              return true;
            }
            const isMCall =
              m.type === "Call" || String(m.subtype || "").toLowerCase() === "call";
            if (!isMCall) return false;
            if (m.callType && callItem.callType && m.callType !== callItem.callType) {
              return false;
            }
            const mTime = new Date(m.created_at).getTime();
            return !isNaN(callTime) && !isNaN(mTime) && Math.abs(callTime - mTime) <= 20000;
          });

          if (!alreadyExists) {
            merged.push(callItem);
            changed = true;
          }
        }

        if (changed) {
          merged.sort((a, b) => {
            const tA = new Date(a.created_at).getTime();
            const tB = new Date(b.created_at).getTime();
            return (isNaN(tA) ? 0 : tA) - (isNaN(tB) ? 0 : tB);
          });
        }
        return { merged, changed };
      };

      const activeConvId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id
      )?.toString();

      if (!state.direct_chat.messages_by_conversation) {
        state.direct_chat.messages_by_conversation = {};
      }

      const sourceList =
        activeConvId === convId
          ? state.direct_chat.current_messages
          : state.direct_chat.messages_by_conversation[convId] || [];

      const { merged, changed } = mergeList(sourceList);
      if (changed) {
        state.direct_chat.messages_by_conversation[convId] = merged;
        if (activeConvId === convId) {
          state.direct_chat.current_messages = merged;
        }
      }
    },
    markMessagesSeen(state, action) {
      const { conversation_id } = action.payload || {};
      const targetId = conversation_id ? String(conversation_id) : "";
      const activeId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();

      if (!targetId || activeId === targetId) {
        state.direct_chat.current_messages.forEach((m) => {
          if (m.outgoing && (m.status !== "seen" || !m.seen)) {
            m.status = "seen";
            m.seen = true;
          }
        });
      }
      if (targetId && Array.isArray(state.direct_chat.messages_by_conversation?.[targetId])) {
        state.direct_chat.messages_by_conversation[targetId].forEach((m) => {
          if (m.outgoing && (m.status !== "seen" || !m.seen)) {
            m.status = "seen";
            m.seen = true;
          }
        });
      }

      if (targetId && state.direct_chat.conversations) {
        const target = state.direct_chat.conversations.find(
          (c) =>
            c.id?.toString() === targetId ||
            c._id?.toString() === targetId
        );
        if (target) {
          if (target.unread > 0) target.unread = 0;
          if (target.last_msg_status !== "seen") target.last_msg_status = "seen";
        }
      }
    },
    markMessagesDelivered(state, action) {
      const { conversation_id } = action.payload || {};
      const targetId = conversation_id ? String(conversation_id) : "";
      const activeId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();

      if (!targetId || activeId === targetId) {
        state.direct_chat.current_messages.forEach((m) => {
          if (m.outgoing && m.status === "sent") {
            m.status = "delivered";
          }
        });
      }
      if (targetId && Array.isArray(state.direct_chat.messages_by_conversation?.[targetId])) {
        state.direct_chat.messages_by_conversation[targetId].forEach((m) => {
          if (m.outgoing && m.status === "sent") {
            m.status = "delivered";
          }
        });
      }

      if (targetId && state.direct_chat.conversations) {
        const target = state.direct_chat.conversations.find(
          (c) =>
            c.id?.toString() === targetId ||
            c._id?.toString() === targetId
        );
        if (target && target.last_msg_status === "sent") {
          target.last_msg_status = "delivered";
        }
      }
    },
    updateConversationOnNewMessage(state, action) {
      const { conversation_id, message, sender, participants, is_current } = action.payload;
      if (!conversation_id || !message) return;

      const current_user_id = window.localStorage.getItem("user_id");
      const isOutgoing = (message.from?._id || message.from)?.toString() === current_user_id?.toString();
      const previewText = getMessagePreview(message, isOutgoing);
      const msgTime = message.created_at || message.createdAt || new Date().toISOString();
      const shouldResetUnread = Boolean(is_current || isOutgoing);
      const msgIdStr = message._id || message.id ? String(message._id || message.id) : "";
      const convKey = String(conversation_id);
      const alreadyInConv =
        msgIdStr &&
        Array.isArray(state.direct_chat.messages_by_conversation?.[convKey]) &&
        state.direct_chat.messages_by_conversation[convKey].filter(
          (m) => String(m.id || m._id) === msgIdStr
        ).length > 1;

      let targetConv = null;
      const otherConvs = [];

      (state.direct_chat.conversations || []).forEach((c) => {
        if (
          c.id?.toString() === convKey ||
          c._id?.toString() === convKey
        ) {
          targetConv = {
            ...c,
            msg: previewText,
            raw_time: msgTime,
            time: fChatListTime(msgTime),
            unread: shouldResetUnread
              ? 0
              : alreadyInConv
              ? c.unread || 0
              : (c.unread || 0) + 1,
            last_msg_outgoing: isOutgoing,
            last_msg_status: message.status || (message.seen ? "seen" : "sent"),
            last_msg_file: message.file || message.img || message.url || null,
            last_msg_type: message.type || message.subtype || null,
          };
        } else {
          otherConvs.push(c);
        }
      });

      if (!targetConv) {
        const otherParticipant = Array.isArray(participants)
          ? participants.find(
              (p) => (p?._id || p?.id || p)?.toString() !== current_user_id?.toString()
            )
          : null;
        const senderId = (sender?._id || message.from?._id || message.from)?.toString();
        const toId = (message.to?._id || message.to)?.toString();
        const partnerId =
          (otherParticipant?._id || otherParticipant?.id)?.toString() ||
          (senderId && senderId !== current_user_id?.toString() ? senderId : toId);
        const partnerName = otherParticipant
          ? `${otherParticipant.firstName || ""} ${otherParticipant.lastName || ""}`.trim() || "Chat"
          : senderId && senderId !== current_user_id?.toString()
          ? sender?.name || "New Message"
          : "Chat";
        const partnerAvatar = otherParticipant
          ? getAvatarUrl(otherParticipant.avatar, otherParticipant.firstName)
          : senderId && senderId !== current_user_id?.toString()
          ? sender?.avatar || ""
          : "";

        targetConv = {
          id: conversation_id,
          _id: conversation_id,
          user_id: partnerId,
          name: partnerName,
          online: otherParticipant?.status === "Online",
          img: partnerAvatar,
          msg: previewText,
          raw_time: msgTime,
          time: fChatListTime(msgTime),
          unread: shouldResetUnread ? 0 : 1,
          last_msg_outgoing: isOutgoing,
          last_msg_status: message.status || (message.seen ? "seen" : "sent"),
          last_msg_file: message.file || message.img || message.url || null,
          last_msg_type: message.type || message.subtype || null,
          pinned: false,
          about: otherParticipant?.about,
          links: otherParticipant?.links || [],
        };
      }

      // Move latest updated chat to top of conversations list
      state.direct_chat.conversations = [targetConv, ...otherConvs];
      saveCachedConversations(state.direct_chat.conversations);

      if (
        state.direct_chat.current_conversation &&
        (state.direct_chat.current_conversation.id?.toString() === conversation_id?.toString() ||
          state.direct_chat.current_conversation._id?.toString() === conversation_id?.toString())
      ) {
        state.direct_chat.current_conversation = {
          ...state.direct_chat.current_conversation,
          msg: previewText,
          raw_time: msgTime,
          time: fChatListTime(msgTime),
        };
      }
    },
    setReplyingTo(state, action) {
      state.direct_chat.replying_to = action.payload;
    },
    clearReplyingTo(state) {
      state.direct_chat.replying_to = null;
    },
    deleteDirectMessage(state, action) {
      const { message_id, conversation_id, delete_for } = action.payload || {};
      const convId = (
        conversation_id ||
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();
      const activeId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();

      const applyDelete = (list) => {
        if (!Array.isArray(list)) return [];
        if (delete_for === "everyone") {
          return list.map((m) =>
            m.id?.toString() === message_id?.toString()
              ? { ...m, deleted: true, message: "", file: "", reply: "", reaction: "" }
              : m
          );
        }
        return list.filter((m) => m.id?.toString() !== message_id?.toString());
      };

      let updatedList = null;
      if (!convId || activeId === convId) {
        updatedList = applyDelete(state.direct_chat.current_messages);
        state.direct_chat.current_messages = updatedList;
      }

      if (convId) {
        if (!state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation = {};
        }
        if (updatedList) {
          state.direct_chat.messages_by_conversation[convId] = updatedList;
        } else if (Array.isArray(state.direct_chat.messages_by_conversation[convId])) {
          updatedList = applyDelete(state.direct_chat.messages_by_conversation[convId]);
          state.direct_chat.messages_by_conversation[convId] = updatedList;
        }

        if (updatedList) {
          const lastMsg = updatedList.length > 0 ? updatedList[updatedList.length - 1] : null;
          const preview = getMessagePreview(lastMsg, Boolean(lastMsg?.outgoing));
          state.direct_chat.conversations = state.direct_chat.conversations.map((c) =>
            c.id?.toString() === convId ? { ...c, msg: preview } : c
          );
          saveCachedConversations(state.direct_chat.conversations);
          if (activeId === convId && state.direct_chat.current_conversation) {
            state.direct_chat.current_conversation = {
              ...state.direct_chat.current_conversation,
              msg: preview,
            };
          }
        }
      }
    },
    reactDirectMessage(state, action) {
      const { conversation_id, message_id, reaction } = action.payload || {};
      const convId = conversation_id ? String(conversation_id) : "";
      const activeId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();
      const applyReact = (list) =>
        list.map((m) =>
          m.id?.toString() === message_id?.toString() ? { ...m, reaction } : m
        );
      if (!convId || activeId === convId) {
        state.direct_chat.current_messages = applyReact(state.direct_chat.current_messages);
      }
      if (convId && Array.isArray(state.direct_chat.messages_by_conversation?.[convId])) {
        state.direct_chat.messages_by_conversation[convId] = applyReact(
          state.direct_chat.messages_by_conversation[convId]
        );
      }
    },
    deleteDirectConversation(state, action) {
      const conversation_id = action.payload?.conversation_id;
      if (!conversation_id) {
        state.direct_chat.current_conversation = null;
        state.direct_chat.current_messages = [];
        return;
      }
      state.direct_chat.conversations = state.direct_chat.conversations.filter(
        (c) =>
          c.id?.toString() !== conversation_id?.toString() &&
          c._id?.toString() !== conversation_id?.toString()
      );
      saveCachedConversations(state.direct_chat.conversations);
      if (state.direct_chat.messages_by_conversation) {
        delete state.direct_chat.messages_by_conversation[String(conversation_id)];
      }
      if (
        state.direct_chat.current_conversation?.id?.toString() === conversation_id?.toString() ||
        state.direct_chat.current_conversation?._id?.toString() === conversation_id?.toString()
      ) {
        state.direct_chat.current_conversation = null;
        state.direct_chat.current_messages = [];
      }
    },
    clearDirectMessages(state, action) {
      const conversation_id = action.payload?.conversation_id;
      if (
        !conversation_id ||
        state.direct_chat.current_conversation?.id?.toString() === conversation_id?.toString() ||
        state.direct_chat.current_conversation?._id?.toString() === conversation_id?.toString()
      ) {
        state.direct_chat.current_messages = [];
      }
      if (conversation_id) {
        if (state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation[String(conversation_id)] = [];
        }
        state.direct_chat.conversations = state.direct_chat.conversations.map((c) => {
          if (
            c.id?.toString() === conversation_id?.toString() ||
            c._id?.toString() === conversation_id?.toString()
          ) {
            return {
              ...c,
              msg: "No messages yet",
            };
          }
          return c;
        });
        saveCachedConversations(state.direct_chat.conversations);
        if (
          state.direct_chat.current_conversation &&
          (state.direct_chat.current_conversation?.id?.toString() === conversation_id?.toString() ||
            state.direct_chat.current_conversation?._id?.toString() === conversation_id?.toString())
        ) {
          state.direct_chat.current_conversation = {
            ...state.direct_chat.current_conversation,
            msg: "No messages yet",
          };
        }
      }
    },
    starDirectMessage(state, action) {
      const { conversation_id, message_id, starred } = action.payload || {};
      const convId = conversation_id ? String(conversation_id) : "";
      const activeId = (
        state.direct_chat.current_conversation?.id ||
        state.direct_chat.current_conversation?._id ||
        ""
      ).toString();
      const applyStar = (list) =>
        list.map((m) =>
          m.id?.toString() === message_id?.toString() ? { ...m, starred } : m
        );
      if (!convId || activeId === convId) {
        state.direct_chat.current_messages = applyStar(state.direct_chat.current_messages);
      }
      if (convId && Array.isArray(state.direct_chat.messages_by_conversation?.[convId])) {
        state.direct_chat.messages_by_conversation[convId] = applyStar(
          state.direct_chat.messages_by_conversation[convId]
        );
      }
    },
    setSearchQuery(state, action) {
      state.direct_chat.search_query = action.payload.query;
    },
    toggleSearch(state) {
      state.direct_chat.open_search = !state.direct_chat.open_search;
      if (!state.direct_chat.open_search) {
        state.direct_chat.search_query = "";
      }
    },
    closeSearch(state) {
      state.direct_chat.open_search = false;
      state.direct_chat.search_query = "";
    },
    updateUserOnlineStatus(state, action) {
      const { user_id, status, online } = action.payload || {};
      if (!user_id) return;
      const uidStr = user_id.toString();
      const isOnline = typeof online === "boolean" ? online : status === "Online";

      state.direct_chat.conversations = (state.direct_chat.conversations || []).map((conv) => {
        if (conv.user_id?.toString() === uidStr) {
          return {
            ...conv,
            online: isOnline,
          };
        }
        return conv;
      });

      if (state.direct_chat.current_conversation?.user_id?.toString() === uidStr) {
        state.direct_chat.current_conversation = {
          ...state.direct_chat.current_conversation,
          online: isOnline,
        };
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase("persist/REHYDRATE", (state, action) => {
      if (state.direct_chat) {
        const cached = getInitialCachedConversations();
        if (
          (!state.direct_chat.conversations ||
            state.direct_chat.conversations.length === 0) &&
          cached.length > 0
        ) {
          state.direct_chat.conversations = cached;
        } else if (Array.isArray(state.direct_chat.conversations)) {
          state.direct_chat.conversations = state.direct_chat.conversations.map(
            (c) => ({
              ...c,
              time: c.raw_time ? fChatListTime(c.raw_time) : c.time || "",
            })
          );
        }
        if (!state.direct_chat.messages_by_conversation) {
          state.direct_chat.messages_by_conversation = {};
        }
        const rehydratedCurrent =
          action?.payload?.conversation?.direct_chat?.current_conversation ||
          state.direct_chat.current_conversation ||
          null;
        state.direct_chat.current_conversation = rehydratedCurrent;
        if (rehydratedCurrent?.id && state.direct_chat.messages_by_conversation) {
          const convIdStr = String(rehydratedCurrent.id);
          state.direct_chat.current_messages =
            state.direct_chat.messages_by_conversation[convIdStr] || [];
        } else if (!rehydratedCurrent) {
          state.direct_chat.current_messages = [];
        }
        state.direct_chat.open_search = false;
        state.direct_chat.search_query = "";
        state.direct_chat.replying_to = null;
      }
    });
  },
});

// Reducer
export default slice.reducer;

// ----------------------------------------------------------------------

export const FetchDirectConversations = ({ conversations }) => {
  return async (dispatch, getState) => {
    dispatch(
      slice.actions.fetchDirectConversations({
        conversations,
      }),
    );
  };
};

let inFlightHttpFetch = null;
export const FetchDirectConversationsFromServer = () => {
  return async (dispatch, getState) => {
    const token =
      getState().auth?.token ||
      (typeof window !== "undefined" ? window.localStorage.getItem("token") : null);
    if (!token) return;
    if (inFlightHttpFetch) return inFlightHttpFetch;

    inFlightHttpFetch = axios
      .get("/user/get-direct-conversations", {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      })
      .then((res) => {
        const list = res?.data?.data;
        if (Array.isArray(list)) {
          dispatch(
            slice.actions.fetchDirectConversations({
              conversations: list,
            })
          );
        }
      })
      .catch(() => {
        // Socket fallback will still deliver conversations
      })
      .finally(() => {
        inFlightHttpFetch = null;
      });

    return inFlightHttpFetch;
  };
};

export const AddDirectConversation = ({ conversation, setCurrent = true }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.addDirectConversation({
        conversation,
        setCurrent,
      }),
    );
  };
};

export const UpdateDirectConversation = ({ conversation }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.updateDirectConversation({
        conversation,
      }),
    );
  };
};

export const SetCurrentConversation = (current_conversation) => {
  return async (dispatch) => {
    dispatch(slice.actions.setCurrentConversation(current_conversation));
  };
};

export const FetchCurrentMessages = ({ messages, conversation_id, has_more, cursor, before_id }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.fetchCurrentMessages({
        messages,
        conversation_id,
        has_more,
        cursor,
        before_id,
      }),
    );
  };
};

export const PrependOlderMessages = ({ messages, conversation_id, has_more, cursor, before_id }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.prependOlderMessages({
        messages,
        conversation_id,
        has_more,
        cursor,
        before_id,
      }),
    );
  };
};

export const SetLoadingOlder = ({ conversation_id, isLoading }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.setLoadingOlder({
        conversation_id,
        isLoading,
      }),
    );
  };
};

export const AddDirectMessage = (message) => {
  return async (dispatch) => {
    const payload =
      message && message.message && message.conversation_id
        ? message
        : {
            message,
            conversation_id: message?.conversation_id,
            is_current_chat: message?.is_current_chat,
          };
    dispatch(slice.actions.addDirectMessage(payload));
  };
};

export const MergeCallHistoryMessages = ({ conversation_id, callMessages }) => {
  return async (dispatch) => {
    dispatch(
      slice.actions.mergeCallHistoryMessages({
        conversation_id,
        callMessages,
      })
    );
  };
};

export const SetSearchQuery = (query) => {
  return async (dispatch) => {
    dispatch(slice.actions.setSearchQuery({ query }));
  };
};

export const ToggleSearch = () => {
  return async (dispatch) => {
    dispatch(slice.actions.toggleSearch());
  };
};

export const CloseSearch = () => {
  return async (dispatch) => {
    dispatch(slice.actions.closeSearch());
  };
};

export const SetReplyingTo = (message) => {
  return async (dispatch) => {
    dispatch(slice.actions.setReplyingTo(message));
  };
};

export const ClearReplyingTo = () => {
  return async (dispatch) => {
    dispatch(slice.actions.clearReplyingTo());
  };
};

export const DeleteDirectMessage = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.deleteDirectMessage(payload));
  };
};

export const ReactDirectMessage = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.reactDirectMessage(payload));
  };
};

export const StarDirectMessage = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.starDirectMessage(payload));
  };
};

export const DeleteDirectConversation = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.deleteDirectConversation(payload));
  };
};

export const ClearDirectMessages = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.clearDirectMessages(payload));
  };
};

export const UpdateConversationOnNewMessage = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.updateConversationOnNewMessage(payload));
  };
};

export const MarkMessagesSeen = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.markMessagesSeen(payload));
  };
};

export const MarkMessagesDelivered = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.markMessagesDelivered(payload));
  };
};

export const UpdateUserOnlineStatus = (payload) => {
  return async (dispatch) => {
    dispatch(slice.actions.updateUserOnlineStatus(payload));
  };
};


