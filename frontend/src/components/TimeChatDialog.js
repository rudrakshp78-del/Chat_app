import React, { useState, useEffect, useMemo } from "react";
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import {
  CalendarCheck,
  Clock,
  PaperPlaneTilt,
  PencilSimple,
  Timer,
  Trash,
  X,
} from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { featuresApi } from "../utils/featuresApi";
import { showSnackbar } from "../redux/slices/app";
import { socket } from "../socket";
import getAvatarUrl from "../utils/getAvatarUrl";

const QUICK_DELAYS = [
  { label: "1 min", minutes: 1 },
  { label: "5 min", minutes: 5 },
  { label: "15 min", minutes: 15 },
  { label: "30 min", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "3 hours", minutes: 180 },
  { label: "6 hours", minutes: 360 },
];

function toLocalDateTimeInput(date) {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function getTomorrowNineAMDate() {
  const now = new Date();
  const target = new Date(now);
  target.setDate(now.getDate() + 1);
  target.setHours(9, 0, 0, 0);
  return target;
}

function getLocalTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function formatCountdown(targetIso, nowMs) {
  const diff = new Date(targetIso).getTime() - nowMs;
  if (diff <= 0) return "Sending now...";
  const totalSec = Math.floor(diff / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  if (m > 0) return `in ${m}m ${s < 10 ? "0" : ""}${s}s`;
  return `in ${s}s`;
}

const TimeChatDialog = ({
  open,
  onClose,
  scope = "direct",
  conversationId = null,
  groupId = null,
  toUserId = null,
  recipientName = "",
  initialText = "",
  onScheduled,
}) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { conversations = [] } = useSelector(
    (state) => state.conversation?.direct_chat || {}
  );

  const [tab, setTab] = useState(0); // 0: Compose, 1: Scheduled Queue
  const [timeMode, setTimeMode] = useState("delay"); // "delay" | "fixed"
  const [selectedDelay, setSelectedDelay] = useState(15); // default 15 min later
  const [customDelayValue, setCustomDelayValue] = useState("15");
  const [customDelayUnit, setCustomDelayUnit] = useState("min"); // "min" | "hour"
  const [fixedDateTime, setFixedDateTime] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 15 * 60 * 1000))
  );
  const [messageText, setMessageText] = useState(initialText || "");
  const [selectedConvId, setSelectedConvId] = useState(conversationId || "");
  const [editingId, setEditingId] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [items, setItems] = useState([]);
  const [queueError, setQueueError] = useState("");
  const [nowMs, setNowMs] = useState(Date.now());

  const loadQueue = () => {
    setQueueError("");
    featuresApi
      .getScheduled()
      .then((res) => setItems(res.data?.data || []))
      .catch((err) => {
        const status = err?.response?.status;
        const msg = err?.response?.data?.message || err?.message || "Failed to load scheduled queue.";
        setQueueError(
          status === 404 && /cannot find/i.test(msg)
            ? "Server update required: /features/scheduled is not deployed on your live backend yet (HTTP 404). Deploy the latest Backend/ code to enable Time Chat."
            : msg
        );
      });
  };

  useEffect(() => {
    if (!open) return;
    setMessageText(initialText || "");
    setSelectedConvId(conversationId || conversations?.[0]?.id || "");
    setFixedDateTime(toLocalDateTimeInput(new Date(Date.now() + 15 * 60 * 1000)));
    setEditingId(null);
    loadQueue();
  }, [open, initialText, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live 1s countdown ticker + socket updates
  useEffect(() => {
    if (!open) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const onUpdate = () => loadQueue();
    socket.on("time_chat_updated", onUpdate);
    socket.on("time_chat_sent", onUpdate);
    return () => {
      clearInterval(tick);
      socket.off("time_chat_updated", onUpdate);
      socket.off("time_chat_sent", onUpdate);
    };
  }, [open]);

  const effectiveDelayMinutes = useMemo(() => {
    const num = Number(customDelayValue);
    if (!isNaN(num) && num > 0) {
      return customDelayUnit === "hour" ? num * 60 : num;
    }
    return selectedDelay;
  }, [customDelayValue, customDelayUnit, selectedDelay]);

  const previewTargetDate = useMemo(() => {
    if (timeMode === "delay") {
      return new Date(nowMs + effectiveDelayMinutes * 60 * 1000);
    }
    return new Date(fixedDateTime);
  }, [timeMode, effectiveDelayMinutes, fixedDateTime, nowMs]);

  const activeConversation = useMemo(() => {
    if (conversationId) {
      return {
        id: conversationId,
        user_id: toUserId,
        name: recipientName || "Chat",
      };
    }
    return conversations.find((c) => String(c.id) === String(selectedConvId)) || null;
  }, [conversationId, toUserId, recipientName, conversations, selectedConvId]);

  const pendingItems = useMemo(
    () => items.filter((i) => i.status === "pending" || i.status === "sending"),
    [items]
  );
  const failedItems = useMemo(
    () => items.filter((i) => i.status === "failed").slice(0, 10),
    [items]
  );
  const cancelledItems = useMemo(
    () => items.filter((i) => i.status === "cancelled").slice(0, 10),
    [items]
  );
  const sentItems = useMemo(
    () => items.filter((i) => i.status === "sent").slice(0, 10),
    [items]
  );
  const userTimezone = useMemo(() => getLocalTimezone(), []);

  const handleSchedule = async () => {
    const trimmed = messageText.trim();
    if (!trimmed) {
      dispatch(showSnackbar({ severity: "warning", message: "Please write a message first." }));
      return;
    }

    if (scope === "direct" && !activeConversation?.id && !activeConversation?.user_id) {
      dispatch(showSnackbar({ severity: "warning", message: "Please choose a chat recipient." }));
      return;
    }

    let timingPayload = {};
    if (timeMode === "delay") {
      if (!effectiveDelayMinutes || effectiveDelayMinutes <= 0) {
        dispatch(showSnackbar({ severity: "warning", message: "Enter a valid delay time." }));
        return;
      }
      timingPayload = { delayMinutes: effectiveDelayMinutes };
    } else {
      const target = new Date(fixedDateTime);
      if (isNaN(target.getTime()) || target.getTime() < Date.now() + 10000) {
        dispatch(
          showSnackbar({
            severity: "warning",
            message: "Fix time must be at least 10 seconds in the future.",
          })
        );
        return;
      }
      timingPayload = { sendAt: target.toISOString() };
    }

    setSubmitting(true);
    try {
      if (editingId) {
        await featuresApi.updateScheduled(editingId, { text: trimmed, timezone: userTimezone, ...timingPayload });
        dispatch(showSnackbar({ severity: "success", message: "Time Chat updated!" }));
      } else {
        await featuresApi.createScheduled({
          scope,
          conversationId: scope === "direct" ? activeConversation?.id : null,
          to: scope === "direct" ? activeConversation?.user_id : null,
          groupId: scope === "group" ? groupId : null,
          text: trimmed,
          timezone: userTimezone,
          ...timingPayload,
        });
        dispatch(
          showSnackbar({
            severity: "success",
            message: `⏰ Time Chat set! Auto-sends ${formatCountdown(previewTargetDate.toISOString(), Date.now())}.`,
          })
        );
      }

      setMessageText("");
      setEditingId(null);
      loadQueue();
      setTab(1);
      if (onScheduled) onScheduled();
    } catch (err) {
      const status = err?.response?.status;
      const msg = err?.response?.data?.message || err?.message || "Could not schedule Time Chat message";
      dispatch(
        showSnackbar({
          severity: "error",
          message:
            status === 404 && /cannot find/i.test(msg)
              ? "Backend update required (404): deploy latest Backend/ code to enable Time Chat."
              : msg,
        })
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendNow = async (id) => {
    try {
      await featuresApi.sendScheduledNow(id);
      dispatch(showSnackbar({ severity: "success", message: "Sent immediately!" }));
      loadQueue();
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to send" }));
    }
  };

  const handleCancel = async (id) => {
    try {
      await featuresApi.cancelScheduled(id);
      dispatch(showSnackbar({ severity: "info", message: "Time Chat cancelled" }));
      loadQueue();
    } catch (err) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: err?.response?.data?.message || err?.message || "Could not cancel Time Chat message",
        })
      );
    }
  };

  const handleStartEdit = (item) => {
    setEditingId(item._id);
    setMessageText(item.text || "");
    setTimeMode("fixed");
    setFixedDateTime(toLocalDateTimeInput(new Date(item.sendAt)));
    setTab(0);
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          pb: 1,
        }}
      >
        <Stack direction="row" spacing={1.25} alignItems="center">
          <Box
            sx={{
              p: 0.85,
              borderRadius: 1.5,
              bgcolor: alpha(theme.palette.primary.main, 0.14),
              color: theme.palette.primary.main,
              display: "flex",
            }}
          >
            <Timer size={22} weight="duotone" />
          </Box>
          <Box>
            <Typography variant="h6" fontWeight={700} lineHeight={1.2}>
              Time Chat
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Set a delay (like 15 min later) or fixed time — sends automatically
            </Typography>
          </Box>
        </Stack>
        <IconButton size="small" onClick={onClose}>
          <X size={20} />
        </IconButton>
      </DialogTitle>

      <Tabs
        value={tab}
        onChange={(_, v) => setTab(v)}
        variant="fullWidth"
        sx={{ borderBottom: `1px solid ${theme.palette.divider}` }}
      >
        <Tab label={editingId ? "Edit Time Chat" : "New Time Chat"} />
        <Tab label={`Scheduled (${pendingItems.length})`} />
      </Tabs>

      <DialogContent sx={{ pt: 2 }}>
        {tab === 0 ? (
          <Stack spacing={2}>
            {/* Recipient Selector (when opened outside a specific chat) */}
            {scope === "direct" && !conversationId && !editingId && (
              <FormControl fullWidth size="small">
                <InputLabel>Send To</InputLabel>
                <Select
                  label="Send To"
                  value={selectedConvId}
                  onChange={(e) => setSelectedConvId(e.target.value)}
                >
                  {conversations.map((c) => (
                    <MenuItem key={c.id} value={c.id}>
                      {c.name || "Chat"}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}

            {(conversationId || groupId) && (
              <Chip
                size="small"
                color="primary"
                variant="outlined"
                label={`To: ${recipientName || (scope === "group" ? "Group" : "Contact")}`}
                sx={{ alignSelf: "flex-start" }}
              />
            )}

            {/* Message Input */}
            <TextField
              fullWidth
              multiline
              minRows={2}
              maxRows={5}
              label="Message to send automatically"
              placeholder="Write your message here (e.g. Meeting in 15 min / Happy Birthday!)"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
            />

            {/* Choose Mode: Later Delay vs Fix Date & Time */}
            <Stack direction="row" spacing={1}>
              <Button
                fullWidth
                variant={timeMode === "delay" ? "contained" : "outlined"}
                startIcon={<Clock size={18} />}
                onClick={() => setTimeMode("delay")}
                sx={{ textTransform: "none", borderRadius: 2 }}
              >
                Later (After Time)
              </Button>
              <Button
                fullWidth
                variant={timeMode === "fixed" ? "contained" : "outlined"}
                startIcon={<CalendarCheck size={18} />}
                onClick={() => setTimeMode("fixed")}
                sx={{ textTransform: "none", borderRadius: 2 }}
              >
                Fix Date & Time
              </Button>
            </Stack>

            {timeMode === "delay" ? (
              <Stack spacing={1.5}>
                <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                  {QUICK_DELAYS.map((d) => (
                    <Chip
                      key={d.minutes}
                      label={d.label}
                      color={effectiveDelayMinutes === d.minutes ? "primary" : "default"}
                      variant={effectiveDelayMinutes === d.minutes ? "filled" : "outlined"}
                      onClick={() => {
                        setSelectedDelay(d.minutes);
                        setCustomDelayUnit("min");
                        setCustomDelayValue(String(d.minutes));
                      }}
                      sx={{ fontWeight: 600 }}
                    />
                  ))}
                  <Chip
                    label="Tomorrow 9 AM"
                    variant="outlined"
                    onClick={() => {
                      const target = getTomorrowNineAMDate();
                      setTimeMode("fixed");
                      setFixedDateTime(toLocalDateTimeInput(target));
                    }}
                    sx={{ fontWeight: 600 }}
                  />
                </Stack>

                <Stack direction="row" spacing={1.25} alignItems="center">
                  <Typography variant="body2" fontWeight={600}>
                    Send after:
                  </Typography>
                  <TextField
                    size="small"
                    type="number"
                    inputProps={{ min: 1, max: 43200 }}
                    value={customDelayValue}
                    onChange={(e) => setCustomDelayValue(e.target.value)}
                    sx={{ width: 96 }}
                  />
                  <FormControl size="small" sx={{ minWidth: 110 }}>
                    <Select
                      value={customDelayUnit}
                      onChange={(e) => setCustomDelayUnit(e.target.value)}
                    >
                      <MenuItem value="min">Minutes</MenuItem>
                      <MenuItem value="hour">Hours</MenuItem>
                    </Select>
                  </FormControl>
                </Stack>
              </Stack>
            ) : (
              <TextField
                fullWidth
                size="small"
                type="datetime-local"
                label="Select Fixed Date & Time"
                InputLabelProps={{ shrink: true }}
                inputProps={{ min: toLocalDateTimeInput(new Date(nowMs + 60000)) }}
                value={fixedDateTime}
                onChange={(e) => setFixedDateTime(e.target.value)}
              />
            )}

            {/* Live Schedule Preview */}
            <Paper
              variant="outlined"
              sx={{
                p: 1.5,
                borderRadius: 2,
                bgcolor: alpha(theme.palette.primary.main, 0.06),
                borderColor: alpha(theme.palette.primary.main, 0.25),
              }}
            >
              <Stack direction="row" spacing={1} alignItems="center">
                <Timer size={18} color={theme.palette.primary.main} weight="bold" />
                <Typography variant="body2" fontWeight={600} color="primary.main">
                  {!isNaN(previewTargetDate.getTime())
                    ? `Auto-sends at ${previewTargetDate.toLocaleString([], {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })} ${userTimezone} (${formatCountdown(previewTargetDate.toISOString(), nowMs)})`
                    : "Choose a valid future time"}
                </Typography>
              </Stack>
            </Paper>
          </Stack>
        ) : (
          <Stack spacing={1.5}>
            {queueError && (
              <Alert severity="error" sx={{ fontSize: 12 }}>
                {queueError}
              </Alert>
            )}
            <Typography variant="overline" color="primary.main" fontWeight={700}>
              Waiting to Send ({pendingItems.length})
            </Typography>
            {pendingItems.length === 0 ? (
              <Box sx={{ py: 4, textAlign: "center", opacity: 0.75 }}>
                <Timer size={38} color={theme.palette.primary.main} />
                <Typography variant="body2" mt={1}>
                  No active Time Chat messages queued yet.
                </Typography>
              </Box>
            ) : (
              <List dense disablePadding>
                {pendingItems.map((item) => {
                  const targetLabel =
                    item.scope === "group"
                      ? item.groupId?.name || "Group"
                      : `${item.to?.firstName || ""} ${item.to?.lastName || ""}`.trim() || "Chat";
                  const avatarSrc =
                    item.scope === "group"
                      ? item.groupId?.avatar || ""
                      : getAvatarUrl(item.to?.avatar, item.to?.firstName);
                  return (
                    <Paper
                      key={item._id}
                      variant="outlined"
                      sx={{ mb: 1, borderRadius: 2, overflow: "hidden" }}
                    >
                      <ListItem
                        secondaryAction={
                          <Stack direction="row" spacing={0.25}>
                            <Tooltip title="Send Now">
                              <IconButton
                                size="small"
                                color="primary"
                                onClick={() => handleSendNow(item._id)}
                              >
                                <PaperPlaneTilt size={16} weight="fill" />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Edit / Reschedule">
                              <IconButton size="small" onClick={() => handleStartEdit(item)}>
                                <PencilSimple size={16} />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Cancel">
                              <IconButton
                                size="small"
                                color="error"
                                onClick={() => handleCancel(item._id)}
                              >
                                <Trash size={16} />
                              </IconButton>
                            </Tooltip>
                          </Stack>
                        }
                      >
                        <ListItemAvatar>
                          <Avatar src={avatarSrc} sx={{ width: 34, height: 34 }} />
                        </ListItemAvatar>
                        <ListItemText
                          primary={
                            <Stack direction="row" spacing={0.75} alignItems="center">
                              <Typography variant="subtitle2" noWrap maxWidth={140}>
                                {targetLabel}
                              </Typography>
                              <Chip
                                size="small"
                                color="primary"
                                label={formatCountdown(item.sendAt, nowMs)}
                                sx={{ height: 18, fontSize: 10, fontWeight: 700 }}
                              />
                            </Stack>
                          }
                          secondary={
                            <>
                              <Typography variant="body2" color="text.primary" noWrap>
                                {item.text}
                              </Typography>
                              <Typography variant="caption" color="text.secondary">
                                {new Date(item.sendAt).toLocaleString()}
                              </Typography>
                            </>
                          }
                        />
                      </ListItem>
                    </Paper>
                  );
                })}
              </List>
            )}

            {failedItems.length > 0 && (
              <>
                <Divider />
                <Typography variant="overline" color="error.main" fontWeight={700}>
                  Failed ({failedItems.length})
                </Typography>
                <List dense disablePadding>
                  {failedItems.map((item) => (
                    <ListItem
                      key={item._id}
                      sx={{ px: 0.5 }}
                      secondaryAction={
                        <Stack direction="row" spacing={0.25} alignItems="center">
                          <Tooltip title="Edit & Reschedule">
                            <IconButton size="small" onClick={() => handleStartEdit(item)}>
                              <PencilSimple size={15} />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Cancel / Dismiss">
                            <IconButton size="small" color="error" onClick={() => handleCancel(item._id)}>
                              <Trash size={15} />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      }
                    >
                      <ListItemText
                        primary={item.text}
                        secondary={`Failed: ${item.error || "Delivery failed"}`}
                      />
                    </ListItem>
                  ))}
                </List>
              </>
            )}

            {cancelledItems.length > 0 && (
              <>
                <Divider />
                <Typography variant="overline" color="text.secondary" fontWeight={700}>
                  Cancelled ({cancelledItems.length})
                </Typography>
                <List dense disablePadding>
                  {cancelledItems.map((item) => (
                    <ListItem key={item._id} sx={{ px: 0.5, opacity: 0.65 }}>
                      <ListItemText
                        primary={item.text}
                        secondary={`Was scheduled for ${new Date(item.sendAt).toLocaleString()}`}
                      />
                      <Chip size="small" variant="outlined" label="Cancelled" />
                    </ListItem>
                  ))}
                </List>
              </>
            )}

            {sentItems.length > 0 && (
              <>
                <Divider />
                <Typography variant="overline" color="text.secondary" fontWeight={700}>
                  Recently Auto-Sent ({sentItems.length})
                </Typography>
                <List dense disablePadding>
                  {sentItems.map((item) => (
                    <ListItem key={item._id} sx={{ px: 0.5, opacity: 0.8 }}>
                      <ListItemText
                        primary={item.text}
                        secondary={`Sent ${new Date(item.sentAt || item.sendAt).toLocaleString()}`}
                      />
                      <Chip size="small" color="success" variant="outlined" label="Sent" />
                    </ListItem>
                  ))}
                </List>
              </>
            )}
          </Stack>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={onClose}>Close</Button>
        {tab === 0 && (
          <Button
            variant="contained"
            startIcon={<Timer size={18} weight="bold" />}
            disabled={submitting || !messageText.trim()}
            onClick={handleSchedule}
          >
            {submitting
              ? "Saving..."
              : editingId
              ? "Update Time Chat"
              : "Set Time Chat"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default TimeChatDialog;
