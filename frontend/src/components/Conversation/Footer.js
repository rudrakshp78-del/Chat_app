import React from "react";

import {
  Avatar,
  Box,
  Dialog,
  DialogContent,
  DialogTitle,
  Fab,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemAvatar,
  ListItemText,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";

import {
  Camera,
  FileAudio,
  FileText,
  Microphone,
  Trash,
  Image as ImageIcon,
  LinkSimple,
  PaperPlaneTilt,
  Smiley,
  Sticker,
  Timer,
  User,
  X,
} from "phosphor-react";

import { styled, useTheme, alpha } from "@mui/material/styles";

import data from "@emoji-mart/data";
import Picker from "@emoji-mart/react";

import { useSearchParams } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import useResponsive from "../../hooks/useResponsive";
import { socket } from "../../socket";
import { AddDirectMessage, ClearReplyingTo, UpdateConversationOnNewMessage } from "../../redux/slices/Conversation";
import { showSnackbar } from "../../redux/slices/app";
import getAvatarUrl from "../../utils/getAvatarUrl";

import { getDraft, saveDraft, clearDraft } from "../../utils/draftsStore";
import { enqueueOutboxEvent } from "../../utils/offlineOutbox";
import { featuresApi } from "../../utils/featuresApi";
import {
  cacheRemotePublicKey,
  encryptTextForPeer,
  getCachedRemotePublicKey,
  isChatE2EEEnabled,
} from "../../utils/e2eeCrypto";
import TimeChatDialog from "../TimeChatDialog";
import PhotoEditorModal from "./PhotoEditorModal";
import CameraCaptureModal from "./CameraCaptureModal";
import StickerPickerPopover from "./StickerPickerPopover";

const StyledInput = styled(TextField)(() => ({
  "& .MuiInputBase-root": {
    alignItems: "center",
    paddingTop: "0 !important",
    paddingBottom: "0 !important",
  },
  "& .MuiInputAdornment-root": {
    marginTop: "0 !important",
    marginBottom: "0 !important",
    alignSelf: "center",
  },
  "& .MuiInputBase-input": {
    paddingTop: "12px !important",
    paddingBottom: "12px !important",
  },
}));

const ATTACHMENT_ACTIONS = [
  {
    id: "photo",
    color: "#8B5CF6",
    icon: <ImageIcon size={22} weight="fill" />,
    title: "Photo & Edit",
    subtitle: "Edit with filters, birthday stickers & song",
  },
  {
    id: "camera",
    color: "#EC4899",
    icon: <Camera size={22} weight="fill" />,
    title: "Camera",
    subtitle: "Snap a photo & customize",
  },
  {
    id: "document",
    color: "#3B82F6",
    icon: <FileText size={22} weight="fill" />,
    title: "Document",
    subtitle: "Share PDF, Word, ZIP or files",
  },
  {
    id: "voice",
    color: "#EF4444",
    icon: <Microphone size={22} weight="fill" />,
    title: "Voice Message",
    subtitle: "Record live voice note",
  },
  {
    id: "audio",
    color: "#06B6D4",
    icon: <FileAudio size={22} weight="fill" />,
    title: "Audio File",
    subtitle: "Share MP3, song or audio track",
  },
  {
    id: "sticker",
    color: "#F59E0B",
    icon: <Sticker size={22} weight="fill" />,
    title: "Stickers",
    subtitle: "Birthday, love & party stickers",
  },
  {
    id: "contact",
    color: "#10B981",
    icon: <User size={22} weight="fill" />,
    title: "Contact",
    subtitle: "Share a contact card",
  },
];

const Footer = () => {
  const theme = useTheme();
  const isMobile = useResponsive("down", "md");
  const [searchParams] = useSearchParams();
  const dispatch = useDispatch();

  const [openPicker, setOpenPicker] = React.useState(false);
  const [openActions, setOpenActions] = React.useState(false);
  const [openStickers, setOpenStickers] = React.useState(false);
  const [openCamera, setOpenCamera] = React.useState(false);
  const [openContactModal, setOpenContactModal] = React.useState(false);
  const [openTimeChat, setOpenTimeChat] = React.useState(false);

  // Photo Editor state (when sharing/editing an image)
  const [editorImageSrc, setEditorImageSrc] = React.useState(null);

  const [value, setValue] = React.useState("");
  const typingTimerRef = React.useRef(null);

  // Voice message recording state
  const [isRecording, setIsRecording] = React.useState(false);
  const [recordingDuration, setRecordingDuration] = React.useState(0);
  const audioInputRef = React.useRef(null);
  const mediaRecorderRef = React.useRef(null);
  const audioStreamRef = React.useRef(null);
  const audioChunksRef = React.useRef([]);
  const recordingTimerRef = React.useRef(null);

  const formatRecordingTime = (secs) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  // Cleanup media recording streams and typing debounce timer on unmount
  React.useEffect(() => {
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      if (audioStreamRef.current) {
        audioStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const startVoiceRecording = async () => {
    try {
      closeAllPopovers();
      if (!room_id) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Please select a conversation first",
          })
        );
        return;
      }
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Audio recording is not supported on this device/browser.",
          })
        );
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;
      audioChunksRef.current = [];

      let mimeType = "";
      if (typeof MediaRecorder !== "undefined") {
        if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) {
          mimeType = "audio/webm;codecs=opus";
        } else if (MediaRecorder.isTypeSupported("audio/webm")) {
          mimeType = "audio/webm";
        } else if (MediaRecorder.isTypeSupported("audio/mp4")) {
          mimeType = "audio/mp4";
        } else if (MediaRecorder.isTypeSupported("audio/aac")) {
          mimeType = "audio/aac";
        }
      }

      const options = mimeType ? { mimeType } : undefined;
      const recorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.start(100);
      setIsRecording(true);
      if (socket.connected && room_id) socket.emit("typing_status", { conversation_id: room_id, to, status: "recording" });
      setRecordingDuration(0);

      if (typeof navigator !== "undefined" && navigator.vibrate) {
        try {
          navigator.vibrate(40);
        } catch {}
      }

      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      console.error("Microphone permission or capture error:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message: "Microphone permission is required to record voice messages.",
        })
      );
    }
  };

  const cancelVoiceRecording = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }
    audioChunksRef.current = [];
    setIsRecording(false);
    setRecordingDuration(0);
    if (socket.connected && room_id) {
      socket.emit("typing_status", { conversation_id: room_id, to, status: "stopped" });
    }

    if (typeof navigator !== "undefined" && navigator.vibrate) {
      try {
        navigator.vibrate(30);
      } catch {}
    }
  };

  const stopAndSendVoiceRecording = () => {
    if (!mediaRecorderRef.current || !isRecording) return;
    const finalDuration = recordingDuration;

    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }

    const recorder = mediaRecorderRef.current;
    recorder.onstop = () => {
      const mimeType = recorder.mimeType || "audio/webm";
      const ext = mimeType.includes("mp4") ? "mp4" : mimeType.includes("aac") ? "aac" : mimeType.includes("ogg") ? "ogg" : "webm";
      const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });

      if (audioBlob.size < 300 && finalDuration < 1) {
        dispatch(
          showSnackbar({
            severity: "info",
            message: "Voice message too short",
          })
        );
        cancelVoiceRecording();
        return;
      }

      if (!socket.connected) {
        dispatch(showSnackbar({ severity: "error", message: "You are offline. Voice message was not sent." }));
        cancelVoiceRecording();
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => {
        dispatch(showSnackbar({ severity: "error", message: "Could not read recorded audio." }));
      };
      reader.onloadend = () => {
        const base64Audio = reader.result;
        const tempId = `temp_voice_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const durationSec = Math.max(1, finalDuration);
        const fileName = `voice_${Date.now()}.${ext}`;

        const optimisticVoice = {
          id: tempId,
          temp_id: tempId,
          type: "msg",
          subtype: "Voice",
          message: `🎤 Voice message (${formatRecordingTime(durationSec)})`,
          file: base64Audio,
          url: base64Audio,
          fileName,
          duration: durationSec,
          created_at: new Date().toISOString(),
          incoming: false,
          outgoing: true,
          status: "sending",
          seen: false,
          from,
          to,
        };

        dispatch(AddDirectMessage(optimisticVoice));
        dispatch(
          UpdateConversationOnNewMessage({
            conversation_id: room_id,
            message: optimisticVoice,
            is_current: true,
          })
        );

        socket.emit(
          "file_message",
          {
            temp_id: tempId,
            to,
            from,
            text: `🎤 Voice message (${formatRecordingTime(durationSec)})`,
            file: base64Audio,
            url: base64Audio,
            fileName,
            duration: durationSec,
            conversation_id: room_id,
            type: "Voice",
          },
          (res) => {
            if (res?.status === "error") {
              dispatch(showSnackbar({ severity: "error", message: res.message || "Voice upload failed" }));
            }
          }
        );
        socket.emit("typing_status", { conversation_id: room_id, to, status: "stopped" });

        if (typeof navigator !== "undefined" && navigator.vibrate) {
          try {
            navigator.vibrate([30, 40, 30]);
          } catch {}
        }
      };
      reader.readAsDataURL(audioBlob);

      if (audioStreamRef.current) {
        audioStreamRef.current.getTracks().forEach((t) => t.stop());
        audioStreamRef.current = null;
      }
      audioChunksRef.current = [];
    };

    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    setIsRecording(false);
    setRecordingDuration(0);
  };

  const handleAudioFilePicked = (file) => {
    if (!file || !room_id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to send audio." }));
      return;
    }
    if (!file.type || !file.type.startsWith("audio/")) {
      dispatch(showSnackbar({ severity: "error", message: "Please select a valid audio file." }));
      return;
    }
    if (file.size > 7.5 * 1024 * 1024) {
      dispatch(showSnackbar({ severity: "error", message: "Audio file exceeds 7.5 MB upload limit." }));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => dispatch(showSnackbar({ severity: "error", message: "Failed to read audio file." }));
    reader.onload = (ev) => {
      const dataUrl = ev.target.result;
      const tempId = `temp_audio_${Date.now()}`;
      const optimisticAudio = {
        id: tempId,
        temp_id: tempId,
        type: "msg",
        subtype: "Voice",
        message: `🎵 Audio: ${file.name}`,
        file: dataUrl,
        url: dataUrl,
        fileName: file.name,
        duration: 0,
        created_at: new Date().toISOString(),
        incoming: false,
        outgoing: true,
        status: "sending",
        seen: false,
        from,
        to,
      };
      dispatch(AddDirectMessage(optimisticAudio));
      socket.emit("file_message", {
        temp_id: tempId,
        to,
        from,
        text: `🎵 Audio: ${file.name}`,
        file: dataUrl,
        url: dataUrl,
        fileName: file.name,
        conversation_id: room_id,
        type: "Voice",
      });
      dispatch(
        showSnackbar({
          severity: "success",
          message: `Audio "${file.name}" sent`,
        })
      );
    };
    reader.readAsDataURL(file);
  };

  const inputRef = React.useRef(null);
  const imageInputRef = React.useRef(null);
  const docInputRef = React.useRef(null);

  const { room_id, user, all_users = [] } = useSelector((state) => state.app);
  const { conversations = [], current_conversation, replying_to } = useSelector(
    (state) => state.conversation.direct_chat
  );
  const { user_id } = useSelector((state) => state.auth);

  React.useEffect(() => {
    if (room_id) {
      setValue(getDraft(`direct_${room_id}`));
    }
  }, [room_id]);

  const from = (
    user_id ||
    (typeof window !== "undefined" ? window.localStorage.getItem("user_id") : "")
  )?.toString();

  // Robust recipient user_id resolution
  const to = React.useMemo(() => {
    const currentChat = (conversations || []).find(
      (c) => c?.id?.toString() === room_id?.toString()
    );
    if (currentChat?.user_id) return currentChat.user_id.toString();
    if (current_conversation?.user_id) return current_conversation.user_id.toString();

    if (Array.isArray(current_conversation?.participants)) {
      const other = current_conversation.participants.find(
        (p) => (p?._id || p)?.toString() !== from
      );
      if (other) return (other?._id || other)?.toString();
    }
    if (Array.isArray(currentChat?.participants)) {
      const other = currentChat.participants.find(
        (p) => (p?._id || p)?.toString() !== from
      );
      if (other) return (other?._id || other)?.toString();
    }
    return "";
  }, [conversations, current_conversation, room_id, from]);

  React.useEffect(() => {
    const handleFocus = () => {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
    };
    window.addEventListener("focus_chat_input", handleFocus);
    return () => {
      window.removeEventListener("focus_chat_input", handleFocus);
    };
  }, []);

  const closeAllPopovers = () => {
    setOpenActions(false);
    setOpenPicker(false);
    setOpenStickers(false);
  };

  // Handle selecting an image file -> open Instagram Story Photo Editor!
  const handleImageFilePicked = (file) => {
    if (!file) return;
    if (!file.type || !file.type.startsWith("image/") || file.type === "image/svg+xml") {
      dispatch(showSnackbar({ severity: "error", message: "Unsupported image format (PNG, JPEG, WEBP, GIF only)." }));
      return;
    }
    if (file.size > 7.5 * 1024 * 1024) {
      dispatch(showSnackbar({ severity: "error", message: "Image exceeds 7.5 MB upload limit." }));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => dispatch(showSnackbar({ severity: "error", message: "Failed to read image file." }));
    reader.onload = (ev) => {
      setEditorImageSrc(ev.target.result);
    };
    reader.readAsDataURL(file);
  };

  // Handle sending the edited photo from PhotoEditorModal
  const handleSendEditedPhoto = ({ dataUrl, caption, song }) => {
    if (!room_id) {
      dispatch(
        showSnackbar({
          severity: "warning",
          message: "Please select a conversation first",
        })
      );
      return;
    }

    if (!socket.connected) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: "You are offline. Reconnect to send photos.",
        })
      );
      return;
    }

    const finalCaption =
      caption ||
      value.trim() ||
      (song?.title ? `🎵 ${song.title} - ${song.artist || ""}`.trim() : "");

    const tempId = `temp_media_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    const optimisticMedia = {
      id: tempId,
      temp_id: tempId,
      type: "msg",
      subtype: "Media",
      message: finalCaption,
      file: dataUrl,
      url: dataUrl,
      song: song || null,
      created_at: new Date().toISOString(),
      incoming: false,
      outgoing: true,
      status: "sending",
      seen: false,
      from,
      to,
    };

    dispatch(AddDirectMessage(optimisticMedia));

    dispatch(
      UpdateConversationOnNewMessage({
        conversation_id: room_id,
        message: {
          ...optimisticMedia,
          text: finalCaption,
        },
        is_current: true,
      })
    );

    socket.emit(
      "file_message",
      {
        temp_id: tempId,
        to,
        from,
        text: finalCaption,
        file: dataUrl,
        url: dataUrl,
        song: song || undefined,
        conversation_id: room_id,
        type: "Media",
      },
      (res) => {
        if (res?.status === "error") {
          dispatch(
            showSnackbar({
              severity: "error",
              message: res.message || "Photo upload failed.",
            })
          );
          return;
        }
        dispatch(
          showSnackbar({
            severity: "success",
            message: song ? `Photo shared with "${song.title}" 🎵` : "Photo sent!",
          })
        );
      }
    );

    setEditorImageSrc(null);
    setValue("");
  };

  // Handle Document upload (honest size enforcement — never fake-send filename only!)
  const handleDocFilePicked = (file) => {
    if (!file || !room_id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to send documents." }));
      return;
    }
    if (file.size > 7.5 * 1024 * 1024) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: `Document exceeds the 7.5 MB limit ("${file.name}"). Please compress or share a smaller file.`,
        })
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      dispatch(showSnackbar({ severity: "error", message: "Failed to read document file." }));
    };
    reader.onload = (ev) => {
      socket.emit(
        "file_message",
        {
          to,
          from,
          text: value.trim() || file.name,
          file: ev.target.result,
          url: ev.target.result,
          fileName: file.name,
          conversation_id: room_id,
          type: "Document",
        },
        (res) => {
          if (res?.status === "error") {
            dispatch(showSnackbar({ severity: "error", message: res.message || "Document upload failed." }));
            return;
          }
          setValue("");
          dispatch(
            showSnackbar({
              severity: "success",
              message: `Document "${file.name}" sent`,
            })
          );
        }
      );
    };
    reader.readAsDataURL(file);
  };

  // Handle Sticker selection
  const handleSendSticker = ({ dataUrl, label }) => {
    if (!room_id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to send stickers." }));
      return;
    }
    socket.emit(
      "file_message",
      {
        to,
        from,
        text: label || "",
        file: dataUrl,
        url: dataUrl,
        conversation_id: room_id,
        type: "Media",
      },
      (res) => {
        if (res?.status === "error") {
          dispatch(showSnackbar({ severity: "error", message: res.message || "Could not send sticker." }));
        }
      }
    );
  };

  // Handle Contact card sharing
  const handleSendContactCard = (contactName, contactDetail) => {
    if (!room_id) return;
    if (!socket.connected) {
      dispatch(showSnackbar({ severity: "error", message: "You are offline. Reconnect to share contacts." }));
      return;
    }
    socket.emit(
      "text_message",
      {
        to,
        from,
        message: `📇 Contact Card: ${contactName}${
          contactDetail ? ` (${contactDetail})` : ""
        }`,
        conversation_id: room_id,
        type: "Text",
        reply: "",
      },
      (res) => {
        if (res?.status === "error") {
          dispatch(showSnackbar({ severity: "error", message: res.message || "Could not share contact." }));
          return;
        }
        setOpenContactModal(false);
        dispatch(
          showSnackbar({
            severity: "success",
            message: `Shared contact: ${contactName}`,
          })
        );
      }
    );
  };

  const handleActionTrigger = (actionId) => {
    closeAllPopovers();
    switch (actionId) {
      case "voice":
        startVoiceRecording();
        break;
      case "audio":
        audioInputRef.current?.click();
        break;
      case "photo":
        imageInputRef.current?.click();
        break;
      case "camera":
        setOpenCamera(true);
        break;
      case "document":
        docInputRef.current?.click();
        break;
      case "sticker":
        setOpenStickers(true);
        break;
      case "contact":
        setOpenContactModal(true);
        break;
      default:
        break;
    }
  };

  const handleSendMessage = async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!room_id) {
      return;
    }

    const useE2EE = isChatE2EEEnabled(room_id);
    let wireMessage = trimmed;
    let encrypted = false;
    let encryptionMeta = null;

    if (useE2EE) {
      try {
        let peerPub = to ? getCachedRemotePublicKey(to) : "";
        if (!peerPub && to) {
          const res = await featuresApi.getPublicKey(to);
          peerPub = res?.data?.data?.publicKey || "";
          if (peerPub) cacheRemotePublicKey(to, peerPub);
        }
        if (!peerPub) {
          dispatch(
            showSnackbar({
              severity: "error",
              message: "E2EE is ON, but contact's device key is unavailable. Disable E2EE or wait for them to open the E2EE tab.",
            })
          );
          return;
        }
        const enc = await encryptTextForPeer(from, peerPub, trimmed);
        if (!enc?.ciphertext) {
          dispatch(
            showSnackbar({
              severity: "error",
              message: "Could not encrypt message on this device. Message not sent.",
            })
          );
          return;
        }
        wireMessage = enc.ciphertext;
        encrypted = true;
        encryptionMeta = enc.encryptionMeta;
      } catch {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Unable to fetch contact's E2EE key right now. Message not sent.",
          })
        );
        return;
      }
    }

    const isUrl = !encrypted && /^https?:\/\/\S+$/i.test(trimmed);
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const msgType = replying_to ? "Reply" : isUrl ? "Link" : "Text";
    const replyText = replying_to
      ? (String(replying_to.message || "").startsWith("e2ee:")
          ? "Encrypted message"
          : replying_to.message) ||
        (replying_to.subtype === "img" || replying_to.subtype === "Media"
          ? "Photo"
          : "Attachment")
      : "";

    // 1. Optimistic UI update: sender sees readable text immediately
    const optimisticMsg = {
      id: tempId,
      temp_id: tempId,
      type: "msg",
      subtype: msgType,
      message: trimmed,
      reply: replyText,
      encrypted,
      encryptionMeta,
      created_at: new Date().toISOString(),
      incoming: false,
      outgoing: true,
      status: "sending",
      seen: false,
      from,
      to,
    };

    dispatch(AddDirectMessage(optimisticMsg));

    dispatch(
      UpdateConversationOnNewMessage({
        conversation_id: room_id,
        message: {
          ...optimisticMsg,
          text: encrypted ? "🔒 Encrypted message" : trimmed,
        },
        is_current: true,
      })
    );

    // 2. Emit over socket with temp_id (or queue in offline outbox if disconnected)
    const msgPayload = {
      temp_id: tempId,
      to,
      from,
      message: wireMessage,
      conversation_id: room_id,
      type: msgType,
      reply: replyText,
      ...(encrypted ? { encrypted: true, encryptionMeta } : {}),
    };
    if (socket.connected) {
      socket.emit("text_message", msgPayload);
      socket.emit("typing_status", { conversation_id: room_id, to, status: "stopped" });
    } else {
      enqueueOutboxEvent("text_message", msgPayload);
      dispatch(
        showSnackbar({
          severity: "info",
          message: "Offline — message queued and will send on reconnect.",
        })
      );
    }

    if (replying_to) {
      dispatch(ClearReplyingTo());
    }

    if (room_id) clearDraft(`direct_${room_id}`);
    setValue("");
    closeAllPopovers();
  };

  // Also support pasting an image from clipboard directly into the chat input!
  const handlePaste = (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type.indexOf("image") !== -1) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          handleImageFilePicked(file);
          break;
        }
      }
    }
  };

  const contactListOptions = React.useMemo(() => {
    const myName = `${user?.firstName || "My"} ${user?.lastName || "Contact"}`.trim();
    const list = [
      {
        id: "me",
        name: `${myName} (Me)`,
        detail: user?.email || "Trackon User",
        img: getAvatarUrl(user?.avatar, user?.firstName),
      },
    ];
    (conversations || []).forEach((c) => {
      if (c?.name) {
        list.push({
          id: c.id,
          name: c.name,
          detail: c.about || "Trackon Contact",
          img: c.img,
        });
      }
    });
    (all_users || []).forEach((u) => {
      const fullName = `${u?.firstName || ""} ${u?.lastName || ""}`.trim();
      if (fullName && !list.some((item) => item.name === fullName)) {
        list.push({
          id: u._id,
          name: fullName,
          detail: u.email || "Trackon Contact",
          img: getAvatarUrl(u?.avatar, u?.firstName),
        });
      }
    });
    return list;
  }, [user, conversations, all_users]);

  return (
    <Box
      sx={{
        width: "100%",
        flexShrink: 0,
        backgroundColor:
          theme.palette.mode === "light"
            ? "#F8FAFF"
            : theme.palette.background.paper,
        boxShadow: "0px 0px 2px rgba(0, 0, 0, 0.25)",
        position: "relative",
      }}
    >
      {/* Hidden File Inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImageFilePicked(file);
          e.target.value = "";
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleAudioFilePicked(file);
          e.target.value = "";
        }}
      />
      <input
        ref={docInputRef}
        type="file"
        accept=".pdf,.doc,.docx,.txt,.zip,.rar,.xls,.xlsx,.ppt,.pptx,.csv,application/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleDocFilePicked(file);
          e.target.value = "";
        }}
      />

      {/* REPLY PREVIEW BAR */}
      {replying_to && (
        <Box
          sx={{
            px: { xs: 1.5, sm: 2 },
            py: 1,
            backgroundColor:
              theme.palette.mode === "light"
                ? alpha(theme.palette.primary.main, 0.08)
                : alpha(theme.palette.primary.main, 0.16),
            borderTop: `1px solid ${theme.palette.divider}`,
            borderLeft: `4px solid ${theme.palette.primary.main}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Box sx={{ minWidth: 0, flexGrow: 1, pr: 1 }}>
            <Typography
              variant="caption"
              sx={{
                fontWeight: 600,
                color: theme.palette.primary.main,
                display: "block",
              }}
            >
              Replying to{" "}
              {replying_to.incoming
                ? current_conversation?.name || "User"
                : "yourself"}
            </Typography>
            <Typography
              variant="body2"
              sx={{
                color: "text.secondary",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontSize: "0.85rem",
              }}
            >
              {replying_to.message ||
                (replying_to.subtype === "img" || replying_to.subtype === "Media"
                  ? "Photo"
                  : "Attachment")}
            </Typography>
          </Box>
          <IconButton size="small" onClick={() => dispatch(ClearReplyingTo())}>
            <X size={16} />
          </IconButton>
        </Box>
      )}

      {/* ================= ATTACHMENT MENU POPUP (OUTSIDE TEXTFIELD SO CLICKS ALWAYS WORK) ================= */}
      {openActions && (
        <Paper
          elevation={8}
          sx={{
            position: "absolute",
            bottom: "100%",
            left: { xs: 8, sm: 16 },
            mb: 1,
            p: 1.25,
            width: { xs: "calc(100vw - 16px)", sm: 290 },
            maxWidth: 310,
            borderRadius: 3,
            zIndex: 1200,
            bgcolor:
              theme.palette.mode === "light"
                ? "#ffffff"
                : theme.palette.background.paper,
            border: `1px solid ${theme.palette.divider}`,
          }}
        >
          <Stack spacing={0.5}>
            {ATTACHMENT_ACTIONS.map((item) => (
              <Stack
                key={item.id}
                direction="row"
                alignItems="center"
                spacing={1.5}
                onClick={() => handleActionTrigger(item.id)}
                sx={{
                  p: 1,
                  borderRadius: 2,
                  cursor: "pointer",
                  transition: "background-color 0.15s ease",
                  "&:hover": {
                    bgcolor:
                      theme.palette.mode === "light"
                        ? "rgba(0,0,0,0.04)"
                        : "rgba(255,255,255,0.06)",
                  },
                }}
              >
                <Fab
                  size="small"
                  sx={{
                    width: 38,
                    height: 38,
                    minHeight: 38,
                    bgcolor: item.color,
                    color: "#fff",
                    boxShadow: "none",
                    "&:hover": { bgcolor: item.color },
                  }}
                >
                  {item.icon}
                </Fab>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle2" fontWeight={700} lineHeight={1.2}>
                    {item.title}
                  </Typography>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    noWrap
                    sx={{ display: "block" }}
                  >
                    {item.subtitle}
                  </Typography>
                </Box>
              </Stack>
            ))}
          </Stack>
        </Paper>
      )}

      {/* ================= STICKER PICKER POPOVER ================= */}
      <StickerPickerPopover
        open={openStickers}
        onClose={() => setOpenStickers(false)}
        onSelectSticker={handleSendSticker}
      />

      {/* ================= EMOJI PICKER ================= */}
      {openPicker && (
        <Box
          sx={{
            position: "absolute",
            bottom: "100%",
            right: isMobile
              ? 8
              : searchParams.get("open") === "true"
              ? 20
              : 80,
            mb: 1,
            maxWidth: "calc(100vw - 16px)",
            zIndex: 1200,
          }}
        >
          <Picker
            theme={theme.palette.mode}
            data={data}
            onEmojiSelect={(emoji) => {
              setValue((prev) => prev + (emoji.native || ""));
            }}
          />
        </Box>
      )}

      {/* ================= KEYBOARD / INPUT BAR & LIVE VOICE RECORDING ================= */}
      <Stack
        direction="row"
        alignItems="center"
        spacing={{ xs: 0.75, sm: 1.5 }}
        sx={{
          px: { xs: 1, sm: 1.5 },
          pt: { xs: 0.5, sm: 0.75 },
          pb: { xs: "max(6px, var(--safe-bottom, 0px))", sm: 0.75 },
          width: "100%",
          boxSizing: "border-box",
        }}
      >
        {isRecording ? (
          /* Live Voice Recording Bar */
          <Box
            sx={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              px: { xs: 1.25, sm: 2 },
              py: 0.5,
              backgroundColor:
                theme.palette.mode === "light"
                  ? alpha("#EF4444", 0.08)
                  : alpha("#EF4444", 0.16),
              borderRadius: 2.5,
              border: `1px solid ${alpha("#EF4444", 0.35)}`,
              height: { xs: 44, sm: 48 },
              boxSizing: "border-box",
            }}
          >
            {/* Blinking red dot & live recording timer */}
            <Stack direction="row" alignItems="center" spacing={1.25}>
              <Box
                sx={{
                  width: 12,
                  height: 12,
                  borderRadius: "50%",
                  bgcolor: "#EF4444",
                  boxShadow: "0 0 0 0 rgba(239, 68, 68, 0.7)",
                  animation: "pulseVoiceRec 1.2s infinite",
                  "@keyframes pulseVoiceRec": {
                    "0%": { transform: "scale(0.95)", boxShadow: "0 0 0 0 rgba(239, 68, 68, 0.7)" },
                    "70%": { transform: "scale(1.2)", boxShadow: "0 0 0 8px rgba(239, 68, 68, 0)" },
                    "100%": { transform: "scale(0.95)", boxShadow: "0 0 0 0 rgba(239, 68, 68, 0)" },
                  },
                }}
              />
              <Typography
                variant="subtitle2"
                sx={{
                  color: "#EF4444",
                  fontWeight: 700,
                  fontFamily: "monospace",
                  fontSize: "1rem",
                  letterSpacing: "0.5px",
                }}
              >
                {formatRecordingTime(recordingDuration)}
              </Typography>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  display: { xs: "none", sm: "inline-block" },
                  ml: 0.5,
                }}
              >
                Recording voice message...
              </Typography>
            </Stack>

            {/* Audio Waveform animation bars */}
            <Stack direction="row" alignItems="center" spacing={0.5} sx={{ display: { xs: "none", md: "flex" } }}>
              {[12, 22, 16, 28, 18, 26, 14, 20, 10].map((h, i) => (
                <Box
                  key={i}
                  sx={{
                    width: 3,
                    height: h,
                    borderRadius: 1,
                    bgcolor: "#EF4444",
                    opacity: 0.85,
                    animation: "waveRec 0.8s ease-in-out infinite alternate",
                    animationDelay: `${i * 0.08}s`,
                    "@keyframes waveRec": {
                      "0%": { height: 6 },
                      "100%": { height: h },
                    },
                  }}
                />
              ))}
            </Stack>

            {/* Trash / Cancel Button */}
            <Tooltip title="Cancel recording">
              <IconButton
                onClick={cancelVoiceRecording}
                size="small"
                sx={{
                  color: "#EF4444",
                  bgcolor: alpha("#EF4444", 0.12),
                  "&:hover": { bgcolor: alpha("#EF4444", 0.22) },
                }}
              >
                <Trash size={20} weight="bold" />
              </IconButton>
            </Tooltip>
          </Box>
        ) : (
          /* Normal Message Input Box */
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <StyledInput
              hiddenLabel
              inputRef={inputRef}
              fullWidth
              placeholder="Write a message..."
              variant="filled"
              value={value}
              onChange={(e) => {
                const next = e.target.value;
                setValue(next);
                if (room_id) {
                  saveDraft(`direct_${room_id}`, next);
                  if (socket.connected) {
                    socket.emit("typing_status", {
                      conversation_id: room_id,
                      to,
                      status: next.trim() ? "typing" : "stopped",
                    });
                    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                    typingTimerRef.current = setTimeout(() => {
                      socket.emit("typing_status", { conversation_id: room_id, to, status: "stopped" });
                    }, 2200);
                  }
                }
              }}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              InputProps={{
                disableUnderline: true,
                sx: {
                  borderRadius: 2.5,
                  pl: { xs: 0.5, sm: 1 },
                  pr: { xs: 0.5, sm: 1 },
                  alignItems: "center",
                },
                startAdornment: (
                  <InputAdornment
                    position="start"
                    sx={{
                      mr: { xs: 0.25, sm: 0.5 },
                      mt: "0 !important",
                      mb: "0 !important",
                      alignSelf: "center",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      height: "100%",
                    }}
                  >
                    <Tooltip title="Attach photos, voice note, docs, contacts">
                      <IconButton
                        size={isMobile ? "small" : "medium"}
                        onClick={() => {
                          setOpenActions((prev) => !prev);
                          setOpenPicker(false);
                          setOpenStickers(false);
                        }}
                        color={openActions ? "primary" : "default"}
                        sx={{
                          p: { xs: 0.5, sm: 0.75 },
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <LinkSimple size={21} style={{ display: "block" }} />
                      </IconButton>
                    </Tooltip>
                  </InputAdornment>
                ),
                endAdornment: (
                  <InputAdornment
                    position="end"
                    sx={{
                      mt: "0 !important",
                      mb: "0 !important",
                      alignSelf: "center",
                      display: "flex",
                      alignItems: "center",
                      height: "100%",
                    }}
                  >
                    <Stack direction="row" alignItems="center" spacing={0.25}>
                      {!isMobile && (
                        <Tooltip title="Share & Edit Photo (Filters, Birthday, Song)">
                          <IconButton
                            size="small"
                            onClick={() => handleActionTrigger("photo")}
                          >
                            <ImageIcon size={21} />
                          </IconButton>
                        </Tooltip>
                      )}

                      <Tooltip title="Take Photo with Camera">
                        <IconButton
                          size="small"
                          onClick={() => handleActionTrigger("camera")}
                        >
                          <Camera size={20} />
                        </IconButton>
                      </Tooltip>

                      {!isMobile && (
                        <Tooltip title="Stickers">
                          <IconButton
                            size="small"
                            color={openStickers ? "primary" : "default"}
                            onClick={() => {
                              setOpenStickers((prev) => !prev);
                              setOpenPicker(false);
                              setOpenActions(false);
                            }}
                          >
                            <Sticker size={21} />
                          </IconButton>
                        </Tooltip>
                      )}

                      <Tooltip title="Emojis">
                        <IconButton
                          size="small"
                          color={openPicker ? "primary" : "default"}
                          onClick={() => {
                            setOpenPicker((prev) => !prev);
                            setOpenStickers(false);
                            setOpenActions(false);
                          }}
                        >
                          <Smiley size={20} />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  </InputAdornment>
                ),
              }}
            />
          </Box>
        )}

        {/* Time Chat Quick Trigger (Send later like 15 min or fixed time) */}
        {!isRecording && room_id && (
          <Tooltip title="Time Chat (send later / fixed time)">
            <IconButton
              size="small"
              onClick={() => setOpenTimeChat(true)}
              sx={{
                width: { xs: 40, sm: 44 },
                height: { xs: 40, sm: 44 },
                flexShrink: 0,
                bgcolor: alpha(theme.palette.primary.main, 0.1),
                color: theme.palette.primary.main,
                borderRadius: 2,
                "&:hover": {
                  bgcolor: alpha(theme.palette.primary.main, 0.18),
                },
              }}
            >
              <Timer size={21} weight="duotone" />
            </IconButton>
          </Tooltip>
        )}

        {/* Action Button: Send Voice if recording, Send Text if typed, Mic if empty */}
        <Box
          sx={{
            width: { xs: 44, sm: 48 },
            height: { xs: 44, sm: 48 },
            flexShrink: 0,
            backgroundColor: isRecording ? "#10B981" : theme.palette.primary.main,
            borderRadius: 2,
            transition: "background-color 0.2s ease",
          }}
        >
          <Stack
            sx={{ width: "100%", height: "100%" }}
            alignItems="center"
            justifyContent="center"
          >
            {isRecording ? (
              <Tooltip title="Send Voice Message">
                <IconButton
                  onClick={stopAndSendVoiceRecording}
                  sx={{ width: "100%", height: "100%" }}
                >
                  <PaperPlaneTilt color="#fff" size={21} weight="fill" />
                </IconButton>
              </Tooltip>
            ) : value.trim().length > 0 ? (
              <Tooltip title="Send Message">
                <IconButton
                  onClick={handleSendMessage}
                  sx={{ width: "100%", height: "100%" }}
                >
                  <PaperPlaneTilt color="#fff" size={20} weight="fill" />
                </IconButton>
              </Tooltip>
            ) : (
              <Tooltip title="Record voice message (Tap to record)">
                <IconButton
                  onClick={startVoiceRecording}
                  sx={{ width: "100%", height: "100%" }}
                >
                  <Microphone color="#fff" size={22} weight="fill" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        </Box>
      </Stack>

            {/* ================= INSTAGRAM STORY PHOTO EDITOR MODAL ================= */}
      <PhotoEditorModal
        open={Boolean(editorImageSrc)}
        imageSrc={editorImageSrc}
        initialCaption={value}
        onClose={() => setEditorImageSrc(null)}
        onSend={handleSendEditedPhoto}
      />

      {/* ================= LIVE CAMERA CAPTURE MODAL ================= */}
      <CameraCaptureModal
        open={openCamera}
        onClose={() => setOpenCamera(false)}
        onCapture={(capturedDataUrl) => {
          setOpenCamera(false);
          setEditorImageSrc(capturedDataUrl);
        }}
      />

      {/* ================= TIME CHAT DIALOG ================= */}
      <TimeChatDialog
        open={openTimeChat}
        onClose={() => setOpenTimeChat(false)}
        scope="direct"
        conversationId={room_id}
        toUserId={to}
        recipientName={current_conversation?.name || "Contact"}
        initialText={value}
        onScheduled={() => {
          if (room_id) clearDraft(`direct_${room_id}`);
          setValue("");
        }}
      />

      {/* ================= SHARE CONTACT MODAL ================= */}
      <Dialog
        open={openContactModal}
        onClose={() => setOpenContactModal(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Share a Contact</DialogTitle>
        <DialogContent dividers sx={{ p: 0, maxHeight: 320 }}>
          <List disablePadding>
            {contactListOptions.map((c) => (
              <ListItemButton
                key={c.id}
                onClick={() => handleSendContactCard(c.name, c.detail)}
              >
                <ListItemAvatar>
                  <Avatar src={c.img} alt={c.name}>
                    {(c.name || "U")[0]}
                  </Avatar>
                </ListItemAvatar>
                <ListItemText
                  primary={c.name}
                  secondary={c.detail}
                  primaryTypographyProps={{ fontWeight: 600 }}
                />
              </ListItemButton>
            ))}
          </List>
        </DialogContent>
      </Dialog>
    </Box>
  );
};

export default Footer;