import {
  getNotificationPermission,
  playNotificationSong,
  requestNotificationPermission,
  showOutsideNotification,
  unlockAudio,
} from "./notification";

const STORAGE_CAMERA = "perm_camera_status";
const STORAGE_MIC = "perm_microphone_status";
const STORAGE_SOUND = "perm_sound_confirmed";
const STORAGE_MEDIA = "perm_media_confirmed";

export const isAndroidNativeApp = () =>
  typeof window !== "undefined" &&
  Boolean(window.AndroidNotificationBridge?.getPermissionsStatus);

export const openNativeAppSettings = () => {
  if (
    typeof window !== "undefined" &&
    window.AndroidNotificationBridge?.openAppSettings
  ) {
    try {
      window.AndroidNotificationBridge.openAppSettings();
      return true;
    } catch {
      return false;
    }
  }
  return false;
};

async function queryWebPermission(name, storageKey) {
  if (typeof window === "undefined") return "unsupported";
  if (navigator?.permissions?.query) {
    try {
      const res = await navigator.permissions.query({ name });
      if (res && res.state) {
        return res.state; // "granted" | "denied" | "prompt"
      }
    } catch {
      // Safari / some WebViews don't support querying camera/microphone
    }
  }
  const cached = window.localStorage.getItem(storageKey);
  return cached || "prompt";
}

export const getSoundPermissionStatus = () => {
  if (typeof window === "undefined") return "unsupported";
  const enabled = window.localStorage.getItem("chat_sound_enabled");
  if (enabled === "false") return "denied";
  const confirmed = window.localStorage.getItem(STORAGE_SOUND) === "true";
  return confirmed ? "granted" : "prompt";
};

export const getAllPermissionsStatus = async () => {
  if (typeof window === "undefined") {
    return {
      camera: "unsupported",
      microphone: "unsupported",
      sound: "unsupported",
      notifications: "unsupported",
      media: "unsupported",
      fullScreenIntent: "unsupported",
      batteryOptimization: "unsupported",
    };
  }

  if (isAndroidNativeApp()) {
    try {
      const raw = window.AndroidNotificationBridge.getPermissionsStatus();
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw || {};
      const notifStatus = parsed.notifications
        ? "granted"
        : parsed.notificationsPermanentlyDenied
          ? "denied"
          : "prompt";
      const fullScreenStatus =
        parsed.fullScreenIntent === undefined
          ? "granted"
          : parsed.fullScreenIntent
            ? "granted"
            : "prompt";
      const batteryStatus = parsed.batteryOptimization ? "granted" : "prompt";
      return {
        camera: parsed.camera ? "granted" : "prompt",
        microphone: parsed.microphone ? "granted" : "prompt",
        sound: getSoundPermissionStatus(),
        notifications: notifStatus,
        media: parsed.media ? "granted" : "prompt",
        fullScreenIntent: fullScreenStatus,
        batteryOptimization: batteryStatus,
      };
    } catch {
      // Fallback to standard checks
    }
  }

  const [camera, microphone] = await Promise.all([
    queryWebPermission("camera", STORAGE_CAMERA),
    queryWebPermission("microphone", STORAGE_MIC),
  ]);

  const notifications = getNotificationPermission();
  const sound = getSoundPermissionStatus();
  const media =
    window.localStorage.getItem(STORAGE_MEDIA) === "true"
      ? "granted"
      : "prompt";

  return {
    camera,
    microphone,
    sound,
    notifications,
    media,
    fullScreenIntent: "unsupported",
    batteryOptimization: "unsupported",
  };
};

export const hasAnyPendingPermission = (statuses) => {
  if (!statuses) return true;
  if (statuses.camera !== "granted" && statuses.camera !== "unavailable") {
    return true;
  }
  if (statuses.microphone !== "granted" && statuses.microphone !== "unavailable") {
    return true;
  }
  if (statuses.sound !== "granted") {
    return true;
  }
  if (
    statuses.notifications !== "granted" &&
    statuses.notifications !== "unsupported"
  ) {
    return true;
  }
  if (isAndroidNativeApp() && statuses.media !== "granted") {
    return true;
  }
  if (
    isAndroidNativeApp() &&
    statuses.fullScreenIntent &&
    statuses.fullScreenIntent !== "granted" &&
    statuses.fullScreenIntent !== "unsupported"
  ) {
    return true;
  }
  return false;
};

const stopMediaTracks = (stream) => {
  try {
    if (stream && typeof stream.getTracks === "function") {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
    }
  } catch {}
};

export const requestCameraPermission = async () => {
  if (typeof window === "undefined") return "unsupported";

  if (
    isAndroidNativeApp() &&
    window.AndroidNotificationBridge?.requestSinglePermission
  ) {
    try {
      window.AndroidNotificationBridge.requestSinglePermission("camera");
    } catch {}
  }

  if (!navigator?.mediaDevices?.getUserMedia) {
    return isAndroidNativeApp()
      ? (await getAllPermissionsStatus()).camera
      : "unsupported";
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    stopMediaTracks(stream);
    window.localStorage.setItem(STORAGE_CAMERA, "granted");
    return "granted";
  } catch (err) {
    const name = err?.name || "";
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      window.localStorage.setItem(STORAGE_CAMERA, "unavailable");
      return "unavailable";
    }
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      window.localStorage.setItem(STORAGE_CAMERA, "denied");
      return "denied";
    }
    return (await getAllPermissionsStatus()).camera;
  }
};

export const requestMicrophonePermission = async () => {
  if (typeof window === "undefined") return "unsupported";

  if (
    isAndroidNativeApp() &&
    window.AndroidNotificationBridge?.requestSinglePermission
  ) {
    try {
      window.AndroidNotificationBridge.requestSinglePermission("microphone");
    } catch {}
  }

  if (!navigator?.mediaDevices?.getUserMedia) {
    return isAndroidNativeApp()
      ? (await getAllPermissionsStatus()).microphone
      : "unsupported";
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stopMediaTracks(stream);
    window.localStorage.setItem(STORAGE_MIC, "granted");
    return "granted";
  } catch (err) {
    const name = err?.name || "";
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      window.localStorage.setItem(STORAGE_MIC, "unavailable");
      return "unavailable";
    }
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      window.localStorage.setItem(STORAGE_MIC, "denied");
      return "denied";
    }
    return (await getAllPermissionsStatus()).microphone;
  }
};

export const requestSoundPermission = () => {
  if (typeof window === "undefined") return "unsupported";
  window.localStorage.setItem("chat_sound_enabled", "true");
  window.localStorage.setItem(STORAGE_SOUND, "true");
  unlockAudio();
  playNotificationSong();
  return "granted";
};

export const requestMediaPermission = () => {
  if (typeof window === "undefined") return "unsupported";
  if (
    isAndroidNativeApp() &&
    window.AndroidNotificationBridge?.requestSinglePermission
  ) {
    try {
      window.AndroidNotificationBridge.requestSinglePermission("media");
    } catch {}
    return "prompt";
  }
  window.localStorage.setItem(STORAGE_MEDIA, "true");
  return "granted";
};

export const requestFullScreenIntentPermission = async () => {
  if (typeof window === "undefined" || !isAndroidNativeApp()) return "unsupported";
  if (window.AndroidNotificationBridge?.requestSinglePermission) {
    try {
      window.AndroidNotificationBridge.requestSinglePermission("fullScreenIntent");
    } catch {}
  } else if (window.AndroidNotificationBridge?.requestFullScreenIntentPermission) {
    try {
      window.AndroidNotificationBridge.requestFullScreenIntentPermission();
    } catch {}
  }
  return (await getAllPermissionsStatus()).fullScreenIntent;
};

export const requestBatteryOptimizationPermission = async () => {
  if (typeof window === "undefined" || !isAndroidNativeApp()) return "unsupported";
  if (window.AndroidNotificationBridge?.requestSinglePermission) {
    try {
      window.AndroidNotificationBridge.requestSinglePermission("batteryOptimization");
    } catch {}
  } else if (window.AndroidNotificationBridge?.requestBatteryOptimizationExemption) {
    try {
      window.AndroidNotificationBridge.requestBatteryOptimizationExemption();
    } catch {}
  }
  return (await getAllPermissionsStatus()).batteryOptimization;
};

export const requestAllAppPermissions = async () => {
  if (typeof window === "undefined") return {};

  // 1. Enable & unlock audio/sound pipeline immediately inside user gesture
  window.localStorage.setItem("chat_sound_enabled", "true");
  window.localStorage.setItem(STORAGE_SOUND, "true");
  if (!isAndroidNativeApp()) {
    window.localStorage.setItem(STORAGE_MEDIA, "true");
  }
  unlockAudio();

  // 2. If running on Android APK, trigger native runtime permissions dialog for
  //    Notifications, Camera, Microphone, and Photos/Media
  if (
    isAndroidNativeApp() &&
    window.AndroidNotificationBridge?.requestAllPermissions
  ) {
    try {
      window.AndroidNotificationBridge.requestAllPermissions();
    } catch (e) {
      console.warn("Android requestAllPermissions warning:", e);
    }
  }

  // 3. Request Web Notification permission when not inside Android native APK
  try {
    if (!isAndroidNativeApp()) {
      await requestNotificationPermission();
    }
  } catch (e) {
    console.warn("Notification permission request warning:", e);
  }

  // 4. Request Camera & Microphone via WebRTC getUserMedia (with fallback if one device is absent)
  if (navigator?.mediaDevices?.getUserMedia) {
    let combinedSuccess = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      stopMediaTracks(stream);
      window.localStorage.setItem(STORAGE_CAMERA, "granted");
      window.localStorage.setItem(STORAGE_MIC, "granted");
      combinedSuccess = true;
    } catch (err) {
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        // Still try individually in case user only blocked one or browser separates them
        await requestMicrophonePermission();
        await requestCameraPermission();
        combinedSuccess = true;
      }
    }

    if (!combinedSuccess) {
      await requestMicrophonePermission();
      await requestCameraPermission();
    }
  }

  // 5. Play pleasant confirmation chime & show test notification if granted
  playNotificationSong();
  const notifPerm = getNotificationPermission();
  if (notifPerm === "granted") {
    showOutsideNotification({
      title: "Track-Chat 🔔🎵",
      body: "Camera, microphone, sounds, and notifications are ready!",
      playSound: false,
    });
  }

  return getAllPermissionsStatus();
};
