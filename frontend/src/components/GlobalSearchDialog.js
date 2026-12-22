import React, { useEffect, useState } from "react";
import {
  Avatar,
  Box,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Tab,
  Tabs,
  TextField,
  Typography,
} from "@mui/material";
import { MagnifyingGlass, X } from "phosphor-react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { featuresApi } from "../utils/featuresApi";
import { SelectConversation, showSnackbar } from "../redux/slices/app";
import { connectSocket, socket } from "../socket";
import getAvatarUrl from "../utils/getAvatarUrl";
import { fChatListTime } from "../utils/formatTime";

const GlobalSearchDialog = ({ open, onClose }) => {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState({
    messages: [],
    groupMessages: [],
    files: [],
    links: [],
    contacts: [],
  });

  useEffect(() => {
    if (!open || query.trim().length < 2) {
      setError("");
      setResults({ messages: [], groupMessages: [], files: [], links: [], contacts: [] });
      return;
    }
    const t = setTimeout(() => {
      setLoading(true);
      setError("");
      featuresApi
        .globalSearch(query.trim())
        .then((res) => setResults(res.data?.data || {}))
        .catch((err) => setError(err?.message || "Search failed. Please try again."))
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query, open]);

  const jumpToChat = (convId) => {
    dispatch(SelectConversation({ room_id: convId }));
    navigate("/app");
    onClose();
  };

  const openContactChat = (contactId) => {
    const uid = window.localStorage.getItem("user_id");
    if (!uid || !contactId) return;
    if (!socket.connected) {
      connectSocket(uid);
      dispatch(showSnackbar({ severity: "info", message: "Reconnecting to open chat..." }));
      return;
    }
    socket.emit("start_conversation", { to: contactId, from: uid });
    navigate("/app");
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pb: 1 }}>
        <Typography variant="h6" fontWeight={700}>Global Search</Typography>
        <IconButton size="small" onClick={onClose}><X size={20} /></IconButton>
      </DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          fullWidth
          size="small"
          placeholder="Search messages, groups, files, links, contacts..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <MagnifyingGlass size={18} />
              </InputAdornment>
            ),
            endAdornment: loading ? <CircularProgress size={16} /> : null,
          }}
        />
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" scrollButtons="auto" sx={{ mt: 1 }}>
          <Tab label={`Chats (${results.messages?.length || 0})`} />
          <Tab label={`Groups (${results.groupMessages?.length || 0})`} />
          <Tab label={`Files (${results.files?.length || 0})`} />
          <Tab label={`Links (${results.links?.length || 0})`} />
          <Tab label={`Contacts (${results.contacts?.length || 0})`} />
        </Tabs>

        <Box sx={{ minHeight: 220, maxHeight: 380, overflowY: "auto", mt: 1 }}>
          {query.trim().length < 2 ? (
            <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
              Type at least 2 characters to search across Track-Chat.
            </Typography>
          ) : error ? (
            <Typography variant="body2" color="error" textAlign="center" py={6}>
              {error}
            </Typography>
          ) : tab === 0 ? (
            (results.messages || []).length === 0 ? (
              <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
                {loading ? "Searching..." : "No matching chat messages found."}
              </Typography>
            ) : (
            <List dense>
              {(results.messages || []).map((m) => (
                <ListItem button key={m.id} onClick={() => jumpToChat(m.conversationId)}>
                  <ListItemAvatar><Avatar src={getAvatarUrl(m.partnerAvatar, m.partnerName)} /></ListItemAvatar>
                  <ListItemText
                    primary={`${m.partnerName} • ${fChatListTime(m.created_at)}`}
                    secondary={m.text || m.fileName}
                  />
                </ListItem>
              ))}
            </List>
            )
          ) : tab === 1 ? (
            (results.groupMessages || []).length === 0 ? (
              <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
                {loading ? "Searching..." : "No matching group messages found."}
              </Typography>
            ) : (
            <List dense>
              {(results.groupMessages || []).map((m) => (
                <ListItem button key={m.id} onClick={() => { navigate("/group"); onClose(); }}>
                  <ListItemText
                    primary={`${m.groupName} • ${m.senderName}`}
                    secondary={m.text || m.fileName}
                  />
                </ListItem>
              ))}
            </List>
            )
          ) : tab === 2 ? (
            (results.files || []).length === 0 ? (
              <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
                {loading ? "Searching..." : "No matching files found."}
              </Typography>
            ) : (
            <List dense>
              {(results.files || []).map((f) => (
                <ListItem button key={f.id} onClick={() => jumpToChat(f.conversationId)}>
                  <ListItemText primary={f.fileName || "File"} secondary={f.partnerName} />
                </ListItem>
              ))}
            </List>
            )
          ) : tab === 3 ? (
            (results.links || []).length === 0 ? (
              <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
                {loading ? "Searching..." : "No matching links found."}
              </Typography>
            ) : (
            <List dense>
              {(results.links || []).map((l) => (
                <ListItem button key={l.id} onClick={() => jumpToChat(l.conversationId)}>
                  <ListItemText primary={l.text} secondary={l.partnerName} />
                </ListItem>
              ))}
            </List>
            )
          ) : (
            (results.contacts || []).length === 0 ? (
              <Typography variant="body2" color="text.secondary" textAlign="center" py={6}>
                {loading ? "Searching..." : "No matching contacts found."}
              </Typography>
            ) : (
            <List dense>
              {(results.contacts || []).map((c) => (
                <ListItem button key={c._id} onClick={() => openContactChat(c._id)}>
                  <ListItemAvatar><Avatar src={getAvatarUrl(c.avatar, c.firstName)} /></ListItemAvatar>
                  <ListItemText
                    primary={`${c.firstName || ""} ${c.lastName || ""}`.trim()}
                    secondary={c.about || c.status}
                  />
                </ListItem>
              ))}
            </List>
            )
          )}
        </Box>
      </DialogContent>
    </Dialog>
  );
};

export default GlobalSearchDialog;
