import React, { useState, useEffect, useRef } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Stack,
  Typography,
  IconButton,
  Divider,
  Box,
  TextField,
  Paper,
  CircularProgress,
  useTheme,
  alpha,
  Alert,
} from "@mui/material";
import {
  Laptop,
  Desktop,
  QrCode,
  X,
  SignOut,
  ShieldCheck,
  CheckCircle,
  ArrowsClockwise,
  Camera,
  Keyboard,
} from "phosphor-react";
import { useDispatch } from "react-redux";
import { showSnackbar } from "../../../redux/slices/app";
import axios from "../../../utils/axios";
import { Html5Qrcode } from "html5-qrcode";

// WhatsApp Emerald Brand Color
const WA_GREEN = "#00A884";
const WA_GREEN_DARK = "#008F6F";

const LinkedDevicesDialog = ({ open, handleClose }) => {
  const theme = useTheme();
  const dispatch = useDispatch();

  // State
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerTab, setScannerTab] = useState("camera"); // "camera" | "manual"
  const [manualCode, setManualCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [pendingDevice, setPendingDevice] = useState(null); // Device detected, waiting user confirmation
  const [authorizing, setAuthorizing] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [confirmLogoutDevice, setConfirmLogoutDevice] = useState(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const html5QrCodeRef = useRef(null);
  const scannerMountedRef = useRef(false);

  // Fetch linked devices
  const fetchLinkedDevices = async () => {
    try {
      setLoading(true);
      const res = await axios.get("/user/linked-devices");
      if (res.data?.linkedDevices) {
        setDevices(res.data.linkedDevices);
      }
    } catch (err) {
      console.error("Failed to load linked devices:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      fetchLinkedDevices();
    } else {
      stopScanner();
      setScannerOpen(false);
      setPendingDevice(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Start QR Camera Scanner
  const startScanner = async () => {
    setCameraError("");
    scannerMountedRef.current = true;

    // Small delay to ensure modal DOM is mounted
    setTimeout(async () => {
      try {
        const qrElement = document.getElementById("trackon-qr-reader");
        if (!qrElement) return;

        if (html5QrCodeRef.current) {
          try {
            await html5QrCodeRef.current.stop();
          } catch (e) {}
        }

        const html5QrCode = new Html5Qrcode("trackon-qr-reader");
        html5QrCodeRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: "environment" },
          {
            fps: 15,
            qrbox: { width: 250, height: 250 },
            aspectRatio: 1.0,
          },
          (decodedText) => {
            handleQrCodeDetected(decodedText);
          },
          (errorMessage) => {
            // normal per-frame scan failure, ignore
          }
        );
      } catch (err) {
        console.error("Camera scanner error:", err);
        setCameraError(
          "Camera access was denied or is not available. You can enter the 6-digit pairing code shown on your laptop screen instead."
        );
        setScannerTab("manual");
      }
    }, 300);
  };

  // Stop QR Camera Scanner
  const stopScanner = async () => {
    scannerMountedRef.current = false;
    if (html5QrCodeRef.current) {
      try {
        if (html5QrCodeRef.current.isScanning) {
          await html5QrCodeRef.current.stop();
        }
        await html5QrCodeRef.current.clear();
      } catch (err) {
        // ignore cleanup errors
      }
      html5QrCodeRef.current = null;
    }
  };

  // Handle QR scan detection
  const handleQrCodeDetected = async (decodedText) => {
    if (verifying || pendingDevice) return;
    try {
      let pairingId = "";
      let code = "";

      // Case 1: JSON payload {"type":"trackon_link","id":"...","code":"..."}
      try {
        const parsed = JSON.parse(decodedText);
        pairingId = parsed.id || parsed.pairingId || "";
        code = parsed.code || "";
      } catch (e) {
        // Case 2: URL or raw text format trackon://link?id=...&code=...
        const matchId = decodedText.match(/[?&]id=([a-f0-9]+)/i);
        const matchCode = decodedText.match(/[?&]code=([0-9]+)/i);
        if (matchId) pairingId = matchId[1];
        if (matchCode) code = matchCode[1];
        if (!pairingId && decodedText.length === 32) {
          pairingId = decodedText;
        }
      }

      if (!pairingId && !code) {
        dispatch(
          showSnackbar({
            severity: "warning",
            message: "Unrecognized QR code format. Please scan the QR code from Trackon Web.",
          })
        );
        return;
      }

      // Stop camera before showing confirmation
      await stopScanner();
      await verifyDevice(pairingId, code);
    } catch (err) {
      console.error("Error processing QR code:", err);
    }
  };

  // Verify pairing session details with backend
  const verifyDevice = async (pairingId, code) => {
    try {
      setVerifying(true);
      const res = await axios.post("/auth/device-pair/verify", {
        pairingId,
        code,
      });

      if (res.data?.status === "success") {
        setPendingDevice({
          pairingId: res.data.pairingId,
          code: res.data.code,
          clientInfo: res.data.clientInfo,
        });
      }
    } catch (err) {
      console.error("Verification failed:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message:
            err?.message ||
            err?.response?.data?.message ||
            "Invalid or expired QR code. Please reload the QR code on your computer.",
        })
      );
      // Restart scanner if camera tab
      if (scannerTab === "camera") {
        startScanner();
      }
    } finally {
      setVerifying(false);
    }
  };

  // Confirm and authorize the connection
  const handleAuthorize = async () => {
    if (!pendingDevice?.pairingId) return;
    try {
      setAuthorizing(true);
      const res = await axios.post("/auth/device-pair/authorize", {
        pairingId: pendingDevice.pairingId,
      });

      if (res.data?.status === "success") {
        dispatch(
          showSnackbar({
            severity: "success",
            message: "Laptop connected successfully! You are now logged in on your computer.",
          })
        );
        setPendingDevice(null);
        setScannerOpen(false);
        fetchLinkedDevices();
      }
    } catch (err) {
      console.error("Authorization failed:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message:
            err?.message ||
            err?.response?.data?.message ||
            "Failed to link device. Please try again.",
        })
      );
    } finally {
      setAuthorizing(false);
    }
  };

  // Submit manual code
  const handleManualCodeSubmit = async () => {
    const clean = manualCode.trim().replace(/\D/g, "");
    if (clean.length < 6) {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Please enter the full 6-digit code shown on your laptop screen.",
        })
      );
      return;
    }
    await verifyDevice("", clean);
  };

  // Log out a linked device
  const handleLogoutDevice = async () => {
    if (!confirmLogoutDevice?.deviceId) return;
    try {
      setLoggingOut(true);
      await axios.delete(`/user/linked-devices/${confirmLogoutDevice.deviceId}`);
      dispatch(
        showSnackbar({
          severity: "success",
          message: `Logged out of ${confirmLogoutDevice.deviceName || "device"} successfully.`,
        })
      );
      setConfirmLogoutDevice(null);
      fetchLinkedDevices();
    } catch (err) {
      console.error("Logout device failed:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message: "Failed to log out device. Please try again.",
        })
      );
    } finally {
      setLoggingOut(false);
    }
  };

  // Format timestamp nicely
  const formatDeviceTime = (dateStr) => {
    if (!dateStr) return "Active recently";
    const date = new Date(dateStr);
    const now = new Date();
    const diffHours = Math.round((now - date) / (1000 * 60 * 60));
    if (diffHours < 1) return "Active now";
    if (diffHours < 24) {
      return `Today at ${date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
    }
    return date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <>
      <Dialog
        open={open}
        onClose={handleClose}
        fullWidth
        maxWidth="sm"
        PaperProps={{
          sx: {
            borderRadius: { xs: 2, sm: 3 },
            maxHeight: "90vh",
          },
        }}
      >
        {/* Header */}
        <DialogTitle sx={{ pb: 1 }}>
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Stack direction="row" alignItems="center" spacing={1.5}>
              <Box
                sx={{
                  width: 40,
                  height: 40,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.12),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Laptop size={24} weight="duotone" />
              </Box>
              <Box>
                <Typography variant="h6" fontWeight={700}>
                  Linked Devices
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Connect your laptop, computer or web browser
                </Typography>
              </Box>
            </Stack>
            <IconButton onClick={handleClose} size="small">
              <X size={20} />
            </IconButton>
          </Stack>
        </DialogTitle>

        <Divider />

        <DialogContent sx={{ p: { xs: 2, sm: 3 } }}>
          <Stack spacing={3}>
            {/* HERO CARD (WhatsApp style Laptop + Phone illustration) */}
            <Paper
              elevation={0}
              variant="outlined"
              sx={{
                p: { xs: 2.5, sm: 3 },
                borderRadius: 3,
                textAlign: "center",
                bgcolor:
                  theme.palette.mode === "light"
                    ? "#F8FAFC"
                    : alpha(theme.palette.background.paper, 0.6),
                borderColor: alpha(WA_GREEN, 0.25),
              }}
            >
              {/* Device Pairing Illustration */}
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 1.5,
                  mb: 2,
                }}
              >
                <Box
                  sx={{
                    width: 64,
                    height: 52,
                    borderRadius: 2,
                    bgcolor: alpha(WA_GREEN, 0.14),
                    color: WA_GREEN,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: `0 4px 12px ${alpha(WA_GREEN, 0.2)}`,
                  }}
                >
                  <Laptop size={34} weight="duotone" />
                </Box>
                <Box
                  sx={{
                    width: 28,
                    height: 2,
                    bgcolor: WA_GREEN,
                    borderRadius: 1,
                    position: "relative",
                    "&::after": {
                      content: '""',
                      position: "absolute",
                      top: -3,
                      right: 0,
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      bgcolor: WA_GREEN,
                    },
                  }}
                />
                <Box
                  sx={{
                    width: 48,
                    height: 52,
                    borderRadius: 2,
                    bgcolor: alpha(theme.palette.primary.main, 0.14),
                    color: theme.palette.primary.main,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: `0 4px 12px ${alpha(
                      theme.palette.primary.main,
                      0.2
                    )}`,
                  }}
                >
                  <Desktop size={28} weight="duotone" />
                </Box>
              </Box>

              <Typography variant="h6" fontWeight={700} gutterBottom>
                Use Trackon on other devices
              </Typography>
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ maxWidth: 420, mx: "auto", mb: 3 }}
              >
                Open Track-Chat Web on your laptop or computer to search, chat,
                and make calls over an encrypted HTTPS/WSS session.
              </Typography>

              {/* WHATSAPP STYLE "LINK A DEVICE" BUTTON */}
              <Button
                variant="contained"
                size="large"
                fullWidth
                startIcon={<QrCode size={22} weight="bold" />}
                onClick={() => {
                  setScannerOpen(true);
                  setScannerTab("camera");
                  startScanner();
                }}
                sx={{
                  bgcolor: WA_GREEN,
                  color: "#FFFFFF",
                  fontWeight: 700,
                  fontSize: "1rem",
                  py: 1.4,
                  borderRadius: 3,
                  textTransform: "none",
                  boxShadow: `0 4px 16px ${alpha(WA_GREEN, 0.4)}`,
                  "&:hover": {
                    bgcolor: WA_GREEN_DARK,
                    boxShadow: `0 6px 20px ${alpha(WA_GREEN, 0.5)}`,
                  },
                }}
              >
                Link a device
              </Button>
            </Paper>

            {/* DEVICE STATUS / ACTIVE SESSIONS SECTION */}
            <Stack spacing={1.5}>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
              >
                <Typography variant="subtitle2" fontWeight={700} color="text.secondary">
                  DEVICE STATUS
                </Typography>
                <IconButton
                  size="small"
                  onClick={fetchLinkedDevices}
                  disabled={loading}
                >
                  <ArrowsClockwise
                    size={16}
                    className={loading ? "spin" : ""}
                  />
                </IconButton>
              </Stack>
              <Typography variant="caption" color="text.secondary">
                Tap a device to log out.
              </Typography>

              {loading && devices.length === 0 ? (
                <Box sx={{ py: 4, textAlign: "center" }}>
                  <CircularProgress size={30} />
                </Box>
              ) : devices.length === 0 ? (
                <Paper
                  variant="outlined"
                  sx={{
                    p: 3,
                    borderRadius: 2.5,
                    textAlign: "center",
                    bgcolor: "transparent",
                    borderStyle: "dashed",
                  }}
                >
                  <Typography variant="body2" color="text.secondary">
                    No devices currently linked. Tap <strong>Link a device</strong> above to connect your laptop.
                  </Typography>
                </Paper>
              ) : (
                <Stack spacing={1.2}>
                  {devices.map((device) => (
                    <Paper
                      key={device.deviceId}
                      variant="outlined"
                      sx={{
                        p: 1.8,
                        borderRadius: 2.5,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        transition: "all 0.2s ease",
                        "&:hover": {
                          borderColor: WA_GREEN,
                          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
                        },
                      }}
                    >
                      <Stack direction="row" spacing={2} alignItems="center">
                        <Box
                          sx={{
                            width: 44,
                            height: 44,
                            borderRadius: "50%",
                            bgcolor: alpha(WA_GREEN, 0.12),
                            color: WA_GREEN,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Laptop size={24} weight="duotone" />
                        </Box>
                        <Stack spacing={0.3}>
                          <Typography variant="subtitle2" fontWeight={700}>
                            {device.deviceName || `${device.browser} (${device.os})`}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {formatDeviceTime(device.lastActive || device.linkedAt)}
                            {device.ipAddress ? ` • ${device.ipAddress}` : ""}
                          </Typography>
                        </Stack>
                      </Stack>

                      <Button
                        size="small"
                        color="error"
                        variant="outlined"
                        startIcon={<SignOut size={16} />}
                        onClick={() => setConfirmLogoutDevice(device)}
                        sx={{
                          borderRadius: 2,
                          textTransform: "none",
                          fontSize: "0.78rem",
                          fontWeight: 600,
                        }}
                      >
                        Log Out
                      </Button>
                    </Paper>
                  ))}
                </Stack>
              )}
            </Stack>

            {/* End-to-End Encryption Note */}
            <Stack
              direction="row"
              spacing={1}
              alignItems="center"
              justifyContent="center"
              sx={{ color: "text.secondary", pt: 1 }}
            >
              <ShieldCheck size={16} color={WA_GREEN} weight="fill" />
              <Typography variant="caption">
                Your sessions are protected in transit over HTTPS/WSS and can be revoked anytime.
              </Typography>
            </Stack>
          </Stack>
        </DialogContent>

        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button
            onClick={handleClose}
            variant="outlined"
            sx={{ borderRadius: 2, textTransform: "none", px: 3 }}
          >
            Close
          </Button>
        </DialogActions>
      </Dialog>

      {/* ================= SCANNER / PAIRING MODAL ================= */}
      <Dialog
        open={scannerOpen}
        onClose={() => {
          stopScanner();
          setScannerOpen(false);
          setPendingDevice(null);
        }}
        fullWidth
        maxWidth="xs"
        PaperProps={{
          sx: {
            borderRadius: { xs: 2, sm: 3 },
            overflow: "hidden",
          },
        }}
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Typography variant="h6" fontWeight={700}>
              {pendingDevice ? "Confirm Connection" : "Scan QR Code"}
            </Typography>
            <IconButton
              onClick={() => {
                stopScanner();
                setScannerOpen(false);
                setPendingDevice(null);
              }}
              size="small"
            >
              <X size={20} />
            </IconButton>
          </Stack>
        </DialogTitle>

        <Divider />

        <DialogContent sx={{ p: { xs: 2, sm: 2.5 } }}>
          {pendingDevice ? (
            /* ================= CONFIRMATION VIEW ================= */
            <Stack spacing={2.5} alignItems="center" sx={{ py: 1 }}>
              <Box
                sx={{
                  width: 64,
                  height: 64,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.15),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <CheckCircle size={40} weight="duotone" />
              </Box>

              <Box textAlign="center">
                <Typography variant="h6" fontWeight={700} gutterBottom>
                  Link this laptop?
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Your Trackon chats and messages will sync to this computer.
                </Typography>
              </Box>

              <Paper
                variant="outlined"
                sx={{
                  width: "100%",
                  p: 2,
                  borderRadius: 2.5,
                  bgcolor:
                    theme.palette.mode === "light"
                      ? "#F8FAFC"
                      : "rgba(255,255,255,0.04)",
                }}
              >
                <Stack spacing={1}>
                  <Stack
                    direction="row"
                    justifyContent="space-between"
                    alignItems="center"
                  >
                    <Typography variant="caption" color="text.secondary">
                      Device:
                    </Typography>
                    <Typography variant="subtitle2" fontWeight={700}>
                      {pendingDevice.clientInfo?.deviceName || "Laptop"}
                    </Typography>
                  </Stack>
                  <Divider />
                  <Stack
                    direction="row"
                    justifyContent="space-between"
                    alignItems="center"
                  >
                    <Typography variant="caption" color="text.secondary">
                      Browser / OS:
                    </Typography>
                    <Typography variant="body2">
                      {pendingDevice.clientInfo?.browser || "Web"} •{" "}
                      {pendingDevice.clientInfo?.os || "Desktop"}
                    </Typography>
                  </Stack>
                  {pendingDevice.clientInfo?.ipAddress && (
                    <>
                      <Divider />
                      <Stack
                        direction="row"
                        justifyContent="space-between"
                        alignItems="center"
                      >
                        <Typography variant="caption" color="text.secondary">
                          IP Address:
                        </Typography>
                        <Typography variant="body2">
                          {pendingDevice.clientInfo.ipAddress}
                        </Typography>
                      </Stack>
                    </>
                  )}
                </Stack>
              </Paper>

              <Stack direction="row" spacing={1.5} width="100%">
                <Button
                  fullWidth
                  variant="outlined"
                  onClick={() => {
                    setPendingDevice(null);
                    if (scannerTab === "camera") {
                      startScanner();
                    }
                  }}
                  disabled={authorizing}
                  sx={{ borderRadius: 2.5, textTransform: "none", py: 1.2 }}
                >
                  Cancel
                </Button>
                <Button
                  fullWidth
                  variant="contained"
                  onClick={handleAuthorize}
                  disabled={authorizing}
                  sx={{
                    borderRadius: 2.5,
                    bgcolor: WA_GREEN,
                    color: "#FFFFFF",
                    fontWeight: 700,
                    textTransform: "none",
                    py: 1.2,
                    "&:hover": { bgcolor: WA_GREEN_DARK },
                  }}
                >
                  {authorizing ? (
                    <CircularProgress size={22} color="inherit" />
                  ) : (
                    "Confirm & Link"
                  )}
                </Button>
              </Stack>
            </Stack>
          ) : (
            /* ================= SCANNER / MANUAL CODE VIEW ================= */
            <Stack spacing={2}>
              {/* Tab Selector */}
              <Stack
                direction="row"
                spacing={1}
                sx={{
                  p: 0.5,
                  borderRadius: 2,
                  bgcolor:
                    theme.palette.mode === "light"
                      ? "#EEF2F6"
                      : "rgba(255,255,255,0.06)",
                }}
              >
                <Button
                  fullWidth
                  size="small"
                  startIcon={<Camera size={18} />}
                  onClick={() => {
                    setScannerTab("camera");
                    startScanner();
                  }}
                  sx={{
                    borderRadius: 1.5,
                    textTransform: "none",
                    fontWeight: 600,
                    bgcolor:
                      scannerTab === "camera"
                        ? theme.palette.background.paper
                        : "transparent",
                    color:
                      scannerTab === "camera"
                        ? "text.primary"
                        : "text.secondary",
                    boxShadow:
                      scannerTab === "camera"
                        ? "0 2px 6px rgba(0,0,0,0.08)"
                        : "none",
                  }}
                >
                  Camera Scan
                </Button>
                <Button
                  fullWidth
                  size="small"
                  startIcon={<Keyboard size={18} />}
                  onClick={() => {
                    stopScanner();
                    setScannerTab("manual");
                  }}
                  sx={{
                    borderRadius: 1.5,
                    textTransform: "none",
                    fontWeight: 600,
                    bgcolor:
                      scannerTab === "manual"
                        ? theme.palette.background.paper
                        : "transparent",
                    color:
                      scannerTab === "manual"
                        ? "text.primary"
                        : "text.secondary",
                    boxShadow:
                      scannerTab === "manual"
                        ? "0 2px 6px rgba(0,0,0,0.08)"
                        : "none",
                  }}
                >
                  Enter 6-Digit Code
                </Button>
              </Stack>

              {cameraError && scannerTab === "camera" && (
                <Alert severity="warning" sx={{ borderRadius: 2 }}>
                  {cameraError}
                </Alert>
              )}

              {scannerTab === "camera" ? (
                <Box
                  sx={{
                    position: "relative",
                    width: "100%",
                    borderRadius: 3,
                    overflow: "hidden",
                    bgcolor: "#000000",
                    aspectRatio: "1/1",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <div
                    id="trackon-qr-reader"
                    style={{ width: "100%", height: "100%" }}
                  />

                  {/* WhatsApp-style Animated Laser Scanning Frame */}
                  <Box
                    sx={{
                      position: "absolute",
                      width: "72%",
                      height: "72%",
                      border: `2px solid ${WA_GREEN}`,
                      borderRadius: 3,
                      boxShadow: `0 0 20px ${alpha(WA_GREEN, 0.5)}`,
                      pointerEvents: "none",
                      "&::before": {
                        content: '""',
                        position: "absolute",
                        left: 0,
                        right: 0,
                        height: "2px",
                        bgcolor: WA_GREEN,
                        boxShadow: `0 0 10px ${WA_GREEN}`,
                        animation: "scanLine 2s linear infinite",
                      },
                      "@keyframes scanLine": {
                        "0%": { top: "5%" },
                        "50%": { top: "95%" },
                        "100%": { top: "5%" },
                      },
                    }}
                  />
                </Box>
              ) : (
                <Stack spacing={2} sx={{ py: 2 }}>
                  <Typography variant="body2" color="text.secondary">
                    Open Trackon Web on your laptop. The screen displays a 6-digit code below the QR code. Enter it here:
                  </Typography>

                  <TextField
                    fullWidth
                    label="6-Digit Pairing Code"
                    placeholder="e.g. 482910"
                    value={manualCode}
                    onChange={(e) =>
                      setManualCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    inputProps={{
                      maxLength: 6,
                      style: {
                        letterSpacing: "0.4rem",
                        textAlign: "center",
                        fontSize: "1.5rem",
                        fontWeight: 700,
                      },
                    }}
                  />

                  <Button
                    fullWidth
                    variant="contained"
                    size="large"
                    onClick={handleManualCodeSubmit}
                    disabled={verifying || manualCode.length < 6}
                    sx={{
                      borderRadius: 2.5,
                      bgcolor: WA_GREEN,
                      color: "#FFFFFF",
                      fontWeight: 700,
                      textTransform: "none",
                      py: 1.2,
                      "&:hover": { bgcolor: WA_GREEN_DARK },
                    }}
                  >
                    {verifying ? (
                      <CircularProgress size={22} color="inherit" />
                    ) : (
                      "Pair with Code"
                    )}
                  </Button>
                </Stack>
              )}

              <Typography
                variant="caption"
                color="text.secondary"
                textAlign="center"
              >
                Point your camera at the QR code on your computer screen to link.
              </Typography>
            </Stack>
          )}
        </DialogContent>
      </Dialog>

      {/* ================= LOGOUT CONFIRMATION MODAL ================= */}
      <Dialog
        open={Boolean(confirmLogoutDevice)}
        onClose={() => setConfirmLogoutDevice(null)}
        maxWidth="xs"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3, p: 1 } }}
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <Box
              sx={{
                width: 38,
                height: 38,
                borderRadius: "50%",
                bgcolor: (theme) => `${theme.palette.error.main}18`,
                color: "error.main",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <SignOut size={22} weight="bold" />
            </Box>
            <Typography variant="h6" fontWeight={700}>
              Log out of device?
            </Typography>
          </Stack>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            Are you sure you want to log out of{" "}
            <strong>
              {confirmLogoutDevice?.deviceName || "this computer"}
            </strong>
            ? You will be signed out on that device immediately.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ pb: 1.5, px: 2 }}>
          <Button
            variant="outlined"
            onClick={() => setConfirmLogoutDevice(null)}
            disabled={loggingOut}
            sx={{ borderRadius: 2, textTransform: "none" }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={handleLogoutDevice}
            disabled={loggingOut}
            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700 }}
          >
            {loggingOut ? <CircularProgress size={20} color="inherit" /> : "Log Out"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default LinkedDevicesDialog;
