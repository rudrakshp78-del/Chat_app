import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, CircularProgress, Stack, Typography, useTheme } from "@mui/material";
import { useDispatch, useSelector } from "react-redux";
import { getSavedWallpaper, WHATSAPP_DOODLE_SVG } from "../../utils/wallpaperHelpers";

import Header from "./Header";
import Message from "./Message";
import Footer from "./Footer";
import ChatEnhancementsBar from "./ChatEnhancementsBar";
import { socket } from "../../socket";
import {
  FetchCurrentMessages,
  PrependOlderMessages,
  SetLoadingOlder,
  SetCurrentConversation,
  ClearDirectMessages,
  MergeCallHistoryMessages,
} from "../../redux/slices/Conversation";
import { FetchCallLogs, showSnackbar } from "../../redux/slices/app";
import axios from "../../utils/axios";
import {
  getChatRetentionMode,
  areReadReceiptsEnabled,
  isPersonBlocked,
  togglePersonBlocked,
  getChatClearedTimestamp,
  setChatClearedTimestamp,
} from "../../utils/chatSettingsHelpers";

const buildCallChatText = (callType, verdict) => {
  const isVideo = callType === "video";
  const label = isVideo ? "Video" : "Voice";
  const lower = isVideo ? "video" : "voice";
  switch (verdict) {
    case "Accepted":
      return `${label} call ended`;
    case "Denied":
      return `Declined ${lower} call`;
    case "Busy":
      return `${label} call (Busy)`;
    case "Missed":
    default:
      return `Missed ${lower} call`;
  }
};

const computeLocalCallDuration = (callDoc) => {
  if (typeof callDoc?.duration === "number" && callDoc.duration >= 0) {
    return callDoc.duration;
  }
  if (callDoc?.verdict !== "Accepted" || !callDoc?.endedAt) return 0;
  const startRef = callDoc.acceptedAt || callDoc.startedAt;
  if (!startRef) return 0;
  const diff = Math.floor(
    (new Date(callDoc.endedAt).getTime() - new Date(startRef).getTime()) / 1000
  );
  return diff > 0 ? diff : 0;
};

const Conversation = () => {
  const dispatch = useDispatch();
  const { room_id, call_logs = [] } = useSelector((state) => state.app);
  const { conversations, current_conversation, pagination_by_conversation, current_messages } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { user_id } = useSelector((state) => state.auth);
  const current_user_id = user_id || window.localStorage.getItem("user_id");

  const partnerUserId = useMemo(() => {
    if (current_conversation?.user_id) return current_conversation.user_id.toString();
    const found = (conversations || []).find(
      (c) => c?.id?.toString() === room_id?.toString()
    );
    if (found?.user_id) return found.user_id.toString();
    if (Array.isArray(current_conversation?.participants)) {
      const other = current_conversation.participants.find(
        (p) => (p?._id || p)?.toString() !== current_user_id?.toString()
      );
      if (other) return (other?._id || other)?.toString();
    }
    return null;
  }, [current_conversation, conversations, room_id, current_user_id]);

  const currentMessagesRef = useRef(current_messages);
  useEffect(() => {
    currentMessagesRef.current = current_messages;
  }, [current_messages]);

  const callLogsRef = useRef(call_logs);
  useEffect(() => {
    callLogsRef.current = call_logs;
  }, [call_logs]);

  const [blocked, setBlocked] = useState(() => isPersonBlocked(room_id));

  const messagesContainerRef = useRef(null);
  const isLoadingOlderRef = useRef(false);

  const activeConvIdStr = room_id ? String(room_id) : "";
  const pagination = useMemo(() => {
    return (
      pagination_by_conversation?.[activeConvIdStr] || {
        has_more: true,
        cursor: null,
        before_id: null,
        isLoadingOlder: false,
      }
    );
  }, [pagination_by_conversation, activeConvIdStr]);

  const paginationRef = useRef(pagination);
  useEffect(() => {
    paginationRef.current = pagination;
    isLoadingOlderRef.current = Boolean(pagination?.isLoadingOlder);
  }, [pagination]);

  useEffect(() => {
    setBlocked(isPersonBlocked(room_id));
  }, [room_id]);

  useEffect(() => {
    const syncBlocked = () => setBlocked(isPersonBlocked(room_id));
    window.addEventListener("friendship_updated", syncBlocked);
    window.addEventListener("privacy_settings_changed", syncBlocked);
    return () => {
      window.removeEventListener("friendship_updated", syncBlocked);
      window.removeEventListener("privacy_settings_changed", syncBlocked);
    };
  }, [room_id]);

  const conversationsRef = useRef(conversations);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  const currentConvIdRef = useRef(current_conversation?.id);
  useEffect(() => {
    currentConvIdRef.current = current_conversation?.id;
  }, [current_conversation]);

  useEffect(() => {
    if (!room_id || !Array.isArray(conversations)) return;
    const current = conversations.find(
      (el) => el?.id?.toString() === room_id.toString()
    );
    if (current && currentConvIdRef.current?.toString() !== room_id.toString()) {
      dispatch(SetCurrentConversation(current));
    }
  }, [conversations, room_id, dispatch]);

  // Load older messages for cursor-based upward scrolling (Requirement 2 & 3)
  const loadOlderMessages = useCallback(() => {
    const container = messagesContainerRef.current;
    const currentPagination = paginationRef.current;
    if (
      !container ||
      !activeConvIdStr ||
      !currentPagination?.has_more ||
      isLoadingOlderRef.current ||
      !socket.connected
    ) {
      return;
    }

    isLoadingOlderRef.current = true;
    dispatch(SetLoadingOlder({ conversation_id: activeConvIdStr, isLoading: true }));

    const prevScrollHeight = container.scrollHeight;
    const prevScrollTop = container.scrollTop;

    socket.emit(
      "get_messages",
      {
        conversation_id: activeConvIdStr,
        user_id: current_user_id,
        limit: 25,
        before: currentPagination.cursor,
        before_id: currentPagination.before_id,
      },
      (response) => {
        isLoadingOlderRef.current = false;
        const msgs = Array.isArray(response) ? response : (response?.messages || []);
        const hasMore = Array.isArray(response) ? false : Boolean(response?.has_more);
        const cursor = Array.isArray(response) ? null : response?.cursor;
        const before_id = Array.isArray(response) ? null : response?.before_id;

        dispatch(
          PrependOlderMessages({
            conversation_id: activeConvIdStr,
            messages: msgs,
            has_more: hasMore,
            cursor,
            before_id,
          })
        );

        // Preserve scroll position so reading view does not jump
        requestAnimationFrame(() => {
          if (container) {
            const newScrollHeight = container.scrollHeight;
            const diff = newScrollHeight - prevScrollHeight;
            container.scrollTop = prevScrollTop + diff;
          }
        });
      }
    );
  }, [activeConvIdStr, current_user_id, dispatch]);

  const handleScroll = (e) => {
    const container = e.currentTarget;
    if (!container) return;
    if (
      container.scrollTop < 80 &&
      paginationRef.current?.has_more &&
      !isLoadingOlderRef.current &&
      socket.connected &&
      activeConvIdStr
    ) {
      loadOlderMessages();
    }
  };

  const mergeCallsIntoTimeline = useCallback(
    (rawCalls, convId, partnerId) => {
      if (!convId || !Array.isArray(rawCalls) || rawCalls.length === 0) return;
      const clearedAt = getChatClearedTimestamp(convId, current_user_id);
      const existingMsgs = currentMessagesRef.current || [];
      const activePag = paginationRef.current;
      const hasPaginationBoundary =
        Boolean(activePag?.has_more) && existingMsgs.length >= 25;
      const oldestMsgMs = hasPaginationBoundary
        ? existingMsgs.reduce((minTs, m) => {
            const ts = m?.created_at ? new Date(m.created_at).getTime() : NaN;
            return !isNaN(ts) && ts < minTs ? ts : minTs;
          }, Infinity)
        : 0;

      const nowMs = Date.now();
      const mapped = rawCalls
        .filter((c) => {
          if (!c || !c._id) return false;
          const fromId = (c.from?._id || c.from || "").toString();
          const toId = (c.to?._id || c.to || "").toString();
          if (partnerId) {
            const involvesPartner =
              fromId === partnerId.toString() || toId === partnerId.toString();
            if (!involvesPartner) return false;
          }
          const startedMs = c.startedAt ? new Date(c.startedAt).getTime() : 0;
          const isFinalized =
            c.status === "Ended" ||
            Boolean(c.verdict) ||
            (startedMs > 0 && nowMs - startedMs > 45000);
          if (!isFinalized) return false;

          const callTs = new Date(c.endedAt || c.startedAt || 0).getTime();
          if (!callTs || isNaN(callTs)) return false;
          if (clearedAt > 0 && callTs <= clearedAt) return false;
          if (hasPaginationBoundary && isFinite(oldestMsgMs) && callTs < oldestMsgMs) {
            return false;
          }
          return true;
        })
        .map((c) => {
          const callType = c.callType === "video" ? "video" : "audio";
          const verdict = c.verdict || "Missed";
          const fromId = (c.from?._id || c.from || "").toString();
          const toId = (c.to?._id || c.to || "").toString();
          const wasAccepted = verdict === "Accepted";
          return {
            _id: `call_${c._id}`,
            id: `call_${c._id}`,
            type: "Call",
            subtype: "Call",
            callType,
            callVerdict: verdict,
            callId: c._id.toString(),
            from: fromId,
            to: toId,
            duration: computeLocalCallDuration(c),
            text: buildCallChatText(callType, verdict),
            status: wasAccepted ? "seen" : "delivered",
            seen: wasAccepted,
            created_at: c.endedAt || c.startedAt || new Date().toISOString(),
          };
        });

      if (mapped.length > 0) {
        dispatch(
          MergeCallHistoryMessages({
            conversation_id: convId,
            callMessages: mapped,
          })
        );
      }
    },
    [current_user_id, dispatch]
  );

  const syncChatCallHistoryFallback = useCallback(
    async (convId, partnerId) => {
      if (!convId) return;
      const queryTarget = partnerId || convId;
      try {
        const res = await axios.get(`/user/chat-call-history/${queryTarget}`);
        if (Array.isArray(res?.data?.data)) {
          mergeCallsIntoTimeline(res.data.data, convId, partnerId);
          return;
        }
      } catch {
        // Fallback to Redux call_logs when older backend doesn't expose /chat-call-history
      }
      if (Array.isArray(callLogsRef.current) && callLogsRef.current.length > 0) {
        mergeCallsIntoTimeline(callLogsRef.current, convId, partnerId);
      }
    },
    [mergeCallsIntoTimeline]
  );

  useEffect(() => {
    const activeRoomId = room_id;
    let received = false;
    const retryTimers = [];

    const clearRetries = () => {
      while (retryTimers.length > 0) {
        clearTimeout(retryTimers.pop());
      }
    };

    const requestMessages = () => {
      if (!activeRoomId || !socket.connected) return;
      socket.emit(
        "get_messages",
        {
          conversation_id: activeRoomId,
          user_id: current_user_id,
          limit: 25,
        },
        (response) => {
          received = true;
          clearRetries();
          const msgs = Array.isArray(response) ? response : (response?.messages || []);
          const hasMore = Array.isArray(response) ? false : Boolean(response?.has_more);
          const cursor = Array.isArray(response) ? null : response?.cursor;
          const before_id = Array.isArray(response) ? null : response?.before_id;

          dispatch(
            FetchCurrentMessages({
              messages: msgs,
              conversation_id: activeRoomId,
              has_more: hasMore,
              cursor,
              before_id,
            })
          );

          syncChatCallHistoryFallback(activeRoomId, partnerUserId);
        }
      );

      if (areReadReceiptsEnabled()) {
        socket.emit("mark_messages_seen", {
          conversation_id: activeRoomId,
          user_id: current_user_id,
        });
      }
    };

    const scheduleMessagesFetch = () => {
      received = false;
      clearRetries();
      requestMessages();

      // Single safe fallback timer if no response was received (prevents multiple duplicate calls)
      const fallbackTimer = setTimeout(() => {
        if (!received && socket.connected) {
          requestMessages();
        }
      }, 3500);
      retryTimers.push(fallbackTimer);
    };

    const handleAppRefresh = () => {
      if (activeRoomId) {
        scheduleMessagesFetch();
      }
    };

    const handleCallHistoryUpdated = (e) => {
      if (!activeRoomId) return;
      const detail = e?.detail || {};
      const detailConv = detail.conversation_id?.toString();
      const detailRemote = detail.remoteUserID?.toString();
      const matchesConv = !detailConv || detailConv === activeRoomId.toString();
      const matchesPartner =
        !detailRemote || !partnerUserId || detailRemote === partnerUserId.toString();

      if (!matchesConv && !matchesPartner) return;

      const callId = detail.call_id?.toString();
      const alreadyHasCall =
        callId &&
        (currentMessagesRef.current || []).some(
          (m) => m?.callId && m.callId.toString() === callId
        );

      if (!alreadyHasCall) {
        if (
          socket.connected &&
          (!currentMessagesRef.current || currentMessagesRef.current.length <= 25)
        ) {
          requestMessages();
        } else {
          syncChatCallHistoryFallback(activeRoomId, partnerUserId);
        }
      }
    };

    window.addEventListener("app_refresh", handleAppRefresh);
    window.addEventListener("call_history_updated", handleCallHistoryUpdated);

    const onScopedRefresh = (payload) => {
      if (
        !payload?.conversation_id ||
        String(payload.conversation_id) === String(activeRoomId)
      ) {
        scheduleMessagesFetch();
      }
    };

    if (activeRoomId) {
      const current = (conversationsRef.current || []).find(
        (el) => el?.id?.toString() === activeRoomId?.toString()
      );
      if (current && currentConvIdRef.current?.toString() !== activeRoomId.toString()) {
        dispatch(SetCurrentConversation(current));
      }

      scheduleMessagesFetch();
      if (!socket.connected) {
        syncChatCallHistoryFallback(activeRoomId, partnerUserId);
      }
      if (!callLogsRef.current || callLogsRef.current.length === 0) {
        dispatch(FetchCallLogs());
      }
      socket.on("connect", scheduleMessagesFetch);
      socket.on("message_edited", onScopedRefresh);
      socket.on("message_pinned", onScopedRefresh);
      socket.on("poll_updated", onScopedRefresh);
      socket.on("messages_expired", onScopedRefresh);
      socket.on("view_once_opened", onScopedRefresh);
    }

    return () => {
      clearRetries();
      socket.off("connect", scheduleMessagesFetch);
      socket.off("message_edited", onScopedRefresh);
      socket.off("message_pinned", onScopedRefresh);
      socket.off("poll_updated", onScopedRefresh);
      socket.off("messages_expired", onScopedRefresh);
      socket.off("view_once_opened", onScopedRefresh);
      window.removeEventListener("app_refresh", handleAppRefresh);
      window.removeEventListener("call_history_updated", handleCallHistoryUpdated);
    };
  }, [room_id, partnerUserId, dispatch, current_user_id, syncChatCallHistoryFallback]);

  // Only clear "after_viewing" chat when actually leaving the conversation room_id (NOT when partnerUserId resolves!)
  useEffect(() => {
    const leavingRoomId = room_id;
    return () => {
      if (leavingRoomId && getChatRetentionMode(leavingRoomId) === "after_viewing") {
        setChatClearedTimestamp(leavingRoomId, current_user_id);
        if (socket.connected) {
          socket.emit("clear_chat", {
            conversation_id: leavingRoomId,
            user_id: current_user_id,
          });
        }
        dispatch(ClearDirectMessages({ conversation_id: leavingRoomId }));
      }
    };
  }, [room_id, current_user_id, dispatch]);

  useEffect(() => {
    if (room_id && partnerUserId && Array.isArray(call_logs) && call_logs.length > 0) {
      mergeCallsIntoTimeline(call_logs, room_id.toString(), partnerUserId);
    }
  }, [room_id, partnerUserId, call_logs, mergeCallsIntoTimeline]);

  const theme = useTheme();
  const [wallpaper, setWallpaper] = useState(getSavedWallpaper);

  useEffect(() => {
    const handleWallpaperChange = (e) => {
      setWallpaper(e.detail || getSavedWallpaper());
    };
    window.addEventListener("chat_wallpaper_changed", handleWallpaperChange);
    return () => {
      window.removeEventListener("chat_wallpaper_changed", handleWallpaperChange);
    };
  }, []);

  const isDarkMode = theme.palette.mode === "dark";

  const getWallpaperStyle = () => {
    const baseColor =
      wallpaper.type === "solid"
        ? wallpaper.color
        : isDarkMode
        ? "#0B141A"
        : "#EFEAE2";

    if (wallpaper.type === "image" && wallpaper.imageUrl) {
      return {
        backgroundImage: `url(${wallpaper.imageUrl})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      };
    }

    if (wallpaper.overlayDoodles) {
      return {
        backgroundColor: baseColor,
        backgroundImage: `url("${WHATSAPP_DOODLE_SVG}")`,
        backgroundRepeat: "repeat",
      };
    }

    return {
      backgroundColor: baseColor,
    };
  };

  return (
    <Stack
      sx={{
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,

        display: "flex",
        flexDirection: "column",

        overflow: "hidden",
      }}
    >
      {/* ================= HEADER ================= */}
      <Box
        sx={{
          width: "100%",
          flexShrink: 0,
        }}
      >
        <Header />
      </Box>

      {/* ================= ENHANCEMENTS BAR (Pinned, Typing, Listen Together, AI, Tools) ================= */}
      <ChatEnhancementsBar
        conversationId={activeConvIdStr}
        partnerUserId={partnerUserId}
        partnerName={current_conversation?.name}
        currentMessages={current_messages}
      />

      {/* ================= MESSAGES CONTAINER ================= */}
      <Box
        ref={messagesContainerRef}
        onScroll={handleScroll}
        sx={{
          flex: 1,

          minWidth: 0,
          minHeight: 0,

          width: "100%",
          display: "flex",
          flexDirection: "column",

          overflowY: "auto",
          overflowX: "hidden",

          scrollbarWidth: "thin",
          position: "relative",
          ...getWallpaperStyle(),
        }}
      >
        {wallpaper.dimming > 0 && (
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              bgcolor: `rgba(0, 0, 0, ${wallpaper.dimming / 100})`,
              pointerEvents: "none",
              zIndex: 0,
            }}
          />
        )}
        <Box
          sx={{
            position: "relative",
            zIndex: 1,
            width: "100%",
            mt: "auto",
          }}
        >
          {/* Top spinner while loading older messages */}
          {pagination?.isLoadingOlder && (
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                py: 1.5,
                gap: 1,
              }}
            >
              <CircularProgress size={18} thickness={4} />
              <Typography variant="caption" color="text.secondary">
                Loading older messages...
              </Typography>
            </Box>
          )}

          {/* Beginning of chat notice when all older messages are loaded */}
          {!pagination?.has_more && current_messages?.length >= 25 && (
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                py: 1,
              }}
            >
              <Typography variant="caption" sx={{ color: "text.disabled", fontSize: 11 }}>
                Beginning of chat history
              </Typography>
            </Box>
          )}

          <Message menu={true} />
        </Box>
      </Box>

      {/* ================= FOOTER ================= */}
      <Box
        sx={{
          width: "100%",
          flexShrink: 0,
        }}
      >
        {blocked ? (
          <Box
            sx={{
              p: 2,
              textAlign: "center",
              bgcolor:
                theme.palette.mode === "light"
                  ? "#F8FAFF"
                  : theme.palette.background.paper,
              borderTop: `1px solid ${theme.palette.divider}`,
            }}
          >
            <Stack
              direction="row"
              spacing={1.5}
              alignItems="center"
              justifyContent="center"
            >
              <Typography variant="body2" color="text.secondary">
                🚫 You blocked{" "}
                <strong>{current_conversation?.name || "this contact"}</strong>.
              </Typography>
              <Button
                size="small"
                variant="outlined"
                color="primary"
                onClick={() => {
                  togglePersonBlocked(room_id, current_conversation?.name);
                  setBlocked(false);
                  dispatch(
                    showSnackbar({
                      severity: "success",
                      message: `Unblocked ${
                        current_conversation?.name || "contact"
                      }`,
                    })
                  );
                }}
                sx={{ textTransform: "none", borderRadius: 99 }}
              >
                Tap to Unblock
              </Button>
            </Stack>
          </Box>
        ) : (
          <Footer />
        )}
      </Box>
    </Stack>
  );
};

export default Conversation;
