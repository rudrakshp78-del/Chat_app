import React, { useState, useEffect, useRef } from "react";
import { Box, IconButton, Paper, Stack, Tooltip, Typography } from "@mui/material";
import { ArrowsOutSimple, Monitor, PhoneDisconnect } from "phosphor-react";
import { socket } from "../socket";

/**
 * Floating In-App PiP Call Mini Overlay & Quick Call Reactions / Screen Share
 */
const CallMiniOverlay = ({ active, callType = "audio", partnerName = "Call", onExpand, onEnd }) => {
  const [minimized, setMinimized] = useState(false);
  const [lastReaction, setLastReaction] = useState(null);
  const [sharing, setSharing] = useState(false);
  const reactionTimerRef = useRef(null);

  useEffect(() => {
    const onReaction = (payload) => {
      setLastReaction(payload?.emoji || "❤️");
      if (reactionTimerRef.current) clearTimeout(reactionTimerRef.current);
      reactionTimerRef.current = setTimeout(() => setLastReaction(null), 2000);
    };
    const onMin = () => setMinimized(true);
    socket.on("call_reaction", onReaction);
    window.addEventListener("minimize_active_call", onMin);
    return () => {
      if (reactionTimerRef.current) clearTimeout(reactionTimerRef.current);
      socket.off("call_reaction", onReaction);
      window.removeEventListener("minimize_active_call", onMin);
    };
  }, []);

  if (!active || !minimized) return null;

  const stopScreenShare = () => {
    const screenStream = window.__activeScreenShareStream;
    if (screenStream) {
      try {
        screenStream.getTracks().forEach((t) => t.stop());
      } catch {}
      window.__activeScreenShareStream = null;
    }
    const pc = window.__activePeerConnection;
    const camTrack = window.__activeLocalCameraTrack;
    if (pc && camTrack) {
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (sender) sender.replaceTrack(camTrack).catch(() => {});
    }
    setSharing(false);
  };

  const handleScreenShare = async () => {
    if (sharing) {
      stopScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) return;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = stream.getVideoTracks()?.[0];
      if (!screenTrack) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const pc = window.__activePeerConnection;
      if (pc) {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) {
          if (!window.__activeLocalCameraTrack && sender.track) {
            window.__activeLocalCameraTrack = sender.track;
          }
          await sender.replaceTrack(screenTrack);
        }
      }
      setSharing(true);
      window.__activeScreenShareStream = stream;
      screenTrack.onended = () => stopScreenShare();
    } catch {
      setSharing(false);
    }
  };

  return (
    <Paper
      elevation={10}
      sx={{
        position: "fixed",
        bottom: 84,
        right: 16,
        zIndex: 1600,
        px: 2,
        py: 1,
        borderRadius: 99,
        bgcolor: "#0f172a",
        color: "#fff",
        border: "1px solid rgba(255,255,255,0.18)",
      }}
    >
      <Stack direction="row" spacing={1.25} alignItems="center">
        <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "#22c55e" }} />
        <Typography variant="caption" fontWeight={700}>
          {partnerName} • {callType === "video" ? "Video" : "Audio"}
        </Typography>
        {lastReaction && <span>{lastReaction}</span>}
        <Tooltip title="Share Screen">
          <IconButton size="small" sx={{ color: sharing ? "#22c55e" : "#fff" }} onClick={handleScreenShare}>
            <Monitor size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip title="Expand Call">
          <IconButton
            size="small"
            sx={{ color: "#fff" }}
            onClick={() => {
              setMinimized(false);
              if (onExpand) onExpand();
            }}
          >
            <ArrowsOutSimple size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip title="End Call">
          <IconButton
            size="small"
            sx={{ color: "#ef4444" }}
            onClick={() => {
              setMinimized(false);
              if (onEnd) onEnd();
            }}
          >
            <PhoneDisconnect size={16} weight="fill" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Paper>
  );
};

export default CallMiniOverlay;
