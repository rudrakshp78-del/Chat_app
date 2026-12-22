import React, { useState, useEffect } from "react";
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
  TextField,
  Chip,
  Paper,
  FormControl,
  Select,
  MenuItem,
  useTheme,
} from "@mui/material";
import {
  ShieldCheck,
  Key,
  DeviceMobile,
  Lock,
  X,
  SignOut,
  CheckCircle,
} from "phosphor-react";
import { useDispatch } from "react-redux";
import { showSnackbar } from "../../../redux/slices/app";
import { updateToken } from "../../../redux/slices/auth";
import { featuresApi } from "../../../utils/featuresApi";
import { ensureLocalKeyPair } from "../../../utils/e2eeCrypto";
import { updateSocketToken } from "../../../socket";

const DEFAULT_SECURITY = {
  securityNotifications: true,
  twoStepEnabled: false,
  twoStepPin: "",
  appLockTimeout: "15 minutes",
};

function detectCurrentDeviceLabel() {
  if (typeof navigator === "undefined") return "Web Browser (Current Device)";
  const ua = navigator.userAgent || "";
  let os = "Device";
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua)) browser = "Safari";

  return `${os} • ${browser} (Current Device)`;
}

const SecurityDialog = ({ open, handleClose }) => {
  const theme = useTheme();
  const dispatch = useDispatch();

  const [security, setSecurity] = useState(() => {
    try {
      const saved = localStorage.getItem("Trackon_security_settings");
      return saved ? { ...DEFAULT_SECURITY, ...JSON.parse(saved) } : DEFAULT_SECURITY;
    } catch {
      return DEFAULT_SECURITY;
    }
  });

  const [pinInput, setPinInput] = useState("");
  const [currentPinInput, setCurrentPinInput] = useState("");
  const [showPinSetup, setShowPinSetup] = useState(false);

  // Sync authoritative security status from server when dialog opens
  useEffect(() => {
    if (!open) return;
    featuresApi
      .getSecurity()
      .then((res) => {
        const srv = res?.data?.data;
        if (srv && typeof srv === "object") {
          persistSecurity({
            ...security,
            twoStepEnabled: Boolean(srv.twoStepEnabled),
            appLockTimeout: srv.appLockTimeout || security.appLockTimeout,
            securityNotifications: srv.securityNotifications !== false,
            twoStepPin: "",
          });
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const persistSecurity = (updated) => {
    setSecurity(updated);
    localStorage.setItem("Trackon_security_settings", JSON.stringify(updated));
  };

  const handleToggle = (field) => {
    const updated = { ...security, [field]: !security[field] };
    persistSecurity(updated);
  };

  const handleTimeoutChange = (value) => {
    const updated = { ...security, appLockTimeout: value };
    persistSecurity(updated);
    dispatch(
      showSnackbar({
        severity: "info",
        message: `App lock timeout set to ${value}`,
      })
    );
  };

  const handleSavePin = async () => {
    if (pinInput.length !== 6 || !/^\d+$/.test(pinInput)) {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Please enter a valid 6-digit numeric PIN",
        })
      );
      return;
    }

    try {
      await featuresApi.setTwoStepPin(pinInput, security.twoStepEnabled ? currentPinInput : undefined);
      const updated = {
        ...security,
        twoStepEnabled: true,
        twoStepPin: "", // Stored hashed on server, never plaintext locally!
      };
      persistSecurity(updated);
      setShowPinSetup(false);
      setPinInput("");
      setCurrentPinInput("");
      dispatch(
        showSnackbar({
          severity: "success",
          message: "Two-step verification PIN hashed & enabled on server!",
        })
      );
    } catch (err) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: err?.message || "Failed to save PIN on server",
        })
      );
    }
  };

  const handleDisablePin = async () => {
    const verification = window.prompt(
      "Enter your current 6-digit PIN (or your account password) to disable Two-Step Verification:"
    );
    if (!verification) return;
    const isPin = /^\d{6}$/.test(verification.trim());
    try {
      await featuresApi.disableTwoStepPin(
        isPin ? { currentPin: verification.trim() } : { password: verification }
      );
      const updated = {
        ...security,
        twoStepEnabled: false,
        twoStepPin: "",
      };
      persistSecurity(updated);
      setShowPinSetup(false);
      dispatch(
        showSnackbar({
          severity: "info",
          message: "Two-step verification disabled",
        })
      );
    } catch (err) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: err?.message || "Incorrect PIN or password. Two-step verification remains enabled.",
        })
      );
    }
  };

  const handleLogoutOtherSessions = async () => {
    try {
      const uid = window.localStorage.getItem("user_id");
      const res = await featuresApi.revokeOtherSessions(detectCurrentDeviceLabel());
      if (res.data?.token) {
        dispatch(updateToken({ token: res.data.token }));
        updateSocketToken(res.data.token);
      }
      if (uid) {
        const pair = await ensureLocalKeyPair(uid);
        if (pair?.publicKeyJwk) {
          await featuresApi.publishPublicKey(pair.publicKeyJwk).catch(() => {});
        }
      }
      dispatch(
        showSnackbar({
          severity: "success",
          message: "Signed out all other devices & rotated session token!",
        })
      );
    } catch (err) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: err?.message || "Could not revoke other sessions",
        })
      );
    }
  };

  const deviceLabel = React.useMemo(() => detectCurrentDeviceLabel(), []);

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="sm">
      <DialogTitle
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          pb: 1.5,
        }}
      >
        <Stack direction="row" alignItems="center" spacing={1.5}>
          <Box
            sx={{
              p: 0.8,
              borderRadius: 1.5,
              bgcolor: "rgba(0, 168, 132, 0.12)",
              color: "#00A884",
              display: "flex",
            }}
          >
            <ShieldCheck size={22} weight="bold" />
          </Box>
          <Stack spacing={0}>
            <Typography variant="h6" fontWeight={700}>
              Security & Encryption
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Transport security, two-step PIN, and session controls
            </Typography>
          </Stack>
        </Stack>
        <IconButton size="small" onClick={handleClose}>
          <X size={20} />
        </IconButton>
      </DialogTitle>

      <Divider />

      <DialogContent sx={{ py: 2.5 }}>
        <Stack spacing={3}>
          {/* Encryption Banner */}
          <Paper
            variant="outlined"
            sx={{
              p: 2,
              borderRadius: 2.5,
              bgcolor:
                theme.palette.mode === "light"
                  ? "rgba(0, 168, 132, 0.06)"
                  : "rgba(0, 168, 132, 0.12)",
              borderColor: "rgba(0, 168, 132, 0.3)",
            }}
          >
            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  bgcolor: "#00A884",
                  color: "#fff",
                  p: 1,
                  borderRadius: "50%",
                  display: "flex",
                }}
              >
                <Lock size={20} weight="bold" />
              </Box>
              <Stack spacing={0.75}>
                <Typography
                  variant="subtitle2"
                  fontWeight={700}
                  color="#00A884"
                >
                  Transport Encrypted (HTTPS / WSS)
                </Typography>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ fontSize: "0.85rem" }}
                >
                  Traffic between your device and Track-Chat servers is
                  encrypted in transit via TLS (HTTPS/WSS). Optional client-side
                  ECDH P-256 key verification is available inside chats; server
                  history sync and search are not fully zero-knowledge E2EE.
                </Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ pt: 0.5 }}>
                  <Chip
                    size="small"
                    icon={<CheckCircle size={14} />}
                    label="JWT Auth Protected"
                    color="success"
                    variant="outlined"
                  />
                  <Chip
                    size="small"
                    icon={<CheckCircle size={14} />}
                    label="Bcrypt Password & OTP Hashing"
                    color="success"
                    variant="outlined"
                  />
                </Stack>
              </Stack>
            </Stack>
          </Paper>

          {/* Show Security Notifications */}
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Stack spacing={0.25} sx={{ pr: 2 }}>
              <Typography variant="subtitle2" fontWeight={600}>
                Show Security Notifications
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Get notified when your security code changes for a contact's
                phone in an end-to-end encrypted chat.
              </Typography>
            </Stack>
            <Switch
              checked={security.securityNotifications}
              onChange={() => handleToggle("securityNotifications")}
            />
          </Stack>

          <Divider />

          {/* Two-Step Verification */}
          <Box>
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
            >
              <Stack spacing={0.25}>
                <Stack direction="row" alignItems="center" spacing={1}>
                  <Key size={18} />
                  <Typography variant="subtitle2" fontWeight={600}>
                    Two-Step Verification
                  </Typography>
                  <Chip
                    size="small"
                    label={security.twoStepEnabled ? "Enabled" : "Disabled"}
                    color={security.twoStepEnabled ? "success" : "default"}
                    sx={{ height: 20, fontSize: "0.7rem", fontWeight: 600 }}
                  />
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  For added security, enable a 6-digit PIN for your account.
                </Typography>
              </Stack>

              {security.twoStepEnabled ? (
                <Stack direction="row" spacing={1}>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() => setShowPinSetup(true)}
                    sx={{ textTransform: "none", borderRadius: 1.5 }}
                  >
                    Change PIN
                  </Button>
                  <Button
                    size="small"
                    color="error"
                    variant="outlined"
                    onClick={handleDisablePin}
                    sx={{ textTransform: "none", borderRadius: 1.5 }}
                  >
                    Turn Off
                  </Button>
                </Stack>
              ) : (
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => setShowPinSetup(true)}
                  sx={{ textTransform: "none", borderRadius: 1.5 }}
                >
                  Enable PIN
                </Button>
              )}
            </Stack>

            {/* PIN Setup Input */}
            {showPinSetup && (
              <Box
                sx={{
                  mt: 2,
                  p: 2,
                  borderRadius: 2,
                  bgcolor:
                    theme.palette.mode === "light"
                      ? "#F8FAFF"
                      : "rgba(255,255,255,0.05)",
                }}
              >
                <Typography
                  variant="caption"
                  fontWeight={600}
                  display="block"
                  mb={1}
                >
                  {security.twoStepEnabled
                    ? "Enter your current PIN and a new 6-digit PIN:"
                    : "Enter a 6-Digit Security PIN:"}
                </Typography>
                <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap">
                  {security.twoStepEnabled && (
                    <TextField
                      size="small"
                      type="password"
                      label="Current PIN"
                      placeholder="••••••"
                      value={currentPinInput}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, "");
                        if (digits.length <= 6) {
                          setCurrentPinInput(digits);
                        }
                      }}
                      inputProps={{
                        maxLength: 6,
                        style: { letterSpacing: 4, textAlign: "center" },
                      }}
                      sx={{ width: 130 }}
                    />
                  )}
                  <TextField
                    size="small"
                    type="password"
                    label={security.twoStepEnabled ? "New PIN" : "6-digit PIN"}
                    placeholder="••••••"
                    value={pinInput}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, "");
                      if (digits.length <= 6) {
                        setPinInput(digits);
                      }
                    }}
                    inputProps={{
                      maxLength: 6,
                      style: { letterSpacing: 4, textAlign: "center" },
                    }}
                    sx={{ width: 130 }}
                  />
                  <Button
                    size="small"
                    variant="contained"
                    onClick={handleSavePin}
                    disabled={
                      pinInput.length !== 6 ||
                      (security.twoStepEnabled && currentPinInput.length !== 6)
                    }
                  >
                    Save PIN
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setShowPinSetup(false);
                      setPinInput("");
                      setCurrentPinInput("");
                    }}
                  >
                    Cancel
                  </Button>
                </Stack>
              </Box>
            )}

            {/* App Lock Timeout */}
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              sx={{ mt: 2 }}
            >
              <Stack spacing={0.25}>
                <Typography variant="subtitle2">Auto-Lock Timeout</Typography>
                <Typography variant="caption" color="text.secondary">
                  Inactivity duration before requiring PIN verification
                </Typography>
              </Stack>
              <FormControl size="small" sx={{ minWidth: 140 }}>
                <Select
                  value={security.appLockTimeout || "15 minutes"}
                  onChange={(e) => handleTimeoutChange(e.target.value)}
                >
                  <MenuItem value="Immediately">Immediately</MenuItem>
                  <MenuItem value="1 minute">1 minute</MenuItem>
                  <MenuItem value="15 minutes">15 minutes</MenuItem>
                  <MenuItem value="1 hour">1 hour</MenuItem>
                </Select>
              </FormControl>
            </Stack>
          </Box>

          <Divider />

          {/* Active Devices & Web Sessions */}
          <Box>
            <Typography
              variant="overline"
              color="primary.main"
              fontWeight={700}
              letterSpacing={1.2}
            >
              Active Web Sessions
            </Typography>

            <Paper
              variant="outlined"
              sx={{
                p: 2,
                mt: 1,
                borderRadius: 2,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Stack direction="row" spacing={1.5} alignItems="center">
                <Box
                  sx={{
                    p: 1,
                    borderRadius: 1.5,
                    bgcolor: "rgba(0, 168, 132, 0.1)",
                    color: "#00A884",
                  }}
                >
                  <DeviceMobile size={22} />
                </Box>
                <Stack spacing={0.25}>
                  <Typography variant="subtitle2">{deviceLabel}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    Active now • Encrypted connection
                  </Typography>
                </Stack>
              </Stack>
              <Chip
                size="small"
                label="This Device"
                color="primary"
                variant="outlined"
              />
            </Paper>

            <Button
              variant="text"
              color="error"
              size="small"
              startIcon={<SignOut size={16} />}
              onClick={handleLogoutOtherSessions}
              sx={{ mt: 1.5, textTransform: "none" }}
            >
              Log out from all other devices
            </Button>
          </Box>
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={handleClose} variant="contained">
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default SecurityDialog;
