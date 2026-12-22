import React, { useEffect, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  CircularProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { Phone, VideoCamera } from "phosphor-react";
import { useNavigate, useParams } from "react-router-dom";
import { useDispatch } from "react-redux";
import { featuresApi } from "../../utils/featuresApi";
import { showSnackbar } from "../../redux/slices/app";
import getAvatarUrl from "../../utils/getAvatarUrl";

const CallLinkPage = () => {
  const { code } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [link, setLink] = useState(null);
  const [loading, setLoading] = useState(true);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    featuresApi
      .getCallLinkByCode(code)
      .then((res) => setLink(res.data?.data))
      .catch(() => setLink(null))
      .finally(() => setLoading(false));
  }, [code]);

  const handleJoin = async () => {
    try {
      await featuresApi.joinCallLink(code);
      setJoined(true);
      dispatch(showSnackbar({ severity: "success", message: `Joined "${link?.title || "Call"}"!` }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not join call" }));
    }
  };

  return (
    <Box
      sx={{
        height: "100%",
        width: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 3,
      }}
    >
      <Paper elevation={4} sx={{ p: 4, borderRadius: 3, maxWidth: 420, width: "100%", textAlign: "center" }}>
        {loading ? (
          <CircularProgress />
        ) : !link ? (
          <Stack spacing={2}>
            <Typography variant="h6" fontWeight={700}>Call link expired or invalid</Typography>
            <Button variant="contained" onClick={() => navigate("/call")}>Back to Calls</Button>
          </Stack>
        ) : (
          <Stack spacing={2} alignItems="center">
            <Avatar
              src={getAvatarUrl(link.creator?.avatar, link.creator?.firstName)}
              sx={{ width: 64, height: 64 }}
            />
            <Typography variant="h5" fontWeight={700}>{link.title}</Typography>
            <Typography variant="body2" color="text.secondary">
              Hosted by {link.creator?.firstName || "User"} • {link.callType === "video" ? "Video Call" : "Audio Call"}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {link.participants?.length || 0} participant(s) joined
            </Typography>
            <Button
              fullWidth
              size="large"
              variant="contained"
              startIcon={link.callType === "video" ? <VideoCamera size={20} /> : <Phone size={20} />}
              onClick={handleJoin}
              disabled={joined}
            >
              {joined ? "Joined Call Room" : "Join Call"}
            </Button>
            <Button size="small" onClick={() => navigate("/call")}>Back to Calls</Button>
          </Stack>
        )}
      </Paper>
    </Box>
  );
};

export default CallLinkPage;
