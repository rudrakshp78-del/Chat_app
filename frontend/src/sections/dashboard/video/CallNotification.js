import {
  Avatar,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Slide,
  Stack,
  Typography,
} from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { PhoneDisconnect, VideoCamera } from "phosphor-react";
import React, { useEffect, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import {
  ResetVideoCallQueue,
  UpdateVideoCallDialog,
} from "../../../redux/slices/videoCall";
import { FetchCallLogs, showSnackbar } from "../../../redux/slices/app";
import { socket } from "../../../socket";
import getAvatarUrl, { DEFAULT_USER_AVATAR } from "../../../utils/getAvatarUrl";
import { resolveCallParticipants } from "../../../utils/webrtcConfig";
import {
  playIncomingCallRingtone,
  stopIncomingCallRingtone,
  stopWebRingtoneAudio,
} from "../../../utils/notification";

const Transition = React.forwardRef(function Transition(props, ref) {
  return <Slide direction="up" ref={ref} {...props} />;
});

const CallNotification = ({ open, handleClose }) => {
  const dispatch = useDispatch();

  const { user } = useSelector((state) => state.app);
  const { user_id } = useSelector((state) => state.auth);
  const [call_details] = useSelector((state) => state.videoCall.call_queue);

  const { myUserID, remoteUserID, otherUser } = resolveCallParticipants(
    call_details,
    user,
    user_id
  );

  const caller = otherUser || call_details?.from_user;
  const callerName = caller
    ? `${caller.firstName || ""} ${caller.lastName || ""}`.trim() || call_details?.userName || "Friend"
    : call_details?.userName || "Friend";
  const roomID = call_details?.roomID || call_details?.call_id;

  useEffect(() => {
    if (!open || !call_details || !roomID) return;

    // Start audible incoming call ringtone (web audio only; native Android plays its own ringtone)
    playIncomingCallRingtone();

    const handleRemoteCancel = (data) => {
      const eventRoom = data?.roomID || data?.call_id;
      if (eventRoom && roomID && eventRoom.toString() !== roomID.toString()) {
        return;
      }
      stopIncomingCallRingtone(true);
      dispatch(ResetVideoCallQueue());
    if (roomID && typeof window !== "undefined") {
      setTimeout(() => {
        dispatch(FetchCallLogs());
        window.dispatchEvent(
          new CustomEvent("call_history_updated", {
            detail: { call_id: roomID, callType: "video", remoteUserID },
          })
        );
      }, 450);
    }
      dispatch(
        showSnackbar({
          severity: "info",
          message: `Missed video call from ${callerName}`,
        })
      );
      if (roomID && typeof window !== "undefined") {
        setTimeout(() => {
          dispatch(FetchCallLogs());
          window.dispatchEvent(
            new CustomEvent("call_history_updated", {
              detail: { call_id: roomID, callType: "video", remoteUserID },
            })
          );
        }, 450);
      }
      if (typeof handleClose === "function") {
        handleClose();
      }
    };

    socket?.on("video_call_denied", handleRemoteCancel);
    socket?.on("video_call_missed", handleRemoteCancel);
    socket?.on("webrtc_call_ended", handleRemoteCancel);

    return () => {
      // Stop web ringtone on unmount/re-render without cancelling native Android notification
      stopWebRingtoneAudio();
      socket?.off("video_call_denied", handleRemoteCancel);
      socket?.off("video_call_missed", handleRemoteCancel);
      socket?.off("webrtc_call_ended", handleRemoteCancel);
    };
  }, [open, call_details, roomID, remoteUserID, callerName, dispatch, handleClose]);

const pulseRing = keyframes`
  0% {
    transform: scale(0.95);
    box-shadow: 0 0 0 0 rgba(37, 211, 102, 0.55);
  }
  70% {
    transform: scale(1);
    box-shadow: 0 0 0 18px rgba(37, 211, 102, 0);
  }
  100% {
    transform: scale(0.95);
    box-shadow: 0 0 0 0 rgba(37, 211, 102, 0);
  }
`;

  const handleAccept = () => {
    stopIncomingCallRingtone(true);
    if (!roomID || !remoteUserID) {
      dispatch(ResetVideoCallQueue());
    if (roomID && typeof window !== "undefined") {
      setTimeout(() => {
        dispatch(FetchCallLogs());
        window.dispatchEvent(
          new CustomEvent("call_history_updated", {
            detail: { call_id: roomID, callType: "video", remoteUserID },
          })
        );
      }, 450);
    }
      if (typeof handleClose === "function") {
        handleClose();
      }
      return;
    }
    if (socket && !socket.connected) {
      socket.connect();
    }
    socket?.emit("video_call_accepted", {
      ...call_details,
      roomID,
      call_id: roomID,
      streamID: remoteUserID,
      to: remoteUserID,
      userID: myUserID,
    });
    dispatch(UpdateVideoCallDialog({ state: true }));
    if (typeof handleClose === "function") {
      handleClose();
    }
  };

  const handleDeny = (event, reason) => {
    if (reason && (reason === "backdropClick" || reason === "escapeKeyDown")) {
      return;
    }
    stopIncomingCallRingtone(true);
    if (roomID) {
      if (socket && !socket.connected) {
        socket.connect();
      }
      socket?.emit("video_call_denied", {
        ...call_details,
        roomID,
        call_id: roomID,
        streamID: remoteUserID,
        to: remoteUserID,
        userID: myUserID,
      });
    }
    dispatch(ResetVideoCallQueue());
    if (roomID && typeof window !== "undefined") {
      setTimeout(() => {
        dispatch(FetchCallLogs());
        window.dispatchEvent(
          new CustomEvent("call_history_updated", {
            detail: { call_id: roomID, callType: "video", remoteUserID },
          })
        );
      }, 450);
    }
    if (typeof handleClose === "function") {
      handleClose();
    }
  };

  const handleDenyRef = useRef(handleDeny);
  handleDenyRef.current = handleDeny;

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    if (!Array.isArray(window.__backHandlers)) {
      window.__backHandlers = [];
    }
    const onBack = () => {
      handleDenyRef.current?.();
      return true;
    };
    window.__backHandlers.push(onBack);
    return () => {
      if (Array.isArray(window.__backHandlers)) {
        window.__backHandlers = window.__backHandlers.filter((fn) => fn !== onBack);
      }
    };
  }, [open]);

  return (
    <Dialog
      open={Boolean(open && call_details && roomID)}
      TransitionComponent={Transition}
      keepMounted
      onClose={handleDeny}
      aria-describedby="alert-dialog-slide-description"
      sx={{
        "& .MuiDialog-paper": {
          m: { xs: 1.5, sm: 2 },
          minWidth: { xs: 290, sm: 340 },
          borderRadius: 3,
          background: "linear-gradient(180deg, #111b21 0%, #0b141a 100%)",
          color: "#e9edef",
          border: "1px solid rgba(255,255,255,0.08)",
          boxShadow: "0 20px 50px rgba(0,0,0,0.55)",
        },
      }}
    >
      <DialogContent sx={{ pt: 3.5, pb: 2 }}>
        <Stack direction="column" alignItems="center" spacing={2.2}>
          <Stack direction="row" alignItems="center" spacing={0.8}>
            <VideoCamera size={17} color="#25d366" weight="fill" />
            <Typography
              variant="caption"
              sx={{
                color: "#25d366",
                fontWeight: 600,
                letterSpacing: 0.6,
                textTransform: "uppercase",
              }}
            >
              Incoming Video Call
            </Typography>
          </Stack>

          <Box
            sx={{
              p: 0.5,
              borderRadius: "50%",
              animation: `${pulseRing} 1.8s infinite`,
            }}
          >
            <Avatar
              sx={{
                height: { xs: 88, sm: 104 },
                width: { xs: 88, sm: 104 },
                border: "3px solid #25d366",
                bgcolor: "#202c33",
                color: "#fff",
                fontSize: 32,
              }}
              src={getAvatarUrl(caller?.avatar, callerName)}
              imgProps={{
                onError: (e) => {
                  e.currentTarget.src = DEFAULT_USER_AVATAR;
                },
              }}
            >
              {(callerName || "C")[0]}
            </Avatar>
          </Box>

          <Stack alignItems="center" spacing={0.4}>
            <Typography variant="h6" fontWeight={700} textAlign="center" color="#fff">
              {callerName}
            </Typography>
            <Typography variant="body2" sx={{ color: "#8696a0" }} textAlign="center">
              Trackon video call...
            </Typography>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ justifyContent: "center", pb: 3, pt: 1, gap: 3 }}>
        <Button
          onClick={handleDeny}
          variant="contained"
          color="error"
          startIcon={<PhoneDisconnect size={20} weight="fill" />}
          sx={{
            borderRadius: 999,
            px: 2.5,
            py: 1.1,
            fontWeight: 600,
            textTransform: "none",
          }}
        >
          Decline
        </Button>
        <Button
          onClick={handleAccept}
          variant="contained"
          startIcon={<VideoCamera size={20} weight="fill" />}
          sx={{
            borderRadius: 999,
            px: 2.8,
            py: 1.1,
            fontWeight: 600,
            textTransform: "none",
            bgcolor: "#25d366",
            color: "#0b141a",
            "&:hover": { bgcolor: "#1ebe57" },
          }}
        >
          Answer
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default CallNotification;