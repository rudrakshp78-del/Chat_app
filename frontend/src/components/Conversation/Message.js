import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Stack, Typography } from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { useSelector } from "react-redux";

import {
  MediaMsg,
  TextMsg,
  Timeline,
  ReplyMsg,
  LinkMsg,
  DocMsg,
  VoiceMsg,
  VideoMsg,
  CallMsg,
} from "./MsgType";
import { PollMsg, LocationMsg } from "./RichMessageCards";
import { fMessageDayDivider } from "../../utils/formatTime";
import {
  getChatRetentionMode,
  getRetentionInfo,
} from "../../utils/chatSettingsHelpers";
import { ChatRetentionDialog } from "../PersonSettingsDialogs";

const isDifferentDay = (d1, d2) => {
  if (!d1 || !d2) return false;
  const date1 = new Date(d1);
  const date2 = new Date(d2);
  if (isNaN(date1.getTime()) || isNaN(date2.getTime())) return false;
  return (
    date1.getFullYear() !== date2.getFullYear() ||
    date1.getMonth() !== date2.getMonth() ||
    date1.getDate() !== date2.getDate()
  );
};

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const Message = ({ menu, starredOnly = false }) => {
  const theme = useTheme();
  const { current_messages, search_query, current_conversation } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { room_id } = useSelector((state) => state.app);
  const activeConvId =
    room_id || current_conversation?.id || current_conversation?._id;

  const [retentionMode, setRetentionMode] = useState(() =>
    getChatRetentionMode(activeConvId)
  );
  const [openRetentionDialog, setOpenRetentionDialog] = useState(false);

  useEffect(() => {
    setRetentionMode(getChatRetentionMode(activeConvId));
  }, [activeConvId]);

  useEffect(() => {
    const handleRetentionChange = (e) => {
      if (e.detail?.conversation_id?.toString() === activeConvId?.toString()) {
        setRetentionMode(e.detail.mode);
      }
    };
    window.addEventListener("chat_retention_changed", handleRetentionChange);
    return () => {
      window.removeEventListener(
        "chat_retention_changed",
        handleRetentionChange
      );
    };
  }, [activeConvId]);

  const messageEndRef = useRef(null);

  const query = (search_query || "").trim().toLowerCase();

  const displayedMessages = useMemo(() => {
    let msgs = current_messages || [];

    // Enforce 24-hour message retention when mode is "24_hours"
    if (retentionMode === "24_hours" && !starredOnly) {
      const now = Date.now();
      msgs = msgs.filter((el) => {
        if (el.starred || !el.created_at) return true;
        const msgTime = new Date(el.created_at).getTime();
        if (isNaN(msgTime)) return true;
        return now - msgTime <= TWENTY_FOUR_HOURS_MS;
      });
    }

    if (starredOnly) {
      msgs = msgs.filter((el) => !!el.starred);
    }

    if (query) {
      msgs = msgs.filter((el) => {
        const textVal = (el?.message || el?.text || "").toLowerCase();
        const callLabel =
          el?.type === "Call" || el?.subtype?.toLowerCase() === "call"
            ? `${el.callType || ""} call`
            : "";
        return textVal.includes(query) || callLabel.includes(query);
      });
    }

    return msgs;
  }, [current_messages, retentionMode, starredOnly, query]);

  const prevConvIdRef = useRef(null);
  const prevCountRef = useRef(0);
  const prevOldestIdRef = useRef(null);
  const prevNewestIdRef = useRef(null);

  useEffect(() => {
    if (query || starredOnly || !displayedMessages || displayedMessages.length === 0) {
      return;
    }

    const currentCount = displayedMessages.length;
    const currentOldest = displayedMessages[0];
    const currentNewest = displayedMessages[displayedMessages.length - 1];

    const currentOldestId = currentOldest ? (currentOldest.id || currentOldest._id) : null;
    const currentNewestId = currentNewest ? (currentNewest.id || currentNewest._id) : null;

    const isConvChanged = prevConvIdRef.current !== activeConvId;
    const isInitialLoad = prevCountRef.current === 0;

    const isNewMessageAppended =
      currentNewestId &&
      currentNewestId !== prevNewestIdRef.current &&
      prevCountRef.current > 0;

    const isOlderPrepended =
      currentOldestId &&
      currentOldestId !== prevOldestIdRef.current &&
      currentNewestId === prevNewestIdRef.current;

    prevConvIdRef.current = activeConvId;
    prevCountRef.current = currentCount;
    prevOldestIdRef.current = currentOldestId;
    prevNewestIdRef.current = currentNewestId;

    if (isOlderPrepended) {
      // PREPEND: User scrolled up to load older messages. Do NOT scroll to bottom!
      return;
    }

    if (isConvChanged || isInitialLoad) {
      // Chat opened or initial load: jump to bottom instantly
      messageEndRef.current?.scrollIntoView({ behavior: "auto" });
    } else if (isNewMessageAppended) {
      // New message added: smooth scroll to bottom
      messageEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [displayedMessages, query, starredOnly, activeConvId]);

  useEffect(() => {
    if (query || starredOnly) return undefined;
    const handleViewportResize = () => {
      messageEndRef.current?.scrollIntoView({ behavior: "auto" });
    };
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (vv) {
      vv.addEventListener("resize", handleViewportResize);
    }
    window.addEventListener("resize", handleViewportResize);
    return () => {
      if (vv) {
        vv.removeEventListener("resize", handleViewportResize);
      }
      window.removeEventListener("resize", handleViewportResize);
    };
  }, [query, starredOnly]);

  const retentionInfo = getRetentionInfo(retentionMode);

  return (
    <Box
      sx={{
        width: "100%",
        boxSizing: "border-box",
        px: { xs: 1.25, sm: 2.5 },
        pt: { xs: 0.75, sm: 1.5 },
        pb: { xs: 0.25, sm: 0.5 },
      }}
    >
      <Stack spacing={0.75}>
        {/* Retention Mode Notice Pill at top of conversation (only when disappearing timer is active) */}
        {!starredOnly && activeConvId && retentionMode && retentionMode !== "permanent" && (
          <Box sx={{ display: "flex", justifyContent: "center", mb: 0.25 }}>
            <Box
              onClick={() => setOpenRetentionDialog(true)}
              sx={{
                px: 1.8,
                py: 0.6,
                borderRadius: 99,
                cursor: "pointer",
                bgcolor:
                  theme.palette.mode === "dark"
                    ? alpha("#1e293b", 0.88)
                    : alpha("#ffffff", 0.9),
                border: `1px solid ${alpha(theme.palette.primary.main, 0.25)}`,
                boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
                transition: "transform 0.15s ease",
                "&:hover": {
                  transform: "scale(1.02)",
                },
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  fontWeight: 600,
                  color: "primary.main",
                  fontSize: 11.5,
                }}
              >
                {retentionMode === "after_viewing"
                  ? "👁️ Chats are set to delete After Viewing • Tap to change"
                  : "🕒 Chats are set to delete 24 Hours after Viewing • Tap to change"}
              </Typography>
            </Box>
          </Box>
        )}

        {displayedMessages && displayedMessages.length > 0 ? (
          displayedMessages.map((el, index) => {
            let showDayDivider = false;
            if (el.type !== "divider" && el.created_at) {
              if (index === 0) {
                showDayDivider = true;
              } else {
                const prevMsg = displayedMessages[index - 1];
                if (prevMsg?.type !== "divider") {
                  showDayDivider = isDifferentDay(
                    el.created_at,
                    prevMsg?.created_at
                  );
                }
              }
            }

            const renderMsg = () => {
              switch (el.type) {
                case "divider":
                  return <Timeline key={el.id || index} el={el} />;
                case "Call":
                case "call":
                case "CallHistory":
                  return <CallMsg key={el.id || index} el={el} />;

                case "msg":
                default:
                  switch (el.subtype?.toLowerCase()) {
                    case "img":
                    case "media":
                    case "sticker":
                      return (
                        <MediaMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "doc":
                    case "document":
                      return (
                        <DocMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "link":
                      return (
                        <LinkMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "reply":
                      return (
                        <ReplyMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "voice":
                    case "audio":
                      return (
                        <VoiceMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "video":
                      return (
                        <VideoMsg key={el.id || index} el={el} menu={menu} />
                      );

                    case "poll":
                      return <PollMsg key={el.id || index} el={el} />;

                    case "location":
                      return <LocationMsg key={el.id || index} el={el} />;

                    case "call":
                    case "callhistory":
                      return <CallMsg key={el.id || index} el={el} />;

                    default:
                      return (
                        <TextMsg key={el.id || index} el={el} menu={menu} />
                      );
                  }
              }
            };

            return (
              <React.Fragment key={el.id || `msg-${index}`}>
                {showDayDivider && (
                  <Timeline
                    key={`day-${el.id || index}`}
                    el={{ text: fMessageDayDivider(el.created_at) }}
                  />
                )}
                {renderMsg()}
              </React.Fragment>
            );
          })
        ) : query ? (
          <Box sx={{ textAlign: "center", py: 4 }}>
            <Typography variant="body2" color="text.secondary">
              No messages found matching "{search_query}"
            </Typography>
          </Box>
        ) : starredOnly ? (
          <Box sx={{ textAlign: "center", py: 4, px: 2 }}>
            <Typography variant="body2" color="text.secondary">
              No starred messages yet. Tap the 3 dots on any message and select "Star message" to save it here.
            </Typography>
          </Box>
        ) : (
          <Box sx={{ textAlign: "center", py: 4 }}>
            <Typography variant="body2" color="text.secondary">
              No messages yet ({retentionInfo.badge}). Send a message to start the conversation!
            </Typography>
          </Box>
        )}
        <Box ref={messageEndRef} sx={{ height: 0, m: 0, p: 0 }} />
      </Stack>

      <ChatRetentionDialog
        open={openRetentionDialog}
        onClose={() => setOpenRetentionDialog(false)}
        conversationId={activeConvId}
        personName={current_conversation?.name || "this chat"}
      />
    </Box>
  );
};

export default Message;