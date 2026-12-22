import React, { useState, useEffect, useCallback } from "react";
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  Stack,
  Typography,
  Box,
  Slide,
  useTheme,
  alpha,
  IconButton,
  Chip,
  CircularProgress,
  Alert,
} from "@mui/material";
import {
  BellRinging,
  SpeakerHigh,
  VideoCamera,
  Microphone,
  ImageSquare,
  PhoneCall,
  BatteryCharging,
  X,
  CheckCircle,
  ShieldCheck,
} from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { showSnackbar } from "../redux/slices/app";
import {
  getAllPermissionsStatus,
  hasAnyPendingPermission,
  isAndroidNativeApp,
  openNativeAppSettings,
  requestAllAppPermissions,
  requestBatteryOptimizationPermission,
  requestCameraPermission,
  requestFullScreenIntentPermission,
  requestMediaPermission,
  requestMicrophonePermission,
  requestSoundPermission,
} from "../utils/permissions";
import { requestNotificationPermission } from "../utils/notification";

const Transition = React.forwardRef(function Transition(props, ref) {
  return <Slide direction="up" ref={ref} {...props} />;
});

export default function FirstTimeNotificationDialog() {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { isLoggedIn, user_id } = useSelector((state) => state.auth);

  const [open, setOpen] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [statuses, setStatuses] = useState({
    camera: "prompt",
    microphone: "prompt",
    sound: "prompt",
    notifications: "prompt",
    media: "prompt",
    fullScreenIntent: "unsupported",
    batteryOptimization: "unsupported",
  });

  const refreshStatuses = useCallback(async () => {
    const next = await getAllPermissionsStatus();
    setStatuses(next);
    return next;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !isLoggedIn) return;

    let cancelled = false;
    let timer = null;

    const evaluateOpen = async () => {
      const current = await refreshStatuses();
      if (cancelled) return;

      const justRegistered =
        window.localStorage.getItem("first_time_signup") === "true";
      const showOnLogin =
        window.localStorage.getItem("show_permissions_popup") === "true";
      const alreadyDecided =
        window.localStorage.getItem("permissions_prompt_decided") === "true" ||
        window.localStorage.getItem("notification_prompt_decided") === "true";
      const needsPermission = hasAnyPendingPermission(current);

      if (justRegistered || (showOnLogin && needsPermission) || (!alreadyDecided && needsPermission)) {
        timer = setTimeout(() => {
          if (!cancelled) {
            setOpen(true);
          }
        }, 500);
      } else if (showOnLogin) {
        window.localStorage.removeItem("show_permissions_popup");
      }
    };

    evaluateOpen();

    const handleNativePermUpdated = () => {
      refreshStatuses();
    };
    const handleOpenDialogManually = () => {
      refreshStatuses();
      setOpen(true);
    };

    window.addEventListener("native_permissions_updated", handleNativePermUpdated);
    window.addEventListener("open_app_permissions_dialog", handleOpenDialogManually);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("native_permissions_updated", handleNativePermUpdated);
      window.removeEventListener("open_app_permissions_dialog", handleOpenDialogManually);
    };
  }, [isLoggedIn, user_id, refreshStatuses]);

  const markFlagsHandled = () => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem("permissions_prompt_decided", "true");
    window.localStorage.setItem("notification_prompt_decided", "true");
    window.localStorage.removeItem("first_time_signup");
    window.localStorage.removeItem("show_permissions_popup");
  };

  const handleAllowAll = async () => {
    setRequesting(true);
    try {
      markFlagsHandled();
      const updated = await requestAllAppPermissions();
      setStatuses(updated);

      const allOk = !hasAnyPendingPermission(updated);
      dispatch(
        showSnackbar({
          severity: allOk ? "success" : "info",
          message: allOk
            ? "All permissions enabled! Camera, mic, sounds & alerts are ready."
            : "Permissions updated! You can allow any remaining ones anytime.",
        })
      );

      if (allOk) {
        setOpen(false);
      }
    } catch (e) {
      console.error("handleAllowAll error:", e);
    } finally {
      setRequesting(false);
    }
  };

  const handleRequestSingle = async (key) => {
    setRequesting(true);
    try {
      if (key === "camera") {
        await requestCameraPermission();
      } else if (key === "microphone") {
        await requestMicrophonePermission();
      } else if (key === "sound") {
        requestSoundPermission();
      } else if (key === "notifications") {
        await requestNotificationPermission();
      } else if (key === "media") {
        requestMediaPermission();
      } else if (key === "fullScreenIntent") {
        await requestFullScreenIntentPermission();
      } else if (key === "batteryOptimization") {
        await requestBatteryOptimizationPermission();
      }
      await refreshStatuses();
    } finally {
      setRequesting(false);
    }
  };

  const handleDismiss = () => {
    markFlagsHandled();
    setOpen(false);
  };

  if (!open) return null;

  const isLight = theme.palette.mode === "light";
  const allGranted = !hasAnyPendingPermission(statuses);
  const anyDenied = Object.values(statuses).some((v) => v === "denied");

  const permissionItems = [
    {
      key: "camera",
      title: "Camera",
      subtitle: "Video calls, taking photos, status & QR linking",
      icon: <VideoCamera size={20} weight="duotone" />,
      color: "#3B82F6",
      status: statuses.camera,
    },
    {
      key: "microphone",
      title: "Microphone",
      subtitle: "Voice calls, video audio & voice messages",
      icon: <Microphone size={20} weight="duotone" />,
      color: "#EF4444",
      status: statuses.microphone,
    },
    {
      key: "sound",
      title: "Sounds & Ringtones",
      subtitle: "Incoming call ringtones & message chime alerts",
      icon: <SpeakerHigh size={20} weight="duotone" />,
      color: "#00A884",
      status: statuses.sound,
    },
    {
      key: "notifications",
      title: "Notifications",
      subtitle: "Instant message & call alerts on your screen",
      icon: <BellRinging size={20} weight="duotone" />,
      color: "#F59E0B",
      status: statuses.notifications,
    },
    {
      key: "media",
      title: "Photos, Videos & Files",
      subtitle: "Share media, documents & save downloads",
      icon: <ImageSquare size={20} weight="duotone" />,
      color: "#8B5CF6",
      status: statuses.media,
    },
    ...(isAndroidNativeApp()
      ? [
          {
            key: "fullScreenIntent",
            title: "Lock-Screen Call Popups",
            subtitle: "Show incoming call screen when phone is locked",
            icon: <PhoneCall size={20} weight="duotone" />,
            color: "#10B981",
            status: statuses.fullScreenIntent,
          },
          {
            key: "batteryOptimization",
            title: "Unrestricted Background Alerts",
            subtitle: "Keep calls and messages arriving reliably in background",
            icon: <BatteryCharging size={20} weight="duotone" />,
            color: "#06B6D4",
            status: statuses.batteryOptimization,
          },
        ]
      : []),
  ];

  const renderStatusBadge = (item) => {
    if (item.status === "granted") {
      return (
        <Chip
          size="small"
          icon={<CheckCircle size={14} weight="fill" />}
          label="Allowed"
          sx={{
            height: 24,
            fontSize: "0.7rem",
            fontWeight: 700,
            bgcolor: alpha("#00A884", 0.14),
            color: "#00A884",
            "& .MuiChip-icon": { color: "#00A884" },
          }}
        />
      );
    }
    if (item.status === "unavailable") {
      return (
        <Chip
          size="small"
          label="No Device"
          sx={{ height: 24, fontSize: "0.7rem", fontWeight: 600 }}
        />
      );
    }
    if (item.status === "unsupported") {
      return (
        <Chip
          size="small"
          label="N/A"
          sx={{ height: 24, fontSize: "0.7rem", fontWeight: 600 }}
        />
      );
    }
    return (
      <Button
        size="small"
        variant={item.status === "denied" ? "outlined" : "contained"}
        color={item.status === "denied" ? "error" : "primary"}
        disabled={requesting}
        onClick={() => handleRequestSingle(item.key)}
        sx={{
          minWidth: 64,
          height: 26,
          px: 1.2,
          fontSize: "0.7rem",
          fontWeight: 700,
          textTransform: "none",
          borderRadius: 1.5,
        }}
      >
        {item.status === "denied" ? "Retry" : "Allow"}
      </Button>
    );
  };

  return (
    <Dialog
      open={open}
      TransitionComponent={Transition}
      keepMounted
      onClose={handleDismiss}
      maxWidth="xs"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 3.5,
          p: { xs: 2.25, sm: 2.75 },
          position: "relative",
          overflow: "hidden",
          maxHeight: "90vh",
          boxShadow: "0 16px 48px rgba(0, 0, 0, 0.28)",
          background: isLight
            ? "linear-gradient(180deg, #FFFFFF 0%, #F8FAFF 100%)"
            : "linear-gradient(180deg, #212B36 0%, #161C24 100%)",
        },
      }}
    >
      {/* Top Close Button */}
      <IconButton
        onClick={handleDismiss}
        sx={{
          position: "absolute",
          top: 12,
          right: 12,
          color: "text.secondary",
          bgcolor: (t) => alpha(t.palette.text.primary, 0.05),
          "&:hover": {
            bgcolor: (t) => alpha(t.palette.text.primary, 0.12),
          },
        }}
        size="small"
      >
        <X size={18} />
      </IconButton>

      <DialogContent sx={{ p: 0, pt: 0.5, overflowY: "auto" }}>
        {/* Header Icon */}
        <Box
          sx={{
            width: 64,
            height: 64,
            borderRadius: "50%",
            mx: "auto",
            mb: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: `linear-gradient(135deg, ${theme.palette.primary.main} 0%, #00A884 100%)`,
            color: "#ffffff",
            boxShadow: `0 8px 24px ${alpha(theme.palette.primary.main, 0.35)}`,
          }}
        >
          <ShieldCheck size={32} weight="fill" />
        </Box>

        <Typography
          variant="h5"
          sx={{
            fontWeight: 800,
            letterSpacing: "-0.5px",
            mb: 0.75,
            textAlign: "center",
            color: "text.primary",
          }}
        >
          Allow App Permissions
        </Typography>

        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ lineHeight: 1.45, mb: 2.25, px: 0.5, textAlign: "center" }}
        >
          Enable camera, microphone, sounds, and notifications for smooth voice calls, video calls, and instant chat alerts.
        </Typography>

        {/* All Permissions List */}
        <Stack spacing={1.25} sx={{ textAlign: "left", mb: 2 }}>
          {permissionItems.map((item) => (
            <Stack
              key={item.key}
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              spacing={1.25}
              sx={{
                p: 1.15,
                borderRadius: 2,
                bgcolor: isLight
                  ? "#FFFFFF"
                  : alpha(theme.palette.background.paper, 0.65),
                border: `1px solid ${theme.palette.divider}`,
              }}
            >
              <Stack direction="row" alignItems="center" spacing={1.25} sx={{ minWidth: 0, flex: 1 }}>
                <Box
                  sx={{
                    width: 36,
                    height: 36,
                    minWidth: 36,
                    borderRadius: 2,
                    bgcolor: alpha(item.color, 0.12),
                    color: item.color,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {item.icon}
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle2" fontWeight={700} noWrap>
                    {item.title}
                  </Typography>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: "block", lineHeight: 1.25 }}
                  >
                    {item.subtitle}
                  </Typography>
                </Box>
              </Stack>

              <Box sx={{ flexShrink: 0 }}>{renderStatusBadge(item)}</Box>
            </Stack>
          ))}
        </Stack>

        {anyDenied && (
          <Alert severity="warning" sx={{ mb: 1.75, py: 0.5, fontSize: "0.78rem" }}>
            Some permissions are blocked by your device/browser.{" "}
            {isAndroidNativeApp() ? (
              <Button
                size="small"
                color="inherit"
                onClick={openNativeAppSettings}
                sx={{ textTransform: "none", fontWeight: 700, p: 0, ml: 0.5, minWidth: 0 }}
              >
                Open App Settings
              </Button>
            ) : (
              "Click the lock/site-settings icon in your browser bar to allow them."
            )}
          </Alert>
        )}
      </DialogContent>

      <DialogActions sx={{ p: 0, pt: 0.5, flexDirection: "column", gap: 0.75 }}>
        <Button
          fullWidth
          variant="contained"
          size="large"
          disabled={requesting}
          startIcon={
            requesting ? (
              <CircularProgress size={18} color="inherit" />
            ) : (
              <CheckCircle size={20} weight="bold" />
            )
          }
          onClick={allGranted ? handleDismiss : handleAllowAll}
          sx={{
            py: 1.3,
            borderRadius: 2.5,
            fontWeight: 700,
            fontSize: "0.95rem",
            textTransform: "none",
            background: `linear-gradient(135deg, ${theme.palette.primary.main} 0%, #00A884 100%)`,
            boxShadow: `0 6px 18px ${alpha(theme.palette.primary.main, 0.35)}`,
            "&:hover": {
              background: `linear-gradient(135deg, ${theme.palette.primary.dark} 0%, #008f6f 100%)`,
            },
          }}
        >
          {requesting
            ? "Requesting Permissions..."
            : allGranted
            ? "All Set — Continue"
            : "Allow All Permissions"}
        </Button>

        {!allGranted && (
          <Button
            fullWidth
            variant="text"
            size="medium"
            disabled={requesting}
            onClick={handleDismiss}
            sx={{
              color: "text.secondary",
              textTransform: "none",
              fontWeight: 600,
              "&:hover": {
                bgcolor: (t) => alpha(t.palette.text.primary, 0.05),
              },
            }}
          >
            Maybe Later
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
