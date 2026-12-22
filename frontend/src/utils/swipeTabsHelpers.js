export const SWIPE_TABS = [
  { index: 0, key: "chats", label: "Chats", path: "/app" },
  { index: 1, key: "groups", label: "Groups", path: "/group" },
  { index: 2, key: "calls", label: "Calls", path: "/call" },
  { index: 3, key: "settings", label: "Settings", path: "/Settings" },
];

export const SWIPE_DISTANCE_RATIO = 0.2;
export const SWIPE_VELOCITY_THRESHOLD = 0.32; // px per ms
export const SWIPE_MIN_FLICK_DISTANCE = 22; // px
export const EDGE_RUBBER_BAND_MAX = 52; // px
export const SWIPE_MIN_ANIMATION_MS = 165;
export const SWIPE_MAX_ANIMATION_MS = 300;

export function normalizePathname(pathname = "") {
  return String(pathname || "/app").trim().toLowerCase();
}

export function isChatsTabPathname(pathname) {
  const path = normalizePathname(pathname);
  return (
    path === "/" ||
    path === "/index.html" ||
    path === "/app" ||
    path.startsWith("/app/")
  );
}

export function isMainTabPathname(pathname) {
  const path = normalizePathname(pathname);
  return (
    isChatsTabPathname(path) ||
    path === "/group" ||
    path.startsWith("/group/") ||
    path === "/call" ||
    path.startsWith("/call/") ||
    path === "/settings" ||
    path.startsWith("/settings/")
  );
}

export function clampTabIndex(index, maxIndex = SWIPE_TABS.length - 1) {
  const parsed = Number(index);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(maxIndex, Math.round(parsed)));
}

export function getTabIndexFromPath(pathname) {
  const path = normalizePathname(pathname);
  if (path === "/group" || path.startsWith("/group/")) return 1;
  if (path === "/call" || path.startsWith("/call/")) return 2;
  if (path === "/settings" || path.startsWith("/settings/")) return 3;
  return 0;
}

export function getTabPathByIndex(index) {
  const safeIndex = clampTabIndex(index);
  return SWIPE_TABS[safeIndex]?.path || "/app";
}

/**
 * Applies physical rubber-band resistance at the first and last tab boundaries
 * and gently bounds inner swipes to slightly beyond one page width.
 */
export function applyEdgeRubberBand(
  rawDx,
  activeIndex,
  maxIndex = SWIPE_TABS.length - 1,
  containerWidth = 375
) {
  const width = Math.max(Number(containerWidth) || 375, 1);
  const dx = Number(rawDx) || 0;

  if ((activeIndex <= 0 && dx > 0) || (activeIndex >= maxIndex && dx < 0)) {
    const sign = dx >= 0 ? 1 : -1;
    const absDx = Math.abs(dx);
    const damped =
      (absDx * EDGE_RUBBER_BAND_MAX) / (absDx + width * 0.45);
    return sign * damped;
  }

  const maxSpan = width * 1.04;
  return Math.max(-maxSpan, Math.min(maxSpan, dx));
}

/**
 * Computes the destination tab index on release using both drag distance ratio
 * and horizontal release velocity (px/ms).
 */
export function computeSwipeTargetIndex({
  activeIndex = 0,
  deltaX = 0,
  velocityX = 0,
  containerWidth = 375,
  maxIndex = SWIPE_TABS.length - 1,
}) {
  const width = Math.max(Number(containerWidth) || 375, 1);
  const current = clampTabIndex(activeIndex, maxIndex);
  const dx = Number(deltaX) || 0;
  const vx = Number(velocityX) || 0;

  const passedDistanceRight = dx < -width * SWIPE_DISTANCE_RATIO;
  const passedFlickRight =
    vx < -SWIPE_VELOCITY_THRESHOLD && dx < -SWIPE_MIN_FLICK_DISTANCE;

  if (passedDistanceRight || passedFlickRight) {
    return clampTabIndex(current + 1, maxIndex);
  }

  const passedDistanceLeft = dx > width * SWIPE_DISTANCE_RATIO;
  const passedFlickLeft =
    vx > SWIPE_VELOCITY_THRESHOLD && dx > SWIPE_MIN_FLICK_DISTANCE;

  if (passedDistanceLeft || passedFlickLeft) {
    return clampTabIndex(current - 1, maxIndex);
  }

  return current;
}

/**
 * Computes continuous floating-point tab progress in [0, maxIndex] for synced
 * sliding tab indicators.
 */
export function computeInterpolatedTabPosition(
  activeIndex = 0,
  dragOffsetPx = 0,
  containerWidth = 375,
  maxIndex = SWIPE_TABS.length - 1
) {
  const width = Math.max(Number(containerWidth) || 375, 1);
  const raw = (Number(activeIndex) || 0) - (Number(dragOffsetPx) || 0) / width;
  return Math.max(0, Math.min(maxIndex, raw));
}

/**
 * Applies physical rubber-band resistance past either end of the full swipe track
 * [-(maxIndex * width), 0] while keeping in-bounds dragging 1:1 with the finger.
 */
export function applyTrackRubberBand(
  rawTrackX,
  containerWidth = 375,
  maxIndex = SWIPE_TABS.length - 1
) {
  const width = Math.max(Number(containerWidth) || 375, 1);
  const x = Number(rawTrackX) || 0;
  const minTrackX = -maxIndex * width;

  if (x > 0) {
    const damped = (x * EDGE_RUBBER_BAND_MAX) / (x + width * 0.45);
    return damped;
  }

  if (x < minTrackX) {
    const over = minTrackX - x;
    const damped = (over * EDGE_RUBBER_BAND_MAX) / (over + width * 0.45);
    return minTrackX - damped;
  }

  return x;
}

/**
 * Resolves destination tab index on release, supporting both rest-start swipes
 * and catching an in-flight transition mid-animation.
 */
export function computeTargetTabOnRelease({
  currentTrackX = 0,
  startOffsetPx = 0,
  deltaX = 0,
  velocityX = 0,
  containerWidth = 375,
  maxIndex = SWIPE_TABS.length - 1,
  wasMidFlight = false,
}) {
  const width = Math.max(Number(containerWidth) || 375, 1);
  const dx = Number(deltaX) || 0;
  const vx = Number(velocityX) || 0;
  const tx = Number(currentTrackX) || 0;
  const anchorTab = clampTabIndex(Math.round(-(Number(startOffsetPx) || 0) / width), maxIndex);

  if (vx < -SWIPE_VELOCITY_THRESHOLD && dx < -SWIPE_MIN_FLICK_DISTANCE) {
    return clampTabIndex(
      Math.max(anchorTab + 1, Math.ceil(-tx / width)),
      maxIndex
    );
  }

  if (vx > SWIPE_VELOCITY_THRESHOLD && dx > SWIPE_MIN_FLICK_DISTANCE) {
    return clampTabIndex(
      Math.min(anchorTab - 1, Math.floor(-tx / width)),
      maxIndex
    );
  }

  if (dx < -width * SWIPE_DISTANCE_RATIO) {
    return clampTabIndex(
      Math.max(anchorTab + 1, Math.round(-tx / width)),
      maxIndex
    );
  }

  if (dx > width * SWIPE_DISTANCE_RATIO) {
    return clampTabIndex(
      Math.min(anchorTab - 1, Math.round(-tx / width)),
      maxIndex
    );
  }

  return wasMidFlight
    ? clampTabIndex(Math.round(-tx / width), maxIndex)
    : anchorTab;
}

/**
 * Computes an adaptive transition duration (ms) matched to remaining travel
 * distance and release flick velocity.
 */
export function computeAdaptiveSwipeDuration({
  remainingPx = 0,
  velocityX = 0,
  containerWidth = 375,
  reducedMotion = false,
}) {
  if (reducedMotion) return 0;
  const dist = Math.abs(Number(remainingPx) || 0);
  if (dist < 0.75) return 0;

  const width = Math.max(Number(containerWidth) || 375, 1);
  const speed = Math.abs(Number(velocityX) || 0);

  if (speed >= SWIPE_VELOCITY_THRESHOLD) {
    const flickMs = (dist / Math.max(speed * 1.15, 0.95)) * 1.55;
    return Math.round(
      Math.max(SWIPE_MIN_ANIMATION_MS, Math.min(250, flickMs))
    );
  }

  const ratio = Math.min(1, dist / width);
  return Math.round(175 + ratio * (SWIPE_MAX_ANIMATION_MS - 175));
}
