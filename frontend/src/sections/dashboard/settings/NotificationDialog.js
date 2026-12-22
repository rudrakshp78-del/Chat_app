import React, { useState, useEffect, useCallback } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Stack,
  Typography,
  Switch,
  IconButton,
  Divider,
  Box,
  Alert,
  Chip,
} from "@mui/material";
import { Bell, BellRinging, SpeakerHigh, X, CheckCircle } from "phosphor-react";
import {
  getNotificationPermission,
  requestNotificationPermission,
  playNotificationChime,
  showOutsideNotification,
  openNotificationSettings,
} from "../../../utils/notification";
import {
  isAndroidNativeApp,
  requestBatteryOptimizationPermission,
  requestFullScreenIntentPermission,
} from "../../../utils/permissions";

const NotificationDialog = ({ open, handleClose }) => {
  const [permission, setPermission] = useState(getNotificationPermission());
  const [fullScreenGranted, setFullScreenGranted] = useState(true);
  const [batteryOptGranted, setBatteryOptGranted] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(
    () => window.localStorage.getItem("chat_sound_enabled") !== "false"
  );
  const [testSent, setTestSent] = useState(false);

  const isNativeAndroid = isAndroidNativeApp();

  const syncNativeStates = useCallback(() => {
    setPermission(getNotificationPermission());
    if (isAndroidNativeApp()) {
      try {
        const raw = window.AndroidNotificationBridge?.getPermissionsStatus?.();
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw || {};
        setFullScreenGranted(parsed.fullScreenIntent !== false);
        setBatteryOptGranted(Boolean(parsed.batteryOptimization));
      } catch {
        // ignore parse issues
      }
    }
  }, []);

  useEffect(() => {
    if (open) {
      syncNativeStates();
    }
    const handleNativeUpdate = () => syncNativeStates();
    window.addEventListener("native_permissions_updated", handleNativeUpdate);
    return () => {
      window.removeEventListener("native_permissions_updated", handleNativeUpdate);
    };
  }, [open, syncNativeStates]);

  const handleToggleSound = (e) => {
    const val = e.target.checked;
    setSoundEnabled(val);
    window.localStorage.setItem("chat_sound_enabled", val ? "true" : "false");
    if (val) {
      playNotificationChime();
    }
  };

  const handleEnablePermission = async () => {
    await requestNotificationPermission();
    syncNativeStates();
  };

  const handleSendTestNotification = async () => {
    setTestSent(true);
    await showOutsideNotification({
      title: "Trackon 🔔🎵",
      body: "Incoming message notifications on your notification bar with sound are working!",
      icon: "/logo192.png",
    });
    setTimeout(() => setTestSent(false), 3000);
  };

  const isGranted = permission === "granted";
  const isDenied = permission === "denied";

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="xs">
      <DialogTitle
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          pb: 1,
        }}
      >
        <Stack direction="row" alignItems="center" spacing={1}>
          <Bell size={22} weight="bold" />
          <Typography variant="h6" fontWeight="bold">
            Notification Settings
          </Typography>
        </Stack>
        <IconButton size="small" onClick={handleClose}>
          <X size={20} />
        </IconButton>
      </DialogTitle>

      <Divider />

      <DialogContent sx={{ py: 2.5 }}>
        <Stack spacing={2.5}>
          {/* Permission Status */}
          <Box
            sx={{
              p: 2,
              borderRadius: 2,
              bgcolor: isGranted
                ? "rgba(37, 211, 102, 0.1)"
                : isDenied
                ? "rgba(239, 68, 68, 0.1)"
                : "rgba(245, 158, 11, 0.1)",
              border: isGranted
                ? "1px solid rgba(37, 211, 102, 0.3)"
                : isDenied
                ? "1px solid rgba(239, 68, 68, 0.3)"
                : "1px solid rgba(245, 158, 11, 0.3)",
            }}
          >
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Stack spacing={0.25}>
                <Typography variant="subtitle2" fontWeight="bold">
                  Notification Bar & System Alerts
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {isGranted
                    ? "Allowed • Alerts show on status bar with sound"
                    : isDenied
                    ? "Blocked by system settings"
                    : "Not yet enabled"}
                </Typography>
              </Stack>

              {!isGranted && !isDenied && (
                <Button
                  size="small"
                  variant="contained"
                  onClick={handleEnablePermission}
                  sx={{
                    bgcolor: "#25D366",
                    "&:hover": { bgcolor: "#1ebd58" },
                    color: "#fff",
                    fontWeight: "bold",
                  }}
                >
                  Enable
                </Button>
              )}
            </Stack>

            {isDenied && (
              <Box sx={{ mt: 1.5 }}>
                <Alert severity="warning" sx={{ py: 0.5, fontSize: "0.8rem", mb: 1 }}>
                  Notifications are blocked in system settings.
                </Alert>
                {typeof window !== "undefined" && window.AndroidNotificationBridge?.openNotificationSettings && (
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    fullWidth
                    onClick={() => openNotificationSettings()}
                    sx={{ textTransform: "none", fontWeight: 700 }}
                  >
                    Open Android Notification Settings
                  </Button>
                )}
              </Box>
            )}
          </Box>

          {/* Sound Toggle */}
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Stack direction="row" alignItems="center" spacing={1.5}>
              <SpeakerHigh size={22} />
              <Stack spacing={0}>
                <Typography variant="subtitle2">Message Chime Sound</Typography>
                <Typography variant="caption" color="text.secondary">
                  Play Trackon tone when receiving messages
                </Typography>
              </Stack>
            </Stack>
            <Switch checked={soundEnabled} onChange={handleToggleSound} />
          </Stack>

          {isNativeAndroid && !fullScreenGranted && (
            <Box sx={{ p: 1.5, borderRadius: 1.5, bgcolor: "rgba(245, 158, 11, 0.12)", border: "1px solid rgba(245, 158, 11, 0.3)" }}>
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Stack spacing={0.3} sx={{ pr: 1 }}>
                  <Typography variant="subtitle2" fontSize="0.85rem">Lock-Screen Call Popups</Typography>
                  <Typography variant="caption" color="text.secondary" fontSize="0.75rem">
                    Show full-screen incoming calls when phone is locked
                  </Typography>
                </Stack>
                <Button
                  size="small"
                  variant="contained"
                  color="warning"
                  onClick={async () => {
                    await requestFullScreenIntentPermission();
                    syncNativeStates();
                  }}
                  sx={{ textTransform: "none", fontSize: "0.75rem", fontWeight: 700, whiteSpace: "nowrap" }}
                >
                  Allow
                </Button>
              </Stack>
            </Box>
          )}

          {typeof window !== "undefined" &&
            (window.AndroidNotificationBridge?.requestBatteryOptimizationExemption ||
              window.AndroidNotificationBridge?.requestSinglePermission) && (
            <Box sx={{ p: 1.5, borderRadius: 1.5, bgcolor: "action.hover" }}>
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Stack spacing={0.3} sx={{ pr: 1 }}>
                  <Typography variant="subtitle2" fontSize="0.85rem">Background Message Delivery</Typography>
                  <Typography variant="caption" color="text.secondary" fontSize="0.75rem">
                    Ensure notifications arrive immediately when minimized
                  </Typography>
                </Stack>
                {batteryOptGranted ? (
                  <Chip
                    size="small"
                    icon={<CheckCircle size={14} weight="fill" />}
                    label="Allowed"
                    color="success"
                    variant="outlined"
                    sx={{ fontWeight: 700, fontSize: "0.72rem" }}
                  />
                ) : (
                  <Button
                    size="small"
                    variant="contained"
                    onClick={async () => {
                      await requestBatteryOptimizationPermission();
                      syncNativeStates();
                    }}
                    sx={{ textTransform: "none", fontSize: "0.75rem", fontWeight: 700, whiteSpace: "nowrap" }}
                  >
                    Allow
                  </Button>
                )}
              </Stack>
            </Box>
          )}

          <Divider />

          {/* Test Notification Button */}
          <Stack spacing={1}>
            <Button
              variant="outlined"
              fullWidth
              startIcon={<BellRinging size={18} />}
              onClick={handleSendTestNotification}
              disabled={testSent}
            >
              {testSent ? "Test Notification Sent!" : "Send Test Notification"}
            </Button>
            <Typography variant="caption" color="text.secondary" textAlign="center">
              Click this button, then switch tabs or minimize to see the alert!
            </Typography>
          </Stack>
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={handleClose} variant="contained" fullWidth>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default NotificationDialog;
