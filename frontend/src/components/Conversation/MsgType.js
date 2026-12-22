import React from "react";
import {
  Box,
  Divider,
  IconButton,
  Link,
  Menu,
  MenuItem,
  Stack,
  Typography,
  CircularProgress,
} from "@mui/material";
import { useTheme, alpha } from "@mui/material/styles";
import { featuresApi } from "../../utils/featuresApi";
import { useDispatch, useSelector } from "react-redux";
import {
  ArrowBendUpLeft,
  ArrowBendUpRight,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Checks,
  Copy,
  DotsThreeVertical,
  DownloadSimple,
  ShareNetwork,
  FileText,
  Lock,
  Microphone,
  MusicNotes,
  Pause,
  Phone,
  PhoneSlash,
  Play,
  PencilSimple,
  Prohibit,
  PushPin,
  Translate,
  Smiley,
  Star,
  Trash,
  VideoCamera,
  WarningOctagon,
} from "phosphor-react";

import { fMessageTime } from "../../utils/formatTime";
import { decryptTextMessage, getCachedRemotePublicKey } from "../../utils/e2eeCrypto";
import { playSongPreview, stopAllSongPreviews } from "../../utils/storyMusicPlayer";
import { socket } from "../../socket";
import { showSnackbar } from "../../redux/slices/app";
import { StartAudioCall } from "../../redux/slices/audioCall";
import { StartVideoCall } from "../../redux/slices/videoCall";
import FullScreenImageViewer from "../FullScreenImageViewer";
import {
  SetReplyingTo,
  StarDirectMessage,
  ReactDirectMessage,
} from "../../redux/slices/Conversation";
import {
  ForwardDialog,
  ReportDialog,
  DeleteMessageDialog,
  ReactionPopover,
} from "./MessageDialogs";

/* =========================
   MESSAGE OPTIONS
========================= */

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

const getSafeMediaUrl = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const url = rawUrl.trim();
  if (/^https?:\/\//i.test(url)) return url;
  if (/^blob:/i.test(url)) return url;
  if (/^data:(image\/(png|jpe?g|webp|gif)|video\/|audio\/|application\/pdf);/i.test(url)) {
    return url;
  }
  return "";
};

const MessageOptions = ({ el, externalAnchorEl, setExternalAnchorEl }) => {
  const dispatch = useDispatch();
  const [anchorEl, setAnchorEl] = React.useState(null);
  const [reactionAnchorEl, setReactionAnchorEl] = React.useState(null);
  const [openForward, setOpenForward] = React.useState(false);
  const [openReport, setOpenReport] = React.useState(false);
  const [openDelete, setOpenDelete] = React.useState(false);

  const { room_id } = useSelector((state) => state.app);

  const activeAnchor = anchorEl || externalAnchorEl;
  const open = Boolean(activeAnchor);

  const handleClick = (event) => {
    event.stopPropagation();
    setAnchorEl(event.currentTarget);
  };

  const handleClose = () => {
    setAnchorEl(null);
    if (setExternalAnchorEl) {
      setExternalAnchorEl(null);
    }
  };

  const handleQuickReact = (emoji) => {
    handleClose();
    if (!el?.id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Cannot react right now." }));
      return;
    }
    const newReaction = el.reaction === emoji ? "" : emoji;
    socket.emit(
      "react_message",
      {
        conversation_id: room_id,
        message_id: el.id,
        reaction: newReaction,
      },
      (res) => {
        if (res?.status === "error") {
          dispatch(showSnackbar({ severity: "error", message: res?.message || "Reaction failed." }));
          return;
        }
        dispatch(
          ReactDirectMessage({
            conversation_id: room_id,
            message_id: el.id,
            reaction: newReaction,
          })
        );
      }
    );
  };

  const handleAction = (action) => {
    const currentAnchor = activeAnchor;
    handleClose();

    switch (action) {
      case "reply":
        dispatch(SetReplyingTo(el));
        window.dispatchEvent(new CustomEvent("focus_chat_input"));
        break;

      case "react":
        setReactionAnchorEl(currentAnchor);
        break;

      case "forward":
        setOpenForward(true);
        break;

      case "copy":
        if (el?.message && typeof navigator !== "undefined" && navigator.clipboard) {
          navigator.clipboard
            .writeText(String(el.message))
            .then(() => {
              dispatch(showSnackbar({ severity: "success", message: "Message copied" }));
            })
            .catch(() => {
              dispatch(showSnackbar({ severity: "error", message: "Could not copy message" }));
            });
        }
        break;

      case "pin":
        if (el?.id && room_id) {
          if (!socket.connected) {
            dispatch(showSnackbar({ severity: "error", message: "You are offline. Cannot update pin." }));
            break;
          }
          socket.emit(
            "pin_message",
            { conversation_id: room_id, message_id: el.id },
            (res) => {
              if (res?.status === "error") {
                dispatch(showSnackbar({ severity: "error", message: res?.message || "Could not pin message." }));
                return;
              }
              dispatch(showSnackbar({ severity: "info", message: el.pinned ? "Message unpinned" : "Message pinned" }));
            }
          );
        }
        break;

      case "edit":
        if (el?.id && room_id && el?.outgoing && !el?.deleted) {
          if (!socket.connected) {
            dispatch(showSnackbar({ severity: "error", message: "You are offline. Cannot edit message." }));
            break;
          }
          const updated = window.prompt("Edit message:", el.message || "");
          if (updated && updated.trim() && updated.trim() !== el.message) {
            socket.emit(
              "edit_message",
              {
                conversation_id: room_id,
                message_id: el.id,
                new_text: updated.trim(),
              },
              (res) => {
                if (res?.status === "error") {
                  dispatch(showSnackbar({ severity: "error", message: res?.message || "Edit failed (15 min limit?)." }));
                }
              }
            );
          }
        }
        break;

      case "translate":
        if (el?.message) {
          const lang = window.prompt("Translate to language code (hi, en, es, fr, pt, ar, de, id):", "hi");
          if (lang) {
            featuresApi
              .translateMessage(el.message, lang.trim())
              .then((res) => {
                dispatch(
                  showSnackbar({
                    severity: "info",
                    message: res.data?.translated || "Translation unavailable",
                  })
                );
              })
              .catch(() => {
                dispatch(showSnackbar({ severity: "error", message: "Translation failed" }));
              });
          }
        }
        break;

      case "star":
        if (el?.id) {
          if (!socket.connected) {
            dispatch(showSnackbar({ severity: "error", message: "You are offline. Cannot update star." }));
            break;
          }
          socket.emit(
            "star_message",
            {
              conversation_id: room_id,
              message_id: el.id,
            },
            (res) => {
              if (res?.status === "error") {
                dispatch(showSnackbar({ severity: "error", message: res?.message || "Could not star message." }));
                return;
              }
              dispatch(
                StarDirectMessage({
                  conversation_id: room_id,
                  message_id: el.id,
                  starred: !el.starred,
                })
              );
              dispatch(
                showSnackbar({
                  severity: "success",
                  message: el.starred ? "Message unstarred" : "Message starred",
                })
              );
            }
          );
        }
        break;

      case "report":
        setOpenReport(true);
        break;

      case "delete":
        setOpenDelete(true);
        break;

      default:
        break;
    }
  };

  return (
    <>
      <IconButton
        size="small"
        onClick={handleClick}
        sx={{
          p: 0.5,
          opacity: 0.7,
          "&:hover": { opacity: 1 },
        }}
      >
        <DotsThreeVertical size={18} />
      </IconButton>

      <Menu
        anchorEl={activeAnchor}
        open={open}
        onClose={handleClose}
        PaperProps={{
          sx: {
            minWidth: 190,
            borderRadius: 2,
            boxShadow: "0 6px 20px rgba(0,0,0,0.16)",
          },
        }}
      >
        {!el?.deleted ? (
          <>
            {/* WhatsApp-style Quick Emoji Reactions on Hold / 3-Dot Menu */}
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-around"
              sx={{ px: 1, py: 0.75 }}
            >
              {QUICK_REACTIONS.map((emoji) => (
                <IconButton
                  key={emoji}
                  size="small"
                  onClick={() => handleQuickReact(emoji)}
                  sx={{
                    fontSize: "1.15rem",
                    p: 0.5,
                    bgcolor:
                      el?.reaction === emoji
                        ? "action.selected"
                        : "transparent",
                    transition: "transform 0.15s ease",
                    "&:hover": { transform: "scale(1.25)" },
                  }}
                >
                  <span>{emoji}</span>
                </IconButton>
              ))}
            </Stack>

            <Divider sx={{ my: 0.5 }} />

            <MenuItem onClick={() => handleAction("reply")} sx={{ gap: 1.5 }}>
              <ArrowBendUpLeft size={18} />
              <Typography variant="body2">Reply</Typography>
            </MenuItem>

            <MenuItem onClick={() => handleAction("react")} sx={{ gap: 1.5 }}>
              <Smiley size={18} />
              <Typography variant="body2">React to message</Typography>
            </MenuItem>

            <MenuItem onClick={() => handleAction("forward")} sx={{ gap: 1.5 }}>
              <ArrowBendUpRight size={18} />
              <Typography variant="body2">Forward message</Typography>
            </MenuItem>

            <MenuItem onClick={() => handleAction("pin")} sx={{ gap: 1.5 }}>
              <PushPin size={18} weight={el?.pinned ? "fill" : "regular"} />
              <Typography variant="body2">{el?.pinned ? "Unpin message" : "Pin message"}</Typography>
            </MenuItem>

            {el?.outgoing && el?.subtype === "Text" && (
              <MenuItem onClick={() => handleAction("edit")} sx={{ gap: 1.5 }}>
                <PencilSimple size={18} />
                <Typography variant="body2">Edit message</Typography>
              </MenuItem>
            )}

            {el?.message && (
              <MenuItem onClick={() => handleAction("copy")} sx={{ gap: 1.5 }}>
                <Copy size={18} />
                <Typography variant="body2">Copy</Typography>
              </MenuItem>
            )}

            {el?.message && (
              <MenuItem onClick={() => handleAction("translate")} sx={{ gap: 1.5 }}>
                <Translate size={18} />
                <Typography variant="body2">Translate</Typography>
              </MenuItem>
            )}

            <MenuItem onClick={() => handleAction("star")} sx={{ gap: 1.5 }}>
              <Star
                size={18}
                weight={el?.starred ? "fill" : "regular"}
                color={el?.starred ? "#f5a623" : "inherit"}
              />
              <Typography variant="body2">
                {el?.starred ? "Unstar message" : "Star message"}
              </Typography>
            </MenuItem>

            <MenuItem onClick={() => handleAction("report")} sx={{ gap: 1.5 }}>
              <WarningOctagon size={18} />
              <Typography variant="body2">Report</Typography>
            </MenuItem>

            <Divider sx={{ my: 0.5 }} />

            <MenuItem
              onClick={() => handleAction("delete")}
              sx={{ gap: 1.5, color: "error.main" }}
            >
              <Trash size={18} />
              <Typography variant="body2" color="error">
                Delete Message
              </Typography>
            </MenuItem>
          </>
        ) : (
          <MenuItem
            onClick={() => handleAction("delete")}
            sx={{ gap: 1.5, color: "error.main" }}
          >
            <Trash size={18} />
            <Typography variant="body2" color="error">
              Delete for me
            </Typography>
          </MenuItem>
        )}
      </Menu>

      {/* Reaction Popover */}
      <ReactionPopover
        anchorEl={reactionAnchorEl}
        open={Boolean(reactionAnchorEl)}
        handleClose={() => setReactionAnchorEl(null)}
        message={el}
      />

      {/* Forward Dialog */}
      <ForwardDialog
        open={openForward}
        handleClose={() => setOpenForward(false)}
        message={el}
      />

      {/* Report Dialog */}
      <ReportDialog
        open={openReport}
        handleClose={() => setOpenReport(false)}
        message={el}
      />

      {/* Delete Confirmation Dialog */}
      <DeleteMessageDialog
        open={openDelete}
        handleClose={() => setOpenDelete(false)}
        message={el}
      />
    </>
  );
};

/* =========================
   MESSAGE BUBBLE
========================= */

const SWIPE_REPLY_THRESHOLD = 44;
const HOLD_DURATION_MS = 750; // ~1 second hold to open options menu

const MessageBubble = ({ el, children }) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const room_id = useSelector((state) => state.app.room_id);

  const bubbleRef = React.useRef(null);
  const replyIconRef = React.useRef(null);
  const longPressTimerRef = React.useRef(null);
  const gestureRef = React.useRef({
    active: false,
    startX: 0,
    startY: 0,
    swiping: false,
    rejected: false,
    longPressed: false,
    offset: 0,
    rafId: 0,
  });

  const [externalAnchorEl, setExternalAnchorEl] = React.useState(null);

  const clearHoldTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  React.useEffect(() => {
    return () => {
      clearHoldTimer();
      const rafId = gestureRef.current.rafId;
      if (rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  const elRef = React.useRef(el);
  elRef.current = el;

  const applySwipeDom = React.useCallback((offset, animate = false) => {
    const bubbleEl = bubbleRef.current;
    if (bubbleEl) {
      bubbleEl.style.transition = animate
        ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"
        : "none";
      bubbleEl.style.transform =
        offset !== 0 ? `translate3d(${offset}px, 0, 0)` : "translate3d(0px, 0, 0)";
    }

    const iconEl = replyIconRef.current;
    if (iconEl) {
      const absOffset = Math.abs(offset);
      const progress = Math.min(1, absOffset / SWIPE_REPLY_THRESHOLD);
      const ready = absOffset >= SWIPE_REPLY_THRESHOLD;
      if (offset > 0) {
        iconEl.style.left = elRef.current?.incoming ? "4px" : "auto";
        iconEl.style.right = elRef.current?.incoming ? "auto" : "calc(75% + 12px)";
      } else if (offset < 0) {
        iconEl.style.left = "auto";
        iconEl.style.right = "8px";
      }
      iconEl.style.visibility = offset !== 0 || animate ? "visible" : "hidden";
      iconEl.style.opacity = String(offset !== 0 ? progress : 0);
      iconEl.style.transform = `scale(${0.6 + progress * 0.45})`;
      iconEl.dataset.ready = ready ? "true" : "false";
    }
  }, []);

  const startGesture = React.useCallback((clientX, clientY) => {
    clearHoldTimer();
    const g = gestureRef.current;
    if (g.rafId && typeof window !== "undefined") {
      window.cancelAnimationFrame(g.rafId);
    }
    gestureRef.current = {
      active: true,
      startX: clientX,
      startY: clientY,
      swiping: false,
      rejected: false,
      longPressed: false,
      offset: 0,
      rafId: 0,
    };

    longPressTimerRef.current = setTimeout(() => {
      if (gestureRef.current.active && !gestureRef.current.swiping) {
        gestureRef.current.longPressed = true;
        gestureRef.current.active = false;
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(30);
        }
        setExternalAnchorEl(bubbleRef.current);
      }
    }, HOLD_DURATION_MS);
  }, []);

  const moveGesture = React.useCallback(
    (clientX, clientY, originalEvent) => {
      const g = gestureRef.current;
      if (!g.active || g.rejected) return;

      const dx = clientX - g.startX;
      const dy = clientY - g.startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);

      // Cancel hold timer if finger/mouse moves significantly
      if (absDx > 8 || absDy > 8) {
        clearHoldTimer();
      }

      const currentEl = elRef.current;
      if (currentEl?.deleted) return;

      if (!g.swiping) {
        if (absDy > 10 && absDy > absDx * 1.15) {
          g.rejected = true;
          return;
        }
        const canSwipeDir = dx > 0 || (dx < 0 && !currentEl?.incoming);
        if (absDx > 8 && absDx > absDy * 1.15 && canSwipeDir) {
          g.swiping = true;
        } else {
          return;
        }
      }

      if (originalEvent?.cancelable) {
        originalEvent.preventDefault();
      }

      const damped =
        dx > 0
          ? Math.min(72, Math.max(0, (dx - 8) * 0.75))
          : !currentEl?.incoming
          ? Math.max(-72, Math.min(0, (dx + 8) * 0.75))
          : 0;
      g.offset = damped;

      if (!g.rafId && typeof window !== "undefined") {
        g.rafId = window.requestAnimationFrame(() => {
          gestureRef.current.rafId = 0;
          if (!gestureRef.current.active || !gestureRef.current.swiping) return;
          applySwipeDom(gestureRef.current.offset, false);
        });
      }
    },
    [applySwipeDom]
  );

  const endGesture = React.useCallback(
    (cancelled = false) => {
      clearHoldTimer();
      const g = gestureRef.current;
      if (g.rafId && typeof window !== "undefined") {
        window.cancelAnimationFrame(g.rafId);
        g.rafId = 0;
      }

      const wasSwiping = g.swiping;
      const finalOffset = g.offset;
      const currentEl = elRef.current;

      if (
        !cancelled &&
        wasSwiping &&
        Math.abs(finalOffset) >= SWIPE_REPLY_THRESHOLD &&
        !currentEl?.deleted
      ) {
        if (typeof navigator !== "undefined" && navigator.vibrate) {
          navigator.vibrate(25);
        }
        dispatch(SetReplyingTo(currentEl));
        window.dispatchEvent(new CustomEvent("focus_chat_input"));
      }

      g.active = false;
      g.swiping = false;
      g.rejected = false;
      g.offset = 0;
      if (wasSwiping) {
        applySwipeDom(0, true);
      }
    },
    [applySwipeDom, dispatch]
  );

  React.useEffect(() => {
    const bubbleEl = bubbleRef.current;
    if (!bubbleEl) return undefined;

    const onTouchStart = (e) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (touch) startGesture(touch.clientX, touch.clientY);
    };
    const onTouchMove = (e) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (touch) moveGesture(touch.clientX, touch.clientY, e);
    };
    const onTouchEnd = () => endGesture(false);
    const onTouchCancel = () => endGesture(true);

    bubbleEl.addEventListener("touchstart", onTouchStart, { passive: true });
    bubbleEl.addEventListener("touchmove", onTouchMove, { passive: false });
    bubbleEl.addEventListener("touchend", onTouchEnd, { passive: true });
    bubbleEl.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      bubbleEl.removeEventListener("touchstart", onTouchStart);
      bubbleEl.removeEventListener("touchmove", onTouchMove);
      bubbleEl.removeEventListener("touchend", onTouchEnd);
      bubbleEl.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [startGesture, moveGesture, endGesture]);

  const handleContextMenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearHoldTimer();
    setExternalAnchorEl(bubbleRef.current);
  };

  const handleToggleReaction = () => {
    if (!el?.id || !el?.reaction) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline." }));
      return;
    }
    socket.emit(
      "react_message",
      {
        conversation_id: room_id,
        message_id: el.id,
        reaction: "",
      },
      (res) => {
        if (res?.status === "error") {
          dispatch(showSnackbar({ severity: "error", message: res?.message || "Could not remove reaction." }));
          return;
        }
        dispatch(
          ReactDirectMessage({
            conversation_id: room_id,
            message_id: el.id,
            reaction: "",
          })
        );
      }
    );
  };

  return (
    <Stack
      direction="row"
      justifyContent={el.incoming ? "flex-start" : "flex-end"}
      alignItems="center"
      sx={{
        width: "100%",
        position: "relative",
        mb: el.reaction ? 1.25 : 0.25,
        touchAction: "pan-y",
      }}
    >
      {/* WhatsApp Slide-to-Reply Indicator Icon */}
      {!el.deleted && (
        <Box
          ref={replyIconRef}
          data-ready="false"
          sx={{
            position: "absolute",
            left: el.incoming ? 4 : "auto",
            right: el.incoming ? "auto" : "calc(75% + 12px)",
            zIndex: 2,
            width: 34,
            height: 34,
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            bgcolor: alpha(theme.palette.background.paper, 0.9),
            color: theme.palette.text.secondary,
            '&[data-ready="true"]': {
              bgcolor: theme.palette.primary.main,
              color: "#fff",
            },
            boxShadow: "0 2px 6px rgba(0,0,0,0.2)",
            visibility: "hidden",
            opacity: 0,
            transform: "scale(0.6)",
            transition:
              "background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease",
            pointerEvents: "none",
            willChange: "transform, opacity",
          }}
        >
          <ArrowBendUpLeft size={18} weight="bold" />
        </Box>
      )}

      <Box
        ref={bubbleRef}
        onContextMenu={handleContextMenu}
        onMouseDown={(e) => {
          if (e.button === 0) startGesture(e.clientX, e.clientY);
        }}
        onMouseMove={(e) => {
          if (gestureRef.current.active) moveGesture(e.clientX, e.clientY, e);
        }}
        onMouseUp={() => {
          if (gestureRef.current.active) endGesture(false);
        }}
        onMouseLeave={() => {
          if (gestureRef.current.active) endGesture(true);
        }}
        sx={{
          position: "relative",
          width: "fit-content",
          maxWidth: { xs: "82%", sm: "75%" },
          flexShrink: 0,
          px: 1.25,
          py: 0.85,
          borderRadius: 1.5,
          userSelect: "none",
          WebkitUserSelect: "none",
          cursor: "grab",
          willChange: "transform",
          transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          backgroundColor: el.incoming
            ? theme.palette.background.default
            : theme.palette.primary.main,
          boxShadow:
            theme.palette.mode === "light"
              ? "0 1px 2px rgba(0,0,0,0.06)"
              : "0 1px 2px rgba(0,0,0,0.3)",
        }}
      >
        {/* Star Icon in top-corner */}
        {el.starred && !el.deleted && (
          <Box
            sx={{
              position: "absolute",
              top: -6,
              ...(el.incoming ? { right: -6 } : { left: -6 }),
              color: "#f5a623",
              backgroundColor: theme.palette.background.paper,
              borderRadius: "50%",
              p: 0.25,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
              zIndex: 3,
            }}
          >
            <Star size={12} weight="fill" color="#f5a623" />
          </Box>
        )}

        {/* Quoted Reply Box if present */}
        {el.reply && !el.deleted && (
          <Box
            sx={{
              mb: 1,
              p: 1,
              backgroundColor: el.incoming
                ? alpha(theme.palette.primary.main, 0.08)
                : alpha("#000", 0.15),
              borderLeft: `3px solid ${
                el.incoming ? theme.palette.primary.main : "#fff"
              }`,
              borderRadius: 0.75,
            }}
          >
            <Typography
              variant="caption"
              sx={{
                fontWeight: 600,
                color: el.incoming ? theme.palette.primary.main : "#fff",
                display: "block",
              }}
            >
              Reply
            </Typography>
            <Typography
              variant="body2"
              sx={{
                fontSize: "0.8rem",
                color: el.incoming
                  ? "text.secondary"
                  : "rgba(255,255,255,0.85)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 220,
              }}
            >
              {el.reply}
            </Typography>
          </Box>
        )}

        {children}

        {/* WhatsApp-style Time & Blue Double Checkmarks */}
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="flex-end"
          spacing={0.5}
          sx={{
            mt: 0.35,
            ml: "auto",
            width: "fit-content",
            userSelect: "none",
          }}
        >
          <Typography
            variant="caption"
            sx={{
              fontSize: "0.68rem",
              fontWeight: 500,
              color: el.incoming
                ? theme.palette.text.secondary
                : "rgba(255, 255, 255, 0.78)",
              lineHeight: 1,
            }}
          >
            {fMessageTime(el.created_at || el.time)}
          </Typography>
          {(!el.incoming || el.outgoing) && !el.deleted && (
            <>
              {el.status === "seen" || el.seen ? (
                <Checks
                  size={15}
                  weight="bold"
                  title="Seen"
                  style={{
                    color: "#53bdeb",
                    display: "inline-block",
                    verticalAlign: "middle",
                  }}
                />
              ) : el.status === "delivered" ? (
                <Checks
                  size={15}
                  weight="bold"
                  title="Delivered"
                  style={{
                    color: "rgba(255, 255, 255, 0.72)",
                    display: "inline-block",
                    verticalAlign: "middle",
                  }}
                />
              ) : (
                <Check
                  size={15}
                  weight="bold"
                  title="Sent"
                  style={{
                    color: "rgba(255, 255, 255, 0.72)",
                    display: "inline-block",
                    verticalAlign: "middle",
                  }}
                />
              )}
            </>
          )}
        </Stack>

        {/* Three dots options */}
        <Box
          sx={{
            position: "absolute",
            top: -14,
            ...(el.incoming ? { right: -28 } : { left: -28 }),
            zIndex: 10,
          }}
        >
          <MessageOptions
            el={el}
            externalAnchorEl={externalAnchorEl}
            setExternalAnchorEl={setExternalAnchorEl}
          />
        </Box>

        {/* Reaction badge */}
        {el.reaction && !el.deleted && (
          <Box
            onClick={handleToggleReaction}
            title="Click to remove reaction"
            sx={{
              position: "absolute",
              bottom: -10,
              ...(el.incoming ? { left: 8 } : { right: 8 }),
              backgroundColor: theme.palette.background.paper,
              borderRadius: "12px",
              px: 0.7,
              py: 0.2,
              boxShadow: "0 2px 4px rgba(0,0,0,0.2)",
              fontSize: "0.85rem",
              lineHeight: 1.2,
              cursor: "pointer",
              border: `1px solid ${theme.palette.divider}`,
              display: "flex",
              alignItems: "center",
              gap: "4px",
              zIndex: 5,
              transition: "transform 0.1s ease",
              "&:hover": {
                transform: "scale(1.15)",
              },
            }}
          >
            <span>{el.reaction}</span>
          </Box>
        )}
      </Box>
    </Stack>
  );
};

/* =========================
   DELETED MESSAGE (WhatsApp style)
========================= */

const DeletedMsg = ({ el }) => {
  const theme = useTheme();

  return (
    <MessageBubble el={el}>
      <Stack direction="row" alignItems="center" spacing={0.75} sx={{ py: 0.25, px: 0.25 }}>
        <Prohibit
          size={16}
          weight="bold"
          style={{
            opacity: 0.7,
            color: el.incoming ? theme.palette.text.secondary : "#fff",
          }}
        />
        <Typography
          variant="body2"
          sx={{
            fontStyle: "italic",
            color: el.incoming
              ? theme.palette.text.secondary
              : "rgba(255,255,255,0.85)",
            wordBreak: "break-word",
          }}
        >
          {el.outgoing ? "You deleted this message" : "This message was deleted"}
        </Typography>
      </Stack>
    </MessageBubble>
  );
};

/* =========================
   TEXT MESSAGE
========================= */

const useDecryptedText = (el) => {
  const authUserId = useSelector((state) => state.auth?.user_id);
  const raw = el?.message || "";
  const isCipher = Boolean(typeof raw === "string" && raw.startsWith("e2ee:"));
  const [displayText, setDisplayText] = React.useState(isCipher ? "Decrypting..." : raw);

  React.useEffect(() => {
    if (!isCipher) {
      setDisplayText(raw);
      return undefined;
    }
    let active = true;
    const myId = String(authUserId || (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "") || "");
    const partnerId = el?.outgoing ? el?.to : el?.from;
    const fallbackPub = partnerId ? getCachedRemotePublicKey(partnerId) : "";
    decryptTextMessage(myId, raw, el?.encryptionMeta, fallbackPub, Boolean(el?.outgoing)).then((plain) => {
      if (active) setDisplayText(plain);
    });
    return () => {
      active = false;
    };
  }, [raw, isCipher, authUserId, el?.encryptionMeta, el?.outgoing, el?.from, el?.to]);

  return { displayText, isEncrypted: Boolean(el?.encrypted || isCipher) };
};

const TextMsg = ({ el }) => {
  const theme = useTheme();
  const { displayText, isEncrypted } = useDecryptedText(el);

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  return (
    <MessageBubble el={el}>
      <Stack direction="row" spacing={0.5} alignItems="flex-start">
        {isEncrypted && (
          <Lock
            size={12}
            weight="fill"
            title="End-to-end encrypted"
            style={{
              marginTop: 4,
              flexShrink: 0,
              opacity: 0.78,
              color: el.incoming ? theme.palette.success.main : "#ffffff",
            }}
          />
        )}
        <Typography
          variant="body2"
          sx={{
            color: el.incoming ? theme.palette.text.primary : "#fff",
            wordBreak: "break-word",
            overflowWrap: "anywhere",
          }}
        >
          {displayText}
        </Typography>
      </Stack>
    </MessageBubble>
  );
};

/* =========================
   MEDIA MESSAGE
========================= */

const MediaMsg = ({ el }) => {
  const theme = useTheme();
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [openViewer, setOpenViewer] = React.useState(false);
  const { current_messages, current_conversation } = useSelector(
    (state) => state.conversation.direct_chat
  );

  const allMediaImages = React.useMemo(() => {
    if (!Array.isArray(current_messages)) return [];
    return current_messages
      .filter((m) => {
        if (m.deleted) return false;
        const sub = String(m.subtype || "").toLowerCase();
        const type = String(m.type || "").toLowerCase();
        const isImageType =
          sub === "media" || sub === "img" || sub === "image" || type === "media";
        return isImageType && Boolean(m.file || m.img || m.fileUrl || m.url);
      })
      .map((m) => {
        const mediaSrc = m.file || m.img || m.fileUrl || m.url;
        const formattedTime = fMessageTime(m.created_at || m.time);
        const senderLabel = m.incoming
          ? current_conversation?.name || "Contact"
          : "You";
        return {
          id: m.id || m._id,
          src: mediaSrc,
          url: mediaSrc,
          title:
            m.fileName ||
            m.message ||
            (m.incoming ? `${current_conversation?.name || "Photo"}` : "You"),
          subtitle: formattedTime ? `${senderLabel} • ${formattedTime}` : senderLabel,
          timestamp: m.created_at || m.time,
          sender: senderLabel,
          caption: m.message || "",
        };
      });
  }, [current_messages, current_conversation]);

  const initialIndex = React.useMemo(() => {
    const targetId = el?.id || el?._id;
    if (targetId) {
      const byId = allMediaImages.findIndex((img) => img.id === targetId);
      if (byId >= 0) return byId;
    }
    const targetUrl = el?.img || el?.file || el?.fileUrl || el?.url;
    const idx = allMediaImages.findIndex(
      (img) => img.src === targetUrl || img.url === targetUrl
    );
    return idx >= 0 ? idx : 0;
  }, [allMediaImages, el]);

  React.useEffect(() => {
    return () => {
      if (isPlaying) stopAllSongPreviews();
    };
  }, [isPlaying]);

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  const handleToggleSong = (e) => {
    e.stopPropagation();
    if (!el?.song) return;
    if (isPlaying) {
      stopAllSongPreviews();
      setIsPlaying(false);
    } else {
      setIsPlaying(true);
      playSongPreview(el.song, () => setIsPlaying(false));
    }
  };

  return (
    <>
      <MessageBubble el={el}>
        <Stack spacing={1}>
          <Box
            component="img"
            src={getSafeMediaUrl(el.img || el.file || el.fileUrl || el.url)}
            alt={el.message || "Shared photo"}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (getSafeMediaUrl(el.img || el.file || el.fileUrl || el.url)) {
                setOpenViewer(true);
              }
            }}
            sx={{
              display: "block",
              width: "100%",
              maxWidth: 290,
              height: "auto",
              maxHeight: 320,
              objectFit: "cover",
              borderRadius: 1.5,
              cursor: "pointer",
              transition: "transform 0.15s ease, filter 0.15s ease",
              "&:hover": {
                filter: "brightness(0.96)",
                transform: "scale(1.008)",
              },
              "&:active": {
                transform: "scale(0.99)",
              },
            }}
          />

          {/* Instagram Story Song Player Bar on Shared Photo */}
          {el?.song?.title && (
            <Stack
              direction="row"
              alignItems="center"
              spacing={1}
              onClick={handleToggleSong}
              sx={{
                px: 1.25,
                py: 0.7,
                borderRadius: 99,
                bgcolor: "rgba(18, 18, 24, 0.85)",
                color: "#fff",
                cursor: "pointer",
                transition: "transform 0.15s ease",
                "&:hover": { transform: "scale(1.02)" },
              }}
            >
              <Box
                sx={{
                  width: 26,
                  height: 26,
                  borderRadius: "50%",
                  bgcolor: isPlaying ? "#00E676" : "#FF4081",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {isPlaying ? (
                  <Pause size={13} weight="fill" color="#fff" />
                ) : (
                  <Play size={13} weight="fill" color="#fff" />
                )}
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography
                  variant="caption"
                  noWrap
                  sx={{ display: "block", fontWeight: 700, color: "#fff", lineHeight: 1.15 }}
                >
                  🎵 {el.song.title}
                </Typography>
                {el.song.artist && (
                  <Typography
                    variant="caption"
                    noWrap
                    sx={{
                      display: "block",
                      fontSize: "0.66rem",
                      color: "rgba(255,255,255,0.75)",
                      lineHeight: 1.1,
                    }}
                  >
                    {el.song.artist}
                  </Typography>
                )}
              </Box>
              <MusicNotes size={16} color="#00E676" weight="bold" />
            </Stack>
          )}

          {el.message && (
            <Typography
              variant="body2"
              sx={{
                color: el.incoming ? theme.palette.text.primary : "#fff",
                wordBreak: "break-word",
                overflowWrap: "anywhere",
              }}
            >
              {el.message}
            </Typography>
          )}
        </Stack>
      </MessageBubble>

      {openViewer && (
        <FullScreenImageViewer
          open={openViewer}
          onClose={() => setOpenViewer(false)}
          src={el.img || el.file || el.fileUrl || el.url}
          images={
            allMediaImages.length > 0
              ? allMediaImages
              : [
                  {
                    id: el.id || el._id,
                    src: el.img || el.file || el.fileUrl || el.url,
                    url: el.img || el.file || el.fileUrl || el.url,
                    title:
                      el.fileName ||
                      el.message ||
                      (el.incoming ? current_conversation?.name || "Photo" : "You"),
                    subtitle: `${
                      el.incoming ? current_conversation?.name || "Contact" : "You"
                    }${
                      fMessageTime(el.created_at || el.time)
                        ? ` • ${fMessageTime(el.created_at || el.time)}`
                        : ""
                    }`,
                    timestamp: el.created_at || el.time,
                    sender: el.incoming
                      ? current_conversation?.name || "Contact"
                      : "You",
                    caption: el.message || "",
                  },
                ]
          }
          initialIndex={initialIndex}
          title={
            el.fileName ||
            el.message ||
            (el.incoming ? current_conversation?.name || "Photo" : "You")
          }
          subtitle={
            fMessageTime(el.created_at || el.time)
              ? `${
                  el.incoming ? current_conversation?.name || "Contact" : "You"
                } • ${fMessageTime(el.created_at || el.time)}`
              : el.incoming
              ? current_conversation?.name || "Contact"
              : "You"
          }
        />
      )}
    </>
  );
};

/* =========================
   REPLY MESSAGE
========================= */

const ReplyMsg = ({ el }) => {
  const theme = useTheme();
  const { displayText, isEncrypted } = useDecryptedText(el);

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  return (
    <MessageBubble el={el}>
      <Stack direction="row" spacing={0.5} alignItems="flex-start">
        {isEncrypted && (
          <Lock
            size={12}
            weight="fill"
            title="End-to-end encrypted"
            style={{
              marginTop: 4,
              flexShrink: 0,
              opacity: 0.78,
              color: el.incoming ? theme.palette.success.main : "#ffffff",
            }}
          />
        )}
        <Typography
          variant="body2"
          sx={{
            color: el.incoming ? theme.palette.text.primary : "#fff",
            wordBreak: "break-word",
            overflowWrap: "anywhere",
          }}
        >
          {displayText}
        </Typography>
      </Stack>
    </MessageBubble>
  );
};

/* =========================
   LINK MESSAGE
========================= */

const LinkMsg = ({ el }) => {
  const theme = useTheme();

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  return (
    <MessageBubble el={el}>
      <Box
        sx={{
          width: 280,
          maxWidth: "100%",
        }}
      >
        <Box
          sx={{
            p: 1.5,
            width: "100%",
            boxSizing: "border-box",
            backgroundColor: theme.palette.background.paper,
            borderRadius: 1.5,
          }}
        >
          {el.preview && (
            <Box
              component="img"
              src={el.preview}
              alt={el.message}
              sx={{
                display: "block",
                width: "100%",
                height: 150,
                objectFit: "cover",
                borderRadius: 1,
              }}
            />
          )}

          <Stack spacing={0.75} mt={el.preview ? 1.5 : 0}>
            <Link
              href={(() => {
                const raw = String(el.message || "").trim();
                if (/^https?:\/\//i.test(raw)) return raw;
                if (/^[a-z0-9-]+\.[a-z]{2,}/i.test(raw) && !/^(javascript|data|vbscript):/i.test(raw)) {
                  return `https://${raw}`;
                }
                return "#";
              })()}
              target="_blank"
              rel="noopener noreferrer"
              underline="hover"
              sx={{
                color: theme.palette.primary.main,
                fontSize: 14,
                wordBreak: "break-all",
              }}
            >
              {el.message}
            </Link>
          </Stack>
        </Box>
      </Box>
    </MessageBubble>
  );
};

/* =========================
   DOCUMENT MESSAGE
========================= */


const isVideoFile = (name = "", url = "") => {
  const checkStr = ((name || "") + " " + (url || "")).toLowerCase();
  return (
    checkStr.endsWith(".mp4") ||
    checkStr.endsWith(".webm") ||
    checkStr.endsWith(".mov") ||
    checkStr.endsWith(".mkv") ||
    checkStr.includes(".mp4?") ||
    checkStr.includes(".webm?") ||
    checkStr.includes("data:video/") ||
    checkStr.includes("video/")
  );
};


const VideoMsg = ({ el }) => {
  const theme = useTheme();
  const videoRef = React.useRef(null);
  const [, setIsPlaying] = React.useState(false);
  const [isBuffering, setIsBuffering] = React.useState(false);

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  const videoSrc = getSafeMediaUrl(el.file || el.url || el.img);
  const fileName = el.fileName || el.message || "Shared video";

  const handleShare = async (e) => {
    e.stopPropagation();
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: fileName,
          url: videoSrc,
        });
      } catch (err) {
        console.warn("Share error:", err);
      }
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(videoSrc);
    }
  };

  return (
    <MessageBubble el={el}>
      <Stack spacing={1} sx={{ maxWidth: 300, width: "100%" }}>
        <Box
          sx={{
            position: "relative",
            width: "100%",
            borderRadius: 1.5,
            overflow: "hidden",
            bgcolor: "#000",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Box
            component="video"
            ref={videoRef}
            src={videoSrc}
            controls
            playsInline
            preload="metadata"
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onWaiting={() => setIsBuffering(true)}
            onPlaying={() => setIsBuffering(false)}
            sx={{
              display: "block",
              width: "100%",
              maxHeight: 320,
              borderRadius: 1.5,
              objectFit: "contain",
            }}
          />
          {isBuffering && (
            <CircularProgress
              size={36}
              sx={{
                position: "absolute",
                color: "#fff",
                pointerEvents: "none",
              }}
            />
          )}
        </Box>

        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ px: 0.5 }}
        >
          <Typography
            variant="caption"
            noWrap
            sx={{
              fontWeight: 600,
              color: el.incoming ? theme.palette.text.secondary : "rgba(255,255,255,0.85)",
              maxWidth: 180,
            }}
          >
            📹 {fileName}
          </Typography>

          <Stack direction="row" spacing={0.5}>
            {typeof navigator !== "undefined" && navigator.share && (
              <IconButton
                size="small"
                onClick={handleShare}
                sx={{
                  color: el.incoming ? theme.palette.text.secondary : "#fff",
                  p: 0.5,
                }}
              >
                <ShareNetwork size={16} />
              </IconButton>
            )}
            <IconButton
              component="a"
              href={videoSrc}
              download={fileName}
              target="_blank"
              rel="noopener noreferrer"
              size="small"
              onClick={(e) => e.stopPropagation()}
              sx={{
                color: el.incoming ? theme.palette.text.secondary : "#fff",
                p: 0.5,
              }}
            >
              <DownloadSimple size={16} />
            </IconButton>
          </Stack>
        </Stack>

        {el.message && el.message !== fileName && (
          <Typography
            variant="body2"
            sx={{
              color: el.incoming ? theme.palette.text.primary : "#fff",
              wordBreak: "break-word",
            }}
          >
            {el.message}
          </Typography>
        )}
      </Stack>
    </MessageBubble>
  );
};

const DocMsg = ({ el }) => {
  const theme = useTheme();
  if (isVideoFile(el?.fileName, el?.file)) {
    return <VideoMsg el={el} />;
  }

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  const displayDocName =
    el.fileName ||
    (typeof el.file === "string" && !el.file.startsWith("data:")
      ? el.file
      : el.message) ||
    "Document";

  return (
    <MessageBubble el={el}>
      <Stack
        spacing={1}
        sx={{
          width: 280,
          maxWidth: "100%",
        }}
      >
        <Stack
          direction="row"
          alignItems="center"
          spacing={1.5}
          sx={{
            p: 1.5,
            width: "100%",
            boxSizing: "border-box",
            backgroundColor: theme.palette.background.paper,
            borderRadius: 1.5,
          }}
        >
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              color: theme.palette.primary.main,
            }}
          >
            <FileText size={30} weight="duotone" />
          </Box>

          <Typography
            variant="body2"
            sx={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontWeight: 600,
              color: theme.palette.text.primary,
            }}
          >
            {displayDocName}
          </Typography>

          {getSafeMediaUrl(el.file) && (
            <IconButton
              component="a"
              href={getSafeMediaUrl(el.file)}
              target="_blank"
              rel="noopener noreferrer"
              download={displayDocName}
              size="small"
              onClick={(e) => e.stopPropagation()}
              sx={{
                flexShrink: 0,
                color: theme.palette.primary.main,
              }}
            >
              <DownloadSimple size={20} weight="bold" />
            </IconButton>
          )}
        </Stack>

        {el.message && el.message !== displayDocName && (
          <Typography
            variant="body2"
            sx={{
              color: el.incoming ? theme.palette.text.primary : "#fff",
              wordBreak: "break-word",
              overflowWrap: "anywhere",
            }}
          >
            {el.message}
          </Typography>
        )}
      </Stack>
    </MessageBubble>
  );
};

/* =========================
   VOICE MESSAGE (WhatsApp style)
========================= */

let activeVoiceAudio = null;
let activeVoiceStopHandler = null;

const formatAudioDuration = (secs) => {
  if (!secs || isNaN(secs) || !isFinite(secs)) return "0:00";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
};

// Realistic voice waveform bar heights (28 bars)
const WAVEFORM_BARS = [
  30, 60, 45, 90, 75, 40, 65, 85, 100, 50,
  70, 95, 40, 80, 60, 90, 75, 35, 55, 80,
  100, 65, 45, 85, 70, 40, 60, 30
];

const VoiceMsg = ({ el }) => {
  const theme = useTheme();
  const audioSrc = el.file || el.url;
  const audioRef = React.useRef(null);

  const [isPlaying, setIsPlaying] = React.useState(false);
  const [currentTime, setCurrentTime] = React.useState(0);
  const [duration, setDuration] = React.useState(Number(el.duration) || 0);
  const [playbackRate, setPlaybackRate] = React.useState(1);

  React.useEffect(() => {
    if (!audioSrc) return undefined;

    const audio = new window.Audio(audioSrc);
    audioRef.current = audio;

    const handleLoadedMetadata = () => {
      if (audio.duration && isFinite(audio.duration)) {
        setDuration(Math.round(audio.duration));
      }
    };

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
    };

    const handleEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
      if (activeVoiceAudio === audio) {
        activeVoiceAudio = null;
        activeVoiceStopHandler = null;
      }
    };

    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);

    return () => {
      audio.pause();
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
      if (activeVoiceAudio === audio) {
        activeVoiceAudio = null;
        activeVoiceStopHandler = null;
      }
    };
  }, [audioSrc]);

  const togglePlay = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      if (activeVoiceAudio === audio) {
        activeVoiceAudio = null;
        activeVoiceStopHandler = null;
      }
    } else {
      if (activeVoiceAudio && activeVoiceAudio !== audio) {
        activeVoiceAudio.pause();
        if (activeVoiceStopHandler) activeVoiceStopHandler();
      }
      activeVoiceAudio = audio;
      activeVoiceStopHandler = () => setIsPlaying(false);

      audio.playbackRate = playbackRate;
      audio.play().then(() => {
        setIsPlaying(true);
      }).catch((err) => {
        console.warn("Audio playback error:", err);
      });
    }
  };

  const cyclePlaybackRate = (e) => {
    e.stopPropagation();
    const nextRate = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const handleSeek = (e, barIndex) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const seekPercentage = barIndex / (WAVEFORM_BARS.length - 1);
    const newTime = seekPercentage * duration;
    audio.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const activeBarsCount = Math.floor(progress * WAVEFORM_BARS.length);

  if (el?.deleted) {
    return <DeletedMsg el={el} />;
  }

  const isLight = theme.palette.mode === "light";
  const bubbleTextColor = el.incoming ? theme.palette.text.primary : "#fff";
  const mutedColor = el.incoming
    ? isLight ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.3)"
    : "rgba(255,255,255,0.4)";
  const activeColor = el.incoming
    ? theme.palette.primary.main
    : "#ffffff";

  return (
    <MessageBubble el={el}>
      <Stack spacing={0.5} sx={{ minWidth: { xs: 220, sm: 260 }, pt: 0.5, pb: 0.25 }}>
        <Stack direction="row" alignItems="center" spacing={1.25}>
          {/* Play / Pause button */}
          <IconButton
            size="medium"
            onClick={togglePlay}
            sx={{
              width: 42,
              height: 42,
              flexShrink: 0,
              bgcolor: el.incoming
                ? theme.palette.primary.main
                : "rgba(255, 255, 255, 0.25)",
              color: "#ffffff",
              boxShadow: "0 2px 6px rgba(0,0,0,0.18)",
              "&:hover": {
                bgcolor: el.incoming
                  ? theme.palette.primary.dark
                  : "rgba(255, 255, 255, 0.35)",
              },
            }}
          >
            {isPlaying ? (
              <Pause size={20} weight="fill" />
            ) : (
              <Play size={20} weight="fill" style={{ marginLeft: 2 }} />
            )}
          </IconButton>

          {/* Waveform Bar & Progress */}
          <Stack spacing={0.75} sx={{ flex: 1, minWidth: 0, pr: 0.5 }}>
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: "2.5px",
                height: 30,
                cursor: "pointer",
                py: 0.5,
              }}
            >
              {WAVEFORM_BARS.map((heightPercent, idx) => {
                const isActive = idx <= activeBarsCount;
                return (
                  <Box
                    key={idx}
                    onClick={(e) => handleSeek(e, idx)}
                    sx={{
                      flex: 1,
                      height: `${heightPercent}%`,
                      minHeight: 4,
                      borderRadius: 1,
                      bgcolor: isActive ? activeColor : mutedColor,
                      transition: "background-color 0.1s ease, transform 0.1s ease",
                      "&:hover": {
                        transform: "scaleY(1.2)",
                      },
                    }}
                  />
                );
              })}
            </Box>

            {/* Time display & Speed Toggle */}
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography
                variant="caption"
                sx={{
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  color: el.incoming ? theme.palette.text.secondary : "rgba(255, 255, 255, 0.8)",
                  lineHeight: 1,
                }}
              >
                {isPlaying || currentTime > 0
                  ? formatAudioDuration(currentTime)
                  : formatAudioDuration(duration)}
              </Typography>

              <Box
                onClick={cyclePlaybackRate}
                sx={{
                  px: 0.8,
                  py: 0.2,
                  borderRadius: 1,
                  bgcolor: el.incoming
                    ? isLight ? alpha(theme.palette.primary.main, 0.1) : "rgba(255,255,255,0.1)"
                    : "rgba(255, 255, 255, 0.2)",
                  color: bubbleTextColor,
                  fontSize: "0.68rem",
                  fontWeight: 700,
                  cursor: "pointer",
                  userSelect: "none",
                  "&:hover": {
                    opacity: 0.85,
                  },
                }}
              >
                {playbackRate}x
              </Box>
            </Stack>
          </Stack>

          {/* Mic icon indicator */}
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              alignSelf: "flex-start",
              mt: 0.5,
              color: el.incoming
                ? theme.palette.primary.main
                : "rgba(255,255,255,0.7)",
            }}
          >
            <Microphone size={18} weight="fill" />
          </Box>
        </Stack>
      </Stack>
    </MessageBubble>
  );
};


/* =========================
   TIMELINE
========================= */

const Timeline = ({ el }) => {
  const theme = useTheme();

  return (
    <Stack
      direction="row"
      alignItems="center"
      justifyContent="center"
      sx={{
        width: "100%",
        my: 0.75,
        userSelect: "none",
      }}
    >
      <Box
        sx={{
          bgcolor:
            theme.palette.mode === "light"
              ? "#ffffff"
              : alpha(theme.palette.background.paper, 0.95),
          color:
            theme.palette.mode === "light"
              ? "#54656f"
              : "rgba(255, 255, 255, 0.85)",
          boxShadow:
            theme.palette.mode === "light"
              ? "0 1px 2px rgba(11, 20, 26, 0.12)"
              : "0 1px 3px rgba(0, 0, 0, 0.4)",
          borderRadius: "8px",
          px: 1.5,
          py: 0.4,
          fontSize: "0.72rem",
          fontWeight: 600,
          letterSpacing: "0.3px",
          textTransform: "uppercase",
          border: `1px solid ${theme.palette.divider}`,
        }}
      >
        {el.text}
      </Box>
    </Stack>
  );
};

const formatCallDurationText = (secs) => {
  const total = Math.max(0, Number(secs) || 0);
  if (total <= 0) return "";
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}:${String(remMins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${mins}:${String(rem).padStart(2, "0")}`;
};

const CallMsg = ({ el }) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { current_conversation, conversations } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { room_id } = useSelector((state) => state.app);
  const authUserId = useSelector((state) => state.auth?.user_id);
  const myId = (
    authUserId ||
    (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "") ||
    ""
  ).toString();

  const rawText = (el.message || el.text || "").toString();
  const lowerText = rawText.toLowerCase();
  const isVideo =
    el.callType === "video" || lowerText.includes("video");
  const fromId = (el.from?._id || el.from || "").toString();
  const isIncoming =
    typeof el.incoming === "boolean"
      ? el.incoming
      : Boolean(fromId && myId && fromId !== myId);
  const verdict = (el.callVerdict || "").toLowerCase();
  const isBusy = verdict === "busy" || lowerText.includes("busy");
  const isMissed =
    verdict === "missed" ||
    isBusy ||
    lowerText.includes("missed");
  const isDeclined =
    verdict === "denied" || lowerText.includes("declined");
  const durationSec = Number(el.duration) || 0;
  const durationLabel = formatCallDurationText(durationSec);
  const timeStr = fMessageTime(el.created_at || el.time);

  const isNegative = isMissed || isDeclined;
  const accentColor = isNegative ? "#EF4444" : "#00A884";

  let title = "";
  if (isBusy) {
    title = isIncoming
      ? `Missed ${isVideo ? "video" : "voice"} call`
      : `${isVideo ? "Video" : "Voice"} call (Busy)`;
  } else if (isMissed) {
    title = isIncoming
      ? `Missed ${isVideo ? "video" : "voice"} call`
      : `${isVideo ? "Video" : "Voice"} call (No answer)`;
  } else if (isDeclined) {
    title = isIncoming
      ? `Declined ${isVideo ? "video" : "voice"} call`
      : `${isVideo ? "Video" : "Voice"} call declined`;
  } else {
    title = `${isIncoming ? "Incoming" : "Outgoing"} ${
      isVideo ? "video" : "voice"
    } call`;
  }

  let subtitle = "";
  if (durationLabel) {
    subtitle = `Duration ${durationLabel}`;
  } else if (isBusy) {
    subtitle = isIncoming ? "Tap to call back" : "User busy";
  } else if (isMissed) {
    subtitle = isIncoming ? "Tap to call back" : "Not answered";
  } else if (isDeclined) {
    subtitle = "Call declined";
  } else {
    subtitle = "Connected";
  }

  const resolvePartnerId = () => {
    if (current_conversation?.user_id) return current_conversation.user_id;
    const conv = (conversations || []).find(
      (c) => c?.id?.toString() === room_id?.toString()
    );
    if (conv?.user_id) return conv.user_id;
    const msgPartner = isIncoming ? el.from : el.to;
    if (msgPartner && msgPartner.toString() !== myId) return msgPartner.toString();
    return null;
  };

  const handleCallBack = (e) => {
    e.stopPropagation();
    const targetId = resolvePartnerId();
    if (!targetId) return;
    if (isVideo) {
      dispatch(StartVideoCall(targetId));
    } else {
      dispatch(StartAudioCall(targetId));
    }
  };

  const isLight = theme.palette.mode === "light";

  return (
    <Stack
      direction="row"
      justifyContent="center"
      sx={{ width: "100%", my: 0.75 }}
    >
      <Box
        onClick={handleCallBack}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          px: 1.75,
          py: 1,
          minWidth: { xs: 235, sm: 270 },
          maxWidth: { xs: "90%", sm: 340 },
          borderRadius: 2.5,
          cursor: "pointer",
          bgcolor: isLight
            ? "#ffffff"
            : alpha(theme.palette.background.paper, 0.96),
          border: `1px solid ${
            isNegative
              ? alpha("#EF4444", 0.3)
              : alpha("#00A884", 0.28)
          }`,
          boxShadow: isLight
            ? "0 2px 8px rgba(11,20,26,0.08)"
            : "0 2px 10px rgba(0,0,0,0.35)",
          transition: "transform 0.15s ease, box-shadow 0.15s ease",
          "&:hover": {
            transform: "translateY(-1px)",
            boxShadow: isLight
              ? "0 4px 12px rgba(11,20,26,0.12)"
              : "0 4px 14px rgba(0,0,0,0.45)",
          },
        }}
      >
        {/* Call Type Icon Circle */}
        <Box
          sx={{
            width: 38,
            height: 38,
            borderRadius: "50%",
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            bgcolor: alpha(accentColor, 0.14),
            color: accentColor,
          }}
        >
          {isVideo ? (
            <VideoCamera size={20} weight="fill" />
          ) : isNegative ? (
            <PhoneSlash size={20} weight="fill" />
          ) : (
            <Phone size={20} weight="fill" />
          )}
        </Box>

        {/* Call Details */}
        <Stack spacing={0.2} sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            variant="subtitle2"
            noWrap
            sx={{
              fontSize: "0.82rem",
              fontWeight: 700,
              color: isNegative && isIncoming ? "#EF4444" : "text.primary",
              lineHeight: 1.25,
            }}
          >
            {title}
          </Typography>
          <Stack direction="row" alignItems="center" spacing={0.6}>
            {isIncoming ? (
              <ArrowDownLeft size={13} weight="bold" color={accentColor} />
            ) : (
              <ArrowUpRight size={13} weight="bold" color={accentColor} />
            )}
            <Typography
              variant="caption"
              noWrap
              sx={{
                fontSize: "0.72rem",
                color: "text.secondary",
                fontWeight: 500,
              }}
            >
              {subtitle}
              {timeStr ? ` • ${timeStr}` : ""}
            </Typography>
          </Stack>
        </Stack>

        {/* Quick Call Back Action */}
        <IconButton
          size="small"
          onClick={handleCallBack}
          title={isVideo ? "Video call back" : "Voice call back"}
          sx={{
            bgcolor: alpha(theme.palette.primary.main, 0.1),
            color: theme.palette.primary.main,
            "&:hover": {
              bgcolor: alpha(theme.palette.primary.main, 0.2),
            },
          }}
        >
          {isVideo ? (
            <VideoCamera size={17} weight="bold" />
          ) : (
            <Phone size={17} weight="bold" />
          )}
        </IconButton>
      </Box>
    </Stack>
  );
};

/* =========================
   EXPORTS
========================= */

export {
  Timeline,
  TextMsg,
  MediaMsg,
  ReplyMsg,
  LinkMsg,
  DocMsg,
  VideoMsg,
  VoiceMsg,
  CallMsg,
};