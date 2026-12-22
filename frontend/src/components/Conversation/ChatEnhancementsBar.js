import React, { useEffect, useState, useRef } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import {
  ChartBar,
  Clock,
  Lock,
  MagnifyingGlass,
  MapPin,
  MusicNotes,
  Pause,
  Play,
  PushPin,
  Sparkle,
  Translate,
  WifiSlash,
  X,
} from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { socket } from "../../socket";
import { featuresApi } from "../../utils/featuresApi";
import { showSnackbar } from "../../redux/slices/app";
import {
  BUILT_IN_SONGS,
  playSongPreview,
  searchOnlineSongs,
  stopAllSongPreviews,
} from "../../utils/storyMusicPlayer";
import {
  cacheRemotePublicKey,
  clearPeerVerificationPin,
  computeDeviceFingerprint,
  ensureLocalKeyPair,
  evaluatePeerKeyStatus,
  getCurrentDeviceName,
  getOrCreateE2EEDeviceId,
  isChatE2EEEnabled,
  isWebCryptoAvailable,
  savePeerVerificationPin,
  setChatE2EEEnabled,
} from "../../utils/e2eeCrypto";
import { getOutboxCount, flushOutbox } from "../../utils/offlineOutbox";
import TimeChatDialog from "../TimeChatDialog";

function getApiErrorInfo(err, fallback = "Request failed") {
  const status = err?.response?.status;
  const serverMsg = err?.response?.data?.message || err?.message || "";
  if (status === 404 && /cannot find/i.test(serverMsg)) {
    return {
      isRouteMissing: true,
      message:
        "Server update required: this feature endpoint is not deployed on your live backend yet (HTTP 404). Deploy the latest Backend/ code to enable it.",
    };
  }
  return {
    isRouteMissing: false,
    message: serverMsg || fallback,
  };
}

function buildLocalSummary(messages, partnerName) {
  const lines = (messages || [])
    .filter((m) => !m?.deleted)
    .map((m) => {
      const txt = String(m?.message || m?.text || "").trim();
      if (!txt || txt.startsWith("e2ee:")) return "";
      return `${m.outgoing ? "Me" : partnerName || "Friend"}: ${txt}`;
    })
    .filter(Boolean)
    .slice(-40);

  if (lines.length === 0) {
    return "No recent plaintext messages to summarize.";
  }
  const questions = lines.filter((l) => l.includes("?")).slice(-3);
  const links = lines.filter((l) => /https?:\/\//i.test(l)).slice(-2);
  const latest = lines.slice(-3);
  const parts = [`${lines.length} recent messages reviewed.`];
  if (questions.length) parts.push(`Open questions: ${questions.join(" • ")}`);
  if (links.length) parts.push(`Shared links detected (${links.length}).`);
  parts.push(`Latest updates: ${latest.join(" | ")}`);
  return parts.join("\n");
}

function emitWithAckTimeout(event, payload, onSuccess, onError, timeoutMs = 6000) {
  if (!socket.connected) {
    if (onError) onError("You are offline. Please reconnect and try again.");
    return;
  }
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    if (onError) {
      onError(
        "Server did not respond to this feature yet. Make sure the latest Backend/ server is deployed."
      );
    }
  }, timeoutMs);

  socket.emit(event, payload, (res) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (res?.status === "error") {
      if (onError) onError(res.message || "Action failed on server.");
    } else if (onSuccess) {
      onSuccess(res);
    }
  });
}

const ChatEnhancementsBar = ({
  conversationId,
  partnerUserId,
  partnerName,
  currentMessages = [],
}) => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const { user_id } = useSelector((state) => state.auth);
  const myUserId = String(user_id || window.localStorage.getItem("user_id") || "");

  const [typingState, setTypingState] = useState(null); // "typing" | "recording" | null
  const [pinned, setPinned] = useState([]);
  const [smartReplies, setSmartReplies] = useState([]);
  const [outboxCount, setOutboxCount] = useState(getOutboxCount);
  const [listenState, setListenState] = useState(null); // { track, isPlaying }

  // Dialog states
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQ, setPollQ] = useState("");
  const [pollOpts, setPollOpts] = useState(["", ""]);
  const [pollMulti, setPollMulti] = useState(false);
  const [pollSending, setPollSending] = useState(false);

  const [locationBusy, setLocationBusy] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);

  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryData, setSummaryData] = useState(null);
  const [summaryNotice, setSummaryNotice] = useState("");
  const [summaryLoading, setSummaryLoading] = useState(false);

  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateLang, setTranslateLang] = useState("hi");
  const [translatedText, setTranslatedText] = useState("");
  const [translateError, setTranslateError] = useState("");

  const [musicOpen, setMusicOpen] = useState(false);
  const [songQuery, setSongQuery] = useState("");
  const [onlineSongs, setOnlineSongs] = useState([]);
  const [songSearching, setSongSearching] = useState(false);

  const [e2eeOpen, setE2eeOpen] = useState(false);
  const [e2eeLoading, setE2eeLoading] = useState(false);
  const [myFingerprint, setMyFingerprint] = useState("");
  const [myDeviceId, setMyDeviceId] = useState("");
  const [safetyNumber, setSafetyNumber] = useState("Checking...");
  const [e2eeError, setE2eeError] = useState("");
  const [peerHasKey, setPeerHasKey] = useState(false);
  const [peerDevices, setPeerDevices] = useState([]);
  const [e2eeStatus, setE2eeStatus] = useState("pending"); // pending | unverified | verified | key_changed | verification_failed
  const [peerEval, setPeerEval] = useState(null);
  const [e2eeEnabled, setE2eeEnabled] = useState(() => isChatE2EEEnabled(conversationId));

  const songSearchTimerRef = useRef(null);

  useEffect(() => {
    setE2eeEnabled(isChatE2EEEnabled(conversationId));
  }, [conversationId]);

  useEffect(() => {
    const syncE2EE = (e) => {
      if (String(e.detail?.conversationId) === String(conversationId)) {
        setE2eeEnabled(Boolean(e.detail?.enabled));
      }
    };
    window.addEventListener("e2ee_mode_changed", syncE2EE);
    return () => window.removeEventListener("e2ee_mode_changed", syncE2EE);
  }, [conversationId]);

  // Load pinned messages, active Listen Together track & listen to socket updates
  useEffect(() => {
    if (!conversationId) return undefined;
    featuresApi
      .getPinnedMessages(conversationId)
      .then((res) => setPinned(res.data?.data || []))
      .catch(() => {});

    // Restore any active Listen Together track for this conversation
    if (socket.connected) {
      socket.emit("listen_together_get", { conversation_id: conversationId }, (res) => {
        if (res?.status === "success" && res.data?.track) {
          setListenState(res.data);
        } else {
          setListenState(null);
        }
      });
    }

    let typingClearTimer = null;
    const onTyping = (payload) => {
      if (String(payload?.conversation_id) !== String(conversationId)) return;
      if (String(payload?.from) === myUserId) return;
      if (typingClearTimer) clearTimeout(typingClearTimer);
      if (payload.status === "stopped") {
        setTypingState(null);
      } else {
        setTypingState(payload.status || "typing");
        typingClearTimer = setTimeout(() => setTypingState(null), 6000);
      }
    };
    const onPinned = (payload) => {
      if (String(payload?.conversation_id) !== String(conversationId)) return;
      featuresApi
        .getPinnedMessages(conversationId)
        .then((res) => setPinned(res.data?.data || []))
        .catch(() => {});
    };
    const onListen = (payload) => {
      if (String(payload?.conversation_id) !== String(conversationId)) return;
      setListenState(payload?.track ? payload : null);
      if (payload?.track && payload.isPlaying) {
        try {
          playSongPreview(payload.track, () => {
            setListenState((prev) => (prev ? { ...prev, isPlaying: false } : null));
          });
        } catch {}
      } else {
        stopAllSongPreviews();
      }
    };
    const onOutbox = (e) => setOutboxCount(e.detail?.count ?? getOutboxCount());
    const onKeyUpdated = (payload) => {
      if (partnerUserId && String(payload?.userId) === String(partnerUserId)) {
        setE2eeStatus("key_changed");
        dispatch(
          showSnackbar({
            severity: "warning",
            message: `Security notice: ${partnerName || "Contact"}'s encryption key changed (${payload.action || "updated"}). Tap E2EE to re-verify.`,
          })
        );
      }
    };

    socket.on("typing_status", onTyping);
    socket.on("message_pinned", onPinned);
    socket.on("listen_together_state", onListen);
    socket.on("e2ee_key_updated", onKeyUpdated);
    window.addEventListener("offline_outbox_updated", onOutbox);

    return () => {
      if (typingClearTimer) clearTimeout(typingClearTimer);
      stopAllSongPreviews();
      setListenState(null);
      socket.off("typing_status", onTyping);
      socket.off("message_pinned", onPinned);
      socket.off("listen_together_state", onListen);
      socket.off("e2ee_key_updated", onKeyUpdated);
      window.removeEventListener("offline_outbox_updated", onOutbox);
    };
  }, [conversationId, myUserId, partnerUserId, partnerName, dispatch]);

  // Live online song search inside Listen Together modal
  useEffect(() => {
    if (!musicOpen) return undefined;
    const q = songQuery.trim();
    if (q.length < 2) {
      setOnlineSongs([]);
      setSongSearching(false);
      return undefined;
    }
    if (songSearchTimerRef.current) clearTimeout(songSearchTimerRef.current);
    setSongSearching(true);
    songSearchTimerRef.current = setTimeout(() => {
      searchOnlineSongs(q)
        .then((list) => setOnlineSongs(list || []))
        .catch(() => setOnlineSongs([]))
        .finally(() => setSongSearching(false));
    }, 350);
    return () => {
      if (songSearchTimerRef.current) clearTimeout(songSearchTimerRef.current);
    };
  }, [songQuery, musicOpen]);

  // Smart Replies for latest incoming plaintext message
  const lastIncoming = React.useMemo(() => {
    for (let i = currentMessages.length - 1; i >= 0; i -= 1) {
      const m = currentMessages[i];
      const txt = m?.message || m?.text;
      if (m?.incoming && !m?.deleted && txt && String(txt).trim().length > 1) {
        return String(txt).trim();
      }
    }
    return "";
  }, [currentMessages]);

  useEffect(() => {
    if (!lastIncoming || lastIncoming.startsWith("e2ee:")) {
      setSmartReplies([]);
      return undefined;
    }
    const t = setTimeout(() => {
      featuresApi
        .getSmartReplies(lastIncoming)
        .then((res) => setSmartReplies(res.data?.data || []))
        .catch(() => setSmartReplies([]));
    }, 350);
    return () => clearTimeout(t);
  }, [lastIncoming]);

  const handleQuickReply = (replyText) => {
    if (!conversationId || !replyText) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to reply." }));
      return;
    }
    socket.emit("text_message", {
      message: replyText,
      conversation_id: conversationId,
      from: myUserId,
      to: partnerUserId,
      type: "Text",
    });
    setSmartReplies([]);
  };

  const handleSendPoll = () => {
    const opts = pollOpts.map((o) => o.trim()).filter(Boolean);
    if (!pollQ.trim() || opts.length < 2) {
      dispatch(showSnackbar({ severity: "warning", message: "Question + at least 2 options required" }));
      return;
    }
    setPollSending(true);
    emitWithAckTimeout(
      "send_poll_message",
      {
        conversation_id: conversationId,
        to: partnerUserId,
        question: pollQ.trim(),
        options: opts,
        multiSelect: pollMulti,
      },
      () => {
        setPollSending(false);
        setPollOpen(false);
        setPollQ("");
        setPollOpts(["", ""]);
        setPollMulti(false);
        dispatch(showSnackbar({ severity: "success", message: "Poll sent!" }));
      },
      (errMsg) => {
        setPollSending(false);
        dispatch(showSnackbar({ severity: "error", message: errMsg }));
      }
    );
  };

  const handleShareLocation = () => {
    if (locationBusy) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "warning", message: "Reconnect to share location." }));
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      dispatch(showSnackbar({ severity: "warning", message: "Geolocation is not supported on this device/browser." }));
      return;
    }
    setLocationBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        emitWithAckTimeout(
          "send_location_message",
          {
            conversation_id: conversationId,
            to: partnerUserId,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            label: "Shared Location",
          },
          () => {
            setLocationBusy(false);
            dispatch(showSnackbar({ severity: "success", message: "Location sent!" }));
          },
          (errMsg) => {
            setLocationBusy(false);
            dispatch(showSnackbar({ severity: "error", message: errMsg }));
          }
        );
      },
      (geoErr) => {
        setLocationBusy(false);
        const msg =
          geoErr?.code === 1
            ? "Location permission denied. Please allow Location access in browser/app settings."
            : geoErr?.code === 3
            ? "Location request timed out. Move near a window or enable GPS and try again."
            : "Could not determine your current location. Check that GPS/Location is turned on.";
        dispatch(showSnackbar({ severity: "error", message: msg }));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  };

  const handleSummarize = async () => {
    setSummaryOpen(true);
    setSummaryData(null);
    setSummaryNotice("");
    setSummaryLoading(true);
    try {
      const payload = currentMessages
        .filter((m) => {
          const txt = String(m?.message || m?.text || "").trim();
          return txt && !m?.deleted && !txt.startsWith("e2ee:");
        })
        .slice(-30)
        .map((m) => ({
          sender: m.outgoing ? "Me" : partnerName || "Friend",
          text: m.message || m.text,
        }));
      const res = await featuresApi.summarizeChat(payload);
      setSummaryData(res.data);
    } catch (err) {
      const info = getApiErrorInfo(err, "Could not reach summary service.");
      setSummaryNotice(info.message);
      setSummaryData({
        provider: "local-fallback",
        data: { summary: buildLocalSummary(currentMessages, partnerName) },
      });
    } finally {
      setSummaryLoading(false);
    }
  };

  const handleTranslateLast = async (lang = translateLang) => {
    if (!lastIncoming || lastIncoming.startsWith("e2ee:")) {
      dispatch(
        showSnackbar({
          severity: "info",
          message: lastIncoming?.startsWith("e2ee:")
            ? "Cannot translate an encrypted message on the server."
            : "No incoming message to translate",
        })
      );
      return;
    }
    setTranslateOpen(true);
    setTranslateError("");
    setTranslatedText("Translating...");
    try {
      const res = await featuresApi.translateMessage(lastIncoming, lang);
      setTranslatedText(res.data?.translated || "Unavailable");
    } catch (err) {
      const info = getApiErrorInfo(err, "Translation failed. Please try again.");
      setTranslateError(info.message);
      setTranslatedText("Translation unavailable.");
    }
  };

  const handleOpenE2EE = async () => {
    setE2eeOpen(true);
    setE2eeLoading(true);
    setE2eeError("");
    setPeerHasKey(false);
    setPeerDevices([]);
    setPeerEval(null);
    setE2eeStatus("pending");
    setSafetyNumber("Checking...");
    setMyFingerprint("");

    if (!isWebCryptoAvailable()) {
      setE2eeLoading(false);
      setE2eeStatus("verification_failed");
      setSafetyNumber("Unavailable");
      setE2eeError(
        "Web Crypto API requires a secure HTTPS/localhost context (not plain http://)."
      );
      return;
    }

    try {
      const deviceId = getOrCreateE2EEDeviceId(myUserId);
      const deviceName = getCurrentDeviceName();
      setMyDeviceId(deviceId);

      const local = await ensureLocalKeyPair(myUserId);
      if (!local?.publicKeyJwk) {
        setE2eeStatus("verification_failed");
        setSafetyNumber("Unavailable");
        setE2eeError("Could not generate a local ECDH P-256 key pair on this device.");
        return;
      }

      const localFp = await computeDeviceFingerprint(local.publicKeyJwk);
      setMyFingerprint(localFp);

      let publishErr = null;
      try {
        await featuresApi.publishPublicKey(local.publicKeyJwk, deviceId, deviceName);
      } catch (err) {
        publishErr = err;
      }

      if (!partnerUserId) {
        setE2eeStatus("pending");
        setSafetyNumber("Select a contact chat to verify shared keys.");
        if (publishErr) {
          setE2eeStatus("verification_failed");
          setE2eeError(getApiErrorInfo(publishErr, "Failed to register your key on server.").message);
        }
        return;
      }

      const res = await featuresApi.getPublicKey(partnerUserId);
      const data = res.data?.data || {};
      const peerPub = data.publicKey || "";
      const devices = Array.isArray(data.devices) ? data.devices : [];
      setPeerDevices(devices);

      const evalRes = await evaluatePeerKeyStatus({
        myUserId,
        partnerUserId,
        peerPub,
        peerDevices: devices,
        localPub: local.publicKeyJwk,
      });
      setPeerEval(evalRes);
      setE2eeStatus(evalRes.status);

      if (evalRes.status === "pending") {
        setPeerHasKey(false);
        setSafetyNumber("Waiting for contact to open E2EE and register their device key.");
      } else if (evalRes.status === "verification_failed") {
        setPeerHasKey(false);
        setSafetyNumber("Verification failed");
        setE2eeError(evalRes.error || "Invalid peer public key.");
      } else {
        cacheRemotePublicKey(partnerUserId, peerPub);
        setPeerHasKey(true);
        setSafetyNumber(evalRes.safetyNumber);
        if (evalRes.status === "key_changed" && e2eeEnabled) {
          // Pause E2EE until user explicitly re-verifies the changed key
          setChatE2EEEnabled(conversationId, false);
          setE2eeEnabled(false);
        }
      }

      if (publishErr) {
        setE2eeError(getApiErrorInfo(publishErr, "Warning: your key upload failed.").message);
      }
    } catch (err) {
      const info = getApiErrorInfo(err, "Unable to verify keys right now.");
      setE2eeStatus("verification_failed");
      setSafetyNumber("Verification failed");
      setE2eeError(info.message);
    } finally {
      setE2eeLoading(false);
    }
  };

  const handleMarkSafetyNumberVerified = () => {
    if (!peerEval || !peerEval.fingerprint || !peerEval.safetyNumber) return;
    if (e2eeStatus !== "unverified" && e2eeStatus !== "verified") return;
    savePeerVerificationPin(myUserId, partnerUserId, {
      primaryFingerprint: peerEval.fingerprint,
      safetyNumber: peerEval.safetyNumber,
      devices: peerEval.devices || {},
      verifiedManually: true,
      verifiedAt: new Date().toISOString(),
    });
    setE2eeStatus("verified");
    dispatch(
      showSnackbar({
        severity: "success",
        message: `Safety number manually verified for ${partnerName || "contact"}!`,
      })
    );
  };

  const handleAcceptChangedKey = () => {
    if (!peerEval || !peerEval.fingerprint) return;
    clearPeerVerificationPin(myUserId, partnerUserId);
    savePeerVerificationPin(myUserId, partnerUserId, {
      primaryFingerprint: peerEval.fingerprint,
      safetyNumber: peerEval.safetyNumber,
      devices: peerEval.devices || {},
      verifiedManually: false,
      verifiedAt: null,
    });
    setE2eeStatus("unverified");
    dispatch(
      showSnackbar({
        severity: "info",
        message: "New key accepted as unverified. Compare the new safety number before marking Verified.",
      })
    );
  };

  const handleToggleChatE2EE = (checked) => {
    if (checked && e2eeStatus === "key_changed") {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Contact's key changed. Accept & review the new safety number before enabling E2EE.",
        })
      );
      return;
    }
    if (checked && !peerHasKey) {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Ask your contact to open the E2EE tab once so their device key is registered first.",
        })
      );
      return;
    }
    setChatE2EEEnabled(conversationId, checked);
    setE2eeEnabled(checked);
    dispatch(
      showSnackbar({
        severity: checked ? "success" : "info",
        message: checked
          ? "Optional ECDH AES-GCM encryption enabled for new messages in this chat."
          : "E2EE disabled for new messages in this chat.",
      })
    );
  };

  const handleStartListenTogether = (song) => {
    // Start audio directly inside user gesture so Android/Chrome autoplay allows it
    const payload = {
      conversation_id: conversationId,
      track: {
        id: song.id || song.synthId || "",
        title: song.title,
        artist: song.artist || "",
        previewUrl: song.previewUrl || "",
        coverUrl: song.coverUrl || "",
        synthId: song.synthId || "",
      },
      isPlaying: true,
      positionSec: 0,
    };
    setListenState(payload);
    setMusicOpen(false);
    try {
      playSongPreview(payload.track, () => {
        setListenState((prev) => (prev ? { ...prev, isPlaying: false } : null));
      });
    } catch {}

    emitWithAckTimeout(
      "listen_together_sync",
      payload,
      () => {
        dispatch(
          showSnackbar({
            severity: "success",
            message: `Playing "${song.title}" together!`,
          })
        );
      },
      (errMsg) => {
        dispatch(
          showSnackbar({
            severity: "warning",
            message: `Playing locally only — sync failed: ${errMsg}`,
          })
        );
      }
    );
  };

  const handleToggleListenPlay = () => {
    if (!listenState?.track) return;
    const nextPlaying = !listenState.isPlaying;
    setListenState((prev) => (prev ? { ...prev, isPlaying: nextPlaying } : null));
    if (nextPlaying) {
      try {
        playSongPreview(listenState.track, () => {
          setListenState((prev) => (prev ? { ...prev, isPlaying: false } : null));
        });
      } catch {}
    } else {
      stopAllSongPreviews();
    }
    emitWithAckTimeout(
      "listen_together_sync",
      {
        conversation_id: conversationId,
        track: listenState.track,
        isPlaying: nextPlaying,
        positionSec: 0,
      },
      null,
      (errMsg) => {
        dispatch(showSnackbar({ severity: "warning", message: `Sync error: ${errMsg}` }));
      }
    );
  };

  const handleStopListen = () => {
    stopAllSongPreviews();
    setListenState(null);
    if (!socket.connected) return;
    emitWithAckTimeout(
      "listen_together_sync",
      {
        conversation_id: conversationId,
        track: null,
        isPlaying: false,
        positionSec: 0,
      },
      null,
      () => {}
    );
  };

  if (!conversationId) return null;

  return (
    <Box sx={{ flexShrink: 0 }}>
      {/* Pinned message bar */}
      {pinned.length > 0 && (
        <Stack
          direction="row"
          spacing={1}
          alignItems="center"
          sx={{
            px: 2,
            py: 0.5,
            bgcolor: alpha(theme.palette.primary.main, 0.1),
            borderBottom: `1px solid ${alpha(theme.palette.primary.main, 0.18)}`,
          }}
        >
          <PushPin size={14} weight="fill" color={theme.palette.primary.main} />
          <Typography variant="caption" fontWeight={600} noWrap sx={{ flex: 1 }}>
            Pinned: {pinned[pinned.length - 1].text || pinned[pinned.length - 1].fileName || "Message"}
          </Typography>
          <Chip size="small" label={`${pinned.length}`} sx={{ height: 18, fontSize: 10 }} />
        </Stack>
      )}

      {/* Listen Together live bar */}
      {listenState?.track && (
        <Stack
          direction="row"
          spacing={1}
          alignItems="center"
          sx={{
            px: 2,
            py: 0.6,
            bgcolor: alpha("#8B5CF6", 0.14),
            borderBottom: `1px solid ${alpha("#8B5CF6", 0.25)}`,
          }}
        >
          <MusicNotes size={16} color="#8B5CF6" weight="fill" />
          <Typography variant="caption" fontWeight={700} noWrap sx={{ flex: 1 }}>
            Listening together: {listenState.track.title}
            {listenState.track.artist ? ` — ${listenState.track.artist}` : ""}
          </Typography>
          <IconButton size="small" onClick={handleToggleListenPlay}>
            {listenState.isPlaying ? <Pause size={16} /> : <Play size={16} />}
          </IconButton>
          <IconButton size="small" onClick={handleStopListen}>
            <X size={14} />
          </IconButton>
        </Stack>
      )}

      {/* Compact Tools Strip */}
      <Stack
        direction="row"
        alignItems="center"
        spacing={0.5}
        sx={{
          px: 1.5,
          py: 0.35,
          overflowX: "auto",
          borderBottom: `1px solid ${theme.palette.divider}`,
          bgcolor: theme.palette.background.paper,
          "&::-webkit-scrollbar": { display: "none" },
        }}
      >
        {typingState && (
          <Chip
            size="small"
            color="primary"
            label={typingState === "recording" ? "🎤 recording..." : "✍️ typing..."}
            sx={{ height: 22, fontSize: 11, fontWeight: 700, mr: 0.5 }}
          />
        )}
        {outboxCount > 0 && (
          <Chip
            size="small"
            color="warning"
            icon={<WifiSlash size={12} />}
            label={`${outboxCount} queued`}
            onClick={() => flushOutbox(socket)}
            sx={{ height: 22, fontSize: 11 }}
          />
        )}
        <Tooltip title="Create Poll">
          <Chip
            size="small"
            variant="outlined"
            icon={<ChartBar size={13} />}
            label="Poll"
            onClick={() => setPollOpen(true)}
            sx={{ height: 22, fontSize: 11 }}
          />
        </Tooltip>
        <Tooltip title="Share Location">
          <Chip
            size="small"
            variant="outlined"
            icon={locationBusy ? <CircularProgress size={11} /> : <MapPin size={13} />}
            label={locationBusy ? "Locating..." : "Location"}
            onClick={handleShareLocation}
            sx={{ height: 22, fontSize: 11 }}
          />
        </Tooltip>
        <Tooltip title="Time Chat (send later or fixed time)">
          <Chip
            size="small"
            variant="outlined"
            color="primary"
            icon={<Clock size={13} />}
            label="Time Chat"
            onClick={() => setScheduleOpen(true)}
            sx={{ height: 22, fontSize: 11, fontWeight: 600 }}
          />
        </Tooltip>
        <Tooltip title="Listen Together">
          <Chip
            size="small"
            variant="outlined"
            icon={<MusicNotes size={13} />}
            label="Listen"
            onClick={() => setMusicOpen(true)}
            sx={{ height: 22, fontSize: 11 }}
          />
        </Tooltip>
        <Tooltip title="Catch-Up Summary">
          <Chip
            size="small"
            variant="outlined"
            icon={<Sparkle size={13} />}
            label="Catch-Up"
            onClick={handleSummarize}
            sx={{ height: 22, fontSize: 11 }}
          />
        </Tooltip>
        <Tooltip title="Translate Last Message">
          <Chip
            size="small"
            variant="outlined"
            icon={<Translate size={13} />}
            label="Translate"
            onClick={() => handleTranslateLast()}
            sx={{ height: 22, fontSize: 11 }}
          />
        </Tooltip>
        <Tooltip title={e2eeEnabled ? "E2EE Active — Verify Keys" : "Verify E2EE Keys"}>
          <Chip
            size="small"
            variant={e2eeEnabled ? "filled" : "outlined"}
            color="success"
            icon={<Lock size={13} />}
            label={e2eeEnabled ? "E2EE ON" : "E2EE"}
            onClick={handleOpenE2EE}
            sx={{ height: 22, fontSize: 11, fontWeight: e2eeEnabled ? 700 : 400 }}
          />
        </Tooltip>
      </Stack>

      {/* AI Smart Reply Suggestions */}
      {smartReplies.length > 0 && (
        <Stack
          direction="row"
          spacing={0.75}
          sx={{
            px: 1.5,
            py: 0.45,
            overflowX: "auto",
            bgcolor: alpha(theme.palette.primary.main, 0.04),
            "&::-webkit-scrollbar": { display: "none" },
          }}
        >
          {smartReplies.map((sr, i) => (
            <Chip
              key={i}
              size="small"
              label={sr}
              onClick={() => handleQuickReply(sr)}
              sx={{
                height: 22,
                fontSize: 11,
                cursor: "pointer",
                bgcolor: theme.palette.background.paper,
                border: `1px solid ${alpha(theme.palette.primary.main, 0.25)}`,
              }}
            />
          ))}
        </Stack>
      )}

      {/* Poll Dialog */}
      <Dialog open={pollOpen} onClose={() => !pollSending && setPollOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Create Poll</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={1}>
            <TextField
              size="small"
              label="Question"
              value={pollQ}
              onChange={(e) => setPollQ(e.target.value)}
            />
            {pollOpts.map((o, idx) => (
              <TextField
                key={idx}
                size="small"
                label={`Option ${idx + 1}`}
                value={o}
                onChange={(e) => {
                  const next = [...pollOpts];
                  next[idx] = e.target.value;
                  setPollOpts(next);
                }}
              />
            ))}
            {pollOpts.length < 6 && (
              <Button size="small" onClick={() => setPollOpts([...pollOpts, ""])}>
                + Add Option
              </Button>
            )}
            <FormControlLabel
              control={
                <Switch checked={pollMulti} onChange={(e) => setPollMulti(e.target.checked)} />
              }
              label="Allow multiple votes"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPollOpen(false)} disabled={pollSending}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleSendPoll} disabled={pollSending}>
            {pollSending ? "Sending..." : "Send Poll"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Time Chat Dialog (Quick delay like 15m or Fixed Date/Time) */}
      <TimeChatDialog
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        scope="direct"
        conversationId={conversationId}
        toUserId={partnerUserId}
        recipientName={partnerName}
      />

      {/* AI Catch-Up Summary Dialog */}
      <Dialog open={summaryOpen} onClose={() => setSummaryOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Chat Catch-Up Summary</DialogTitle>
        <DialogContent>
          {summaryLoading ? (
            <Stack direction="row" spacing={1.5} alignItems="center" py={2}>
              <CircularProgress size={18} />
              <Typography variant="body2" color="text.secondary">
                Summarizing recent messages...
              </Typography>
            </Stack>
          ) : (
            <Stack spacing={1.25}>
              {summaryNotice && (
                <Alert severity="warning" sx={{ fontSize: 12 }}>
                  {summaryNotice} Showing a local device summary instead.
                </Alert>
              )}
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>
                {summaryData?.data?.summary || "Nothing to summarize."}
              </Typography>
              <Chip
                size="small"
                label={`Engine: ${summaryData?.provider || "built-in"}`}
                sx={{ alignSelf: "flex-start" }}
              />
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSummaryOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>

      {/* Translate Dialog */}
      <Dialog open={translateOpen} onClose={() => setTranslateOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Translate Last Message</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={0.5}>
            <Typography variant="caption" color="text.secondary">
              Original: {lastIncoming}
            </Typography>
            <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
              {[
                { code: "hi", label: "Hindi" },
                { code: "en", label: "English" },
                { code: "es", label: "Spanish" },
                { code: "fr", label: "French" },
                { code: "pt", label: "Portuguese" },
                { code: "ar", label: "Arabic" },
                { code: "de", label: "German" },
                { code: "id", label: "Indonesian" },
              ].map((l) => (
                <Chip
                  key={l.code}
                  size="small"
                  label={l.label}
                  color={translateLang === l.code ? "primary" : "default"}
                  onClick={() => {
                    setTranslateLang(l.code);
                    handleTranslateLast(l.code);
                  }}
                />
              ))}
            </Stack>
            {translateError && (
              <Alert severity="warning" sx={{ fontSize: 12 }}>
                {translateError}
              </Alert>
            )}
            <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
              <Typography variant="body2">{translatedText}</Typography>
            </Paper>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTranslateOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* Listen Together Dialog */}
      <Dialog open={musicOpen} onClose={() => setMusicOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Listen Together</DialogTitle>
        <DialogContent>
          <Stack spacing={1.25} mt={0.5}>
            <TextField
              fullWidth
              size="small"
              placeholder="Search online songs (iTunes previews)..."
              value={songQuery}
              onChange={(e) => setSongQuery(e.target.value)}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <MagnifyingGlass size={16} />
                  </InputAdornment>
                ),
                endAdornment: songSearching ? <CircularProgress size={14} /> : null,
              }}
            />
            {onlineSongs.length > 0 && (
              <Box>
                <Typography variant="caption" color="primary.main" fontWeight={700}>
                  Online Previews
                </Typography>
                <List dense disablePadding>
                  {onlineSongs.map((song, idx) => (
                    <ListItem
                      button
                      key={song.id || idx}
                      onClick={() => handleStartListenTogether(song)}
                    >
                      <ListItemText primary={song.title} secondary={song.artist} />
                      <Play size={18} color={theme.palette.primary.main} />
                    </ListItem>
                  ))}
                </List>
              </Box>
            )}
            <Box>
              <Typography variant="caption" color="text.secondary" fontWeight={700}>
                Built-In Tracks
              </Typography>
              <List dense disablePadding>
                {(BUILT_IN_SONGS || []).map((song, idx) => (
                  <ListItem
                    button
                    key={song.id || song.synthId || idx}
                    onClick={() => handleStartListenTogether(song)}
                  >
                    <ListItemText primary={song.title} secondary={song.artist} />
                    <Play size={18} color={theme.palette.primary.main} />
                  </ListItem>
                ))}
              </List>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMusicOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* Optional E2EE Key Verification & Toggle */}
      <Dialog open={e2eeOpen} onClose={() => setE2eeOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Security &amp; Key Verification</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            <Chip
              size="small"
              color={
                e2eeLoading
                  ? "default"
                  : e2eeStatus === "verified"
                  ? "success"
                  : e2eeStatus === "key_changed" || e2eeStatus === "verification_failed"
                  ? "error"
                  : "warning"
              }
              label={
                e2eeLoading
                  ? "Verifying device keys..."
                  : e2eeStatus === "verified"
                  ? "Verified"
                  : e2eeStatus === "key_changed"
                  ? "Key Changed"
                  : e2eeStatus === "verification_failed"
                  ? "Verification Failed"
                  : e2eeStatus === "unverified"
                  ? "Pending Manual Verification"
                  : "Pending (Peer Key Missing)"
              }
            />
            {e2eeStatus === "key_changed" && (
              <Alert severity="error" sx={{ fontSize: 12 }}>
                Security alert: {partnerName || "Your contact"}'s public key changed since you
                previously pinned/verified it. E2EE sending is paused until you review and accept
                the new key.
                <Box mt={1}>
                  <Button size="small" color="error" variant="outlined" onClick={handleAcceptChangedKey}>
                    Accept New Key &amp; Re-verify
                  </Button>
                </Box>
              </Alert>
            )}
            {e2eeError && (
              <Alert severity="warning" sx={{ fontSize: 12 }}>
                {e2eeError}
              </Alert>
            )}
            <Typography variant="caption" color="text.secondary">
              Standard messages are transport-encrypted over HTTPS/WSS. Compare this optional ECDH
              P-256 device safety number with {partnerName || "your contact"} out-of-band before
              marking Verified:
            </Typography>
            <Paper
              variant="outlined"
              sx={{
                p: 1.75,
                textAlign: "center",
                fontFamily: "monospace",
                letterSpacing: 1.2,
                fontSize: "0.85rem",
              }}
            >
              {e2eeLoading ? <CircularProgress size={20} /> : safetyNumber}
            </Paper>
            {e2eeStatus === "unverified" && (
              <Button size="small" variant="outlined" color="success" onClick={handleMarkSafetyNumberVerified}>
                Mark Safety Number Verified
              </Button>
            )}
            {myFingerprint && (
              <Typography variant="caption" color="text.secondary" textAlign="center">
                Your device ({myDeviceId || "default"}): <code>{myFingerprint}</code>
              </Typography>
            )}
            {peerDevices.length > 0 && (
              <Box>
                <Typography variant="caption" fontWeight={700} color="text.secondary">
                  Contact's Registered Devices ({peerDevices.length})
                </Typography>
                <List dense disablePadding>
                  {peerDevices.map((d) => (
                    <ListItem key={d.deviceId} sx={{ px: 0 }}>
                      <ListItemText
                        primary={`${d.deviceName || "Device"} (${d.deviceId.slice(0, 12)})`}
                        secondary={`FP: ${d.fingerprint || "—"}`}
                        primaryTypographyProps={{ fontSize: 12, fontWeight: 600 }}
                        secondaryTypographyProps={{ fontSize: 11, fontFamily: "monospace" }}
                      />
                    </ListItem>
                  ))}
                </List>
              </Box>
            )}
            <FormControlLabel
              control={
                <Switch
                  checked={e2eeEnabled}
                  disabled={(!peerHasKey && !e2eeEnabled) || e2eeStatus === "key_changed"}
                  onChange={(e) => handleToggleChatE2EE(e.target.checked)}
                />
              }
              label={
                <Typography variant="body2" fontWeight={600}>
                  Encrypt new text messages in this chat (E2EE)
                </Typography>
              }
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setE2eeOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ChatEnhancementsBar;
