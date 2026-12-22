import React, { useEffect, useState, useRef } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { Lock, Microphone, Sparkle, VideoCamera } from "phosphor-react";
import { useDispatch } from "react-redux";
import { featuresApi } from "../../../utils/featuresApi";
import { FetchAllStatuses } from "../../../redux/slices/status";
import { showSnackbar } from "../../../redux/slices/app";
import axios from "../../../utils/axios";

const StatusHighlightsBar = () => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const videoInputRef = useRef(null);
  const voiceInputRef = useRef(null);

  const [highlights, setHighlights] = useState([]);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [privacyMode, setPrivacyMode] = useState("contacts");
  const [captionOpen, setCaptionOpen] = useState(false);
  const [pendingMedia, setPendingMedia] = useState(null); // { type, dataUrl }
  const [caption, setCaption] = useState("");

  useEffect(() => {
    featuresApi
      .getHighlights("me")
      .then((res) => setHighlights(res.data?.data || []))
      .catch(() => {});
  }, []);

  const handleMediaFile = (e, mediaType) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const expectedPrefix = mediaType === "video" ? "video/" : "audio/";
    if (!String(file.type || "").toLowerCase().startsWith(expectedPrefix)) {
      dispatch(showSnackbar({ severity: "error", message: `Please select a valid ${mediaType} file.` }));
      return;
    }
    if (file.size > 7.5 * 1024 * 1024) {
      dispatch(showSnackbar({ severity: "warning", message: "Please pick a file under 7.5 MB" }));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      dispatch(showSnackbar({ severity: "error", message: "Failed to read media file." }));
    };
    reader.onload = () => {
      setPendingMedia({ type: mediaType, dataUrl: reader.result });
      setCaptionOpen(true);
    };
    reader.readAsDataURL(file);
  };

  const handlePostMediaStatus = async () => {
    if (!pendingMedia) return;
    try {
      const token = window.localStorage.getItem("token");
      await axios.post(
        "/status/create",
        {
          type: pendingMedia.type,
          media: pendingMedia.dataUrl,
          content: caption.trim(),
        },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      dispatch(FetchAllStatuses());
      dispatch(
        showSnackbar({
          severity: "success",
          message: `${pendingMedia.type === "video" ? "Video" : "Voice"} status posted!`,
        })
      );
      setCaptionOpen(false);
      setPendingMedia(null);
      setCaption("");
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Upload failed" }));
    }
  };

  const handleSavePrivacy = async () => {
    try {
      await featuresApi.updateStatusPrivacy({ mode: privacyMode });
      dispatch(showSnackbar({ severity: "success", message: `Status privacy set to ${privacyMode}` }));
      setPrivacyOpen(false);
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not update privacy" }));
    }
  };

  return (
    <Box sx={{ px: 2, py: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" mb={highlights.length > 0 ? 1 : 0}>
        <input
          ref={videoInputRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => handleMediaFile(e, "video")}
        />
        <input
          ref={voiceInputRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => handleMediaFile(e, "voice")}
        />
        <Chip
          size="small"
          icon={<VideoCamera size={14} />}
          label="Video Status"
          onClick={() => videoInputRef.current?.click()}
          variant="outlined"
          sx={{ fontSize: 11 }}
        />
        <Chip
          size="small"
          icon={<Microphone size={14} />}
          label="Voice Status"
          onClick={() => voiceInputRef.current?.click()}
          variant="outlined"
          sx={{ fontSize: 11 }}
        />
        <Chip
          size="small"
          icon={<Lock size={14} />}
          label="Privacy"
          onClick={() => setPrivacyOpen(true)}
          variant="outlined"
          sx={{ fontSize: 11 }}
        />
      </Stack>

      {highlights.length > 0 && (
        <Stack direction="row" spacing={1} sx={{ overflowX: "auto", pb: 0.5 }}>
          {highlights.map((h) => (
            <Stack key={h._id} alignItems="center" spacing={0.25} sx={{ minWidth: 56 }}>
              <Avatar
                src={h.type === "image" ? h.media : ""}
                sx={{
                  width: 44,
                  height: 44,
                  border: "2px solid #FFD700",
                  bgcolor: alpha(theme.palette.primary.main, 0.2),
                }}
              >
                <Sparkle size={18} color="#FFD700" />
              </Avatar>
              <Typography variant="caption" fontSize={10} noWrap maxWidth={56}>
                {h.highlightTitle || "Highlight"}
              </Typography>
            </Stack>
          ))}
        </Stack>
      )}

      {/* Privacy Dialog */}
      <Dialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Status Privacy</DialogTitle>
        <DialogContent>
          <FormControl fullWidth size="small" sx={{ mt: 1 }}>
            <Select value={privacyMode} onChange={(e) => setPrivacyMode(e.target.value)}>
              <MenuItem value="contacts">My Contacts</MenuItem>
              <MenuItem value="except">My Contacts Except...</MenuItem>
              <MenuItem value="only">Only Share With...</MenuItem>
            </Select>
          </FormControl>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPrivacyOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleSavePrivacy}>Save</Button>
        </DialogActions>
      </Dialog>

      {/* Video/Voice Caption Dialog */}
      <Dialog open={captionOpen} onClose={() => setCaptionOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Post {pendingMedia?.type === "video" ? "Video" : "Voice"} Status</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            size="small"
            label="Add caption (optional)"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCaptionOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handlePostMediaStatus}>Post</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default StatusHighlightsBar;
