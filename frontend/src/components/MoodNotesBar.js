import React, { useEffect, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { Plus } from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { featuresApi } from "../utils/featuresApi";
import { socket } from "../socket";
import { showSnackbar } from "../redux/slices/app";
import getAvatarUrl from "../utils/getAvatarUrl";

const NOTE_EMOJIS = ["💬", "😊", "🎧", "☕", "🔥", "🎉", "💻", "😴", "✈️", "❤️"];

const MoodNotesBar = () => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { user } = useSelector((state) => state.app);
  const { user_id } = useSelector((state) => state.auth);
  const myId = String(user_id || window.localStorage.getItem("user_id") || "");

  const [notes, setNotes] = useState([]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [emoji, setEmoji] = useState("😊");

  const loadNotes = () => {
    featuresApi
      .getNotes()
      .then((res) => setNotes(res.data?.data || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadNotes();
    const onUpdated = () => loadNotes();
    socket.on("mood_note_updated", onUpdated);
    socket.on("mood_note_deleted", onUpdated);
    return () => {
      socket.off("mood_note_updated", onUpdated);
      socket.off("mood_note_deleted", onUpdated);
    };
  }, []);

  const myNote = notes.find((n) => String(n.author?._id || n.author) === myId);
  const otherNotes = notes.filter((n) => String(n.author?._id || n.author) !== myId);

  const handleSave = async () => {
    if (!text.trim()) return;
    try {
      await featuresApi.saveNote({ text: text.trim().slice(0, 60), emoji });
      setOpen(false);
      setText("");
      loadNotes();
      dispatch(showSnackbar({ severity: "success", message: "Mood note shared for 24h!" }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to save note" }));
    }
  };

  const handleClear = async () => {
    await featuresApi.deleteNote().catch(() => {});
    setOpen(false);
    loadNotes();
  };

  return (
    <Box sx={{ px: 0.25, py: 0.5 }}>
      <Stack
        direction="row"
        spacing={1.25}
        sx={{ overflowX: "auto", pb: 0.5, "&::-webkit-scrollbar": { display: "none" } }}
      >
        {/* My Note */}
        <Stack
          alignItems="center"
          spacing={0.4}
          onClick={() => {
            setText(myNote?.text || "");
            setEmoji(myNote?.emoji || "😊");
            setOpen(true);
          }}
          sx={{ cursor: "pointer", minWidth: 64, position: "relative" }}
        >
          <Box
            sx={{
              px: 0.9,
              py: 0.25,
              borderRadius: 99,
              fontSize: 10,
              maxWidth: 72,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              bgcolor: myNote
                ? alpha(theme.palette.primary.main, 0.16)
                : theme.palette.action.hover,
              border: `1px solid ${alpha(theme.palette.primary.main, 0.25)}`,
              mb: -0.6,
              zIndex: 2,
            }}
          >
            {myNote ? `${myNote.emoji} ${myNote.text}` : "+ Note"}
          </Box>
          <Avatar
            src={getAvatarUrl(user?.avatar, user?.firstName)}
            sx={{ width: 42, height: 42, border: `2px solid ${theme.palette.primary.main}` }}
          >
            <Plus size={16} />
          </Avatar>
          <Typography variant="caption" sx={{ fontSize: 10 }} noWrap>
            Your note
          </Typography>
        </Stack>

        {/* Friends' Notes */}
        {otherNotes.map((n) => (
          <Stack
            key={n._id}
            alignItems="center"
            spacing={0.4}
            sx={{ minWidth: 64, position: "relative" }}
          >
            <Box
              sx={{
                px: 0.9,
                py: 0.25,
                borderRadius: 99,
                fontSize: 10,
                maxWidth: 84,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                bgcolor: theme.palette.background.paper,
                boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
                border: `1px solid ${theme.palette.divider}`,
                mb: -0.6,
                zIndex: 2,
              }}
            >
              {n.emoji} {n.text}
            </Box>
            <Avatar
              src={getAvatarUrl(n.author?.avatar, n.author?.firstName)}
              sx={{ width: 42, height: 42 }}
            />
            <Typography variant="caption" sx={{ fontSize: 10, maxWidth: 62 }} noWrap>
              {n.author?.firstName || "Friend"}
            </Typography>
          </Stack>
        ))}
      </Stack>

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Share a 24h Mood Note</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={1}>
            <Stack direction="row" spacing={0.5} flexWrap="wrap">
              {NOTE_EMOJIS.map((em) => (
                <Chip
                  key={em}
                  label={em}
                  size="small"
                  color={emoji === em ? "primary" : "default"}
                  onClick={() => setEmoji(em)}
                />
              ))}
            </Stack>
            <TextField
              autoFocus
              fullWidth
              size="small"
              inputProps={{ maxLength: 60 }}
              label="What's on your mind? (max 60 chars)"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          {myNote && (
            <Button color="error" onClick={handleClear}>
              Clear
            </Button>
          )}
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleSave} disabled={!text.trim()}>
            Share
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default MoodNotesBar;
