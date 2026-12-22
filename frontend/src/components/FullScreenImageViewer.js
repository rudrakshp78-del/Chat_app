import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Box,
  Dialog,
  IconButton,
  Stack,
  Typography,
  CircularProgress,
  Tooltip,
  Fade,
} from "@mui/material";
import {
  X,
  CaretLeft,
  CaretRight,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
  ArrowsClockwise,
  DownloadSimple,
  ShareNetwork,
  WarningCircle,
  Check,
} from "phosphor-react";

/**
 * Native Mobile Gallery-Style Full-Screen Image Viewer
 * Features:
 * - True edge-to-edge pure black (#000000) canvas
 * - Single-tap toggle for immersive mode (smoothly hides/shows header & controls)
 * - Pull-down (swipe-down) to dismiss with dynamic scale and backdrop opacity fade
 * - Interactive horizontal swipe to slide between photos with rubber-band physics
 * - Smooth two-finger pinch-to-zoom centered on focal midpoint
 * - Double-tap to zoom in to tap point / double-tap to zoom out
 * - Bounded pan when zoomed (prevents dragging photo off-screen)
 * - Gallery header: Back arrow, sender name, timestamp, and counter badge (e.g. "3 / 12")
 * - Gallery bottom bar: Photo caption and interactive thumbnail filmstrip
 * - Full desktop support: Left/Right hover arrows, mouse wheel zoom, keyboard shortcuts
 * - Quick action buttons: Rotate 90°, Zoom In/Out, Share via Web Share API, and Download
 */
const FullScreenImageViewer = ({
  open,
  onClose,
  src,
  images = [],
  initialIndex = 0,
  title = "",
  subtitle = "",
}) => {
  // Normalize images list
  const imageList = useMemo(() => {
    if (Array.isArray(images) && images.length > 0) {
      return images
        .map((item) => {
          if (typeof item === "string") {
            return { src: item, url: item };
          }
          if (!item || typeof item !== "object") return null;
          const imageSrc =
            item.src || item.url || item.file || item.img || item.fileUrl || "";
          return {
            ...item,
            src: imageSrc,
            url: imageSrc,
            title: item.title || item.fileName || item.name || "",
            subtitle: item.subtitle || "",
            sender: item.sender || "",
            timestamp: item.timestamp || item.created_at || item.time || "",
            caption: item.caption || item.message || "",
          };
        })
        .filter((item) => item && item.src);
    }
    if (src) {
      return [
        {
          src,
          url: src,
          title,
          subtitle,
          caption: title !== "Photo" ? title : "",
        },
      ];
    }
    return [];
  }, [images, src, title, subtitle]);

  const [currentIndex, setCurrentIndex] = useState(initialIndex || 0);

  // Sync index on open or prop change
  useEffect(() => {
    if (open) {
      if (initialIndex >= 0 && initialIndex < imageList.length) {
        setCurrentIndex(initialIndex);
      } else {
        setCurrentIndex(0);
      }
    }
  }, [open, initialIndex, imageList.length]);

  const currentItem = imageList[currentIndex] || (src ? { src } : null);
  const currentSrc =
    currentItem?.src || currentItem?.url || currentItem?.file || currentItem?.img || src || "";

  // Transform states
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);

  // Dragging / gesture states
  const [dragOffsetY, setDragOffsetY] = useState(0); // For pull-to-dismiss
  const [dragOffsetX, setDragOffsetX] = useState(0); // For horizontal gallery swipe
  const [isDragging, setIsDragging] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);

  // UI state
  const [showControls, setShowControls] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [toastMessage, setToastMessage] = useState("");

  // Refs for gesture math
  const containerRef = useRef(null);
  const imgRef = useRef(null);
  const filmstripRef = useRef(null);
  const gestureRef = useRef({
    type: null, // "dismiss" | "swipe" | "pan" | "pinch"
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startTime: 0,
    initialScale: 1,
    initialPos: { x: 0, y: 0 },
    initialTouchDist: 0,
    hasMoved: false,
    lastTapTime: 0,
  });

  // Reset transforms on image change
  const resetTransform = useCallback(() => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
    setRotation(0);
    setDragOffsetY(0);
    setDragOffsetX(0);
    setIsDragging(false);
    setIsDismissing(false);
    setError(false);
  }, []);

  useEffect(() => {
    resetTransform();
    if (!currentSrc) {
      setLoading(false);
      setError(true);
      return;
    }
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setLoading(false);
    } else {
      setLoading(true);
    }
  }, [currentIndex, currentSrc, resetTransform]);

  // Auto-scroll active thumbnail in filmstrip
  useEffect(() => {
    if (filmstripRef.current && imageList.length > 1) {
      const activeEl = filmstripRef.current.children[currentIndex];
      if (activeEl) {
        activeEl.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
          inline: "center",
        });
      }
    }
  }, [currentIndex, imageList.length]);

  // Navigate photos
  const handlePrev = useCallback(() => {
    if (currentIndex > 0) {
      setCurrentIndex((prev) => prev - 1);
    }
  }, [currentIndex]);

  const handleNext = useCallback(() => {
    if (currentIndex < imageList.length - 1) {
      setCurrentIndex((prev) => prev + 1);
    }
  }, [currentIndex, imageList.length]);

  // Zoom controls
  const handleZoomIn = () => {
    setScale((prev) => Math.min(prev + 0.6, 4.5));
    setShowControls(false); // Hide controls to let user view details
  };

  const handleZoomOut = () => {
    setScale((prev) => {
      const next = Math.max(prev - 0.6, 1);
      if (next <= 1.05) {
        setPosition({ x: 0, y: 0 });
        setShowControls(true);
        return 1;
      }
      return next;
    });
  };

  const handleRotate = () => {
    setRotation((prev) => (prev + 90) % 360);
  };

  // Keyboard navigation
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowLeft") {
        handlePrev();
      } else if (e.key === "ArrowRight") {
        handleNext();
      } else if (e.key === "+" || e.key === "=") {
        handleZoomIn();
      } else if (e.key === "-") {
        handleZoomOut();
      } else if (e.key === "0") {
        resetTransform();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, handlePrev, handleNext, resetTransform]);

  // Smooth dismiss animation
  const triggerDismiss = useCallback(
    (direction = 1) => {
      setIsDismissing(true);
      setDragOffsetY(direction * (window.innerHeight || 800));
      setTimeout(() => {
        onClose();
      }, 240);
    },
    [onClose]
  );

  // Double tap / double click zoom
  const handleDoubleTap = (clientX, clientY) => {
    if (scale > 1.05) {
      resetTransform();
      setShowControls(true);
    } else {
      const targetScale = 2.5;
      const viewportCenterX = window.innerWidth / 2;
      const viewportCenterY = window.innerHeight / 2;
      // Pan focused toward tapped point
      const offsetX = (viewportCenterX - clientX) * (targetScale - 1) * 0.7;
      const offsetY = (viewportCenterY - clientY) * (targetScale - 1) * 0.7;
      setScale(targetScale);
      setPosition({ x: offsetX, y: offsetY });
      setShowControls(false);
    }
  };

  // Mouse wheel zoom
  const handleWheel = (e) => {
    e.preventDefault();
    if (e.deltaY < 0) {
      setScale((prev) => Math.min(prev + 0.3, 4.5));
    } else {
      setScale((prev) => {
        const next = Math.max(prev - 0.3, 1);
        if (next <= 1.05) {
          setPosition({ x: 0, y: 0 });
          return 1;
        }
        return next;
      });
    }
  };

  // Clamp pan position within reasonable bounds when zoomed
  const clampPosition = (x, y, currentScale) => {
    if (currentScale <= 1) return { x: 0, y: 0 };
    const maxBoundX = (window.innerWidth * (currentScale - 1)) / 1.7;
    const maxBoundY = (window.innerHeight * (currentScale - 1)) / 1.7;
    return {
      x: Math.max(Math.min(x, maxBoundX), -maxBoundX),
      y: Math.max(Math.min(y, maxBoundY), -maxBoundY),
    };
  };

  // ==========================================
  // TOUCH GESTURE HANDLERS (MOBILE GALLERY)
  // ==========================================

  const handleTouchStart = (e) => {
    const touches = e.touches;
    const g = gestureRef.current;
    g.startTime = Date.now();
    g.hasMoved = false;

    if (touches.length === 2) {
      // 2-finger pinch gesture
      g.type = "pinch";
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      g.initialTouchDist = Math.hypot(dx, dy);
      g.initialScale = scale;
      g.initialPos = { ...position };
      setIsDragging(true);
    } else if (touches.length === 1) {
      const touch = touches[0];
      const now = Date.now();

      // Double-tap detection
      if (now - g.lastTapTime < 320) {
        g.lastTapTime = 0;
        handleDoubleTap(touch.clientX, touch.clientY);
        return;
      }
      g.lastTapTime = now;

      g.startX = touch.clientX;
      g.startY = touch.clientY;
      g.lastX = touch.clientX;
      g.lastY = touch.clientY;
      g.initialScale = scale;
      g.initialPos = { ...position };

      if (scale > 1.05) {
        g.type = "pan";
        setIsDragging(true);
      } else {
        g.type = null; // Decided on first move (dismiss vs swipe)
      }
    }
  };

  const handleTouchMove = (e) => {
    const touches = e.touches;
    const g = gestureRef.current;

    if (touches.length === 2 && g.type === "pinch" && g.initialTouchDist > 0) {
      // Pinch to zoom
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      const newDist = Math.hypot(dx, dy);
      const ratio = newDist / g.initialTouchDist;
      const newScale = Math.min(Math.max(g.initialScale * ratio, 0.8), 4.5);
      setScale(newScale);
      g.hasMoved = true;
      if (newScale > 1.05) setShowControls(false);
      return;
    }

    if (touches.length === 1) {
      const touch = touches[0];
      const deltaX = touch.clientX - g.startX;
      const deltaY = touch.clientY - g.startY;

      if (!g.hasMoved && (Math.abs(deltaX) > 6 || Math.abs(deltaY) > 6)) {
        g.hasMoved = true;
      }

      // If zoomed in: Pan image
      if (scale > 1.05) {
        const rawX = g.initialPos.x + (touch.clientX - g.startX);
        const rawY = g.initialPos.y + (touch.clientY - g.startY);
        setPosition(clampPosition(rawX, rawY, scale));
        return;
      }

      // At normal 1x zoom: Determine gesture type (vertical pull-down dismiss vs horizontal swipe)
      if (!g.type && g.hasMoved) {
        if (Math.abs(deltaY) > Math.abs(deltaX) * 1.15) {
          g.type = "dismiss";
          setIsDragging(true);
        } else if (Math.abs(deltaX) > Math.abs(deltaY) * 1.15) {
          g.type = "swipe";
          setIsDragging(true);
        }
      }

      if (g.type === "dismiss") {
        // Vertical pull down to dismiss (with gentle upward pull support)
        setDragOffsetY(deltaY);
      } else if (g.type === "swipe") {
        // Horizontal gallery swipe with rubber-banding at boundaries
        const isAtFirst = currentIndex === 0 && deltaX > 0;
        const isAtLast = currentIndex === imageList.length - 1 && deltaX < 0;
        if (isAtFirst || isAtLast) {
          setDragOffsetX(deltaX * 0.3); // Rubber-band resistance
        } else {
          setDragOffsetX(deltaX);
        }
      }
    }
  };

  const handleTouchEnd = (e) => {
    const g = gestureRef.current;
    setIsDragging(false);

    // If it was a pinch that ended below 1x, spring back to 1x
    if (g.type === "pinch") {
      if (scale < 1.05) {
        resetTransform();
        setShowControls(true);
      }
      g.type = null;
      return;
    }

    // Tap detected (no movement and no double tap trigger pending)
    if (!g.hasMoved && scale <= 1.05 && Date.now() - g.startTime < 250) {
      // Single tap -> toggle controls immersion
      setShowControls((prev) => !prev);
      g.type = null;
      return;
    }

    // Handle pull-down dismiss finish
    if (g.type === "dismiss") {
      const deltaY = dragOffsetY;
      const velocity = Math.abs(deltaY) / Math.max(1, Date.now() - g.startTime);
      // Close if pulled down past 85px or fast flick down
      if (deltaY > 85 || (deltaY > 40 && velocity > 0.45)) {
        triggerDismiss(1);
      } else if (deltaY < -120 || (deltaY < -50 && velocity > 0.5)) {
        triggerDismiss(-1);
      } else {
        // Snap back to center
        setDragOffsetY(0);
      }
    }

    // Handle horizontal swipe finish
    if (g.type === "swipe") {
      const deltaX = dragOffsetX;
      const velocity = Math.abs(deltaX) / Math.max(1, Date.now() - g.startTime);
      if (deltaX < -50 || (deltaX < -25 && velocity > 0.35)) {
        if (currentIndex < imageList.length - 1) {
          handleNext();
        }
      } else if (deltaX > 50 || (deltaX > 25 && velocity > 0.35)) {
        if (currentIndex > 0) {
          handlePrev();
        }
      }
      setDragOffsetX(0);
    }

    g.type = null;
  };

  // ==========================================
  // MOUSE GESTURE HANDLERS (DESKTOP)
  // ==========================================

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    const g = gestureRef.current;
    g.startX = e.clientX;
    g.startY = e.clientY;
    g.startTime = Date.now();
    g.hasMoved = false;
    g.initialPos = { ...position };

    if (scale > 1.05) {
      g.type = "pan";
      setIsDragging(true);
    } else {
      g.type = "mouse";
      setIsDragging(true);
    }
  };

  const handleMouseMove = (e) => {
    const g = gestureRef.current;
    if (!isDragging) return;

    const deltaX = e.clientX - g.startX;
    const deltaY = e.clientY - g.startY;

    if (!g.hasMoved && (Math.abs(deltaX) > 5 || Math.abs(deltaY) > 5)) {
      g.hasMoved = true;
    }

    if (scale > 1.05) {
      const rawX = g.initialPos.x + deltaX;
      const rawY = g.initialPos.y + deltaY;
      setPosition(clampPosition(rawX, rawY, scale));
      return;
    }

    if (g.type === "mouse" && g.hasMoved) {
      if (Math.abs(deltaY) > Math.abs(deltaX)) {
        setDragOffsetY(deltaY);
      } else {
        const isAtFirst = currentIndex === 0 && deltaX > 0;
        const isAtLast = currentIndex === imageList.length - 1 && deltaX < 0;
        setDragOffsetX(isAtFirst || isAtLast ? deltaX * 0.3 : deltaX);
      }
    }
  };

  const handleMouseUp = (e) => {
    const g = gestureRef.current;
    setIsDragging(false);

    if (!g.hasMoved && Date.now() - g.startTime < 250) {
      setShowControls((prev) => !prev);
      g.type = null;
      return;
    }

    if (scale <= 1.05) {
      if (dragOffsetY > 85) {
        triggerDismiss(1);
      } else if (dragOffsetY < -120) {
        triggerDismiss(-1);
      } else {
        setDragOffsetY(0);
      }

      if (dragOffsetX < -50 && currentIndex < imageList.length - 1) {
        handleNext();
      } else if (dragOffsetX > 50 && currentIndex > 0) {
        handlePrev();
      }
      setDragOffsetX(0);
    }

    g.type = null;
  };

  // Download photo to local device
  const handleDownload = () => {
    if (!currentSrc) return;
    const isSafeUrl = /^(https?:\/\/|blob:|data:image\/(png|jpe?g|webp|gif);base64,)/i.test(currentSrc);
    if (!isSafeUrl) {
      showToast("Unsupported image URL");
      return;
    }
    try {
      const link = document.createElement("a");
      link.href = currentSrc;
      link.download =
        currentItem?.title ||
        currentItem?.fileName ||
        `Trackon_Gallery_${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast("Photo saved to device");
    } catch {
      window.open(currentSrc, "_blank", "noopener,noreferrer");
      showToast("Opening photo");
    }
  };

  // Share photo via Web Share API or copy
  const handleShare = async () => {
    if (!currentSrc) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: currentItem?.title || "Trackon Photo",
          text: currentItem?.caption || currentItem?.subtitle || "Shared via Trackon",
          url: currentSrc.startsWith("http") ? currentSrc : undefined,
        });
      } catch (e) {
        // Share cancelled or dismissed
      }
    } else {
      handleDownload();
    }
  };

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage("");
    }, 2400);
  };

  if (!open) return null;

  // Backdrop opacity dynamically decreases as user pulls down to dismiss
  const backdropOpacity = isDismissing
    ? 0
    : Math.max(0.12, 1 - Math.abs(dragOffsetY) / 360);

  // Dynamic scale of image during pull-down dismiss
  const dismissScale =
    scale === 1 ? Math.max(0.8, 1 - Math.abs(dragOffsetY) / 1200) : scale;

  const displayTitle =
    currentItem?.sender ||
    currentItem?.title ||
    title ||
    (imageList.length > 1 ? `Photo ${currentIndex + 1}` : "Photo");

  const displaySubtitle =
    currentItem?.subtitle ||
    subtitle ||
    currentItem?.timestamp ||
    "";

  return (
    <Dialog
      fullScreen
      open={open}
      onClose={onClose}
      transitionDuration={{ enter: 220, exit: 200 }}
      PaperProps={{
        sx: {
          bgcolor: "transparent",
          boxShadow: "none",
          overflow: "hidden",
          userSelect: "none",
          WebkitUserSelect: "none",
        },
      }}
    >
      {/* Root Canvas Box with dynamic black backdrop opacity */}
      <Box
        ref={containerRef}
        sx={{
          position: "fixed",
          inset: 0,
          width: "100vw",
          height: "100dvh",
          bgcolor: `rgba(0, 0, 0, ${backdropOpacity})`,
          transition: isDragging ? "none" : "background-color 0.24s ease",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          touchAction: "none",
        }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* =========================================================
            GALLERY TOP HEADER BAR (Mobile Gallery Style)
        ========================================================= */}
        <Box
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            zIndex: 30,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: { xs: 1, sm: 2.5 },
            py: { xs: 1, sm: 1.5 },
            background:
              "linear-gradient(to bottom, rgba(0, 0, 0, 0.82) 0%, rgba(0, 0, 0, 0.4) 65%, transparent 100%)",
            transform: showControls ? "translateY(0)" : "translateY(-100%)",
            opacity: showControls ? 1 : 0,
            pointerEvents: showControls ? "auto" : "none",
            transition: "transform 0.26s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Left: Gallery Back Arrow + Sender Info */}
          <Stack direction="row" alignItems="center" spacing={1} sx={{ minWidth: 0, flex: 1 }}>
            <Tooltip title="Back">
              <IconButton
                onClick={onClose}
                sx={{
                  color: "#ffffff",
                  p: 1,
                  bgcolor: "rgba(255, 255, 255, 0.08)",
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.18)" },
                }}
              >
                <CaretLeft size={24} weight="bold" />
              </IconButton>
            </Tooltip>

            <Box sx={{ minWidth: 0, pr: 1 }}>
              <Stack direction="row" alignItems="center" spacing={1}>
                <Typography
                  variant="subtitle1"
                  noWrap
                  sx={{
                    color: "#ffffff",
                    fontWeight: 700,
                    fontSize: { xs: 15, sm: 17 },
                    lineHeight: 1.2,
                  }}
                >
                  {displayTitle}
                </Typography>

                {imageList.length > 1 && (
                  <Box
                    sx={{
                      px: 0.9,
                      py: 0.15,
                      borderRadius: 99,
                      bgcolor: "rgba(255, 255, 255, 0.16)",
                      color: "rgba(255, 255, 255, 0.9)",
                      fontSize: 11,
                      fontWeight: 600,
                      flexShrink: 0,
                    }}
                  >
                    {currentIndex + 1} / {imageList.length}
                  </Box>
                )}
              </Stack>

              {displaySubtitle && (
                <Typography
                  variant="caption"
                  noWrap
                  sx={{
                    color: "rgba(255, 255, 255, 0.65)",
                    display: "block",
                    fontSize: 11.5,
                    mt: 0.2,
                  }}
                >
                  {displaySubtitle}
                </Typography>
              )}
            </Box>
          </Stack>

          {/* Right: Quick Action Buttons */}
          <Stack direction="row" alignItems="center" spacing={0.5}>
            <Tooltip title="Zoom In">
              <IconButton
                onClick={handleZoomIn}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                  display: { xs: "none", sm: "inline-flex" },
                }}
              >
                <MagnifyingGlassPlus size={20} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Zoom Out">
              <IconButton
                onClick={handleZoomOut}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                  display: { xs: "none", sm: "inline-flex" },
                }}
              >
                <MagnifyingGlassMinus size={20} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Rotate 90°">
              <IconButton
                onClick={handleRotate}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                }}
              >
                <ArrowsClockwise size={20} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Save to Gallery">
              <IconButton
                onClick={handleDownload}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                }}
              >
                <DownloadSimple size={21} weight="bold" />
              </IconButton>
            </Tooltip>

            <Tooltip title="Share">
              <IconButton
                onClick={handleShare}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                }}
              >
                <ShareNetwork size={20} />
              </IconButton>
            </Tooltip>

            <Tooltip title="Close">
              <IconButton
                onClick={onClose}
                sx={{
                  color: "#fff",
                  p: 0.9,
                  "&:hover": { bgcolor: "rgba(255, 255, 255, 0.12)" },
                }}
              >
                <X size={22} weight="bold" />
              </IconButton>
            </Tooltip>
          </Stack>
        </Box>

        {/* =========================================================
            MAIN GALLERY IMAGE VIEWPORT (Edge-to-Edge Pure Black)
        ========================================================= */}
        <Box
          sx={{
            position: "relative",
            flex: 1,
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            cursor: scale > 1 ? (isDragging ? "grabbing" : "grab") : "default",
          }}
        >
          {/* Loading Spinner */}
          {loading && !error && (
            <Box
              sx={{
                position: "absolute",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 1.5,
                zIndex: 2,
              }}
            >
              <CircularProgress size={42} sx={{ color: "#00A884" }} />
              <Typography variant="caption" sx={{ color: "rgba(255, 255, 255, 0.75)" }}>
                Opening photo...
              </Typography>
            </Box>
          )}

          {/* Broken Error Fallback */}
          {error ? (
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 1.5,
                p: 3,
                textAlign: "center",
              }}
            >
              <WarningCircle size={48} color="#EF4444" weight="fill" />
              <Typography variant="subtitle1" fontWeight={700} sx={{ color: "#ffffff" }}>
                Unable to load photo
              </Typography>
              <Typography variant="caption" sx={{ color: "rgba(255, 255, 255, 0.65)" }}>
                This photo is unavailable or could not be loaded.
              </Typography>
            </Box>
          ) : (
            <Box
              ref={imgRef}
              component="img"
              src={currentSrc}
              alt={displayTitle}
              onLoad={() => {
                setLoading(false);
                setError(false);
              }}
              onError={() => {
                setLoading(false);
                setError(true);
              }}
              draggable={false}
              sx={{
                // Native full bleed fitting: takes max 100vw and 100dvh, fits naturally
                maxWidth: "100vw",
                maxHeight: "100dvh",
                width: "auto",
                height: "auto",
                objectFit: "contain",
                transform:
                  scale > 1
                    ? `translate(${position.x}px, ${position.y}px) scale(${scale}) rotate(${rotation}deg)`
                    : `translate(${dragOffsetX}px, ${dragOffsetY}px) scale(${dismissScale}) rotate(${rotation}deg)`,
                transition: isDragging
                  ? "none"
                  : isDismissing
                  ? "transform 0.24s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.24s ease"
                  : "transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)",
                willChange: "transform",
                pointerEvents: "auto",
              }}
            />
          )}

          {/* Desktop Hover Navigation Left Arrow */}
          {imageList.length > 1 && currentIndex > 0 && showControls && (
            <IconButton
              onClick={(e) => {
                e.stopPropagation();
                handlePrev();
              }}
              sx={{
                position: "absolute",
                left: { xs: 8, sm: 20 },
                top: "50%",
                transform: "translateY(-50%)",
                bgcolor: "rgba(20, 20, 26, 0.68)",
                color: "#ffffff",
                p: 1.3,
                backdropFilter: "blur(8px)",
                "&:hover": { bgcolor: "rgba(35, 35, 45, 0.92)" },
                zIndex: 10,
                display: { xs: "none", sm: "flex" },
              }}
            >
              <CaretLeft size={26} weight="bold" />
            </IconButton>
          )}

          {/* Desktop Hover Navigation Right Arrow */}
          {imageList.length > 1 && currentIndex < imageList.length - 1 && showControls && (
            <IconButton
              onClick={(e) => {
                e.stopPropagation();
                handleNext();
              }}
              sx={{
                position: "absolute",
                right: { xs: 8, sm: 20 },
                top: "50%",
                transform: "translateY(-50%)",
                bgcolor: "rgba(20, 20, 26, 0.68)",
                color: "#ffffff",
                p: 1.3,
                backdropFilter: "blur(8px)",
                "&:hover": { bgcolor: "rgba(35, 35, 45, 0.92)" },
                zIndex: 10,
                display: { xs: "none", sm: "flex" },
              }}
            >
              <CaretRight size={26} weight="bold" />
            </IconButton>
          )}
        </Box>

        {/* =========================================================
            GALLERY BOTTOM CONTROLS & THUMBNAIL FILMSTRIP
        ========================================================= */}
        <Box
          sx={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 30,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            px: { xs: 1.5, sm: 3 },
            pb: { xs: 1.5, sm: 2 },
            pt: 2,
            background:
              "linear-gradient(to top, rgba(0, 0, 0, 0.88) 0%, rgba(0, 0, 0, 0.5) 60%, transparent 100%)",
            transform: showControls ? "translateY(0)" : "translateY(100%)",
            opacity: showControls ? 1 : 0,
            pointerEvents: showControls ? "auto" : "none",
            transition: "transform 0.26s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Photo Caption (if any) */}
          {Boolean(currentItem?.caption) && (
            <Box
              sx={{
                maxWidth: { xs: "92vw", sm: 600 },
                mb: 1.25,
                px: 2,
                py: 0.75,
                borderRadius: 2,
                bgcolor: "rgba(20, 20, 25, 0.75)",
                backdropFilter: "blur(8px)",
                border: "1px solid rgba(255, 255, 255, 0.08)",
                textAlign: "center",
              }}
            >
              <Typography
                variant="body2"
                sx={{
                  color: "#ffffff",
                  fontSize: { xs: 13, sm: 14 },
                  wordBreak: "break-word",
                  lineHeight: 1.35,
                }}
              >
                {currentItem.caption}
              </Typography>
            </Box>
          )}

          {/* Interactive Thumbnail Filmstrip for Multiple Photos */}
          {imageList.length > 1 && (
            <Box
              ref={filmstripRef}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                maxWidth: "100%",
                overflowX: "auto",
                py: 0.5,
                px: 1,
                "&::-webkit-scrollbar": { display: "none" },
                scrollbarWidth: "none",
              }}
            >
              {imageList.map((item, index) => {
                const isActive = index === currentIndex;
                const thumbSrc = item.src || item.url || item.file || item.img;
                return (
                  <Box
                    key={item.id || index}
                    component="button"
                    onClick={() => setCurrentIndex(index)}
                    sx={{
                      p: 0,
                      m: 0,
                      border: isActive
                        ? "2px solid #00A884"
                        : "2px solid transparent",
                      borderRadius: 1.25,
                      overflow: "hidden",
                      bgcolor: "rgba(255, 255, 255, 0.08)",
                      cursor: "pointer",
                      width: { xs: 42, sm: 48 },
                      height: { xs: 42, sm: 48 },
                      flexShrink: 0,
                      opacity: isActive ? 1 : 0.45,
                      transform: isActive ? "scale(1.08)" : "scale(1)",
                      transition: "all 0.18s ease",
                      "&:hover": {
                        opacity: 0.85,
                        transform: "scale(1.05)",
                      },
                    }}
                  >
                    <Box
                      component="img"
                      src={thumbSrc}
                      alt={`Thumbnail ${index + 1}`}
                      sx={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        display: "block",
                      }}
                    />
                  </Box>
                );
              })}
            </Box>
          )}

          {/* Gallery Gestures Quick Hint on Mobile */}
          <Typography
            variant="caption"
            sx={{
              color: "rgba(255, 255, 255, 0.45)",
              fontSize: 10.5,
              mt: imageList.length > 1 ? 0.75 : 0,
            }}
          >
            Pull down to close • Tap to hide controls • Swipe to view photos
          </Typography>
        </Box>

        {/* Quick Toast Message Banner */}
        {toastMessage && (
          <Fade in={Boolean(toastMessage)}>
            <Box
              sx={{
                position: "absolute",
                top: { xs: 70, sm: 80 },
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 40,
                px: 2,
                py: 0.75,
                borderRadius: 99,
                bgcolor: "rgba(18, 18, 24, 0.92)",
                backdropFilter: "blur(10px)",
                border: "1px solid rgba(255, 255, 255, 0.15)",
                display: "flex",
                alignItems: "center",
                gap: 1,
                boxShadow: "0 4px 20px rgba(0,0,0,0.5)",
              }}
            >
              <Check size={16} color="#00A884" weight="bold" />
              <Typography variant="caption" sx={{ color: "#fff", fontWeight: 600 }}>
                {toastMessage}
              </Typography>
            </Box>
          </Fade>
        )}
      </Box>
    </Dialog>
  );
};

export default FullScreenImageViewer;
