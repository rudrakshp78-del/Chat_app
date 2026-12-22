import React, { useEffect, useRef } from "react";
import { Box } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";

import useResponsive from "../../hooks/useResponsive";
import SideBar from "./sidebar";
import BottomNav from "./BottomNav";
import InAppNotification from "../../components/InAppNotification";
import FirstTimeNotificationDialog from "../../components/FirstTimeNotificationDialog";
import CallMiniOverlay from "../../components/CallMiniOverlay";
import { flushOutbox } from "../../utils/offlineOutbox";
import PullToRefresh from "../../components/PullToRefresh";
import SwipeableTabs from "../../components/SwipeableTabs";
import { SwipeTabsProvider } from "../../contexts/SwipeTabsContext";
import {
  isChatsTabPathname,
  isMainTabPathname,
} from "../../utils/swipeTabsHelpers";
import {
  playNotificationChime,
  showOutsideNotification,
  updateAppBadge,
  clearConversationNotification,
  unlockAudio,
  stopIncomingCallRingtone,
} from "../../utils/notification";

import {
  CloseSidebar,
  FetchCallLogs,
  FetchFriendRequests,
  FetchFriends,
  FetchUserProfile,
  FetchUsers,
  SelectConversation,
  UpdateSidebarType,
  showSnackbar,
} from "../../redux/slices/app";

import { socket, connectSocket } from "../../socket";
import axios, { refreshTokenNow } from "../../utils/axios";
import { BASE_URL } from "../../config";
import { LogoutUser, updateToken } from "../../redux/slices/auth";
import { decodeJwt, getSavedToken } from "../../utils/jwt";
import { enqueueOutboxEvent } from "../../utils/offlineOutbox";

import {
  FetchDirectConversations,
  FetchDirectConversationsFromServer,
  UpdateDirectConversation,
  AddDirectConversation,
  AddDirectMessage,
  UpdateConversationOnNewMessage,
  DeleteDirectMessage,
  ReactDirectMessage,
  StarDirectMessage,
  DeleteDirectConversation,
  ClearDirectMessages,
  MarkMessagesSeen,
  MarkMessagesDelivered,
  UpdateUserOnlineStatus,
} from "../../redux/slices/Conversation";

import {
  CloseAudioNotificationDialog,
  PushToAudioCallQueue,
  UpdateAudioCallDialog,
  ResetAudioCallQueue,
} from "../../redux/slices/audioCall";

import {
  CloseVideoNotificationDialog,
  PushToVideoCallQueue,
  UpdateVideoCallDialog,
  ResetVideoCallQueue,
} from "../../redux/slices/videoCall";

import AudioCallNotification from "../../sections/dashboard/Audio/CallNotification";
import VideoCallNotification from "../../sections/dashboard/video/CallNotification";

import AudioCallDialog from "../../sections/dashboard/Audio/CallDialog";
import VideoCallDialog from "../../sections/dashboard/video/CallDialog";
import { FetchAllStatuses } from "../../redux/slices/status";

import { isConversationMuted } from "../../utils/muteHelpers";
import {
  fetchChatStatesFromServer,
  fetchGroupsFromServer,
  hydrateChatStates,
} from "../../utils/chatStatesStore";

const DashboardLayout = () => {
  const theme = useTheme();
  const [inAppNotification, setInAppNotification] = React.useState(null);
  const isDesktop = useResponsive("up", "md");
  const location = useLocation();
  const navigate = useNavigate();

  const dispatch = useDispatch();

  const { user_id, isLoggedIn } = useSelector((state) => state.auth);

  const { conversations } = useSelector(
    (state) => state.conversation.direct_chat,
  );

  const { open_audio_notification_dialog, open_audio_dialog, call_queue: audio_queue = [] } = useSelector(
    (state) => state.audioCall,
  );

  const { open_video_notification_dialog, open_video_dialog, call_queue: video_queue = [] } = useSelector(
    (state) => state.videoCall,
  );

  const activeCallEntry = open_video_dialog ? video_queue[0] : audio_queue[0];
  const activeCallPartnerName = activeCallEntry
    ? `${activeCallEntry?.from_user?.firstName || activeCallEntry?.to_user?.firstName || activeCallEntry?.caller_name || "Call"}`.trim()
    : "Call";

  const { current_conversation } = useSelector(
    (state) => state.conversation.direct_chat,
  );

  const room_id = useSelector((state) => state.app.room_id);
  const sideBar = useSelector((state) => state.app.sideBar);

  const room_id_ref = useRef(room_id);
  useEffect(() => {
    room_id_ref.current = room_id;
    if (room_id) {
      clearConversationNotification(room_id);
    }
  }, [room_id]);

  const sideBar_ref = useRef(sideBar);
  useEffect(() => {
    sideBar_ref.current = sideBar;
  }, [sideBar]);

  const pathname_ref = useRef(location.pathname);
  useEffect(() => {
    pathname_ref.current = location.pathname;
  }, [location.pathname]);

  const isDesktop_ref = useRef(isDesktop);
  useEffect(() => {
    isDesktop_ref.current = isDesktop;
  }, [isDesktop]);

  const isCallActiveRef = useRef(false);
  useEffect(() => {
    isCallActiveRef.current = Boolean(
      open_audio_dialog || open_video_dialog || open_audio_notification_dialog || open_video_notification_dialog
    );
  }, [open_audio_dialog, open_video_dialog, open_audio_notification_dialog, open_video_notification_dialog]);

  // Handle Android hardware / gesture back button inside mobile chat, contact sidebar, modal dialogs, or sub-pages
  useEffect(() => {
    window.__handleAndroidBack = () => {
      // 1. Any registered custom back handler (e.g., status stories viewer, photo editor)
      if (Array.isArray(window.__backHandlers) && window.__backHandlers.length > 0) {
        for (let i = window.__backHandlers.length - 1; i >= 0; i--) {
          const handler = window.__backHandlers[i];
          if (typeof handler === "function") {
            try {
              const handled = handler();
              if (handled !== false) {
                return "HANDLED";
              }
            } catch (e) {
              console.error("Back handler error:", e);
            }
          }
        }
      }

      // 2. Any open MUI Dialog / Modal / Menu / Popover -> close with Escape
      const activeModal = document.querySelector(
        '.MuiDialog-root:not([aria-hidden="true"]), .MuiModal-root:not([aria-hidden="true"]), .MuiMenu-root, .MuiPopover-root'
      );
      if (activeModal) {
        const escapeEvent = new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          keyCode: 27,
          which: 27,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(escapeEvent);
        return "HANDLED";
      }

      // 3. Contact Sidebar: if in Shared/Starred/CallHistory, step back to Contact; else close sidebar
      if (sideBar_ref.current?.open) {
        if (
          sideBar_ref.current?.type === "SHARED" ||
          sideBar_ref.current?.type === "STARRED" ||
          sideBar_ref.current?.type === "CALL_HISTORY"
        ) {
          dispatch(UpdateSidebarType("CONTACT"));
        } else {
          dispatch(CloseSidebar());
        }
        return "HANDLED";
      }

      // 4. Active Chat Conversation -> step back to chats list
      if (room_id_ref.current !== null) {
        dispatch(SelectConversation({ room_id: null }));
        return "HANDLED";
      }

      // 5. Current route navigation: Go back in history instead of blindly dumping user on /app
      const currentPath = (pathname_ref.current || "").toLowerCase();
      const isHome = currentPath === "/app" || currentPath === "/" || currentPath === "/index.html";
      if (!isHome) {
        if (window.history.length > 1) {
          navigate(-1);
        } else {
          navigate("/app");
        }
        return "HANDLED";
      }

      // 6. At root home chats list with no subviews open -> allow graceful exit
      return "EXIT";
    };

    return () => {
      delete window.__handleAndroidBack;
    };
  }, [dispatch, navigate]);

  // Handle reconnect outbox flush, session revocation, auth expiry & token sync
  useEffect(() => {
    const onReconnectFlush = () => flushOutbox(socket);
    const onSessionRevoked = (payload) => {
      const uid = String(user_id || window.localStorage.getItem("user_id") || "");
      if (payload?.user_id && String(payload.user_id) === uid) {
        const currentTok = getSavedToken();
        const decoded = currentTok ? decodeJwt(currentTok) : null;
        if (payload.keepSessionId && decoded?.sid && decoded.sid === payload.keepSessionId) {
          return;
        }
        dispatch(showSnackbar({ severity: "warning", message: "Session signed out from another device." }));
        dispatch(LogoutUser());
      }
    };
    const onAuthExpired = () => {
      dispatch(showSnackbar({ severity: "warning", message: "Your session expired. Please sign in again." }));
      dispatch(LogoutUser());
    };
    const onTokenUpdated = (e) => {
      if (e?.detail?.token) {
        dispatch(updateToken({ token: e.detail.token }));
      }
    };
    const onGroupCall = (payload) => {
      if (payload?.groupName) {
        dispatch(
          showSnackbar({
            severity: "info",
            message: `${payload.callType === "video" ? "Video" : "Audio"} call started in ${payload.groupName}`,
          })
        );
      }
    };
    const onTimeChatSent = (payload) => {
      dispatch(
        showSnackbar({
          severity: "success",
          message: `⏰ Time Chat sent: "${String(payload?.text || "").slice(0, 40)}"`,
        })
      );
    };
    socket.on("connect", onReconnectFlush);
    socket.on("session_revoked", onSessionRevoked);
    socket.on("group_call_incoming", onGroupCall);
    socket.on("time_chat_sent", onTimeChatSent);
    window.addEventListener("online", onReconnectFlush);
    window.addEventListener("trackon_auth_expired", onAuthExpired);
    window.addEventListener("trackon_token_updated", onTokenUpdated);

    return () => {
      socket.off("connect", onReconnectFlush);
      socket.off("session_revoked", onSessionRevoked);
      socket.off("group_call_incoming", onGroupCall);
      socket.off("time_chat_sent", onTimeChatSent);
      window.removeEventListener("online", onReconnectFlush);
      window.removeEventListener("trackon_auth_expired", onAuthExpired);
      window.removeEventListener("trackon_token_updated", onTokenUpdated);
    };
  }, [dispatch, user_id]);

  // Handle tapping a native notification from the Android notification bar
  useEffect(() => {
    const handleOpenNotificationChat = (e) => {
      const cid = e.detail?.conversation_id;
      if (cid) {
        dispatch(SelectConversation({ room_id: cid }));
        navigate("/app");
      }
    };
    window.addEventListener("open_notification_chat", handleOpenNotificationChat);

    // Check if cold-started by tapping a message notification from tray / lock screen
    if (typeof window !== "undefined" && window.AndroidNotificationBridge?.getPendingConversationId) {
      try {
        const pendingCid = window.AndroidNotificationBridge.getPendingConversationId();
        if (pendingCid) {
          window.AndroidNotificationBridge.clearPendingConversationId();
          handleOpenNotificationChat({ detail: { conversation_id: pendingCid } });
        }
      } catch (err) {
        console.warn("Pending conversation check warning:", err);
      }
    }

    return () => {
      window.removeEventListener("open_notification_chat", handleOpenNotificationChat);
    };
  }, [dispatch, navigate]);

  useEffect(() => {
    if (isDesktop) return undefined;

    const handlePopState = () => {
      if (sideBar_ref.current?.open) {
        if (
          sideBar_ref.current?.type === "SHARED" ||
          sideBar_ref.current?.type === "STARRED" ||
          sideBar_ref.current?.type === "CALL_HISTORY"
        ) {
          dispatch(UpdateSidebarType("CONTACT"));
        } else {
          dispatch(CloseSidebar());
        }
      } else if (room_id_ref.current !== null) {
        dispatch(SelectConversation({ room_id: null }));
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isDesktop, dispatch]);

  const current_conversation_ref = useRef(current_conversation);
  useEffect(() => {
    current_conversation_ref.current = current_conversation;
    const normalizedPath = (location.pathname || "").toLowerCase();
    const isChatsScreen =
      normalizedPath === "/app" ||
      normalizedPath === "/" ||
      normalizedPath === "/index.html";
    const isSidebarBlocking = !isDesktop && Boolean(sideBar?.open);
    const isChatActivelyOpen =
      isChatsScreen && !isSidebarBlocking && Boolean(room_id);
    const activeConvId = isChatActivelyOpen
      ? (current_conversation?.id || room_id || "").toString()
      : "";

    if (typeof window !== "undefined" && window.AndroidNotificationBridge?.setActiveConversation) {
      window.AndroidNotificationBridge.setActiveConversation(activeConvId);
    }
  }, [current_conversation, room_id, location.pathname, sideBar?.open, isDesktop]);

  useEffect(() => {
    if (user_id && typeof window !== "undefined" && window.AndroidNotificationBridge?.setLoggedInUser) {
      const authToken =
        window.localStorage.getItem("token") ||
        window.localStorage.getItem("accessToken") ||
        "";
      window.AndroidNotificationBridge.setLoggedInUser(user_id, authToken, BASE_URL);
    }
  }, [user_id]);

  // Proactively validate and refresh token on app mount / dashboard view (single-flight mutex)
  useEffect(() => {
    const currentToken = getSavedToken();
    if (currentToken) {
      refreshTokenNow()
        .then((freshToken) => {
          if (freshToken) {
            dispatch(updateToken({ token: freshToken }));
          }
        })
        .catch((err) => {
          console.warn("Silent token refresh on mount:", err?.message || err);
        });
    }
  }, [dispatch, user_id]);

  const conversations_ref = useRef(conversations);
  const notifiedMessageIdsRef = useRef(new Set());
  const handledCallRoomsRef = useRef(new Map());
  const alertedCallRoomsRef = useRef(new Map());
  const currentIncomingRoomRef = useRef("");
  useEffect(() => {
    conversations_ref.current = conversations;
    const totalUnread = (conversations || []).reduce(
      (sum, c) => sum + (Number(c.unread) || 0),
      0
    );
    updateAppBadge(totalUnread);
  }, [conversations]);

  // Unlock audio pipeline on mount (permissions dialog handles requesting all permissions cleanly)
  useEffect(() => {
    unlockAudio();
  }, []);

  // Only reset active conversation if switching accounts (user_id changed)
  const previousUserIdRef = useRef(user_id);
  useEffect(() => {
    if (previousUserIdRef.current && user_id && previousUserIdRef.current !== user_id) {
      dispatch(SelectConversation({ room_id: null }));
    }
    previousUserIdRef.current = user_id;
  }, [dispatch, user_id]);

  // Fetch user profile & pending friend requests
  useEffect(() => {
    if (isLoggedIn) {
      dispatch(FetchUserProfile());
      dispatch(FetchFriendRequests());
    }
  }, [dispatch, isLoggedIn]);

  // Dialog close handlers
  const handleCloseAudioDialog = () => {
    dispatch(UpdateAudioCallDialog({ state: false }));
  };

  const handleCloseAudioNotificationDialog = () => {
    dispatch(CloseAudioNotificationDialog());
  };

  const handleCloseVideoDialog = () => {
    dispatch(UpdateVideoCallDialog({ state: false }));
  };

  const handleCloseVideoNotificationDialog = () => {
    dispatch(CloseVideoNotificationDialog());
  };

  // Socket events
  useEffect(() => {
    if (!isLoggedIn || !user_id) {
      return;
    }

    const formatIncomingPreview = (msg) => {
      if (!msg) return "New message";
      const rawType = msg.type || msg.subtype || "Text";
      const isCallMsg = String(rawType).toLowerCase() === "call";
      const callType =
        msg.callType ||
        (String(msg.text || msg.message || "").toLowerCase().includes("video")
          ? "video"
          : "audio");
      const isMissed =
        isCallMsg &&
        (msg.callVerdict === "Missed" ||
          String(msg.text || "").toLowerCase().includes("missed"));

      if (isMissed) {
        return callType === "video" ? "📹 Missed video call" : "📞 Missed voice call";
      }
      if (rawType === "Voice" || rawType === "Audio" || msg.subtype === "voice") {
        return "🎤 Voice message";
      }
      const txt = msg.text !== undefined ? msg.text : msg.message;
      if (txt) return txt;
      if (rawType === "Media" || msg.subtype === "img") {
        return "📷 Photo";
      }
      if (rawType === "Document" || msg.subtype === "doc") {
        return `📁 Document: ${msg.fileName || "File"}`;
      }
      if (rawType === "Sticker") {
        return "🌟 Sticker";
      }
      return "New message";
    };

    const handleDirectConversations = (data) => {
      if (Array.isArray(data)) {
        dispatch(FetchDirectConversations({ conversations: data }));

        // Check if any conversation in MongoDB has an unread message that was not notified yet (Home screen & Lock screen backup)
        if (typeof document !== "undefined" && document.hidden) {
          data.forEach((conv) => {
            const convId = (conv._id || conv.id || "").toString();
            if (!convId || isConversationMuted(convId)) return;

            const unreadCount = Number(conv.unread_count) || Number(conv.unread) || 0;
            if (unreadCount > 0 && conv.last_message) {
              const lastMsg = conv.last_message;
              const rawType = (lastMsg.type || lastMsg.subtype || "").toString().toLowerCase();
              const isCallMsg = rawType === "call";
              const isMissedCall =
                isCallMsg &&
                (lastMsg.callVerdict === "Missed" ||
                  String(lastMsg.text || "").toLowerCase().includes("missed"));
              if (isCallMsg && !isMissedCall) return;

              const msgId = (lastMsg._id || lastMsg.id || "").toString();
              const isOutgoing = (lastMsg.from?._id || lastMsg.from)?.toString() === user_id?.toString();
              if (msgId && !isOutgoing && !notifiedMessageIdsRef.current.has(msgId)) {
                notifiedMessageIdsRef.current.add(msgId);
                const otherUser = Array.isArray(conv.participants)
                  ? conv.participants.find(
                      (p) => (p?._id || p?.id || p)?.toString() !== user_id?.toString()
                    )
                  : null;
                const senderName =
                  conv.name ||
                  (otherUser
                    ? `${otherUser.firstName || ""} ${otherUser.lastName || ""}`.trim()
                    : "") ||
                  "Trackon";
                const senderAvatar = conv.img || otherUser?.avatar || "";
                const contentPreview = formatIncomingPreview(lastMsg);
                showOutsideNotification({
                  title: senderName,
                  body: contentPreview,
                  icon: senderAvatar,
                  conversation_id: convId,
                  messageId: msgId,
                  unreadCount: Math.max(1, unreadCount),
                  totalBadgeCount: Math.max(1, unreadCount),
                  playSound: true,
                });
              }
            }
          });
        }
      }
    };

    // Periodic MongoDB sync every 12 seconds when app is in background or phone is locked
    const bgMongoSyncInterval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden && socket && socket.connected && user_id) {
        socket.emit("get_direct_conversations", { user_id });
      }
    }, 12000);

    window.__openConversation = (convId) => {
      if (convId) {
        dispatch(SelectConversation({ room_id: convId }));
        navigate("/app");
      }
    };

    const handleSocketConnect = () => {
      socket.emit("user_connected", { user_id });
      fetchChatStatesFromServer();
      fetchGroupsFromServer();
      import("../../utils/webrtcConfig").then(({ fetchTurnCredentials }) => {
        import("../../utils/axios").then((module) => {
          fetchTurnCredentials(module.default);
        });
      });
    };

    if (!socket.connected) {
      connectSocket(user_id);
    } else {
      handleSocketConnect();
    }

    socket.on("connect", handleSocketConnect);
    socket.on("direct_conversations", handleDirectConversations);

    // New message
    socket.on("new_message", (data) => {
      const message = data?.message;
      if (!message) return;

      console.log("NEW MESSAGE:", data);

      const current_user_id = user_id || window.localStorage.getItem("user_id");
      const fromId = (message.from?._id || message.from)?.toString();
      const outgoing = fromId === current_user_id?.toString();
      const incoming = !outgoing;

      const msgUniqueId = (message._id || message.id || message.temp_id)?.toString();
      if (msgUniqueId) {
        notifiedMessageIdsRef.current.add(msgUniqueId);
      }

      const targetConvId = data.conversation_id?.toString();
      const isCurrentChat = Boolean(
        targetConvId &&
          (current_conversation_ref.current?.id?.toString() === targetConvId ||
            room_id_ref.current?.toString() === targetConvId)
      );

      const activePath = (pathname_ref.current || "").toLowerCase();
      const isChatsRoute =
        activePath === "/app" ||
        activePath === "/" ||
        activePath === "/index.html";
      const isSidebarCovering =
        !isDesktop_ref.current && Boolean(sideBar_ref.current?.open);

      // Only treat chat as actively viewed if window is visible, on the Chats route with a room open, and not covered by sidebar
      const isChatVisibleToUser =
        typeof document !== "undefined" &&
        !document.hidden &&
        isChatsRoute &&
        Boolean(room_id_ref.current) &&
        !isSidebarCovering &&
        isCurrentChat;

      const rawMsgType = message.type || message.subtype || "Text";
      const isCallMessage =
        String(rawMsgType).toLowerCase() === "call";
      const resolvedCallType =
        message.callType ||
        (String(message.text || message.message || "")
          .toLowerCase()
          .includes("video")
          ? "video"
          : "audio");

      if (targetConvId) {
        dispatch(
          AddDirectMessage({
            id: message._id || message.id,
            temp_id: message.temp_id,
            conversation_id: targetConvId,
            is_current_chat: isCurrentChat,
            type: isCallMessage ? "Call" : "msg",
            subtype: isCallMessage ? "Call" : rawMsgType,
            message: message.text !== undefined ? message.text : message.message,
            file: message.file,
            fileName: message.fileName || "",
            duration: message.duration || 0,
            callType: isCallMessage ? resolvedCallType : message.callType,
            callVerdict: message.callVerdict || "",
            callId: message.callId || "",
            song: message.song || null,
            reply: message.reply || "",
            starred: !!message.starred,
            reaction: message.reaction || "",
            reactions: message.reactions || [],
            deleted: !!message.deleted,
            edited: !!message.edited,
            editedAt: message.editedAt || null,
            pinned: !!message.pinned,
            viewOnce: !!message.viewOnce,
            viewedBy: message.viewedBy || [],
            expiresAt: message.expiresAt || null,
            encrypted: !!message.encrypted,
            encryptionMeta: message.encryptionMeta || null,
            forwarded: !!message.forwarded,
            location: message.location || null,
            poll: message.poll || null,
            status: message.status || (message.seen ? "seen" : "sent"),
            seen: Boolean(message.seen || message.status === "seen"),
            incoming,
            outgoing,
            from: (message.from?._id || message.from)?.toString(),
            to: (message.to?._id || message.to)?.toString(),
            created_at: message.created_at || message.createdAt || new Date().toISOString(),
          }),
        );

        if (isCurrentChat && incoming && isChatVisibleToUser && !isCallMessage) {
          socket.emit("mark_messages_seen", {
            conversation_id: data.conversation_id,
            user_id: current_user_id,
          });
        }
      }

      dispatch(
        UpdateConversationOnNewMessage({
          conversation_id: data.conversation_id,
          message,
          sender: data.sender,
          participants: data.participants,
          is_current:
            isChatVisibleToUser ||
            outgoing ||
            (isCallMessage && message.callVerdict === "Accepted"),
        }),
      );

      if (isCallMessage) {
        const hasConvInList = (conversations_ref.current || []).some(
          (c) =>
            c.id?.toString() === targetConvId ||
            c._id?.toString() === targetConvId
        );
        if (!hasConvInList) {
          dispatch(FetchDirectConversationsFromServer());
        }
      }

      // For normal ended/declined call history items, avoid triggering a message chime/popup
      const isMissedCallMsg =
        isCallMessage &&
        (message.callVerdict === "Missed" ||
          String(message.text || "").toLowerCase().includes("missed"));
      if (isCallMessage && !isMissedCallMsg) {
        return;
      }

      // Trigger notification & top pop-up for incoming message (or missed call)
      if (incoming) {
        const senderConv = (conversations_ref.current || []).find(
          (c) =>
            c.id?.toString() === data.conversation_id?.toString() ||
            c._id?.toString() === data.conversation_id?.toString()
        );
        const senderName =
          data.sender?.name ||
          senderConv?.name ||
          (message.from?.firstName
            ? `${message.from.firstName} ${message.from.lastName || ""}`.trim()
            : "New Message");
        const senderAvatar =
          data.sender?.avatar ||
          senderConv?.img ||
          message.from?.avatar ||
          "";

        let contentPreview = message.text || "";
        if (isMissedCallMsg) {
          contentPreview =
            resolvedCallType === "video"
              ? "📹 Missed video call"
              : "📞 Missed voice call";
        } else if (message.type === "Voice" || message.type === "Audio" || message.subtype === "voice") {
          contentPreview = "🎤 Voice message";
        } else if (!contentPreview) {
          if (message.type === "Media" || message.subtype === "img") {
            contentPreview = "📷 Photo";
          } else if (message.type === "Document" || message.subtype === "doc") {
            contentPreview = `📁 Document: ${message.fileName || "File"}`;
          } else if (message.type === "Sticker") {
            contentPreview = "🌟 Sticker";
          } else {
            contentPreview = "New message";
          }
        }

        const isMuted = isConversationMuted(data.conversation_id);
        const convUnread = (Number(senderConv?.unread) || 0) + (isChatVisibleToUser ? 0 : 1);
        const totalUnread =
          (conversations_ref.current || []).reduce(
            (sum, c) => sum + (Number(c.unread) || 0),
            0
          ) + (isChatVisibleToUser ? 0 : 1);

        if (!isMuted) {
          const hasAndroidBridge =
            typeof window !== "undefined" &&
            Boolean(window.AndroidNotificationBridge?.showNotificationWithBadge);
          const hasNativeNotifPerm = hasAndroidBridge
            ? Boolean(window.AndroidNotificationBridge?.hasPermission?.())
            : false;
          const nativeHandlesAlert =
            !isChatVisibleToUser && hasAndroidBridge && hasNativeNotifPerm;

          // Play Web chime & vibration unless Android's native notification channel handles it
          if (!nativeHandlesAlert) {
            playNotificationChime();

            if (typeof navigator !== "undefined" && navigator.vibrate) {
              try {
                navigator.vibrate([70, 40, 70]);
              } catch {
                // ignore
              }
            }
          }

          // 1. Show Top In-App Floating Popup Banner (when not currently in this chat, or window is hidden)
          if (!isChatVisibleToUser) {
            setInAppNotification({
              id: Date.now(),
              conversation_id: data.conversation_id,
              senderName,
              senderAvatar,
              contentPreview,
            });
          }

          // 2. WhatsApp-style Outside / Desktop Notification with Launcher Badge & visible unread count
          if (!isChatVisibleToUser) {
            showOutsideNotification({
              title: senderName,
              body: contentPreview,
              icon: senderAvatar,
              conversation_id: data.conversation_id,
              messageId: msgUniqueId || "",
              unreadCount: Math.max(1, convUnread),
              totalBadgeCount: Math.max(1, totalUnread),
              playSound: nativeHandlesAlert,
              onClick: () => {
                dispatch(SelectConversation({ room_id: data.conversation_id }));
                navigate("/app");
              },
            });
          } else {
            updateAppBadge(totalUnread);
          }
        } else {
          updateAppBadge(totalUnread);
        }
      }
    });

    // Message Deleted
    socket.on("message_deleted", (data) => {
      console.log("MESSAGE DELETED:", data);
      dispatch(DeleteDirectMessage(data));
    });

    // Message Reacted
    socket.on("message_reacted", (data) => {
      console.log("MESSAGE REACTED:", data);
      dispatch(ReactDirectMessage(data));
    });

    // Message Starred
    socket.on("message_starred", (data) => {
      console.log("MESSAGE STARRED:", data);
      dispatch(StarDirectMessage(data));
    });

    // Chat Deleted (on this device only)
    socket.on("chat_deleted", (data) => {
      console.log("CHAT DELETED:", data);
      dispatch(DeleteDirectConversation(data));
      if (room_id_ref.current && data.conversation_id && room_id_ref.current.toString() === data.conversation_id.toString()) {
        dispatch(SelectConversation({ room_id: null }));
      }
    });

    // Chat Cleared (on this device only)
    socket.on("chat_cleared", (data) => {
      console.log("CHAT CLEARED:", data);
      dispatch(ClearDirectMessages(data));
    });

    // Messages Seen (WhatsApp blue double ticks)
    socket.on("messages_seen", (data) => {
      console.log("MESSAGES SEEN:", data);
      dispatch(MarkMessagesSeen(data));
    });

    // Messages Delivered (WhatsApp double grey ticks)
    socket.on("messages_delivered", (data) => {
      console.log("MESSAGES DELIVERED:", data);
      dispatch(MarkMessagesDelivered(data));
    });

    // Start chat
    socket.on("start_chat", (data) => {
      console.log("START CHAT:", data);

      const existing_conversation = (conversations_ref.current || []).find(
        (el) => el?.id?.toString() === data._id?.toString(),
      );

      if (existing_conversation) {
        dispatch(
          UpdateDirectConversation({
            conversation: data,
          }),
        );
      } else {
        dispatch(
          AddDirectConversation({
            conversation: data,
          }),
        );
      }

      const current_user_id = user_id || window.localStorage.getItem("user_id");
      if (
        !data?.initiated_by ||
        data.initiated_by.toString() === current_user_id?.toString()
      ) {
        dispatch(
          SelectConversation({
            room_id: data._id,
          }),
        );
      }
    });

    // Call notification helpers for mobile heads-up banners & ringtones
    const getCallRoomId = (data) =>
      (data?.roomID || data?.room_id || data?.call_id || "").toString().trim();

    const pruneRoomMap = (map, maxAgeMs = 90000) => {
      const now = Date.now();
      for (const [k, ts] of map.entries()) {
        if (now - ts > maxAgeMs) {
          map.delete(k);
        }
      }
      if (map.size > 100) {
        const firstKey = map.keys().next().value;
        if (firstKey) map.delete(firstKey);
      }
    };

    const markCallRoomHandled = (roomId) => {
      if (!roomId) return;
      pruneRoomMap(handledCallRoomsRef.current);
      handledCallRoomsRef.current.set(roomId, Date.now());
      if (currentIncomingRoomRef.current === roomId) {
        currentIncomingRoomRef.current = "";
      }
    };

    const isCallRoomHandled = (roomId) => {
      if (!roomId) return false;
      pruneRoomMap(handledCallRoomsRef.current);
      return handledCallRoomsRef.current.has(roomId);
    };

    const triggerIncomingCallAlert = (data, callType) => {
      const fromUser = data?.from_user || {};
      const callerName =
        `${fromUser.firstName || ""} ${fromUser.lastName || ""}`.trim() ||
        data?.userName ||
        data?.caller_name ||
        "Incoming Call";
      const roomID = getCallRoomId(data);
      const avatarUrl = fromUser.avatar || data?.caller_avatar || "";
      const callerId = (
        fromUser._id ||
        data?.streamID ||
        data?.caller_id ||
        data?.from ||
        ""
      ).toString();

      if (roomID) {
        pruneRoomMap(alertedCallRoomsRef.current, 25000);
        if (alertedCallRoomsRef.current.has(roomID)) {
          return;
        }
        alertedCallRoomsRef.current.set(roomID, Date.now());
      }

      // Native Android notification with heads-up banner, ringtone, and Answer/Decline buttons
      if (typeof window !== "undefined" && window.AndroidNotificationBridge?.showIncomingCall) {
        window.AndroidNotificationBridge.showIncomingCall(
          callerName,
          callType,
          roomID,
          avatarUrl,
          callerId
        );
      } else {
        // Fallback for web desktop notifications (persistent until answered/ended like WhatsApp)
        showOutsideNotification({
          title: `Incoming ${callType === "video" ? "Video" : "Voice"} Call`,
          body: `${callerName} is calling you...`,
          icon: avatarUrl,
          tag: roomID ? `call_${roomID}` : "incoming_call",
          renotify: true,
          requireInteraction: true,
          playSound: true,
        });
      }
    };

    const isAnyCallSessionActive = () =>
      window.__activeCallSession === true ||
      Boolean(window.__activeCallSession?.active);

    const dismissIncomingCallAlert = (data) => {
      const roomID = getCallRoomId(data);
      const matchesCurrentIncoming =
        !roomID ||
        !currentIncomingRoomRef.current ||
        currentIncomingRoomRef.current === roomID;

      if (roomID) {
        markCallRoomHandled(roomID);
        alertedCallRoomsRef.current.delete(roomID);
      }

      if (matchesCurrentIncoming) {
        stopIncomingCallRingtone(true);
      }

      if (!isAnyCallSessionActive() && matchesCurrentIncoming) {
        currentIncomingRoomRef.current = "";
        dispatch(CloseAudioNotificationDialog());
        dispatch(CloseVideoNotificationDialog());
        dispatch(ResetAudioCallQueue());
        dispatch(ResetVideoCallQueue());
      }
    };

    const handleIncomingCallEvent = (data, callType) => {
      if (!data) return;
      const roomID = getCallRoomId(data);
      const callerId = (
        data?.from_user?._id ||
        data?.caller_id ||
        data?.from ||
        data?.streamID ||
        ""
      ).toString();

      if (callerId && user_id && callerId === user_id.toString()) {
        return;
      }

      if (roomID && isCallRoomHandled(roomID)) {
        return;
      }

      const isSessionActive = isAnyCallSessionActive();
      const activeCallRoom = (window.__activeCallSession?.roomID || "").toString().trim();
      const activeIncomingRoom = currentIncomingRoomRef.current;

      if (isSessionActive && roomID && activeCallRoom && activeCallRoom === roomID) {
        return;
      }

      const busyWithDifferentCall =
        isSessionActive ||
        (isCallActiveRef.current && (!activeIncomingRoom || (roomID && activeIncomingRoom !== roomID)));

      if (busyWithDifferentCall) {
        if (callerId) {
          socket.emit(
            callType === "video" ? "user_is_busy_video_call" : "user_is_busy_audio_call",
            {
              to: callerId,
              from: user_id,
              roomID,
              call_id: roomID,
            }
          );
        }
        return;
      }

      if (roomID) {
        currentIncomingRoomRef.current = roomID;
      }

      if (callType === "video") {
        dispatch(PushToVideoCallQueue(data));
      } else {
        dispatch(PushToAudioCallQueue(data));
      }
      triggerIncomingCallAlert(data, callType);
    };

    // Incoming audio call notification
    socket.on("audio_call_notification", (data) => {
      console.log("AUDIO CALL NOTIFICATION RECEIVED:", data);
      handleIncomingCallEvent(data, "audio");
    });

    // Incoming video call notification
    socket.on("video_call_notification", (data) => {
      console.log("VIDEO CALL NOTIFICATION RECEIVED:", data);
      handleIncomingCallEvent(data, "video");
    });

    // Dismiss incoming call notification when call is cancelled or missed
    socket.on("audio_call_denied", dismissIncomingCallAlert);
    socket.on("audio_call_missed", dismissIncomingCallAlert);
    socket.on("video_call_denied", dismissIncomingCallAlert);
    socket.on("video_call_missed", dismissIncomingCallAlert);
    socket.on("webrtc_call_ended", dismissIncomingCallAlert);

    // Handle Answer / Decline actions triggered directly from native Android notification bar
    const emitOrQueueSocketEvent = (eventName, payload) => {
      if (!socket) return;
      if (socket.connected) {
        socket.emit(eventName, payload);
      } else {
        socket.connect();
        socket.once("connect", () => {
          socket.emit(eventName, payload);
        });
      }
    };

    const handleNativeCallAction = (event) => {
      const { action, roomId, callType, callerId, callerName } = event.detail || {};
      console.log("Native call action received from Android:", action, roomId, callType);

      stopIncomingCallRingtone(true);

      const safeRoomId = (roomId || "").toString().trim();
      const safeCallerId = (callerId || "").toString().trim();
      if (!safeRoomId) return;

      const callData = {
        roomID: safeRoomId,
        call_id: safeRoomId,
        streamID: safeCallerId,
        from: safeCallerId,
        userID: user_id,
        userName: callerName || "Caller",
        from_user: {
          _id: safeCallerId,
          firstName: callerName || "Trackon",
          avatar: "",
        },
      };

      const signalPayload = {
        roomID: safeRoomId,
        call_id: safeRoomId,
        streamID: safeCallerId,
        to: safeCallerId,
        userID: user_id,
      };

      if (action === "answer") {
        markCallRoomHandled(safeRoomId);
        if (callType === "video") {
          dispatch(PushToVideoCallQueue(callData));
          dispatch(UpdateVideoCallDialog({ state: true }));
          emitOrQueueSocketEvent("video_call_accepted", signalPayload);
        } else {
          dispatch(PushToAudioCallQueue(callData));
          dispatch(UpdateAudioCallDialog({ state: true }));
          emitOrQueueSocketEvent("audio_call_accepted", signalPayload);
        }
      } else if (action === "decline") {
        markCallRoomHandled(safeRoomId);
        if (callType === "video") {
          dispatch(ResetVideoCallQueue());
          emitOrQueueSocketEvent("video_call_denied", signalPayload);
        } else {
          dispatch(ResetAudioCallQueue());
          emitOrQueueSocketEvent("audio_call_denied", signalPayload);
        }
      } else if (action === "open") {
        if (isCallRoomHandled(safeRoomId)) return;
        currentIncomingRoomRef.current = safeRoomId;
        if (callType === "video") {
          dispatch(PushToVideoCallQueue(callData));
        } else {
          dispatch(PushToAudioCallQueue(callData));
        }
      }
    };
    window.addEventListener("native_call_action", handleNativeCallAction);
    window.__dashboardReady = true;

    // Bridge Logged-in User State to Android Native for Persistent Background Service
    if (isLoggedIn && user_id) {
      const token = window.localStorage.getItem("token") || "";
      if (typeof window !== "undefined" && window.AndroidNotificationBridge?.setLoggedInUser) {
        try {
          window.AndroidNotificationBridge.setLoggedInUser(user_id, token, BASE_URL);
        } catch (e) {
          console.warn("Could not set logged in user on Android bridge:", e);
        }
      }
    }

    // Direct Reply Listener from Android System Notification Bar
    const handleNativeDirectReply = (e) => {
      const { conversation_id, text } = e.detail || {};
      if (!conversation_id || !text) return;
      const temp_id = "reply_" + Date.now() + "_" + Math.random().toString(36).substr(2, 6);
      const replyPayload = {
        conversation_id,
        message: text,
        temp_id,
      };
      if (socket.connected) {
        socket.emit("text_message", replyPayload);
      } else {
        enqueueOutboxEvent("text_message", replyPayload);
      }
      const createdAt = new Date().toISOString();
      const optimisticMsg = {
        id: temp_id,
        temp_id,
        type: "Text",
        subtype: "Text",
        text,
        message: text,
        from: user_id,
        incoming: false,
        outgoing: true,
        created_at: createdAt,
        conversation_id,
      };
      dispatch(AddDirectMessage(optimisticMsg));
      dispatch(
        UpdateConversationOnNewMessage({
          conversation_id,
          message: optimisticMsg,
          is_current: false,
        })
      );
      if (typeof window !== "undefined" && window.AndroidNotificationBridge?.clearConversationNotification) {
        window.AndroidNotificationBridge.clearConversationNotification(conversation_id);
      }
    };
    window.addEventListener("native_direct_reply", handleNativeDirectReply);

    // Check cold-started pending direct reply
    if (typeof window !== "undefined" && window.AndroidNotificationBridge?.getPendingDirectReply) {
      try {
        const pendingReplyStr = window.AndroidNotificationBridge.getPendingDirectReply();
        if (pendingReplyStr) {
          const pendingReply = JSON.parse(pendingReplyStr);
          handleNativeDirectReply({ detail: pendingReply });
        }
      } catch (err) {
        console.warn("Pending direct reply parse error:", err);
      }
    }


    // Check if cold-started by tapping Answer / Call notification from outer screen / home screen
    if (typeof window !== "undefined" && window.AndroidNotificationBridge?.getPendingCallAction) {
      try {
        const pendingStr = window.AndroidNotificationBridge.getPendingCallAction();
        if (pendingStr) {
          const pending = JSON.parse(pendingStr);
          window.AndroidNotificationBridge.clearPendingCallAction();
          handleNativeCallAction({ detail: pending });
        }
      } catch (err) {
        console.warn("Pending call action check warning:", err);
      }
    }

    // Automatically re-sync presence and conversations when user returns to app or switches away
    const handleVisibilityChange = () => {
      const current_user_id = user_id || window.localStorage.getItem("user_id");
      if (document.visibilityState === "visible") {
        if (socket && !socket.connected && current_user_id) {
          connectSocket(current_user_id);
        }
        if (socket && current_user_id) {
          socket.emit("app_presence_changed", { user_id: current_user_id, status: "Online" });
          socket.emit("user_connected", { user_id: current_user_id });
          socket.emit("get_direct_conversations", { user_id: current_user_id }, (conversations) => {
            if (Array.isArray(conversations)) {
              dispatch(FetchDirectConversations({ conversations }));
            }
          });
        }
      } else {
        // App put in background / minimized
        // Only set offline if no ongoing call is active
        const hasActiveCall = Boolean(
          window.__activeCallSession === true ||
            window.__activeCallSession?.active ||
            isCallActiveRef.current
        );
        if (!hasActiveCall && socket && current_user_id) {
          socket.emit("app_presence_changed", { user_id: current_user_id, status: "Offline" });
        }
      }
    };

    const handleBeforeUnload = () => {
      const current_user_id = user_id || window.localStorage.getItem("user_id");
      if (socket && current_user_id) {
        socket.emit("app_presence_changed", { user_id: current_user_id, status: "Offline" });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handleBeforeUnload);
    window.addEventListener("beforeunload", handleBeforeUnload);

    // Real-time user online/offline status updates across all connected devices
    socket.on("user_status_changed", (data) => {
      console.log("USER STATUS CHANGED:", data);
      if (data?.user_id) {
        dispatch(UpdateUserOnlineStatus(data));
      }
    });

    // New friend request received -> real-time notification + sound + refresh badge/list
    socket.on("new_friend_request", (data) => {
      const senderObj = data?.sender || {};
      const senderName =
        `${senderObj.firstName || ""} ${senderObj.lastName || ""}`.trim() ||
        "Someone";
      const senderAvatar = senderObj.avatar || "";
      const bodyText =
        data?.message || `${senderName} sent you a friend request`;

      dispatch(FetchFriendRequests());
      playNotificationChime();

      const openRequestsTab = () => {
        navigate("/app");
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent("open_friend_requests_tab"));
        }, 50);
      };

      setInAppNotification({
        id: `fr_${data?.request_id || Date.now()}`,
        senderName: "New Friend Request",
        senderAvatar,
        contentPreview: `👋 ${senderName} sent you a friend request — Tap to view`,
        onClick: openRequestsTab,
      });

      showOutsideNotification({
        title: "New Friend Request",
        body: `👋 ${bodyText}`,
        icon: senderAvatar,
        playSound: false, // Already played chime above
        onClick: openRequestsTab,
      });

      dispatch(
        showSnackbar({
          severity: "info",
          message: `👋 ${bodyText}`,
        }),
      );
    });

    // Friend request accepted -> immediately add both users to each other's chat list + notify
    socket.on("request_accepted", (data) => {
      const current_user_id = (
        user_id || window.localStorage.getItem("user_id") || ""
      ).toString();

      if (data?.conversation) {
        const convId = (
          data.conversation._id || data.conversation.id
        )?.toString();
        const existing_conversation = (conversations_ref.current || []).find(
          (el) => el?.id?.toString() === convId,
        );

        if (existing_conversation) {
          dispatch(
            UpdateDirectConversation({
              conversation: data.conversation,
            }),
          );
        } else {
          dispatch(
            AddDirectConversation({
              conversation: data.conversation,
              setCurrent: false,
            }),
          );
        }
      }

      dispatch(FetchFriends());
      dispatch(FetchFriendRequests());
      dispatch(FetchUsers());
      dispatch(FetchDirectConversationsFromServer());

      const acceptedById = (
        data?.accepted_by?._id || data?.accepted_by || ""
      ).toString();
      const accepterName = data?.accepted_by
        ? `${data.accepted_by.firstName || ""} ${data.accepted_by.lastName || ""}`.trim() ||
          "Your friend"
        : "Your friend";
      const accepterAvatar = data?.accepted_by?.avatar || "";
      const convId = (
        data?.conversation?._id || data?.conversation?.id || ""
      ).toString();

      if (acceptedById && acceptedById !== current_user_id) {
        playNotificationChime();
        setInAppNotification({
          id: `fa_${data?.request_id || Date.now()}`,
          senderName: accepterName,
          senderAvatar: accepterAvatar,
          contentPreview: "✅ Accepted your friend request! Tap to start chatting",
          conversation_id: convId || undefined,
        });
        showOutsideNotification({
          title: "Friend Request Accepted",
          body: `✅ ${accepterName} accepted your friend request! Start chatting now.`,
          icon: accepterAvatar,
          conversation_id: convId || undefined,
          playSound: false,
          onClick: () => {
            if (convId) {
              dispatch(SelectConversation({ room_id: convId }));
            }
            navigate("/app");
          },
        });
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message:
            data?.message ||
            "Friend request accepted! Added to your chat list.",
        }),
      );
    });

    // Friend request sent
    socket.on("request_sent", (data) => {
      dispatch(
        showSnackbar({
          severity: "success",
          message: data.message,
        }),
      );
    });

    // Status socket events
    socket.on("new_status", (data) => {
      dispatch(FetchAllStatuses());
      const authorId = (data?.author?._id || data?.author)?.toString();
      const current_user_id = user_id || window.localStorage.getItem("user_id");
      if (authorId && authorId !== current_user_id?.toString()) {
        const authorName = `${data.author?.firstName || "Someone"} ${data.author?.lastName || ""}`.trim();
        dispatch(
          showSnackbar({
            severity: "info",
            message: `${authorName} posted a new status!`,
          })
        );
      }
    });

    socket.on("status_deleted", () => {
      dispatch(FetchAllStatuses());
    });

    socket.on("status_viewed", (data) => {
      const current_user_id = user_id || window.localStorage.getItem("user_id");
      if (data?.authorId?.toString() === current_user_id?.toString()) {
        dispatch(FetchAllStatuses());
      }
    });

    socket.on("chat_states_updated", hydrateChatStates);
    socket.on("groups_updated", () => {
      fetchGroupsFromServer();
    });
    socket.on("call_history_updated", (data) => {
      dispatch(FetchCallLogs());
      dispatch(FetchDirectConversationsFromServer());
      window.dispatchEvent(new CustomEvent("call_history_updated", { detail: data }));
    });

    // Listen for service worker notification click navigation
    const handleServiceWorkerMessage = (event) => {
      if (event.data?.type === "SELECT_CONVERSATION" && event.data?.conversation_id) {
        dispatch(SelectConversation({ room_id: event.data.conversation_id }));
      }
    };

    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    }

    // Cleanup
    return () => {
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
      }
      socket?.off("connect", handleSocketConnect);
      socket?.off("direct_conversations", handleDirectConversations);
      socket?.off("new_friend_request");
      socket?.off("request_accepted");
      socket?.off("request_sent");
      socket?.off("start_chat");
      socket?.off("new_message");
      socket?.off("message_deleted");
      socket?.off("chat_deleted");
      socket?.off("chat_cleared");
      socket?.off("message_reacted");
      socket?.off("message_starred");
      socket?.off("audio_call_notification");
      socket?.off("video_call_notification");
      socket?.off("audio_call_denied", dismissIncomingCallAlert);
      socket?.off("audio_call_missed", dismissIncomingCallAlert);
      socket?.off("video_call_denied", dismissIncomingCallAlert);
      socket?.off("video_call_missed", dismissIncomingCallAlert);
      socket?.off("webrtc_call_ended", dismissIncomingCallAlert);
      window.__dashboardReady = false;
      window.removeEventListener("native_call_action", handleNativeCallAction);
      window.removeEventListener("native_direct_reply", handleNativeDirectReply);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handleBeforeUnload);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      socket?.off("user_status_changed");
      clearInterval(bgMongoSyncInterval);
      socket?.off("new_status");
      socket?.off("status_deleted");
      socket?.off("status_viewed");
      socket?.off("chat_states_updated");
      socket?.off("groups_updated");
      socket?.off("call_history_updated");
      socket?.off("messages_seen");
      socket?.off("messages_delivered");
    };
  }, [isLoggedIn, user_id, dispatch, navigate]);

  const handleRefreshApp = React.useCallback(async () => {
    try {
      if (!socket?.connected && user_id) {
        connectSocket(user_id);
      }

      await dispatch(FetchDirectConversationsFromServer());

      if (socket?.connected && user_id) {
        socket.emit("get_direct_conversations", { user_id }, (data) => {
          dispatch(FetchDirectConversations({ conversations: data || [] }));
        });
      }

      dispatch(FetchUserProfile());
      dispatch(FetchAllStatuses());

      window.dispatchEvent(new CustomEvent("app_refresh"));

      await new Promise((res) => setTimeout(res, 600));
    } catch (err) {
      console.error("App refresh error:", err);
    }
  }, [dispatch, user_id]);

  // If user is not logged in
  if (!isLoggedIn) {
    return <Navigate to="/auth/login" replace />;
  }



  // Show BottomNav and top swipe tabs only on top-level tabs outside active mobile chats/sidebars
  const isMainTabs = isMainTabPathname(location.pathname);
  const isInsideChat =
    isChatsTabPathname(location.pathname) &&
    (room_id !== null || (!isDesktop && Boolean(sideBar?.open)));

  return (
    <SwipeTabsProvider>
      <Box
        sx={{
          display: "flex",
          flexDirection: isDesktop ? "row" : "column",
          width: "100%",
          maxWidth: "100vw",
          height: "100%",
          maxHeight: "100%",
          minHeight: 0,
          overflow: "hidden",
          backgroundColor:
            theme.palette.mode === "light"
              ? "#F8FAFF"
              : theme.palette.background.paper,
          pt: isDesktop ? 0 : "var(--safe-top, 0px)",
        }}
      >
        {isDesktop && <SideBar />}

        <Box
          sx={{
            flex: 1,
            width: "100%",
            height: "100%",
            minWidth: 0,
            minHeight: 0,
            overflow: "hidden",
            display: "flex",
            position: "relative",
          }}
        >
          <PullToRefresh onRefresh={handleRefreshApp}>
            {isMainTabs ? (
              <SwipeableTabs swipeDisabled={isInsideChat} />
            ) : (
              <Outlet />
            )}
          </PullToRefresh>
        </Box>

        {!isDesktop && !isInsideChat && <BottomNav />}

        {/* First Time Account Notification Permission Pop-up */}
        <FirstTimeNotificationDialog />

        {/* Top In-App Floating Message Notification Popup */}
        <InAppNotification
          notification={inAppNotification}
          onClose={() => setInAppNotification(null)}
          onOpen={(cid) => {
            dispatch(SelectConversation({ room_id: cid }));
            navigate("/app");
          }}
        />
      </Box>

      {/* Audio call notification */}
      {open_audio_notification_dialog && (
        <AudioCallNotification
          open={open_audio_notification_dialog}
          handleClose={handleCloseAudioNotificationDialog}
        />
      )}

      {/* Audio call dialog */}
      {open_audio_dialog && (
        <AudioCallDialog
          open={open_audio_dialog}
          handleClose={handleCloseAudioDialog}
        />
      )}

      {/* Video call notification */}
      {open_video_notification_dialog && (
        <VideoCallNotification
          open={open_video_notification_dialog}
          handleClose={handleCloseVideoNotificationDialog}
        />
      )}

      {/* Video call dialog */}
      {open_video_dialog && (
        <VideoCallDialog
          open={open_video_dialog}
          handleClose={handleCloseVideoDialog}
        />
      )}

      {/* Floating In-App PiP Mini Call Overlay */}
      <CallMiniOverlay
        active={open_audio_dialog || open_video_dialog}
        callType={open_video_dialog ? "video" : "audio"}
        partnerName={activeCallPartnerName}
        onExpand={() => {
          window.dispatchEvent(new CustomEvent("expand_active_call"));
        }}
        onEnd={() => {
          window.dispatchEvent(new CustomEvent("end_active_call"));
        }}
      />
    </SwipeTabsProvider>
  );
};

export default DashboardLayout;

