import React, { useState } from "react";
import {
  Box,
  Button,
  Chip,
  LinearProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import { Eye, EyeSlash, MapPin } from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { socket } from "../../socket";
import { showSnackbar } from "../../redux/slices/app";

export const PollMsg = ({ el }) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { room_id } = useSelector((state) => state.app);
  const { user_id } = useSelector((state) => state.auth);
  const myId = String(user_id || window.localStorage.getItem("user_id") || "");

  const poll = el?.poll || { question: el?.message || "Poll", options: [] };
  const total = (poll.options || []).reduce((s, o) => s + (o.votes?.length || 0), 0);

  const handleVote = (optionIndex) => {
    if (!room_id || !el?.id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to vote." }));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        dispatch(showSnackbar({ severity: "warning", message: "Server did not confirm vote. Ensure backend is updated." }));
      }
    }, 6000);
    socket.emit(
      "vote_poll",
      {
        conversation_id: room_id,
        message_id: el.id,
        option_index: optionIndex,
      },
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (res?.status === "error") {
          dispatch(showSnackbar({ severity: "error", message: res.message || "Could not record vote." }));
        }
      }
    );
  };

  return (
    <Stack direction="row" justifyContent={el.incoming ? "flex-start" : "flex-end"}>
      <Paper
        elevation={0}
        sx={{
          p: 1.5,
          minWidth: 230,
          maxWidth: 320,
          borderRadius: 2.25,
          bgcolor: el.incoming ? theme.palette.background.paper : theme.palette.primary.main,
          color: el.incoming ? theme.palette.text.primary : "#fff",
          border: el.incoming ? `1px solid ${theme.palette.divider}` : "none",
        }}
      >
        <Typography variant="subtitle2" fontWeight={700} mb={1}>
          📊 {poll.question}
        </Typography>
        <Stack spacing={0.8}>
          {(poll.options || []).map((opt, idx) => {
            const count = opt.votes?.length || 0;
            const pct = total > 0 ? Math.round((count / total) * 100) : 0;
            const voted = (opt.votes || []).some((v) => String(v) === myId);
            return (
              <Box
                key={idx}
                onClick={() => handleVote(idx)}
                sx={{
                  p: 0.75,
                  borderRadius: 1.25,
                  cursor: "pointer",
                  bgcolor: el.incoming ? alpha(theme.palette.primary.main, 0.07) : "rgba(255,255,255,0.16)",
                  border: voted ? "1.5px solid #00A884" : "1px solid transparent",
                }}
              >
                <Stack direction="row" justifyContent="space-between" mb={0.4}>
                  <Typography variant="caption" fontWeight={voted ? 700 : 500}>
                    {voted ? "✓ " : ""}
                    {opt.text}
                  </Typography>
                  <Typography variant="caption">
                    {count} ({pct}%)
                  </Typography>
                </Stack>
                <LinearProgress variant="determinate" value={pct} sx={{ height: 5, borderRadius: 2 }} />
              </Box>
            );
          })}
        </Stack>
        <Typography variant="caption" sx={{ opacity: 0.75, mt: 0.75, display: "block", fontSize: 10 }}>
          {total} vote{total === 1 ? "" : "s"} • {poll.multiSelect ? "Multiple choice" : "Single choice"}
        </Typography>
      </Paper>
    </Stack>
  );
};

export const LocationMsg = ({ el }) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const loc = el?.location || { lat: 0, lng: 0, label: "Shared Location" };
  const latNum = Number(loc.lat);
  const lngNum = Number(loc.lng);
  const hasCoords = Number.isFinite(latNum) && Number.isFinite(lngNum);
  const osmUrl = hasCoords
    ? `https://www.openstreetmap.org/?mlat=${encodeURIComponent(latNum)}&mlon=${encodeURIComponent(lngNum)}#map=15/${encodeURIComponent(latNum)}/${encodeURIComponent(lngNum)}`
    : "#";
  const gmapsUrl = hasCoords
    ? `https://www.google.com/maps?q=${encodeURIComponent(latNum)},${encodeURIComponent(lngNum)}`
    : "#";

  const handleCopyCoords = () => {
    if (!hasCoords || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(`${latNum.toFixed(6)}, ${lngNum.toFixed(6)}`)
      .then(() => dispatch(showSnackbar({ severity: "success", message: "Coordinates copied!" })))
      .catch(() => dispatch(showSnackbar({ severity: "error", message: "Could not copy coordinates." })));
  };

  return (
    <Stack direction="row" justifyContent={el.incoming ? "flex-start" : "flex-end"}>
      <Paper
        elevation={0}
        sx={{
          p: 1.5,
          minWidth: 230,
          maxWidth: 300,
          borderRadius: 2.25,
          bgcolor: el.incoming ? theme.palette.background.paper : theme.palette.primary.main,
          color: el.incoming ? theme.palette.text.primary : "#fff",
          border: el.incoming ? `1px solid ${theme.palette.divider}` : "none",
        }}
      >
        <Stack direction="row" spacing={1} alignItems="center" mb={0.75}>
          <MapPin size={22} weight="fill" />
          <Box>
            <Typography variant="subtitle2" fontWeight={700}>
              {loc.label || "Shared Location"}
            </Typography>
            <Typography variant="caption" sx={{ opacity: 0.8 }}>
              {hasCoords ? `${latNum.toFixed(5)}, ${lngNum.toFixed(5)}` : "Coordinates unavailable"}
            </Typography>
          </Box>
        </Stack>
        {hasCoords && (
          <Stack direction="row" spacing={0.75}>
            <Button
              size="small"
              fullWidth
              variant="outlined"
              color="inherit"
              href={gmapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              sx={{ textTransform: "none", borderRadius: 1.5, fontSize: 11.5 }}
            >
              Google Maps
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              href={osmUrl}
              target="_blank"
              rel="noopener noreferrer"
              sx={{ textTransform: "none", borderRadius: 1.5, fontSize: 11.5 }}
            >
              OSM
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="inherit"
              onClick={handleCopyCoords}
              sx={{ textTransform: "none", borderRadius: 1.5, fontSize: 11.5, minWidth: 52 }}
            >
              Copy
            </Button>
          </Stack>
        )}
      </Paper>
    </Stack>
  );
};

export const ViewOnceChip = ({ el, onOpen }) => {
  const { room_id } = useSelector((state) => state.app);
  const { user_id } = useSelector((state) => state.auth);
  const myId = String(user_id || window.localStorage.getItem("user_id") || "");
  const [openedLocally, setOpenedLocally] = useState(false);

  const alreadyOpened =
    openedLocally ||
    !el?.file ||
    (Array.isArray(el?.viewedBy) && el.viewedBy.some((id) => String(id) === myId));

  const handleTap = () => {
    if (alreadyOpened) return;
    setOpenedLocally(true);
    if (onOpen) onOpen(el.file);
    if (el.incoming && room_id && el.id) {
      socket.emit("mark_view_once_opened", {
        conversation_id: room_id,
        message_id: el.id,
      });
    }
  };

  return (
    <Chip
      size="small"
      icon={alreadyOpened ? <EyeSlash size={14} /> : <Eye size={14} />}
      label={alreadyOpened ? "Opened" : "View once photo"}
      onClick={handleTap}
      variant="outlined"
      sx={{ cursor: alreadyOpened ? "default" : "pointer" }}
    />
  );
};
