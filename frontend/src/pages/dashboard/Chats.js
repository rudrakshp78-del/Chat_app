import React, { useEffect, useState } from "react";
import {
  Avatar,
  Badge,
  Box,
  Typography,
  Stack,
  IconButton,
  Divider,
  Button,
} from "@mui/material";
import { useTheme, alpha } from "@mui/material/styles";
import {
  ArrowDownLeft,
  ArrowUpRight,
  MagnifyingGlass,
  Phone,
  PhoneSlash,
  Timer,
  Users,
  VideoCamera,
} from "phosphor-react";

import { SimpleBarStyle } from "../../components/Scrollbar";
import {
  Search,
  SearchIconWrapper,
  StyledInputBase,
} from "../../components/Search";
import ChatElement from "../../components/ChatElement";
import Friends from "../../sections/dashboard/Friends";
import StatusAvatar from "../../components/Status/StatusAvatar";
import NotificationBanner from "../../components/NotificationBanner";
import ProfileMenu from "../../layouts/dashboard/ProfileMenu";
import MoodNotesBar from "../../components/MoodNotesBar";
import GlobalSearchDialog from "../../components/GlobalSearchDialog";
import TimeChatDialog from "../../components/TimeChatDialog";
import { featuresApi } from "../../utils/featuresApi";

import { socket, connectSocket } from "../../socket";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import {
  FetchDirectConversations,
  FetchDirectConversationsFromServer,
  SetCurrentConversation,
} from "../../redux/slices/Conversation";
import { FetchCallLogs, SelectConversation } from "../../redux/slices/app";
import { StartAudioCall } from "../../redux/slices/audioCall";
import { StartVideoCall } from "../../redux/slices/videoCall";
import { FetchAllStatuses } from "../../redux/slices/status";
import getAvatarUrl, { DEFAULT_USER_AVATAR } from "../../utils/getAvatarUrl";
import {
  isFriendPinned,
  getFriendNickname,
  getChatClearedTimestamp,
} from "../../utils/chatSettingsHelpers";
import { fChatListTime } from "../../utils/formatTime";
import {
  getArchivedChatIds,
  fetchChatStatesFromServer,
} from "../../utils/chatStatesStore";

const EMPTY_LIST = [];

const Chats = () => {
  const navigate = useNavigate();
  const theme = useTheme();
  const dispatch = useDispatch();

  const [openDialog, setOpenDialog] = useState(false);
  const [openGlobalSearch, setOpenGlobalSearch] = useState(false);
  const [openTimeChat, setOpenTimeChat] = useState(false);
  const [pendingTimeChatCount, setPendingTimeChatCount] = useState(0);
  const [dialogInitialTab, setDialogInitialTab] = useState(0);

  useEffect(() => {
    const loadCount = () => {
      featuresApi
        .getScheduled()
        .then((res) => {
          const count = (res.data?.data || []).filter((i) => i.status === "pending").length;
          setPendingTimeChatCount(count);
        })
        .catch(() => {});
    };
    loadCount();
    socket.on("time_chat_updated", loadCount);
    socket.on("time_chat_sent", loadCount);
    return () => {
      socket.off("time_chat_updated", loadCount);
      socket.off("time_chat_sent", loadCount);
    };
  }, []);

  useEffect(() => {
    const handleOpenRequestsTab = () => {
      setDialogInitialTab(2);
      setOpenDialog(true);
    };
    window.addEventListener("open_friend_requests_tab", handleOpenRequestsTab);
    return () => {
      window.removeEventListener(
        "open_friend_requests_tab",
        handleOpenRequestsTab
      );
    };
  }, []);

  useEffect(() => {
    if (!openDialog) return;
    window.__backHandlers = window.__backHandlers || [];
    const handler = () => {
      setOpenDialog(false);
      return true;
    };
    window.__backHandlers.push(handler);
    return () => {
      const idx = window.__backHandlers.indexOf(handler);
      if (idx !== -1) window.__backHandlers.splice(idx, 1);
    };
  }, [openDialog]);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeFilter, setActiveFilter] = useState("all");
  const [callSubFilter, setCallSubFilter] = useState("all");
  const [, setFriendshipTick] = useState(0);

  const user = useSelector((state) => state.app.user);
  const friendRequests = useSelector((state) => state.app.friendRequests || EMPTY_LIST);
  const call_logs = useSelector((state) => state.app.call_logs || EMPTY_LIST);
  const pendingRequestsCount = Array.isArray(friendRequests)
    ? friendRequests.length
    : 0;
  const { conversations } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { myStatuses, otherStatuses } = useSelector((state) => state.status);

  const [archivedIds, setArchivedIds] = useState(getArchivedChatIds);

  const totalUnreadCount = React.useMemo(() => {
    return (conversations || []).reduce(
      (acc, el) => acc + (Number(el.unread) || 0),
      0
    );
  }, [conversations]);

  const pinnedCount = React.useMemo(() => {
    return (conversations || []).filter((el) => isFriendPinned(el.id)).length;
  }, [conversations]);

  const authUserId = useSelector((state) => state.auth.user_id);

  const myUserId = (
    authUserId ||
    user?._id ||
    (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "") ||
    ""
  ).toString();

  const filteredConversations = React.useMemo(() => {
    const latestCallByPartner = new Map();
    const nowMs = Date.now();
    if (Array.isArray(call_logs) && myUserId) {
      call_logs.forEach((log) => {
        if (!log) return;
        const startedMs = log.startedAt ? new Date(log.startedAt).getTime() : 0;
        const isFinalized =
          log.status === "Ended" ||
          Boolean(log.verdict) ||
          (startedMs > 0 && nowMs - startedMs > 45000);
        if (!isFinalized) return;

        const fromId = (log?.from?._id || log?.from || "").toString();
        const toId = (log?.to?._id || log?.to || "").toString();
        const partnerId = fromId === myUserId ? toId : fromId;
        if (!partnerId) return;

        const callTs = new Date(log.endedAt || log.startedAt || 0).getTime();
        if (!callTs || isNaN(callTs)) return;
        const prev = latestCallByPartner.get(partnerId);
        if (!prev || callTs > prev.ts) {
          latestCallByPartner.set(partnerId, { log, ts: callTs, isOutgoing: fromId === myUserId });
        }
      });
    }

    return (conversations || [])
      .filter((el) => {
        const isArch = archivedIds.includes(String(el.id));
        if (activeFilter === "archived") return isArch;
        if (isArch) return false;
        if (activeFilter === "unread") return Number(el.unread) > 0;
        if (activeFilter === "pinned") return isFriendPinned(el.id);
        return true;
      })
      .filter((el) => {
        if (!searchTerm.trim()) return true;
        const q = searchTerm.trim().toLowerCase();
        const nick = getFriendNickname(el.id)?.toLowerCase() || "";
        return (
          el?.name?.toLowerCase().includes(q) || nick.includes(q)
        );
      })
      .map((el) => {
        const partnerId = el?.user_id?.toString();
        const latestCall = partnerId ? latestCallByPartner.get(partnerId) : null;
        if (!latestCall) return el;

        const clearedAt = getChatClearedTimestamp(el.id, myUserId);
        if (clearedAt > 0 && latestCall.ts <= clearedAt) return el;

        const convRawMs = el.raw_time ? new Date(el.raw_time).getTime() : 0;
        if (latestCall.ts > (isNaN(convRawMs) ? 0 : convRawMs) + 2000) {
          const isVideo = latestCall.log?.callType === "video";
          const verdict = latestCall.log?.verdict || "Missed";
          const icon = isVideo ? "📹" : "📞";
          const label =
            verdict === "Accepted"
              ? `${isVideo ? "Video" : "Voice"} call ended`
              : verdict === "Denied"
              ? `Declined ${isVideo ? "video" : "voice"} call`
              : verdict === "Busy"
              ? `${isVideo ? "Video" : "Voice"} call (Busy)`
              : `Missed ${isVideo ? "video" : "voice"} call`;
          const iso = new Date(latestCall.ts).toISOString();
          return {
            ...el,
            msg: `${icon} ${label}`,
            raw_time: iso,
            time: fChatListTime(iso),
            last_msg_outgoing: latestCall.isOutgoing,
            last_msg_type: "Call",
          };
        }
        return el;
      })
      .slice()
      .sort((a, b) => {
        const pinA = isFriendPinned(a.id) ? 1 : 0;
        const pinB = isFriendPinned(b.id) ? 1 : 0;
        if (pinB !== pinA) return pinB - pinA;
        const tA = a.raw_time ? new Date(a.raw_time).getTime() : 0;
        const tB = b.raw_time ? new Date(b.raw_time).getTime() : 0;
        return (isNaN(tB) ? 0 : tB) - (isNaN(tA) ? 0 : tA);
      });
  }, [conversations, activeFilter, archivedIds, searchTerm, call_logs, myUserId]);

  useEffect(() => {
    const syncArchived = () => {
      setArchivedIds(getArchivedChatIds());
    };
    const syncFriendship = () => {
      setFriendshipTick((t) => t + 1);
    };
    fetchChatStatesFromServer();
    window.addEventListener("archived_chats_updated", syncArchived);
    window.addEventListener("friendship_updated", syncFriendship);
    return () => {
      window.removeEventListener("archived_chats_updated", syncArchived);
      window.removeEventListener("friendship_updated", syncFriendship);
    };
  }, []);

  useEffect(() => {
    const handleAppRefresh = () => {
      dispatch(FetchDirectConversationsFromServer());
      dispatch(FetchAllStatuses());
    };
    window.addEventListener("app_refresh", handleAppRefresh);
    return () => {
      window.removeEventListener("app_refresh", handleAppRefresh);
    };
  }, [dispatch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      dispatch(FetchAllStatuses());
    }, 400);
    return () => clearTimeout(timer);
  }, [dispatch]);

  useEffect(() => {
    if (myUserId) {
      dispatch(FetchCallLogs());
    }
  }, [myUserId, activeFilter, dispatch]);

  useEffect(() => {
    const refreshCalls = () => {
      dispatch(FetchCallLogs());
      dispatch(FetchDirectConversationsFromServer());
    };
    window.addEventListener("call_history_updated", refreshCalls);
    return () => {
      window.removeEventListener("call_history_updated", refreshCalls);
    };
  }, [dispatch]);

  const chatCallLogs = React.useMemo(() => {
    if (!Array.isArray(call_logs) || call_logs.length === 0) return [];
    return call_logs
      .map((log, idx) => {
        const fromId = (log?.from?._id || log?.from || "").toString();
        const incoming = Boolean(fromId && myUserId && fromId !== myUserId);
        const otherPerson = incoming ? log?.from : log?.to;
        const otherId = (otherPerson?._id || otherPerson || "").toString();
        const name = otherPerson
          ? `${otherPerson.firstName || ""} ${otherPerson.lastName || ""}`.trim() ||
            "User"
          : "User";
        const isVideo = log?.callType === "video";
        const verdict = log?.verdict || "Missed";
        const durationSec = Number(log?.duration) || 0;
        const dateStr = log?.startedAt
          ? new Date(log.startedAt).toLocaleString([], {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "Recently";

        return {
          key: log?._id || idx,
          otherId,
          name,
          avatar: otherPerson?.avatar,
          incoming,
          isVideo,
          callType: isVideo ? "video" : "audio",
          verdict,
          missed: verdict !== "Accepted",
          duration: durationSec,
          timestamp: dateStr,
        };
      })
      .filter((item) => {
        if (callSubFilter === "audio" && item.isVideo) return false;
        if (callSubFilter === "video" && !item.isVideo) return false;
        if (!searchTerm.trim()) return true;
        return item.name.toLowerCase().includes(searchTerm.trim().toLowerCase());
      });
  }, [call_logs, myUserId, callSubFilter, searchTerm]);

  const handleOpenCallChat = (otherId) => {
    if (!otherId) return;
    const conv = (conversations || []).find(
      (c) => c?.user_id?.toString() === otherId.toString()
    );
    if (conv) {
      dispatch(SelectConversation({ room_id: conv.id }));
      dispatch(SetCurrentConversation(conv));
    } else if (socket?.connected && myUserId) {
      socket.emit("start_conversation", { to: otherId, from: myUserId });
    }
  };

  useEffect(() => {
    const user_id = authUserId || window.localStorage.getItem("user_id");

    if (!user_id) {
      return;
    }

    let received = false;

    const handleConversationsData = (data) => {
      if (!Array.isArray(data)) return;
      received = true;
      dispatch(
        FetchDirectConversations({
          conversations: data,
        })
      );
    };

    const requestConversations = () => {
      if (!socket.connected) return;
      socket.emit("get_direct_conversations", { user_id }, (data) => {
        handleConversationsData(data);
      });
    };

    // Fetch immediately via HTTP REST API so we don't wait for Socket.IO handshake
    dispatch(FetchDirectConversationsFromServer());

    socket.on("connect", requestConversations);
    socket.on("direct_conversations", handleConversationsData);

    // Ensure authenticated Socket.IO connection using connectSocket helper
    connectSocket(user_id);
    if (socket.connected && !received) {
      requestConversations();
    }

    return () => {
      socket.off("connect", requestConversations);
      socket.off("direct_conversations", handleConversationsData);
    };
  }, [dispatch, authUserId]);

  const handleCloseDialog = () => {
    setOpenDialog(false);
  };

  const handleOpenDialog = () => {
    setDialogInitialTab(pendingRequestsCount > 0 ? 2 : 0);
    setOpenDialog(true);
  };

  return (
    <>
      <Box
        sx={{
          position: "relative",
          width: "100%",
          height: "100%",
          backgroundColor:
            theme.palette.mode === "light"
              ? "#F8FAFF"
              : theme.palette.background.paper,
          boxShadow: "0px 0px 2px rgba(0, 0, 0, 0.25)",
        }}
      >
        <Stack
          pt={{ xs: 0.75, sm: 1.5 }}
          px={{ xs: 1.75, sm: 2.5 }}
          pb={0}
          spacing={{ xs: 1.25, sm: 2 }}
          sx={{
            height: "100%",
            boxSizing: "border-box",
          }}
        >
          {/* HEADER */}
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Stack direction="row" alignItems="center" spacing={1.2}>
              <Typography
                variant="h5"
                sx={{
                  fontWeight: 800,
                  letterSpacing: "-0.5px",
                  background: (theme) =>
                    theme.palette.mode === "light"
                      ? `linear-gradient(135deg, ${theme.palette.primary.main} 0%, #00A884 60%, #1CCAFF 100%)`
                      : `linear-gradient(135deg, #60A5FA 0%, #34D399 60%, #38BDF8 100%)`,
                  WebkitBackgroundClip: "text",
                  WebkitTextFillColor: "transparent",
                  display: "inline-block",
                }}
              >
                Track-Chat
              </Typography>
              <Box
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  bgcolor: "#00A884",
                  boxShadow: "0 0 0 2px rgba(0, 168, 132, 0.35)",
                  animation: "pulse 2s infinite ease-in-out",
                  "@keyframes pulse": {
                    "0%": { transform: "scale(0.95)", opacity: 0.8 },
                    "50%": { transform: "scale(1.2)", opacity: 1 },
                    "100%": { transform: "scale(0.95)", opacity: 0.8 },
                  },
                }}
              />
            </Stack>

            <Stack direction="row" alignItems="center" spacing={1}>
              <IconButton
                onClick={handleOpenDialog}
                title={
                  pendingRequestsCount > 0
                    ? `${pendingRequestsCount} pending friend request(s)`
                    : "Explore & Friends"
                }
                sx={{
                  p: 1.1,
                  borderRadius: 2,
                  bgcolor: (theme) =>
                    theme.palette.mode === "light"
                      ? alpha(theme.palette.primary.main, 0.08)
                      : alpha(theme.palette.primary.main, 0.2),
                  color: "primary.main",
                  transition: "all 0.2s ease-in-out",
                  "&:hover": {
                    bgcolor: (theme) => alpha(theme.palette.primary.main, 0.16),
                    transform: "scale(1.08)",
                  },
                }}
              >
                <Badge
                  badgeContent={pendingRequestsCount}
                  color="error"
                  max={99}
                >
                  <Users size={20} weight="duotone" />
                </Badge>
              </IconButton>
              <IconButton
                size="small"
                title="Time Chat (Auto-Send Later)"
                onClick={() => setOpenTimeChat(true)}
                sx={{
                  bgcolor: (theme) => alpha(theme.palette.primary.main, 0.08),
                  color: "primary.main",
                }}
              >
                <Badge badgeContent={pendingTimeChatCount} color="primary" max={99}>
                  <Timer size={20} weight="duotone" />
                </Badge>
              </IconButton>
              <IconButton
                size="small"
                title="Global Search"
                onClick={() => setOpenGlobalSearch(true)}
                sx={{
                  bgcolor: (theme) => alpha(theme.palette.primary.main, 0.08),
                  color: "primary.main",
                }}
              >
                <MagnifyingGlass size={20} weight="bold" />
              </IconButton>
              <ProfileMenu />
            </Stack>
          </Stack>

          {/* 24h FLOATING MOOD NOTES */}
          <MoodNotesBar />

          <GlobalSearchDialog
            open={openGlobalSearch}
            onClose={() => setOpenGlobalSearch(false)}
          />
          <TimeChatDialog
            open={openTimeChat}
            onClose={() => setOpenTimeChat(false)}
            scope="direct"
          />

          {/* DESKTOP NOTIFICATION PROMPT */}
          <NotificationBanner />

          {/* SEARCH */}
          <Stack sx={{ width: "100%" }}>
            <Search
              sx={{
                borderRadius: 2.5,
                border: (theme) =>
                  `1px solid ${
                    theme.palette.mode === "light"
                      ? "rgba(1, 98, 196, 0.14)"
                      : "rgba(255, 255, 255, 0.1)"
                  }`,
                bgcolor: (theme) =>
                  theme.palette.mode === "light"
                    ? "#ffffff"
                    : alpha(theme.palette.background.paper, 0.8),
                boxShadow: (theme) =>
                  theme.palette.mode === "light"
                    ? "0 2px 8px rgba(0, 0, 0, 0.04)"
                    : "0 2px 8px rgba(0, 0, 0, 0.2)",
                transition: "all 0.2s ease-in-out",
                "&:focus-within": {
                  borderColor: "primary.main",
                  boxShadow: (theme) =>
                    `0 0 0 3px ${alpha(theme.palette.primary.main, 0.18)}`,
                },
              }}
            >
              <SearchIconWrapper>
                <MagnifyingGlass
                  size={18}
                  weight="bold"
                  color={theme.palette.primary.main}
                />
              </SearchIconWrapper>

              <StyledInputBase
                placeholder="Search chats..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                inputProps={{
                  "aria-label": "search",
                }}
              />
            </Search>
          </Stack>

          {/* TRENDING CHAT FILTERS */}
          <Stack
            data-horizontal-scroll="true"
            direction="row"
            spacing={1}
            alignItems="center"
            sx={{
              overflowX: "auto",
              py: 0.5,
              "&::-webkit-scrollbar": { display: "none" },
              msOverflowStyle: "none",
              scrollbarWidth: "none",
            }}
          >
            {[
              {
                id: "all",
                label: "All",
                count: (conversations || []).filter(
                  (c) => !archivedIds.includes(String(c.id))
                ).length,
              },
              { id: "unread", label: "Unread", count: totalUnreadCount },
              { id: "pinned", label: "Pinned", count: pinnedCount },
              { id: "archived", label: "Archived", count: archivedIds.length },
              { id: "calls", label: "Calls", count: Array.isArray(call_logs) ? call_logs.length : 0 },
            ].map((tab) => {
              const isActive = activeFilter === tab.id;
              return (
                <Box
                  key={tab.id}
                  onClick={() => setActiveFilter(tab.id)}
                  sx={{
                    px: 1.6,
                    py: 0.55,
                    borderRadius: 2,
                    fontSize: "0.785rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    display: "flex",
                    alignItems: "center",
                    gap: 0.75,
                    transition: "all 0.2s ease-in-out",
                    ...(isActive
                      ? {
                          bgcolor: "primary.main",
                          color: "#ffffff",
                          boxShadow: (theme) =>
                            `0 3px 10px ${alpha(theme.palette.primary.main, 0.35)}`,
                        }
                      : {
                          bgcolor: (theme) =>
                            theme.palette.mode === "light"
                              ? alpha(theme.palette.primary.main, 0.06)
                              : alpha(theme.palette.primary.main, 0.15),
                          color: "text.secondary",
                          "&:hover": {
                            bgcolor: (theme) =>
                              alpha(theme.palette.primary.main, 0.12),
                            color: "text.primary",
                          },
                        }),
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <Box
                      component="span"
                      sx={{
                        px: 0.65,
                        py: 0.1,
                        borderRadius: 1,
                        fontSize: "0.68rem",
                        fontWeight: 700,
                        bgcolor: isActive
                          ? "rgba(255, 255, 255, 0.25)"
                          : (theme) => alpha(theme.palette.primary.main, 0.15),
                        color: isActive ? "#ffffff" : "primary.main",
                      }}
                    >
                      {tab.count}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Stack>

          {/* STATUS TRAY */}
          <Box sx={{ width: "100%", pt: 0.2, pb: 0.2 }}>
            <Stack
              data-horizontal-scroll="true"
              direction="row"
              alignItems="center"
              spacing={1.75}
              sx={{
                overflowX: "auto",
                pb: 0.5,
                "&::-webkit-scrollbar": { display: "none" },
                msOverflowStyle: "none",
                scrollbarWidth: "none",
              }}
            >
              {/* My Status */}
              <Stack
                alignItems="center"
                spacing={0.5}
                sx={{
                  cursor: "pointer",
                  minWidth: 56,
                  maxWidth: 60,
                  flexShrink: 0,
                }}
                onClick={() => navigate("/status")}
              >
                <StatusAvatar
                  src={user?.avatar}
                  name={user?.firstName}
                  size={44}
                  count={myStatuses.length}
                  allViewed={false}
                  isOwn={true}
                  showAddIcon={myStatuses.length === 0}
                />
                <Typography
                  variant="caption"
                  noWrap
                  sx={{
                    fontSize: "0.72rem",
                    fontWeight: 600,
                    maxWidth: 58,
                    textAlign: "center",
                  }}
                >
                  My Status
                </Typography>
              </Stack>

              {/* Other users with active status */}
              {otherStatuses.map((group) => {
                const u = group.user;
                const name = u?.firstName || "Contact";
                return (
                  <Stack
                    key={u?._id}
                    alignItems="center"
                    spacing={0.5}
                    sx={{
                      cursor: "pointer",
                      minWidth: 56,
                      maxWidth: 60,
                      flexShrink: 0,
                    }}
                    onClick={() => navigate("/status")}
                  >
                    <StatusAvatar
                      src={u?.avatar}
                      name={name}
                      size={44}
                      count={group.statuses.length}
                      allViewed={group.allViewed}
                    />
                    <Typography
                      variant="caption"
                      noWrap
                      sx={{
                        fontSize: "0.72rem",
                        maxWidth: 58,
                        textAlign: "center",
                      }}
                    >
                      {name}
                    </Typography>
                  </Stack>
                );
              })}
            </Stack>
          </Box>

          <Divider sx={{ my: 0.5 }} />

          {/* CHAT LIST */}
          <Box
            sx={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              overflowX: "hidden",
              touchAction: "pan-y",
              overscrollBehaviorY: "contain",
            }}
          >
            <SimpleBarStyle timeout={500} clickOnTrack={false}>
              <Stack spacing={1.5}>
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  sx={{ mt: 0.5, mb: 0.5, px: 0.5 }}
                >
                  <Typography
                    variant="caption"
                    sx={{
                      color: "text.secondary",
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: 1.1,
                      fontSize: "0.72rem",
                    }}
                  >
                    {activeFilter === "archived"
                      ? "Archived Chats"
                      : activeFilter === "unread"
                      ? "Unread Messages"
                      : activeFilter === "pinned"
                      ? "Pinned Best Friends"
                      : activeFilter === "calls"
                      ? "Voice & Video Call History"
                      : "Recent Chats"}
                  </Typography>

                  <Typography
                    variant="caption"
                    sx={{
                      color: "primary.main",
                      fontWeight: 700,
                      bgcolor: (theme) => alpha(theme.palette.primary.main, 0.1),
                      px: 0.9,
                      py: 0.25,
                      borderRadius: 1,
                      fontSize: "0.7rem",
                    }}
                  >
                    {activeFilter === "calls"
                      ? chatCallLogs.length
                      : filteredConversations.length}
                  </Typography>
                </Stack>

                {activeFilter === "calls" ? (
                  <Stack spacing={1.25}>
                    <Stack direction="row" spacing={0.75} sx={{ px: 0.5 }}>
                      {[
                        { id: "all", label: "All Calls" },
                        { id: "audio", label: "Voice Calls" },
                        { id: "video", label: "Video Calls" },
                      ].map((sub) => {
                        const active = callSubFilter === sub.id;
                        return (
                          <Button
                            key={sub.id}
                            size="small"
                            variant={active ? "contained" : "outlined"}
                            onClick={() => setCallSubFilter(sub.id)}
                            sx={{
                              textTransform: "none",
                              borderRadius: 2,
                              fontSize: "0.72rem",
                              py: 0.35,
                              px: 1.25,
                              minWidth: 0,
                            }}
                          >
                            {sub.label}
                          </Button>
                        );
                      })}
                    </Stack>

                    {chatCallLogs.length === 0 ? (
                      <Box sx={{ py: 6, textAlign: "center", color: "text.secondary" }}>
                        <Typography variant="body2" fontWeight={500}>
                          No {callSubFilter === "audio" ? "voice " : callSubFilter === "video" ? "video " : ""}call history yet
                        </Typography>
                      </Box>
                    ) : (
                      chatCallLogs.map((item) => {
                        const accent = item.missed ? "#EF4444" : "#00A884";
                        const durText =
                          item.duration > 0
                            ? `${Math.floor(item.duration / 60)}:${String(
                                item.duration % 60
                              ).padStart(2, "0")}`
                            : item.verdict === "Denied"
                            ? "Declined"
                            : item.missed
                            ? item.incoming
                              ? "Missed"
                              : "No answer"
                            : "Connected";
                        return (
                          <Box
                            key={item.key}
                            onClick={() => handleOpenCallChat(item.otherId)}
                            sx={{
                              p: 1.5,
                              borderRadius: 2,
                              cursor: "pointer",
                              bgcolor:
                                theme.palette.mode === "light"
                                  ? "#ffffff"
                                  : theme.palette.background.paper,
                              border: `1px solid ${
                                theme.palette.mode === "light"
                                  ? "rgba(0,0,0,0.06)"
                                  : "rgba(255,255,255,0.08)"
                              }`,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 1.25,
                              "&:hover": {
                                bgcolor: alpha(theme.palette.primary.main, 0.05),
                              },
                            }}
                          >
                            <Stack
                              direction="row"
                              spacing={1.5}
                              alignItems="center"
                              sx={{ minWidth: 0, flex: 1 }}
                            >
                              <Avatar
                                alt={item.name}
                                src={getAvatarUrl(item.avatar, item.name)}
                                imgProps={{
                                  onError: (e) => {
                                    e.currentTarget.src = DEFAULT_USER_AVATAR;
                                  },
                                }}
                              >
                                {(item.name || "U")[0]}
                              </Avatar>
                              <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                                <Typography
                                  variant="subtitle2"
                                  noWrap
                                  sx={{
                                    color:
                                      item.missed && item.incoming
                                        ? "#EF4444"
                                        : "text.primary",
                                  }}
                                >
                                  {item.name}
                                </Typography>
                                <Stack direction="row" alignItems="center" spacing={0.6}>
                                  {item.incoming ? (
                                    <ArrowDownLeft size={13} weight="bold" color={accent} />
                                  ) : (
                                    <ArrowUpRight size={13} weight="bold" color={accent} />
                                  )}
                                  <Typography variant="caption" color="text.secondary" noWrap>
                                    {item.isVideo ? "Video" : "Voice"} • {durText} • {item.timestamp}
                                  </Typography>
                                </Stack>
                              </Stack>
                            </Stack>
                            <Stack direction="row" spacing={0.5} flexShrink={0}>
                              <IconButton
                                size="small"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (item.otherId) dispatch(StartAudioCall(item.otherId));
                                }}
                                title="Voice Call"
                              >
                                {item.missed && !item.isVideo ? (
                                  <PhoneSlash size={18} color="#EF4444" />
                                ) : (
                                  <Phone size={18} color={theme.palette.primary.main} />
                                )}
                              </IconButton>
                              <IconButton
                                size="small"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (item.otherId) dispatch(StartVideoCall(item.otherId));
                                }}
                                title="Video Call"
                              >
                                <VideoCamera size={18} color={theme.palette.primary.main} />
                              </IconButton>
                            </Stack>
                          </Box>
                        );
                      })
                    )}
                  </Stack>
                ) : filteredConversations.length === 0 ? (
                  <Box
                    sx={{
                      py: 6,
                      textAlign: "center",
                      color: "text.secondary",
                    }}
                  >
                    <Typography variant="body2" fontWeight={500}>
                      {activeFilter === "unread"
                        ? "No unread messages"
                        : activeFilter === "pinned"
                        ? "No pinned best friends yet"
                        : activeFilter === "archived"
                        ? "No archived conversations"
                        : searchTerm
                        ? "No chats found matching search"
                        : "No conversations yet"}
                    </Typography>
                    {activeFilter === "all" && !searchTerm && (
                      <Button
                        size="small"
                        onClick={handleOpenDialog}
                        variant="outlined"
                        sx={{ mt: 2, borderRadius: 2, textTransform: "none" }}
                      >
                        Find People to Chat
                      </Button>
                    )}
                  </Box>
                ) : (
                  filteredConversations.map((el) => (
                    <ChatElement key={el.id} {...el} />
                  ))
                )}
              </Stack>
            </SimpleBarStyle>
          </Box>
        </Stack>
      </Box>

      {openDialog && (
        <Friends
          open={openDialog}
          handleClose={handleCloseDialog}
          initialTab={dialogInitialTab}
        />
      )}
    </>
  );
};

export default Chats;