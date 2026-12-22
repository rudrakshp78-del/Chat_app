import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  Tab,
  Tabs,
  Typography,
} from "@mui/material";
import { useTheme, alpha } from "@mui/material/styles";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CaretLeft,
  ClockCounterClockwise,
  Phone,
  PhoneSlash,
  VideoCamera,
} from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { UpdateSidebarType, FetchCallLogs, showSnackbar } from "../redux/slices/app";
import { StartAudioCall } from "../redux/slices/audioCall";
import { StartVideoCall } from "../redux/slices/videoCall";
import axios from "../utils/axios";

const computeFallbackDuration = (call) => {
  if (typeof call?.duration === "number" && call.duration >= 0) {
    return call.duration;
  }
  if (call?.verdict !== "Accepted" || !call?.endedAt) return 0;
  const startRef = call.acceptedAt || call.startedAt;
  if (!startRef) return 0;
  const diff = Math.floor(
    (new Date(call.endedAt).getTime() - new Date(startRef).getTime()) / 1000
  );
  return diff > 0 ? diff : 0;
};

const formatCallDuration = (seconds) => {
  const total = Math.max(0, Number(seconds) || 0);
  if (total <= 0) return "";
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m ${secs}s`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
};

const formatCallTimestamp = (dateInput) => {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const ChatCallHistory = () => {
  const theme = useTheme();
  const dispatch = useDispatch();

  const { current_conversation, conversations } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { room_id } = useSelector((state) => state.app);
  const { call_logs = [] } = useSelector((state) => state.app);
  const authToken = useSelector((state) => state.auth?.token);
  const authUserId = useSelector((state) => state.auth?.user_id);
  const myUserId = (
    authUserId ||
    (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "") ||
    ""
  ).toString();

  const [tab, setTab] = useState(0); // 0 = All, 1 = Voice, 2 = Video
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(false);

  const targetUserId = useMemo(() => {
    if (current_conversation?.user_id) return current_conversation.user_id;
    const found = (conversations || []).find(
      (c) => c?.id?.toString() === room_id?.toString()
    );
    if (found?.user_id) return found.user_id;
    return room_id || null;
  }, [current_conversation, conversations, room_id]);

  const queryTargetId = targetUserId || room_id || current_conversation?.id;

  const fetchHistory = useCallback(async () => {
    if (!queryTargetId) {
      setCalls([]);
      return;
    }
    const token =
      authToken ||
      (typeof window !== "undefined" ? window.localStorage.getItem("token") : "");
    if (!token) return;

    const filterFromAllLogs = (allLogs) => {
      const partnerId = (targetUserId || "").toString();
      if (!partnerId || !Array.isArray(allLogs)) return [];
      return allLogs
        .filter((log) => {
          const fromId = (log?.from?._id || log?.from || "").toString();
          const toId = (log?.to?._id || log?.to || "").toString();
          return fromId === partnerId || toId === partnerId;
        })
        .map((log) => ({
          ...log,
          callType: log?.callType === "video" ? "video" : "audio",
          duration: computeFallbackDuration(log),
        }))
        .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
    };

    try {
      setLoading(true);
      const res = await axios.get(`/user/chat-call-history/${queryTargetId}`, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      if (Array.isArray(res?.data?.data) && res.data.data.length > 0) {
        setCalls(res.data.data);
        return;
      }
    } catch (err) {
      console.warn("Primary chat-call-history fallback:", err?.message || err);
    } finally {
      setLoading(false);
    }

    // Fallback to /user/get-call-logs or Redux call_logs
    try {
      const allRes = await axios.get("/user/get-call-logs", {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      if (Array.isArray(allRes?.data?.data)) {
        setCalls(filterFromAllLogs(allRes.data.data));
        return;
      }
    } catch {
      // Ignore and use Redux call_logs
    }
    setCalls(filterFromAllLogs(call_logs));
  }, [queryTargetId, authToken, targetUserId, call_logs]);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  useEffect(() => {
    const onUpdated = () => {
      dispatch(FetchCallLogs());
      fetchHistory();
    };
    window.addEventListener("call_history_updated", onUpdated);
    return () => {
      window.removeEventListener("call_history_updated", onUpdated);
    };
  }, [fetchHistory, dispatch]);

  const voiceCalls = useMemo(
    () => calls.filter((c) => c.callType !== "video"),
    [calls]
  );
  const videoCalls = useMemo(
    () => calls.filter((c) => c.callType === "video"),
    [calls]
  );

  const displayedCalls = useMemo(() => {
    if (tab === 1) return voiceCalls;
    if (tab === 2) return videoCalls;
    return calls;
  }, [tab, calls, voiceCalls, videoCalls]);

  const handleBack = () => {
    dispatch(UpdateSidebarType("CONTACT"));
  };

  const handlePlaceCall = (type) => {
    if (!targetUserId) {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Select a valid contact to start a call",
        })
      );
      return;
    }
    if (type === "video") {
      dispatch(StartVideoCall(targetUserId));
    } else {
      dispatch(StartAudioCall(targetUserId));
    }
  };

  return (
    <Box
      sx={{
        width: { xs: "100%", md: 320 },
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      <Stack sx={{ height: "100%" }}>
        {/* Header */}
        <Box
          sx={{
            boxShadow: "0px 0px 2px rgba(0, 0, 0, 0.25)",
            width: "100%",
            backgroundColor:
              theme.palette.mode === "light"
                ? "#F8FAFF"
                : theme.palette.background.default,
          }}
        >
          <Stack
            sx={{ p: 2 }}
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Stack direction="row" alignItems="center" spacing={1.5}>
              <IconButton onClick={handleBack} size="small">
                <CaretLeft size={22} />
              </IconButton>
              <Stack spacing={0}>
                <Typography variant="subtitle2" fontWeight={700}>
                  Call History
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap>
                  {current_conversation?.name || "Chat"}
                </Typography>
              </Stack>
            </Stack>

            <Stack direction="row" spacing={0.5}>
              <IconButton
                size="small"
                color="primary"
                onClick={() => handlePlaceCall("audio")}
                title="Start Voice Call"
              >
                <Phone size={19} weight="bold" />
              </IconButton>
              <IconButton
                size="small"
                color="primary"
                onClick={() => handlePlaceCall("video")}
                title="Start Video Call"
              >
                <VideoCamera size={19} weight="bold" />
              </IconButton>
            </Stack>
          </Stack>
        </Box>

        {/* Filter Tabs */}
        <Tabs
          sx={{ px: 2, pt: 1 }}
          value={tab}
          onChange={(_, v) => setTab(v)}
          variant="fullWidth"
        >
          <Tab label={`All (${calls.length})`} sx={{ minWidth: 0, fontSize: 12 }} />
          <Tab label={`Voice (${voiceCalls.length})`} sx={{ minWidth: 0, fontSize: 12 }} />
          <Tab label={`Video (${videoCalls.length})`} sx={{ minWidth: 0, fontSize: 12 }} />
        </Tabs>

        {/* Body */}
        <Stack
          sx={{
            flexGrow: 1,
            minHeight: 0,
            overflowY: "auto",
            p: 2,
          }}
          spacing={1.25}
        >
          {loading && calls.length === 0 ? (
            <Stack alignItems="center" justifyContent="center" sx={{ py: 6 }}>
              <CircularProgress size={28} />
            </Stack>
          ) : displayedCalls.length === 0 ? (
            <Stack
              alignItems="center"
              justifyContent="center"
              spacing={1.5}
              sx={{ py: 6, px: 2, textAlign: "center", color: "text.secondary" }}
            >
              <ClockCounterClockwise size={42} weight="duotone" />
              <Typography variant="body2" fontWeight={600}>
                No {tab === 1 ? "voice " : tab === 2 ? "video " : ""}call history yet
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Voice and video calls with {current_conversation?.name || "this contact"} will appear here and in the chat timeline.
              </Typography>
              <Stack direction="row" spacing={1} pt={1}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<Phone size={16} />}
                  onClick={() => handlePlaceCall("audio")}
                  sx={{ textTransform: "none", borderRadius: 2 }}
                >
                  Voice Call
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<VideoCamera size={16} />}
                  onClick={() => handlePlaceCall("video")}
                  sx={{ textTransform: "none", borderRadius: 2 }}
                >
                  Video Call
                </Button>
              </Stack>
            </Stack>
          ) : (
            displayedCalls.map((call, idx) => {
              const fromId = (call?.from?._id || call?.from || "").toString();
              const incoming = Boolean(fromId && myUserId && fromId !== myUserId);
              const isVideo = call.callType === "video";
              const verdict = call.verdict || "Missed";
              const isBusy = verdict === "Busy";
              const isMissed = verdict === "Missed" || isBusy;
              const isDeclined = verdict === "Denied";
              const isNegative = isMissed || isDeclined;
              const accent = isNegative ? "#EF4444" : "#00A884";
              const durationStr = formatCallDuration(call.duration);
              const timeStr = formatCallTimestamp(call.startedAt || call.endedAt);

              let statusText = "";
              if (isBusy) {
                statusText = incoming
                  ? `Missed ${isVideo ? "video" : "voice"} call`
                  : `${isVideo ? "Video" : "Voice"} call (Busy)`;
              } else if (isMissed) {
                statusText = incoming
                  ? `Missed ${isVideo ? "video" : "voice"} call`
                  : `${isVideo ? "Video" : "Voice"} call (No answer)`;
              } else if (isDeclined) {
                statusText = incoming
                  ? `Declined ${isVideo ? "video" : "voice"} call`
                  : `${isVideo ? "Video" : "Voice"} call declined`;
              } else {
                statusText = `${incoming ? "Incoming" : "Outgoing"} ${
                  isVideo ? "video" : "voice"
                } call`;
              }

              return (
                <Box
                  key={call._id || idx}
                  sx={{
                    p: 1.4,
                    borderRadius: 2,
                    border: `1px solid ${theme.palette.divider}`,
                    bgcolor:
                      theme.palette.mode === "light"
                        ? "#FFFFFF"
                        : alpha(theme.palette.background.default, 0.6),
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1.25,
                  }}
                >
                  <Stack direction="row" alignItems="center" spacing={1.25} sx={{ minWidth: 0, flex: 1 }}>
                    <Box
                      sx={{
                        width: 36,
                        height: 36,
                        borderRadius: "50%",
                        flexShrink: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        bgcolor: alpha(accent, 0.12),
                        color: accent,
                      }}
                    >
                      {isVideo ? (
                        <VideoCamera size={18} weight="fill" />
                      ) : isNegative ? (
                        <PhoneSlash size={18} weight="fill" />
                      ) : (
                        <Phone size={18} weight="fill" />
                      )}
                    </Box>

                    <Stack spacing={0.2} sx={{ minWidth: 0 }}>
                      <Typography
                        variant="subtitle2"
                        noWrap
                        sx={{
                          fontSize: "0.82rem",
                          fontWeight: 700,
                          color: isNegative && incoming ? "#EF4444" : "text.primary",
                        }}
                      >
                        {statusText}
                      </Typography>
                      <Stack direction="row" alignItems="center" spacing={0.5}>
                        {incoming ? (
                          <ArrowDownLeft size={12} weight="bold" color={accent} />
                        ) : (
                          <ArrowUpRight size={12} weight="bold" color={accent} />
                        )}
                        <Typography variant="caption" color="text.secondary" noWrap>
                          {durationStr ? `${durationStr} • ` : ""}
                          {timeStr}
                        </Typography>
                      </Stack>
                    </Stack>
                  </Stack>

                  <IconButton
                    size="small"
                    onClick={() => handlePlaceCall(isVideo ? "video" : "audio")}
                    sx={{
                      bgcolor: alpha(theme.palette.primary.main, 0.1),
                      color: theme.palette.primary.main,
                      "&:hover": {
                        bgcolor: alpha(theme.palette.primary.main, 0.2),
                      },
                    }}
                    title={isVideo ? "Video Call Back" : "Voice Call Back"}
                  >
                    {isVideo ? <VideoCamera size={17} /> : <Phone size={17} />}
                  </IconButton>
                </Box>
              );
            })
          )}

          {/* Bottom Safe Area Spacer */}
          <Box
            sx={{
              width: "100%",
              height: {
                xs: "calc(max(var(--safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 28px)",
                md: "16px",
              },
              flexShrink: 0,
            }}
          />
        </Stack>
      </Stack>
    </Box>
  );
};

export default ChatCallHistory;
