import React, { useEffect, useState, useRef, useMemo } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  FormControl,
  FormControlLabel,
  IconButton,
  LinearProgress,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import {
  CaretLeft,
  ChartBar,
  Copy,
  Info,
  Link as LinkIcon,
  MapPin,
  PaperPlaneTilt,
  PencilSimple,
  Phone,
  PushPin,
  ShieldCheck,
  SignOut,
  Smiley,
  Timer,
  Trash,
  UserPlus,
  Users,
  VideoCamera,
  X,
} from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { socket } from "../../socket";
import { featuresApi } from "../../utils/featuresApi";
import { showSnackbar } from "../../redux/slices/app";
import { getDraft, saveDraft, clearDraft } from "../../utils/draftsStore";
import getAvatarUrl from "../../utils/getAvatarUrl";
import { fChatListTime } from "../../utils/formatTime";
import TimeChatDialog from "../TimeChatDialog";

const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

const GroupConversation = ({ groupId, onBack, onGroupDeleted }) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { user_id } = useSelector((state) => state.auth);
  const { friends = [] } = useSelector((state) => state.app);
  const currentUserId = String(user_id || window.localStorage.getItem("user_id") || "");

  const [group, setGroup] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState(() => getDraft(`group_${groupId}`));
  const [editingMsg, setEditingMsg] = useState(null);
  const [replyingTo, setReplyingTo] = useState(null);
  const [typingUsers, setTypingUsers] = useState({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [pollMulti, setPollMulti] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [selectedFriends, setSelectedFriends] = useState([]);
  const [msgMenuAnchor, setMsgMenuAnchor] = useState(null);
  const [activeMsg, setActiveMsg] = useState(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [mentionQuery, setMentionQuery] = useState("");
  const [showMentions, setShowMentions] = useState(false);
  const [timeChatOpen, setTimeChatOpen] = useState(false);

  const endRef = useRef(null);
  const typingTimerRef = useRef(null);

  const isAdmin = useMemo(() => {
    if (!group) return false;
    if (String(group.createdBy?._id || group.createdBy) === currentUserId) return true;
    return (group.admins || []).some((a) => String(a?._id || a) === currentUserId);
  }, [group, currentUserId]);

  const pinnedMessages = useMemo(
    () => messages.filter((m) => m.pinned && !m.deleted),
    [messages]
  );

  useEffect(() => {
    if (!groupId) return;
    setText(getDraft(`group_${groupId}`));
    setLoading(true);
    let mounted = true;
    Promise.all([
      featuresApi.getGroupDetails(groupId),
      featuresApi.getGroupMessages(groupId),
    ])
      .then(([gRes, mRes]) => {
        if (!mounted) return;
        const g = gRes.data?.data;
        setGroup(g);
        setEditName(g?.name || "");
        setEditDesc(g?.description || "");
        setMessages(mRes.data?.data || []);
        setTimeout(() => endRef.current?.scrollIntoView({ behavior: "auto" }), 50);
      })
      .catch((err) => {
        dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to load group" }));
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    socket.emit("group_join_room", { groupId });

    const onNewMsg = (payload) => {
      if (String(payload?.groupId) !== String(groupId)) return;
      setMessages((prev) => {
        if (prev.some((m) => String(m._id) === String(payload.message?._id))) return prev;
        return [...prev, payload.message];
      });
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 60);
    };
    const onUpdatedMsg = (payload) => {
      if (String(payload?.groupId) !== String(groupId)) return;
      setMessages((prev) =>
        prev.map((m) => (String(m._id) === String(payload.message?._id) ? payload.message : m))
      );
    };
    const onDeletedMsg = (payload) => {
      if (String(payload?.groupId) !== String(groupId)) return;
      if (payload.forEveryone) {
        setMessages((prev) =>
          prev.map((m) =>
            String(m._id) === String(payload.messageId)
              ? { ...m, deleted: true, text: "This message was deleted", file: "" }
              : m
          )
        );
      } else {
        setMessages((prev) => prev.filter((m) => String(m._id) !== String(payload.messageId)));
      }
    };
    const onExpired = (payload) => {
      if (String(payload?.groupId) !== String(groupId)) return;
      const set = new Set((payload.messageIds || []).map(String));
      setMessages((prev) => prev.filter((m) => !set.has(String(m._id))));
    };
    const onGroupUpdated = (g) => {
      if (String(g?._id) === String(groupId)) {
        featuresApi.getGroupDetails(groupId).then((r) => setGroup(r.data?.data)).catch(() => {});
      }
    };
    const onTyping = (payload) => {
      if (String(payload?.group_id) !== String(groupId) || String(payload?.from) === currentUserId) return;
      setTypingUsers((prev) => {
        const next = { ...prev };
        if (payload.status === "stopped") delete next[payload.from];
        else next[payload.from] = Date.now();
        return next;
      });
    };

    socket.on("group_new_message", onNewMsg);
    socket.on("group_message_updated", onUpdatedMsg);
    socket.on("group_message_deleted", onDeletedMsg);
    socket.on("group_messages_expired", onExpired);
    socket.on("group_updated", onGroupUpdated);
    socket.on("typing_status", onTyping);

    return () => {
      mounted = false;
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      socket.emit("group_leave_room", { groupId });
      socket.off("group_new_message", onNewMsg);
      socket.off("group_message_updated", onUpdatedMsg);
      socket.off("group_message_deleted", onDeletedMsg);
      socket.off("group_messages_expired", onExpired);
      socket.off("group_updated", onGroupUpdated);
      socket.off("typing_status", onTyping);
    };
  }, [groupId, currentUserId, dispatch]);

  const handleTextChange = (val) => {
    setText(val);
    saveDraft(`group_${groupId}`, val);
    // Check @mention trigger
    const atMatch = val.match(/@([a-zA-Z0-9_]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1].toLowerCase());
      setShowMentions(true);
    } else {
      setShowMentions(false);
    }
    socket.emit("typing_status", { group_id: groupId, status: val.trim() ? "typing" : "stopped" });
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      socket.emit("typing_status", { group_id: groupId, status: "stopped" });
    }, 2500);
  };

  const handleSelectMention = (member) => {
    const first = member.firstName || "User";
    const replaced = text.replace(/@([a-zA-Z0-9_]*)$/, `@${first} `);
    setText(replaced);
    saveDraft(`group_${groupId}`, replaced);
    setShowMentions(false);
  };

  const handleSend = async () => {
    const clean = text.trim();
    if (!clean) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to send messages." }));
      return;
    }
    if (editingMsg) {
      socket.emit("group_edit_message", { groupId, messageId: editingMsg._id, text: clean });
      setEditingMsg(null);
      setText("");
      clearDraft(`group_${groupId}`);
      return;
    }
    const mentions = (group?.members || [])
      .filter((m) => clean.toLowerCase().includes(`@${(m.firstName || "").toLowerCase()}`))
      .map((m) => m._id);

    socket.emit("group_send_message", {
      groupId,
      type: "Text",
      text: clean,
      mentions,
      replyTo: replyingTo
        ? {
            messageId: replyingTo._id,
            text: replyingTo.text,
            senderName: replyingTo.sender?.firstName || "Member",
          }
        : null,
    });
    socket.emit("typing_status", { group_id: groupId, status: "stopped" });
    setText("");
    setReplyingTo(null);
    clearDraft(`group_${groupId}`);
  };

  const handleCreatePoll = async () => {
    const q = pollQuestion.trim();
    const opts = pollOptions.map((o) => o.trim()).filter(Boolean);
    if (!q || opts.length < 2) {
      dispatch(showSnackbar({ severity: "warning", message: "Enter a question and at least 2 options" }));
      return;
    }
    try {
      await featuresApi.sendGroupMessage(groupId, {
        type: "Poll",
        text: `📊 ${q}`,
        poll: { question: q, options: opts, multiSelect: pollMulti },
      });
      setPollOpen(false);
      setPollQuestion("");
      setPollOptions(["", ""]);
      setPollMulti(false);
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to create poll" }));
    }
  };

  const handleShareLocation = () => {
    if (!navigator.geolocation) {
      dispatch(showSnackbar({ severity: "warning", message: "Geolocation is not supported here" }));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!socket.connected) {
          dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to share location." }));
          return;
        }
        socket.emit("group_send_message", {
          groupId,
          type: "Location",
          text: "📍 Shared location",
          location: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            label: "Current Location",
          },
        });
      },
      () => dispatch(showSnackbar({ severity: "error", message: "Location permission denied" }))
    );
  };

  const handleVote = async (msgId, optionIndex) => {
    try {
      await featuresApi.voteGroupPoll(groupId, msgId, optionIndex);
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not vote" }));
    }
  };

  const handleStartGroupCall = (callType) => {
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to start a group call." }));
      return;
    }
    socket.emit("group_call_start", {
      groupId,
      groupName: group?.name || "Group Call",
      callType,
      roomId: `grp_${groupId}`,
    });
    dispatch(
      showSnackbar({
        severity: "info",
        message: `${callType === "video" ? "Video" : "Audio"} call invite sent to ${group?.name}!`,
      })
    );
  };

  const handleSaveGroupMeta = async () => {
    try {
      const res = await featuresApi.updateGroupInfo(groupId, {
        name: editName,
        description: editDesc,
      });
      setGroup((prev) => ({ ...prev, ...res.data?.data }));
      dispatch(showSnackbar({ severity: "success", message: "Group updated!" }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Update failed" }));
    }
  };

  const handleGenerateInvite = async () => {
    try {
      const res = await featuresApi.generateInviteCode(groupId);
      const code = res.data?.data?.inviteCode;
      setGroup((prev) => ({ ...prev, inviteCode: code }));
      if (code && navigator.clipboard) {
        await navigator.clipboard.writeText(code).catch(() => {});
      }
      dispatch(showSnackbar({ severity: "success", message: `Invite code copied: ${code}` }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not create invite code" }));
    }
  };

  const handleAddMembers = async () => {
    if (selectedFriends.length === 0) return;
    try {
      await featuresApi.addGroupMembers(groupId, selectedFriends);
      const r = await featuresApi.getGroupDetails(groupId);
      setGroup(r.data?.data);
      setAddMemberOpen(false);
      setSelectedFriends([]);
      dispatch(showSnackbar({ severity: "success", message: "Members added!" }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to add members" }));
    }
  };

  const handleLeaveGroup = async () => {
    if (!window.confirm(`Leave "${group?.name || "this group"}"?`)) return;
    try {
      await featuresApi.removeGroupMember(groupId, currentUserId);
      dispatch(showSnackbar({ severity: "info", message: "You left the group" }));
      if (onGroupDeleted) onGroupDeleted();
      if (onBack) onBack();
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not leave group" }));
    }
  };

  const filteredMentions = (group?.members || []).filter((m) =>
    `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().includes(mentionQuery)
  );
  const memberIdsSet = new Set((group?.members || []).map((m) => String(m._id || m)));
  const availableFriends = (friends || []).filter((f) => !memberIdsSet.has(String(f._id)));
  const canMessage = !group?.onlyAdminsCanMessage || isAdmin;
  const activeTypingCount = Object.keys(typingUsers).length;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", width: "100%", minHeight: 0 }}>
      {/* Header */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{
          px: 2,
          py: 1.25,
          borderBottom: `1px solid ${theme.palette.divider}`,
          bgcolor: theme.palette.background.paper,
        }}
      >
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ minWidth: 0 }}>
          {onBack && (
            <IconButton size="small" onClick={onBack}>
              <CaretLeft size={22} />
            </IconButton>
          )}
          <Avatar src={group?.avatar || ""} sx={{ bgcolor: theme.palette.primary.main }}>
            {group?.name?.[0] || <Users size={20} />}
          </Avatar>
          <Box sx={{ minWidth: 0, cursor: "pointer" }} onClick={() => setDrawerOpen(true)}>
            <Typography variant="subtitle1" fontWeight={700} noWrap>
              {group?.name || "Group"}
            </Typography>
            <Typography variant="caption" color={activeTypingCount > 0 ? "primary.main" : "text.secondary"} noWrap>
              {activeTypingCount > 0
                ? `${activeTypingCount} typing...`
                : `${(group?.members || []).length} members`}
            </Typography>
          </Box>
        </Stack>
        <Stack direction="row" spacing={0.5}>
          <Tooltip title="Group Audio Call">
            <IconButton onClick={() => handleStartGroupCall("audio")}>
              <Phone size={20} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Group Video Call">
            <IconButton onClick={() => handleStartGroupCall("video")}>
              <VideoCamera size={20} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Group Info & Admins">
            <IconButton onClick={() => setDrawerOpen(true)}>
              <Info size={20} />
            </IconButton>
          </Tooltip>
        </Stack>
      </Stack>

      {/* Pinned Banner */}
      {pinnedMessages.length > 0 && (
        <Stack
          direction="row"
          alignItems="center"
          spacing={1}
          sx={{
            px: 2,
            py: 0.75,
            bgcolor: alpha(theme.palette.primary.main, 0.1),
            borderBottom: `1px solid ${alpha(theme.palette.primary.main, 0.2)}`,
          }}
        >
          <PushPin size={16} color={theme.palette.primary.main} weight="fill" />
          <Typography variant="caption" fontWeight={600} noWrap sx={{ flex: 1 }}>
            Pinned: {pinnedMessages[pinnedMessages.length - 1].text || "Attachment"}
          </Typography>
        </Stack>
      )}

      {/* Messages Timeline */}
      <Box
        sx={{
          flex: 1,
          overflowY: "auto",
          px: { xs: 1.5, sm: 3 },
          py: 2,
          bgcolor:
            theme.palette.mode === "light" ? "#F0F4FA" : theme.palette.background.default,
        }}
      >
        <Stack spacing={1.25}>
          {loading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}>
              <CircularProgress size={32} />
            </Box>
          ) : messages.length === 0 ? (
            <Box sx={{ textAlign: "center", py: 6, opacity: 0.7 }}>
              <Users size={42} color={theme.palette.primary.main} />
              <Typography variant="subtitle2" sx={{ mt: 1 }}>
                No messages yet — say hi to {group?.name || "the group"}!
              </Typography>
            </Box>
          ) : (
            messages.map((msg) => {
              if (msg.type === "System") {
                return (
                  <Box key={msg._id} sx={{ display: "flex", justifyContent: "center" }}>
                    <Chip size="small" label={msg.text} variant="outlined" sx={{ fontSize: 11 }} />
                  </Box>
                );
              }
              const isMine = String(msg.sender?._id || msg.sender) === currentUserId;
              const senderName = `${msg.sender?.firstName || ""} ${msg.sender?.lastName || ""}`.trim() || "Member";

              return (
                <Stack
                  key={msg._id}
                  direction="row"
                  justifyContent={isMine ? "flex-end" : "flex-start"}
                >
                  <Paper
                    elevation={0}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setActiveMsg(msg);
                      setMsgMenuAnchor(e.currentTarget);
                    }}
                    sx={{
                      maxWidth: { xs: "84%", sm: "68%" },
                      p: 1.25,
                      borderRadius: 2.25,
                      bgcolor: isMine
                        ? theme.palette.primary.main
                        : theme.palette.background.paper,
                      color: isMine ? "#fff" : theme.palette.text.primary,
                      border: isMine ? "none" : `1px solid ${theme.palette.divider}`,
                      position: "relative",
                    }}
                  >
                    {!isMine && (
                      <Typography variant="caption" fontWeight={700} color="primary.main" display="block">
                        {senderName}
                      </Typography>
                    )}

                    {msg.replyTo?.text && (
                      <Box
                        sx={{
                          p: 0.6,
                          mb: 0.75,
                          borderRadius: 1,
                          bgcolor: isMine ? "rgba(255,255,255,0.18)" : alpha(theme.palette.primary.main, 0.08),
                          borderLeft: `3px solid ${isMine ? "#fff" : theme.palette.primary.main}`,
                        }}
                      >
                        <Typography variant="caption" fontWeight={700} display="block">
                          {msg.replyTo.senderName}
                        </Typography>
                        <Typography variant="caption" noWrap display="block">
                          {msg.replyTo.text}
                        </Typography>
                      </Box>
                    )}

                    {/* Poll Rendering */}
                    {msg.type === "Poll" && msg.poll ? (
                      <Stack spacing={1} sx={{ minWidth: 220 }}>
                        <Typography variant="subtitle2" fontWeight={700}>
                          📊 {msg.poll.question}
                        </Typography>
                        {(msg.poll.options || []).map((opt, idx) => {
                          const total = (msg.poll.options || []).reduce(
                            (s, o) => s + (o.votes?.length || 0),
                            0
                          );
                          const count = opt.votes?.length || 0;
                          const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                          const voted = (opt.votes || []).some((v) => String(v) === currentUserId);
                          return (
                            <Box
                              key={idx}
                              onClick={() => handleVote(msg._id, idx)}
                              sx={{
                                p: 0.8,
                                borderRadius: 1.5,
                                cursor: "pointer",
                                bgcolor: isMine ? "rgba(255,255,255,0.16)" : alpha(theme.palette.primary.main, 0.07),
                                border: voted ? "1.5px solid #00A884" : "1px solid transparent",
                              }}
                            >
                              <Stack direction="row" justifyContent="space-between" mb={0.4}>
                                <Typography variant="caption" fontWeight={voted ? 700 : 500}>
                                  {voted ? "✓ " : ""}{opt.text}
                                </Typography>
                                <Typography variant="caption">{count} ({pct}%)</Typography>
                              </Stack>
                              <LinearProgress
                                variant="determinate"
                                value={pct}
                                sx={{ height: 5, borderRadius: 2 }}
                              />
                            </Box>
                          );
                        })}
                      </Stack>
                    ) : msg.type === "Location" && msg.location ? (
                      <Stack spacing={0.5}>
                        <Stack direction="row" spacing={0.75} alignItems="center">
                          <MapPin size={18} weight="fill" />
                          <Typography variant="body2" fontWeight={600}>
                            {msg.location.label || "Shared Location"}
                          </Typography>
                        </Stack>
                        <Button
                          size="small"
                          variant="outlined"
                          color="inherit"
                          href={`https://www.openstreetmap.org/?mlat=${msg.location.lat}&mlon=${msg.location.lng}#map=15/${msg.location.lat}/${msg.location.lng}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          sx={{ textTransform: "none", fontSize: 11.5 }}
                        >
                          Open Map ({msg.location.lat.toFixed(4)}, {msg.location.lng.toFixed(4)})
                        </Button>
                      </Stack>
                    ) : (
                      <Typography variant="body2" sx={{ fontStyle: msg.deleted ? "italic" : "normal", whiteSpace: "pre-wrap" }}>
                        {msg.text}
                      </Typography>
                    )}

                    <Stack direction="row" spacing={0.75} alignItems="center" justifyContent="flex-end" mt={0.5}>
                      {msg.pinned && <PushPin size={11} weight="fill" />}
                      {msg.edited && (
                        <Typography variant="caption" sx={{ opacity: 0.75, fontSize: 10 }}>
                          edited
                        </Typography>
                      )}
                      <Typography variant="caption" sx={{ opacity: 0.75, fontSize: 10 }}>
                        {fChatListTime(msg.createdAt)}
                      </Typography>
                      <IconButton
                        size="small"
                        sx={{ p: 0.15, color: "inherit", opacity: 0.7 }}
                        onClick={(e) => {
                          setActiveMsg(msg);
                          setMsgMenuAnchor(e.currentTarget);
                        }}
                      >
                        <Smiley size={13} />
                      </IconButton>
                    </Stack>

                    {/* Reactions */}
                    {Array.isArray(msg.reactions) && msg.reactions.length > 0 && (
                      <Stack direction="row" spacing={0.4} sx={{ mt: 0.4, flexWrap: "wrap" }}>
                        {msg.reactions.map((r, ri) => (
                          <Chip
                            key={ri}
                            size="small"
                            label={r.emoji}
                            sx={{ height: 18, fontSize: 11, bgcolor: theme.palette.background.paper }}
                          />
                        ))}
                      </Stack>
                    )}
                  </Paper>
                </Stack>
              );
            })
          )}
          <div ref={endRef} />
        </Stack>
      </Box>

      {/* Mention Suggestions */}
      {showMentions && filteredMentions.length > 0 && (
        <Paper sx={{ mx: 2, mb: 0.5, maxHeight: 160, overflowY: "auto" }} elevation={4}>
          <List dense>
            {filteredMentions.map((m) => (
              <ListItem button key={m._id} onClick={() => handleSelectMention(m)}>
                <ListItemAvatar>
                  <Avatar src={getAvatarUrl(m.avatar, m.firstName)} sx={{ width: 28, height: 28 }} />
                </ListItemAvatar>
                <ListItemText primary={`${m.firstName || ""} ${m.lastName || ""}`.trim()} />
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {/* Reply / Edit Bar */}
      {(replyingTo || editingMsg) && (
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ px: 2, py: 0.75, bgcolor: alpha(theme.palette.primary.main, 0.1) }}
        >
          <Typography variant="caption" noWrap>
            {editingMsg ? `Editing: ${editingMsg.text}` : `Replying to ${replyingTo.sender?.firstName}: ${replyingTo.text}`}
          </Typography>
          <IconButton size="small" onClick={() => { setReplyingTo(null); setEditingMsg(null); }}>
            <X size={16} />
          </IconButton>
        </Stack>
      )}

      {/* Composer */}
      <Box
        sx={{
          p: 1.5,
          borderTop: `1px solid ${theme.palette.divider}`,
          bgcolor: theme.palette.background.paper,
        }}
      >
        {canMessage ? (
          <Stack direction="row" spacing={1} alignItems="center">
            <Tooltip title="Create Poll">
              <IconButton onClick={() => setPollOpen(true)}>
                <ChartBar size={20} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Share Location">
              <IconButton onClick={handleShareLocation}>
                <MapPin size={20} />
              </IconButton>
            </Tooltip>
            <TextField
              fullWidth
              size="small"
              placeholder="Message group... (use @ to mention)"
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />
            <Tooltip title="Time Chat (send later / fixed time)">
              <IconButton color="primary" onClick={() => setTimeChatOpen(true)}>
                <Timer size={20} weight="duotone" />
              </IconButton>
            </Tooltip>
            <IconButton color="primary" onClick={handleSend} disabled={!text.trim()}>
              <PaperPlaneTilt size={22} weight="fill" />
            </IconButton>
          </Stack>
        ) : (
          <Typography variant="caption" color="text.secondary" textAlign="center" display="block">
            Only group admins can send messages in this group.
          </Typography>
        )}
      </Box>

      {/* Message Action Menu */}
      <Menu
        anchorEl={msgMenuAnchor}
        open={Boolean(msgMenuAnchor)}
        onClose={() => setMsgMenuAnchor(null)}
      >
        <Stack direction="row" spacing={0.5} sx={{ px: 1.5, py: 0.75 }}>
          {QUICK_EMOJIS.map((em) => (
            <IconButton
              key={em}
              size="small"
              onClick={() => {
                if (!socket.connected) {
                  dispatch(showSnackbar({ severity: "error", message: "You are offline." }));
                  setMsgMenuAnchor(null);
                  return;
                }
                socket.emit("group_react_message", { groupId, messageId: activeMsg?._id, emoji: em });
                setMsgMenuAnchor(null);
              }}
            >
              <span>{em}</span>
            </IconButton>
          ))}
        </Stack>
        <Divider />
        <MenuItem
          onClick={() => {
            setReplyingTo(activeMsg);
            setMsgMenuAnchor(null);
          }}
        >
          Reply
        </MenuItem>
        <MenuItem
          onClick={() => {
            if (!socket.connected) {
              dispatch(showSnackbar({ severity: "error", message: "You are offline." }));
              setMsgMenuAnchor(null);
              return;
            }
            socket.emit("group_pin_message", { groupId, messageId: activeMsg?._id });
            setMsgMenuAnchor(null);
          }}
        >
          <PushPin size={15} style={{ marginRight: 8 }} /> {activeMsg?.pinned ? "Unpin" : "Pin"}
        </MenuItem>
        {String(activeMsg?.sender?._id || activeMsg?.sender) === currentUserId && !activeMsg?.deleted && (
          <MenuItem
            onClick={() => {
              setEditingMsg(activeMsg);
              setText(activeMsg.text || "");
              setMsgMenuAnchor(null);
            }}
          >
            <PencilSimple size={15} style={{ marginRight: 8 }} /> Edit
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            if (!socket.connected) {
              dispatch(showSnackbar({ severity: "error", message: "You are offline." }));
              setMsgMenuAnchor(null);
              return;
            }
            socket.emit("group_delete_message", {
              groupId,
              messageId: activeMsg?._id,
              forEveryone: String(activeMsg?.sender?._id || activeMsg?.sender) === currentUserId,
            });
            setMsgMenuAnchor(null);
          }}
          sx={{ color: "error.main" }}
        >
          <Trash size={15} style={{ marginRight: 8 }} /> Delete
        </MenuItem>
      </Menu>

      {/* Poll Dialog */}
      <Dialog open={pollOpen} onClose={() => setPollOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Create Group Poll</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} sx={{ mt: 1 }}>
            <TextField
              label="Question"
              size="small"
              value={pollQuestion}
              onChange={(e) => setPollQuestion(e.target.value)}
            />
            {pollOptions.map((opt, idx) => (
              <TextField
                key={idx}
                label={`Option ${idx + 1}`}
                size="small"
                value={opt}
                onChange={(e) => {
                  const next = [...pollOptions];
                  next[idx] = e.target.value;
                  setPollOptions(next);
                }}
              />
            ))}
            {pollOptions.length < 6 && (
              <Button size="small" onClick={() => setPollOptions([...pollOptions, ""])}>
                + Add Option
              </Button>
            )}
            <FormControlLabel
              control={<Switch checked={pollMulti} onChange={(e) => setPollMulti(e.target.checked)} />}
              label="Allow multiple answers"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPollOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleCreatePoll}>Post Poll</Button>
        </DialogActions>
      </Dialog>

      {/* Group Info & Admin Drawer */}
      <Drawer anchor="right" open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        <Box sx={{ width: 320, p: 2.5 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
            <Typography variant="h6" fontWeight={700}>Group Info</Typography>
            <IconButton size="small" onClick={() => setDrawerOpen(false)}><X size={20} /></IconButton>
          </Stack>

          {isAdmin ? (
            <Stack spacing={1.5} mb={2}>
              <TextField
                label="Group Name"
                size="small"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
              <TextField
                label="Description"
                size="small"
                multiline
                rows={2}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
              />
              <Button size="small" variant="contained" onClick={handleSaveGroupMeta}>
                Save Changes
              </Button>
              <FormControlLabel
                control={
                  <Switch
                    checked={Boolean(group?.onlyAdminsCanMessage)}
                    onChange={async (e) => {
                      try {
                        const res = await featuresApi.updateGroupInfo(groupId, {
                          onlyAdminsCanMessage: e.target.checked,
                        });
                        setGroup((prev) => ({ ...prev, ...res.data?.data }));
                      } catch (err) {
                        dispatch(showSnackbar({ severity: "error", message: err?.message || "Update failed" }));
                      }
                    }}
                  />
                }
                label="Only admins can send"
              />
              <FormControl size="small" fullWidth>
                <Typography variant="caption" color="text.secondary" mb={0.5}>
                  Disappearing Messages Timer
                </Typography>
                <Select
                  value={group?.disappearingTimer || "Off"}
                  onChange={async (e) => {
                    try {
                      const res = await featuresApi.updateGroupInfo(groupId, {
                        disappearingTimer: e.target.value,
                      });
                      setGroup((prev) => ({ ...prev, ...res.data?.data }));
                    } catch (err) {
                      dispatch(showSnackbar({ severity: "error", message: err?.message || "Update failed" }));
                    }
                  }}
                >
                  <MenuItem value="Off">Off</MenuItem>
                  <MenuItem value="24 Hours">24 Hours</MenuItem>
                  <MenuItem value="7 Days">7 Days</MenuItem>
                  <MenuItem value="90 Days">90 Days</MenuItem>
                </Select>
              </FormControl>
            </Stack>
          ) : (
            <Typography variant="body2" color="text.secondary" mb={2}>
              {group?.description || "No description"}
            </Typography>
          )}

          <Divider sx={{ my: 1.5 }} />

          {/* Invite Link */}
          <Stack spacing={1} mb={2}>
            <Typography variant="subtitle2" fontWeight={700}>Invite Code</Typography>
            <Stack direction="row" spacing={1} alignItems="center">
              <Chip
                icon={<LinkIcon size={14} />}
                label={group?.inviteCode || "Not generated"}
                size="small"
                sx={{ flex: 1 }}
              />
              {group?.inviteCode && (
                <IconButton
                  size="small"
                  onClick={() => {
                    navigator.clipboard?.writeText(group.inviteCode).catch(() => {});
                    dispatch(showSnackbar({ severity: "info", message: "Invite code copied!" }));
                  }}
                >
                  <Copy size={16} />
                </IconButton>
              )}
            </Stack>
            {isAdmin && (
              <Button size="small" variant="outlined" onClick={handleGenerateInvite}>
                Generate New Invite Code
              </Button>
            )}
          </Stack>

          <Divider sx={{ my: 1.5 }} />

          {/* Members */}
          <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
            <Typography variant="subtitle2" fontWeight={700}>
              Members ({(group?.members || []).length})
            </Typography>
            {isAdmin && (
              <Button size="small" startIcon={<UserPlus size={14} />} onClick={() => setAddMemberOpen(true)}>
                Add
              </Button>
            )}
          </Stack>
          <List dense>
            {(group?.members || []).map((m) => {
              const mid = String(m._id || m);
              const memberIsAdmin =
                String(group?.createdBy?._id || group?.createdBy) === mid ||
                (group?.admins || []).some((a) => String(a?._id || a) === mid);
              return (
                <ListItem
                  key={mid}
                  secondaryAction={
                    isAdmin && mid !== currentUserId ? (
                      <Stack direction="row" spacing={0.5}>
                        {!memberIsAdmin && (
                          <Tooltip title="Make Admin">
                            <IconButton
                              size="small"
                              onClick={async () => {
                                try {
                                  await featuresApi.promoteAdmin(groupId, mid);
                                  const r = await featuresApi.getGroupDetails(groupId);
                                  setGroup(r.data?.data);
                                } catch (err) {
                                  dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not promote member" }));
                                }
                              }}
                            >
                              <ShieldCheck size={16} />
                            </IconButton>
                          </Tooltip>
                        )}
                        <Tooltip title="Remove">
                          <IconButton
                            size="small"
                            color="error"
                            onClick={async () => {
                              try {
                                await featuresApi.removeGroupMember(groupId, mid);
                                const r = await featuresApi.getGroupDetails(groupId);
                                setGroup(r.data?.data);
                              } catch (err) {
                                dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not remove member" }));
                              }
                            }}
                          >
                            <Trash size={15} />
                          </IconButton>
                        </Tooltip>
                      </Stack>
                    ) : null
                  }
                >
                  <ListItemAvatar>
                    <Avatar src={getAvatarUrl(m.avatar, m.firstName)} sx={{ width: 32, height: 32 }} />
                  </ListItemAvatar>
                  <ListItemText
                    primary={`${m.firstName || ""} ${m.lastName || ""}`.trim() || "Member"}
                    secondary={memberIsAdmin ? "Admin" : "Member"}
                  />
                </ListItem>
              );
            })}
          </List>

          <Divider sx={{ my: 2 }} />
          <Button
            fullWidth
            color="error"
            variant="outlined"
            startIcon={<SignOut size={16} />}
            onClick={handleLeaveGroup}
          >
            Leave Group
          </Button>
        </Box>
      </Drawer>

      {/* Time Chat for Group */}
      <TimeChatDialog
        open={timeChatOpen}
        onClose={() => setTimeChatOpen(false)}
        scope="group"
        groupId={groupId}
        recipientName={group?.name || "Group"}
        initialText={text}
        onScheduled={() => {
          setText("");
          clearDraft(`group_${groupId}`);
        }}
      />

      {/* Add Members Dialog */}
      <Dialog open={addMemberOpen} onClose={() => setAddMemberOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Members</DialogTitle>
        <DialogContent>
          <List dense>
            {availableFriends.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                All your friends are already in this group.
              </Typography>
            ) : (
              availableFriends.map((f) => {
                const selected = selectedFriends.includes(String(f._id));
                return (
                  <ListItem
                    button
                    key={f._id}
                    selected={selected}
                    onClick={() =>
                      setSelectedFriends((prev) =>
                        selected ? prev.filter((id) => id !== String(f._id)) : [...prev, String(f._id)]
                      )
                    }
                  >
                    <ListItemAvatar>
                      <Avatar src={getAvatarUrl(f.avatar, f.firstName)} />
                    </ListItemAvatar>
                    <ListItemText primary={`${f.firstName || ""} ${f.lastName || ""}`.trim()} />
                  </ListItem>
                );
              })
            )}
          </List>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddMemberOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleAddMembers} disabled={selectedFriends.length === 0}>
            Add Selected
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default GroupConversation;
