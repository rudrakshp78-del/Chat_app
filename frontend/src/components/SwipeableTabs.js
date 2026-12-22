import React, { memo, useEffect, useRef } from "react";
import { Box } from "@mui/material";
import GeneralApp from "../pages/dashboard/GeneralApp";
import GroupPage from "../pages/dashboard/Group";
import CallPage from "../pages/dashboard/call";
import SettingsPage from "../pages/dashboard/Settings";
import { useSwipeTabs } from "../contexts/SwipeTabsContext";
import {
  SWIPE_TABS,
  applyTrackRubberBand,
  clampTabIndex,
  computeAdaptiveSwipeDuration,
  computeTargetTabOnRelease,
} from "../utils/swipeTabsHelpers";

const TAB_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const LOCK_SLOP_PX = 6;
const MAX_TAB_INDEX = SWIPE_TABS.length - 1;

const MemoGeneralApp = memo(GeneralApp);
const MemoGroupPage = memo(GroupPage);
const MemoCallPage = memo(CallPage);
const MemoSettingsPage = memo(SettingsPage);

function prefersReducedMotion() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function buildTransformTransition(durationMs) {
  if (!durationMs || durationMs <= 0 || prefersReducedMotion()) {
    return "none";
  }
  return `transform ${Math.round(durationMs)}ms ${TAB_EASING}`;
}

function getLiveTrackTranslateX(trackEl, fallbackX = 0) {
  if (!trackEl || typeof window === "undefined") return fallbackX;
  const computed = window.getComputedStyle(trackEl).transform;
  if (!computed || computed === "none") return fallbackX;

  if (typeof window.DOMMatrix === "function") {
    try {
      const matrix = new window.DOMMatrix(computed);
      if (Number.isFinite(matrix.m41)) {
        return matrix.m41;
      }
    } catch (_) {}
  }

  const matrix3dMatch = computed.match(/^matrix3d\(([^)]+)\)$/);
  if (matrix3dMatch) {
    const parts = matrix3dMatch[1].split(",");
    const tx = Number(parts[12]);
    if (Number.isFinite(tx)) return tx;
  }

  const matrixMatch = computed.match(/^matrix\(([^)]+)\)$/);
  if (matrixMatch) {
    const parts = matrixMatch[1].split(",");
    const tx = Number(parts[4]);
    if (Number.isFinite(tx)) return tx;
  }

  return fallbackX;
}

function computeWindowVelocityX(samples, now = performance.now()) {
  if (!Array.isArray(samples) || samples.length < 2) return 0;
  const latest = samples[samples.length - 1];
  // If pointer paused before release, do not treat prior motion as a flick.
  if (now - latest.t > 80) return 0;

  let oldest = samples[0];
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    if (latest.t - samples[i].t <= 100) {
      oldest = samples[i];
    } else {
      break;
    }
  }

  const dt = latest.t - oldest.t;
  if (dt < 4) return 0;
  return (latest.x - oldest.x) / dt;
}

function hasOpenBlockingOverlay() {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  const nodes = document.querySelectorAll(
    [
      '.MuiModal-root:not([aria-hidden="true"])',
      '.MuiDialog-root:not([aria-hidden="true"])',
      '.MuiPopover-root:not([aria-hidden="true"])',
      '.MuiMenu-root:not([aria-hidden="true"])',
      '[role="dialog"]:not([aria-hidden="true"])',
      '[role="menu"]:not([aria-hidden="true"])',
      '[data-arc-menu-open="true"]',
    ].join(", ")
  );
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity || 1) === 0
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return true;
    }
  }
  return false;
}

function findHorizontalScrollContainer(target, rootEl) {
  if (!target || typeof window === "undefined") return null;
  const el = target.closest?.('[data-horizontal-scroll="true"]');
  if (
    el &&
    (!rootEl || rootEl.contains(el)) &&
    el.scrollWidth > el.clientWidth + 6
  ) {
    return el;
  }
  return null;
}

function canHorizontalContainerConsumeSwipe(el, dx) {
  if (!el) return false;
  if (dx < 0) {
    return el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  }
  if (dx > 0) {
    return el.scrollLeft > 2;
  }
  return false;
}

function shouldIgnoreGestureStart(target) {
  if (!target || typeof window === "undefined") return true;
  if (window.__activeCallSession?.active) return true;
  if (hasOpenBlockingOverlay()) return true;

  if (
    target.closest?.(
      'input, textarea, select, option, [contenteditable="true"], [data-no-tab-swipe="true"]'
    )
  ) {
    return true;
  }

  return false;
}

function suppressNextClickAfterSwipe() {
  if (typeof window === "undefined") return () => {};
  let cleared = false;
  let timerId = 0;
  const cleanup = () => {
    if (cleared) return;
    cleared = true;
    if (timerId) {
      window.clearTimeout(timerId);
      timerId = 0;
    }
    window.removeEventListener("click", handleCaptureClick, true);
  };
  const handleCaptureClick = (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    cleanup();
  };
  window.addEventListener("click", handleCaptureClick, true);
  timerId = window.setTimeout(cleanup, 120);
  return cleanup;
}

const SwipeableTabs = ({ swipeDisabled = false }) => {
  const swipeCtx = useSwipeTabs();
  const activeTab = swipeCtx?.activeTab ?? 0;
  const isDesktop = Boolean(swipeCtx?.isDesktop);
  const selectTab = swipeCtx?.selectTab;
  const publishDragProgress = swipeCtx?.publishDragProgress;
  const registerPager = swipeCtx?.registerPager;

  const viewportRef = useRef(null);
  const trackRef = useRef(null);
  const hasMountedRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  const visualTabRef = useRef(activeTab);
  const swipeDisabledRef = useRef(swipeDisabled);
  const selectTabRef = useRef(selectTab);
  const publishDragProgressRef = useRef(publishDragProgress);
  const containerWidthRef = useRef(375);

  activeTabRef.current = activeTab;
  swipeDisabledRef.current = swipeDisabled;
  selectTabRef.current = selectTab;
  publishDragProgressRef.current = publishDragProgress;

  const animRef = useRef({
    active: false,
    targetTab: activeTab,
    startRafId: 0,
    timerId: 0,
    transitionEl: null,
    transitionHandler: null,
  });
  const clickCleanupRef = useRef(null);

  const gestureRef = useRef({
    active: false,
    source: null, // "touch" | "mouse"
    locked: false,
    rejected: false,
    wasMidFlight: false,
    startedOnChatItem: false,
    horizontalScrollEl: null,
    startX: 0,
    startY: 0,
    lockOriginX: 0,
    lastClientX: 0,
    startOffsetPx: 0,
    currentTrackX: 0,
    samples: [],
    rafId: 0,
    width: 375,
  });

  const cancelDragRaf = () => {
    const g = gestureRef.current;
    if (g.rafId && typeof window !== "undefined") {
      window.cancelAnimationFrame(g.rafId);
      g.rafId = 0;
    }
  };

  const cancelActiveAnimation = () => {
    const anim = animRef.current;
    if (typeof window !== "undefined") {
      if (anim.startRafId) {
        window.cancelAnimationFrame(anim.startRafId);
        anim.startRafId = 0;
      }
      if (anim.timerId) {
        window.clearTimeout(anim.timerId);
        anim.timerId = 0;
      }
    }
    if (anim.transitionEl && anim.transitionHandler) {
      anim.transitionEl.removeEventListener(
        "transitionend",
        anim.transitionHandler
      );
    }
    anim.transitionEl = null;
    anim.transitionHandler = null;
    anim.active = false;
  };

  const animateTrackToTab = ({
    targetTab,
    startTrackX,
    width,
    durationMs,
    deferSelect = false,
  }) => {
    cancelActiveAnimation();
    const trackEl = trackRef.current;
    const safeWidth = Math.max(width || containerWidthRef.current || 375, 1);
    const clampedTarget = clampTabIndex(targetTab, MAX_TAB_INDEX);
    const targetTrackX = -clampedTarget * safeWidth;
    const startPos = Math.max(
      0,
      Math.min(MAX_TAB_INDEX, -startTrackX / safeWidth)
    );

    const finalize = () => {
      cancelActiveAnimation();
      visualTabRef.current = clampedTarget;
      if (trackEl) {
        trackEl.style.transition = "none";
        trackEl.style.transform = `translate3d(-${clampedTarget * 100}%, 0, 0)`;
      }
      publishDragProgressRef.current?.({
        activeTab: clampedTarget,
        dragOffsetPx: 0,
        containerWidth: safeWidth,
        isDragging: false,
        isSettling: false,
        transitionDurationMs: 0,
        interpolatedPosition: clampedTarget,
      });
      if (deferSelect && clampedTarget !== activeTabRef.current) {
        selectTabRef.current?.(clampedTarget);
      }
    };

    if (
      !trackEl ||
      !durationMs ||
      durationMs <= 0 ||
      prefersReducedMotion() ||
      Math.abs(targetTrackX - startTrackX) < 0.75
    ) {
      finalize();
      return;
    }

    const anim = animRef.current;
    anim.active = true;
    anim.targetTab = clampedTarget;
    visualTabRef.current = clampedTarget;

    // Anchor both track and indicator at their exact starting position before transitioning.
    trackEl.style.transition = "none";
    trackEl.style.transform = `translate3d(${startTrackX}px, 0, 0)`;
    publishDragProgressRef.current?.({
      activeTab: clampedTarget,
      dragOffsetPx: 0,
      containerWidth: safeWidth,
      isDragging: true,
      isSettling: false,
      transitionDurationMs: 0,
      interpolatedPosition: startPos,
    });

    const beginTransition = () => {
      if (!anim.active) return;

      // Flush the start transform so ultra-fast flicks never skip the transition start.
      void trackEl.offsetWidth;

      const transitionStr = buildTransformTransition(durationMs);
      trackEl.style.transition = transitionStr;
      trackEl.style.transform = `translate3d(${targetTrackX}px, 0, 0)`;

      publishDragProgressRef.current?.({
        activeTab: clampedTarget,
        dragOffsetPx: 0,
        containerWidth: safeWidth,
        isDragging: false,
        isSettling: true,
        transitionDurationMs: durationMs,
        interpolatedPosition: clampedTarget,
      });

      const onTransitionEnd = (evt) => {
        if (evt.target !== trackEl || evt.propertyName !== "transform") return;
        finalize();
      };

      anim.transitionEl = trackEl;
      anim.transitionHandler = onTransitionEnd;
      trackEl.addEventListener("transitionend", onTransitionEnd);
      anim.timerId = window.setTimeout(finalize, durationMs + 60);
    };

    if (deferSelect) {
      beginTransition();
    } else {
      // Wait 1 frame after React commit so tab-tap transition runs smoothly on compositor.
      anim.startRafId = window.requestAnimationFrame(() => {
        anim.startRafId = 0;
        beginTransition();
      });
    }
  };

  const animateTrackToTabRef = useRef(animateTrackToTab);
  animateTrackToTabRef.current = animateTrackToTab;

  // Register pager lifecycle with context and ensure clean teardown on unmount.
  useEffect(() => {
    const handleSelectTabRequest = (requestedTab) => {
      const targetTab = clampTabIndex(requestedTab, MAX_TAB_INDEX);
      if (!animRef.current.active || animRef.current.targetTab === targetTab) {
        return;
      }
      const trackEl = trackRef.current;
      const width = Math.max(
        viewportRef.current?.clientWidth || containerWidthRef.current || 375,
        1
      );
      const startTrackX = trackEl
        ? getLiveTrackTranslateX(trackEl, -visualTabRef.current * width)
        : -visualTabRef.current * width;
      const durationMs = computeAdaptiveSwipeDuration({
        remainingPx: Math.abs(-targetTab * width - startTrackX),
        velocityX: 0,
        containerWidth: width,
        reducedMotion: prefersReducedMotion(),
      });
      animateTrackToTabRef.current({
        targetTab,
        startTrackX,
        width,
        durationMs,
        deferSelect: targetTab !== activeTabRef.current,
      });
    };

    const unregister = registerPager?.(handleSelectTabRequest);
    return () => {
      unregister?.();
      cancelDragRaf();
      cancelActiveAnimation();
      if (typeof window !== "undefined") {
        window.__swipeTabDragging = false;
      }
      publishDragProgressRef.current?.({
        activeTab: activeTabRef.current,
        dragOffsetPx: 0,
        containerWidth: containerWidthRef.current,
        isDragging: false,
        isSettling: false,
        transitionDurationMs: 0,
        interpolatedPosition: activeTabRef.current,
      });
    };
  }, [registerPager]);

  // Track viewport width without reading layout during touchmove.
  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl) return undefined;

    const updateWidth = () => {
      const nextWidth = Math.max(viewportEl.clientWidth || 375, 1);
      containerWidthRef.current = nextWidth;
    };

    updateWidth();

    let observer = null;
    if (typeof window !== "undefined" && typeof window.ResizeObserver === "function") {
      observer = new window.ResizeObserver(updateWidth);
      observer.observe(viewportEl);
    }
    window.addEventListener("resize", updateWidth, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateWidth);
    };
  }, []);

  // Animate track whenever activeTab changes from taps, sidebar, or back navigation.
  useEffect(() => {
    const trackEl = trackRef.current;
    if (!trackEl) return;

    const width = Math.max(
      viewportRef.current?.clientWidth || containerWidthRef.current || 375,
      1
    );
    containerWidthRef.current = width;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      visualTabRef.current = activeTab;
      trackEl.style.transition = "none";
      trackEl.style.transform = `translate3d(-${activeTab * 100}%, 0, 0)`;
      publishDragProgressRef.current?.({
        activeTab,
        dragOffsetPx: 0,
        containerWidth: width,
        isDragging: false,
        isSettling: false,
        transitionDurationMs: 0,
        interpolatedPosition: activeTab,
      });
      return;
    }

    if (gestureRef.current.locked) return;

    if (animRef.current.active && animRef.current.targetTab === activeTab) {
      return;
    }

    if (visualTabRef.current === activeTab && !animRef.current.active) {
      trackEl.style.transition = "none";
      trackEl.style.transform = `translate3d(-${activeTab * 100}%, 0, 0)`;
      publishDragProgressRef.current?.({
        activeTab,
        dragOffsetPx: 0,
        containerWidth: width,
        isDragging: false,
        isSettling: false,
        transitionDurationMs: 0,
        interpolatedPosition: activeTab,
      });
      return;
    }

    const prevTab = visualTabRef.current;
    const startTrackX = animRef.current.active
      ? getLiveTrackTranslateX(trackEl, -prevTab * width)
      : -prevTab * width;

    const durationMs = computeAdaptiveSwipeDuration({
      remainingPx: Math.abs(-activeTab * width - startTrackX),
      velocityX: 0,
      containerWidth: width,
      reducedMotion: prefersReducedMotion(),
    });

    animateTrackToTabRef.current({
      targetTab: activeTab,
      startTrackX,
      width,
      durationMs,
      deferSelect: false,
    });
  }, [activeTab]);

  // Ensure drag flag is cleared if swipe becomes disabled mid-gesture (e.g., incoming call).
  useEffect(() => {
    if (!swipeDisabled) return;
    if (typeof window !== "undefined") {
      window.__swipeTabDragging = false;
    }
    const g = gestureRef.current;
    if (g.active || g.locked) {
      cancelDragRaf();
      const width = Math.max(g.width || containerWidthRef.current || 375, 1);
      const startTrackX = g.locked
        ? g.currentTrackX
        : -activeTabRef.current * width;
      g.active = false;
      g.locked = false;
      g.rejected = false;
      g.source = null;

      animateTrackToTabRef.current({
        targetTab: activeTabRef.current,
        startTrackX,
        width,
        durationMs: computeAdaptiveSwipeDuration({
          remainingPx: Math.abs(-activeTabRef.current * width - startTrackX),
          velocityX: 0,
          containerWidth: width,
          reducedMotion: prefersReducedMotion(),
        }),
        deferSelect: false,
      });
    }
  }, [swipeDisabled]);

  // Attach native non-passive touch listeners + responsive mouse-drag support.
  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl) return undefined;

    const flushDragFrame = () => {
      const g = gestureRef.current;
      g.rafId = 0;
      if (!g.active || !g.locked) return;

      const trackEl = trackRef.current;
      const trackX = g.currentTrackX;
      if (trackEl) {
        trackEl.style.transition = "none";
        trackEl.style.transform = `translate3d(${trackX}px, 0, 0)`;
      }

      const pos = Math.max(0, Math.min(MAX_TAB_INDEX, -trackX / g.width));
      publishDragProgressRef.current?.({
        activeTab: activeTabRef.current,
        dragOffsetPx: 0,
        containerWidth: g.width,
        isDragging: true,
        isSettling: false,
        transitionDurationMs: 0,
        interpolatedPosition: pos,
      });
    };

    const scheduleDragFrame = () => {
      const g = gestureRef.current;
      if (!g.rafId) {
        g.rafId = window.requestAnimationFrame(flushDragFrame);
      }
    };

    const resetGestureToRest = (cancelled = false) => {
      const g = gestureRef.current;
      if (typeof window !== "undefined") {
        window.__swipeTabDragging = false;
      }

      cancelDragRaf();

      if (!g.active) return;
      const wasLocked = g.locked;
      const wasMidFlight = g.wasMidFlight;
      const startOffsetPx = g.startOffsetPx;
      const currentTrackX = g.currentTrackX;
      const dragDx = g.lastClientX - g.lockOriginX;
      const width = Math.max(g.width || containerWidthRef.current || 375, 1);
      const vx = computeWindowVelocityX(g.samples, performance.now());

      g.active = false;
      g.source = null;
      g.locked = false;
      g.rejected = false;
      g.wasMidFlight = false;
      g.horizontalScrollEl = null;
      g.samples = [];

      if (!wasLocked) return;

      if (!cancelled) {
        clickCleanupRef.current?.();
        clickCleanupRef.current = suppressNextClickAfterSwipe();
      }

      const targetTab = cancelled
        ? clampTabIndex(Math.round(-startOffsetPx / width), MAX_TAB_INDEX)
        : computeTargetTabOnRelease({
            currentTrackX,
            startOffsetPx,
            deltaX: dragDx,
            velocityX: vx,
            containerWidth: width,
            maxIndex: MAX_TAB_INDEX,
            wasMidFlight,
          });

      const targetTrackX = -targetTab * width;
      const durationMs = computeAdaptiveSwipeDuration({
        remainingPx: Math.abs(targetTrackX - currentTrackX),
        velocityX: cancelled ? 0 : vx,
        containerWidth: width,
        reducedMotion: prefersReducedMotion(),
      });

      animateTrackToTabRef.current({
        targetTab,
        startTrackX: currentTrackX,
        width,
        durationMs,
        deferSelect: !cancelled,
      });
    };

    const startGesture = (clientX, clientY, target, source) => {
      if (swipeDisabledRef.current) return;
      if (shouldIgnoreGestureStart(target)) return;

      const width = Math.max(
        viewportEl.clientWidth || containerWidthRef.current || 375,
        1
      );
      containerWidthRef.current = width;
      const now = performance.now();

      gestureRef.current = {
        active: true,
        source,
        locked: false,
        rejected: false,
        wasMidFlight: false,
        startedOnChatItem: Boolean(target?.closest?.('[data-chat-item="true"]')),
        horizontalScrollEl: findHorizontalScrollContainer(target, viewportEl),
        startX: clientX,
        startY: clientY,
        lockOriginX: clientX,
        lastClientX: clientX,
        startOffsetPx: -activeTabRef.current * width,
        currentTrackX: -activeTabRef.current * width,
        samples: [{ x: clientX, t: now }],
        rafId: 0,
        width,
      };
    };

    const moveGesture = (clientX, clientY, originalEvent) => {
      const g = gestureRef.current;
      if (!g.active || g.rejected) return;
      if (swipeDisabledRef.current || window.__activeCallSession?.active) {
        resetGestureToRest(true);
        return;
      }

      const rawDx = clientX - g.startX;
      const rawDy = clientY - g.startY;
      const currentTab = activeTabRef.current;

      if (!g.locked) {
        const absDx = Math.abs(rawDx);
        const absDy = Math.abs(rawDy);
        if (absDx < LOCK_SLOP_PX && absDy < LOCK_SLOP_PX) return;

        // Preserve ChatElement right-swipe-to-reply inside Chats tab.
        if (
          currentTab === 0 &&
          !animRef.current.active &&
          g.startedOnChatItem &&
          rawDx >= LOCK_SLOP_PX &&
          absDx >= absDy
        ) {
          g.rejected = true;
          return;
        }

        // Vertical gesture wins only after clear vertical travel.
        if (absDy >= 10 && absDy > absDx * 1.15) {
          g.rejected = true;
          return;
        }

        // Let horizontal filter/status strips scroll while they still have room in the swipe direction.
        if (
          g.horizontalScrollEl &&
          absDx >= LOCK_SLOP_PX &&
          canHorizontalContainerConsumeSwipe(g.horizontalScrollEl, rawDx)
        ) {
          g.rejected = true;
          return;
        }

        if (absDx >= LOCK_SLOP_PX && absDx >= absDy * 1.05) {
          const trackEl = trackRef.current;
          if (animRef.current.active && trackEl) {
            const liveX = getLiveTrackTranslateX(
              trackEl,
              -visualTabRef.current * g.width
            );
            cancelActiveAnimation();
            g.startOffsetPx = liveX;
            g.wasMidFlight = true;
            g.lockOriginX = clientX;
          } else {
            g.startOffsetPx = -currentTab * g.width;
            g.wasMidFlight = false;
            g.lockOriginX = g.startX + Math.sign(rawDx) * LOCK_SLOP_PX;
          }

          g.locked = true;
          g.lastClientX = clientX;
          g.currentTrackX = g.startOffsetPx;
          g.samples = [{ x: clientX, t: performance.now() }];

          if (typeof window !== "undefined") {
            window.__swipeTabDragging = true;
          }
          if (g.source === "mouse") {
            try {
              window.getSelection?.()?.removeAllRanges?.();
            } catch (_) {}
          }
        } else {
          return;
        }
      }

      if (originalEvent?.cancelable) {
        originalEvent.preventDefault();
      }

      const now = performance.now();
      g.lastClientX = clientX;
      g.samples.push({ x: clientX, t: now });
      if (g.samples.length > 8) {
        g.samples.shift();
      }

      const maxSpan = g.width * 1.04;
      const clampedDragDx = Math.max(
        -maxSpan,
        Math.min(maxSpan, clientX - g.lockOriginX)
      );
      g.currentTrackX = applyTrackRubberBand(
        g.startOffsetPx + clampedDragDx,
        g.width,
        MAX_TAB_INDEX
      );

      scheduleDragFrame();
    };

    const onTouchStart = (e) => {
      if (e.touches.length !== 1) {
        resetGestureToRest(true);
        return;
      }
      const t = e.touches[0];
      startGesture(t.clientX, t.clientY, e.target, "touch");
    };

    const onTouchMove = (e) => {
      if (gestureRef.current.source !== "touch") return;
      if (e.touches.length !== 1) {
        resetGestureToRest(true);
        return;
      }
      const t = e.touches[0];
      moveGesture(t.clientX, t.clientY, e);
    };

    const onTouchEnd = () => {
      if (gestureRef.current.source !== "touch") return;
      resetGestureToRest(false);
    };

    const onTouchCancel = () => {
      if (gestureRef.current.source !== "touch") return;
      resetGestureToRest(true);
    };

    // Mouse-drag support in mobile/narrow viewports for emulator testing without breaking desktop text selection.
    const onMouseDown = (e) => {
      if (isDesktop || e.button !== 0) return;
      startGesture(e.clientX, e.clientY, e.target, "mouse");
    };

    const onMouseMove = (e) => {
      if (gestureRef.current.source !== "mouse") return;
      if ((e.buttons & 1) !== 1) {
        resetGestureToRest(false);
        return;
      }
      moveGesture(e.clientX, e.clientY, e);
    };

    const onMouseUp = () => {
      if (gestureRef.current.source !== "mouse") return;
      resetGestureToRest(false);
    };

    const onDragStart = (e) => {
      if (gestureRef.current.locked) {
        e.preventDefault();
      }
    };

    viewportEl.addEventListener("touchstart", onTouchStart, { passive: true });
    viewportEl.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true });

    viewportEl.addEventListener("mousedown", onMouseDown);
    viewportEl.addEventListener("dragstart", onDragStart);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    return () => {
      cancelDragRaf();
      clickCleanupRef.current?.();
      clickCleanupRef.current = null;
      if (typeof window !== "undefined") {
        window.__swipeTabDragging = false;
      }
      viewportEl.removeEventListener("touchstart", onTouchStart);
      viewportEl.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);

      viewportEl.removeEventListener("mousedown", onMouseDown);
      viewportEl.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [isDesktop]);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
        position: "relative",
      }}
    >
      <Box
        ref={viewportRef}
        data-swipe-tabs-viewport="true"
        sx={{
          flex: 1,
          width: "100%",
          height: "100%",
          minWidth: 0,
          minHeight: 0,
          overflow: "hidden",
          position: "relative",
          touchAction: swipeDisabled ? "auto" : "pan-x pan-y",
          overscrollBehaviorX: "contain",
          "& .simplebar-content-wrapper": {
            overflowX: "hidden !important",
            touchAction: swipeDisabled ? "auto" : "pan-y",
          },
          "& [data-horizontal-scroll='true']": {
            touchAction: "pan-x pan-y",
          },
          "& [data-no-tab-swipe='true']": {
            touchAction: "auto",
          },
        }}
      >
        <Box
          ref={trackRef}
          sx={{
            display: "flex",
            flexDirection: "row",
            width: "100%",
            height: "100%",
            willChange: "transform",
          }}
        >
          {[
            MemoGeneralApp,
            MemoGroupPage,
            MemoCallPage,
            MemoSettingsPage,
          ].map((PanelComponent, idx) => (
            <Box
              key={SWIPE_TABS[idx].key}
              data-swipe-panel="true"
              aria-hidden={activeTab !== idx}
              sx={{
                flex: "0 0 100%",
                width: "100%",
                minWidth: "100%",
                height: "100%",
                overflow: "hidden",
                contain: "layout style paint",
                transform: "translateZ(0)",
                backfaceVisibility: "hidden",
              }}
            >
              <PanelComponent />
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  );
};

export default SwipeableTabs;
