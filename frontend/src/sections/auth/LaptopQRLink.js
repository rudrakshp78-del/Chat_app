import React, { useState, useEffect, useRef } from "react";
import {
  Box,
  Stack,
  Typography,
  Button,
  CircularProgress,
  Paper,
  Checkbox,
  FormControlLabel,
  useTheme,
  alpha,
  Chip,
} from "@mui/material";
import { QRCodeSVG } from "qrcode.react";
import {
  Laptop,
  ArrowsClockwise,
  CheckCircle,
  ShieldCheck,
} from "phosphor-react";
import axios from "../../utils/axios";
import { io } from "socket.io-client";
import { BASE_URL } from "../../config";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { showSnackbar } from "../../redux/slices/app";
import { connectSocket } from "../../socket";

const WA_GREEN = "#00A884";

const LaptopQRLink = () => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [pairingData, setPairingData] = useState(null); // { pairingId, code, qrData, clientInfo }
  const [status, setStatus] = useState("pending"); // "pending" | "scanned" | "authorized" | "expired"
  const [staySignedIn, setStaySignedIn] = useState(true);
  const [timeLeft, setTimeLeft] = useState(300); // 5 minutes countdown

  const socketRef = useRef(null);
  const pollIntervalRef = useRef(null);
  const countdownIntervalRef = useRef(null);
  const isAuthorizedRef = useRef(false);

  // Initialize pairing session
  const initPairing = async () => {
    try {
      setLoading(true);
      setStatus("pending");
      setTimeLeft(300);
      isAuthorizedRef.current = false;

      // Clean up previous socket/polling
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }

      const res = await axios.post("/auth/device-pair/init", {});
      if (res.data?.status === "success") {
        setPairingData(res.data);
        setupPairingListeners(res.data.pairingId);
      }
    } catch (err) {
      console.error("Failed to initialize pairing session:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message: "Failed to generate pairing QR code. Please check your connection.",
        })
      );
    } finally {
      setLoading(false);
    }
  };

  // Setup Socket listener and Polling backup for pairing completion
  const setupPairingListeners = (pairingId) => {
    if (!pairingId) return;

    // 1. WebSocket direct pairing listener
    try {
      const pairSocket = io(BASE_URL, {
        transports: ["polling", "websocket"],
        query: {
          client_type: "qr_pairing",
          pairing_id: pairingId,
        },
      });

      pairSocket.on("connect", () => {
        console.log("🔗 Laptop pairing socket connected:", pairingId);
      });

      pairSocket.on("device_pair_scanned", () => {
        setStatus("scanned");
      });

      pairSocket.on("device_pair_success", (data) => {
        handlePairingSuccess(data);
      });

      socketRef.current = pairSocket;
    } catch (e) {
      console.warn("Pairing socket init warning:", e);
    }

    // 2. HTTP Polling Backup (every 1.5 seconds)
    pollIntervalRef.current = setInterval(async () => {
      if (isAuthorizedRef.current) return;
      try {
        const res = await axios.get(
          `/auth/device-pair/status?pairingId=${pairingId}`
        );
        if (res.data?.status === "scanned") {
          setStatus("scanned");
        } else if (res.data?.status === "authorized") {
          handlePairingSuccess(res.data);
        } else if (res.data?.status === "expired") {
          setStatus("expired");
          cleanup();
        }
      } catch (e) {
        // network hiccup, retry next tick
      }
    }, 1500);

    // 3. Countdown timer
    countdownIntervalRef.current = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          setStatus("expired");
          cleanup();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const cleanup = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
  };

  // Successful pairing handling
  const handlePairingSuccess = (data) => {
    if (isAuthorizedRef.current) return;
    isAuthorizedRef.current = true;
    cleanup();
    setStatus("authorized");

    const token = data.token;
    const user_id = data.user_id;

    if (typeof window !== "undefined") {
      if (token) {
        window.localStorage.setItem("token", token);
        window.localStorage.setItem("accessToken", token);
      }
      if (user_id) {
        window.localStorage.setItem("user_id", user_id);
      }
      if (pairingData?.pairingId) {
        window.localStorage.setItem("trackon_device_id", pairingData.pairingId);
      }
      window.localStorage.setItem("show_permissions_popup", "true");
    }

    // Dispatch login into Redux auth slice
    import("../../redux/slices/auth").then(({ default: authReducer }) => {
      // Direct action dispatch via Redux store
      dispatch({
        type: "auth/logIn",
        payload: {
          isLoggedIn: true,
          token,
          user_id,
        },
      });

      // Connect main chat socket
      try {
        connectSocket(user_id);
      } catch (e) {}

      dispatch(
        showSnackbar({
          severity: "success",
          message: "Laptop connected successfully! Welcome to Trackon.",
        })
      );

      // Transition straight into the app
      setTimeout(() => {
        navigate("/app", { replace: true });
      }, 500);
    });
  };

  useEffect(() => {
    initPairing();
    return () => {
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const formatCountdown = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
  };

  return (
    <Paper
      elevation={0}
      variant="outlined"
      sx={{
        p: { xs: 2.5, sm: 4 },
        borderRadius: 3.5,
        bgcolor:
          theme.palette.mode === "light"
            ? "#FFFFFF"
            : theme.palette.background.paper,
        maxWidth: 820,
        width: "100%",
        mx: "auto",
        boxShadow: "0 8px 32px rgba(0, 0, 0, 0.08)",
      }}
    >
      <Stack
        direction={{ xs: "column", md: "row" }}
        spacing={{ xs: 4, md: 5 }}
        alignItems="center"
        justifyContent="space-between"
      >
        {/* LEFT COLUMN: Step-by-Step Instructions */}
        <Stack spacing={2.5} sx={{ flex: 1, minWidth: 0, textAlign: { xs: "center", md: "left" } }}>
          <Stack direction="row" spacing={1.5} alignItems="center" justifyContent={{ xs: "center", md: "flex-start" }}>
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
              <Laptop size={26} weight="duotone" />
            </Box>
            <Box>
              <Typography variant="h5" fontWeight={700}>
                Use Trackon on your computer
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Connect your laptop without keeping your phone online
              </Typography>
            </Box>
          </Stack>

          {/* Ordered Instructions (WhatsApp style) */}
          <Stack spacing={1.8} sx={{ pt: 1, textAlign: "left" }}>
            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  width: 26,
                  height: 26,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.15),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "0.85rem",
                  fontWeight: 700,
                  flexShrink: 0,
                  mt: 0.2,
                }}
              >
                1
              </Box>
              <Typography variant="body2" color="text.primary">
                Open <strong>Trackon</strong> on your phone.
              </Typography>
            </Stack>

            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  width: 26,
                  height: 26,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.15),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "0.85rem",
                  fontWeight: 700,
                  flexShrink: 0,
                  mt: 0.2,
                }}
              >
                2
              </Box>
              <Typography variant="body2" color="text.primary">
                Tap <strong>Settings</strong> and select <strong>Linked Devices</strong>.
              </Typography>
            </Stack>

            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  width: 26,
                  height: 26,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.15),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "0.85rem",
                  fontWeight: 700,
                  flexShrink: 0,
                  mt: 0.2,
                }}
              >
                3
              </Box>
              <Typography variant="body2" color="text.primary">
                Tap <strong>Link a device</strong> button.
              </Typography>
            </Stack>

            <Stack direction="row" spacing={2} alignItems="flex-start">
              <Box
                sx={{
                  width: 26,
                  height: 26,
                  borderRadius: "50%",
                  bgcolor: alpha(WA_GREEN, 0.15),
                  color: WA_GREEN,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "0.85rem",
                  fontWeight: 700,
                  flexShrink: 0,
                  mt: 0.2,
                }}
              >
                4
              </Box>
              <Typography variant="body2" color="text.primary">
                Point your phone at this screen to capture the code.
              </Typography>
            </Stack>
          </Stack>

          {/* Stay Signed In Checkbox */}
          <FormControlLabel
            control={
              <Checkbox
                checked={staySignedIn}
                onChange={(e) => setStaySignedIn(e.target.checked)}
                sx={{
                  color: WA_GREEN,
                  "&.Mui-checked": { color: WA_GREEN },
                }}
              />
            }
            label={
              <Typography variant="body2" color="text.secondary">
                Keep me signed in on this computer
              </Typography>
            }
            sx={{ pt: 1 }}
          />

          {/* End-to-End Encryption Note */}
          <Stack
            direction="row"
            spacing={1}
            alignItems="center"
            sx={{ color: "text.secondary", pt: 1 }}
          >
            <ShieldCheck size={16} color={WA_GREEN} weight="fill" />
            <Typography variant="caption">
              End-to-end encrypted personal messaging
            </Typography>
          </Stack>
        </Stack>

        {/* RIGHT COLUMN: Live QR Code Card */}
        <Stack
          alignItems="center"
          spacing={2}
          sx={{
            flexShrink: 0,
            p: 3,
            borderRadius: 3,
            bgcolor:
              theme.palette.mode === "light"
                ? "#F8FAFC"
                : alpha(theme.palette.background.default, 0.6),
            border: `1px solid ${
              status === "scanned"
                ? WA_GREEN
                : alpha(theme.palette.divider, 0.8)
            }`,
            transition: "all 0.3s ease",
          }}
        >
          {loading ? (
            <Box
              sx={{
                width: 230,
                height: 230,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <CircularProgress size={40} sx={{ color: WA_GREEN }} />
            </Box>
          ) : status === "expired" ? (
            <Box
              sx={{
                width: 230,
                height: 230,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                p: 2,
              }}
            >
              <Typography variant="body2" color="text.secondary" gutterBottom>
                QR code has expired
              </Typography>
              <Button
                variant="contained"
                size="small"
                startIcon={<ArrowsClockwise size={18} />}
                onClick={initPairing}
                sx={{
                  mt: 1,
                  bgcolor: WA_GREEN,
                  color: "#FFFFFF",
                  borderRadius: 2,
                  textTransform: "none",
                  fontWeight: 700,
                  "&:hover": { bgcolor: "#008F6F" },
                }}
              >
                Reload QR code
              </Button>
            </Box>
          ) : (
            <Box
              sx={{
                position: "relative",
                p: 1.5,
                bgcolor: "#FFFFFF",
                borderRadius: 2.5,
                boxShadow: "0 4px 16px rgba(0,0,0,0.06)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <QRCodeSVG
                value={pairingData?.qrData || "trackon://link"}
                size={220}
                level="M"
                includeMargin={false}
                imageSettings={{
                  src: "/Trackon Opposing Finger Gun Logo.png",
                  x: undefined,
                  y: undefined,
                  height: 38,
                  width: 38,
                  excavate: true,
                }}
              />

              {/* Scanned Overlay */}
              {status === "scanned" && (
                <Box
                  sx={{
                    position: "absolute",
                    inset: 0,
                    bgcolor: "rgba(255, 255, 255, 0.92)",
                    borderRadius: 2.5,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    p: 2,
                    textAlign: "center",
                  }}
                >
                  <CheckCircle size={44} color={WA_GREEN} weight="duotone" />
                  <Typography variant="subtitle2" fontWeight={700} sx={{ mt: 1 }}>
                    QR Code Scanned!
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Confirm on your phone to finish linking...
                  </Typography>
                  <CircularProgress size={20} sx={{ mt: 1.5, color: WA_GREEN }} />
                </Box>
              )}

              {/* Authorized Overlay */}
              {status === "authorized" && (
                <Box
                  sx={{
                    position: "absolute",
                    inset: 0,
                    bgcolor: "rgba(255, 255, 255, 0.96)",
                    borderRadius: 2.5,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    p: 2,
                    textAlign: "center",
                  }}
                >
                  <CheckCircle size={48} color={WA_GREEN} weight="fill" />
                  <Typography variant="subtitle1" fontWeight={700} color={WA_GREEN} sx={{ mt: 1 }}>
                    Laptop Connected!
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Opening your chats now...
                  </Typography>
                </Box>
              )}
            </Box>
          )}

          {/* 6-Digit Backup Pairing Code */}
          {pairingData?.code && status !== "expired" && (
            <Stack spacing={0.5} alignItems="center">
              <Typography variant="caption" color="text.secondary">
                Or enter 6-digit code on phone:
              </Typography>
              <Chip
                label={`${pairingData.code.slice(0, 3)} ${pairingData.code.slice(3)}`}
                sx={{
                  fontWeight: 800,
                  fontSize: "1.05rem",
                  letterSpacing: "0.15rem",
                  px: 1.5,
                  py: 0.5,
                  bgcolor: alpha(WA_GREEN, 0.12),
                  color: WA_GREEN,
                  border: `1px dashed ${WA_GREEN}`,
                }}
              />
              <Typography variant="caption" color="text.disabled" sx={{ fontSize: "0.72rem", mt: 0.5 }}>
                Expires in {formatCountdown(timeLeft)}
              </Typography>
            </Stack>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
};

export default LaptopQRLink;
