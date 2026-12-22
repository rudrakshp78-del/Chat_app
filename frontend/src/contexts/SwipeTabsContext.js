import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  CloseSidebar,
  SelectConversation,
  UpdateTab,
} from "../redux/slices/app";
import {
  SWIPE_TABS,
  clampTabIndex,
  computeInterpolatedTabPosition,
  getTabIndexFromPath,
  getTabPathByIndex,
  isChatsTabPathname,
  isMainTabPathname,
  normalizePathname,
} from "../utils/swipeTabsHelpers";

const SwipeTabsContext = createContext(null);

export function SwipeTabsProvider({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up("md"));

  const room_id = useSelector((state) => state.app.room_id);
  const isSideBarOpen = useSelector((state) => Boolean(state.app.sideBar?.open));
  const tab = useSelector((state) => state.app.tab);

  const isMainTabRoute = isMainTabPathname(location.pathname);
  const activeTab = isMainTabRoute
    ? getTabIndexFromPath(location.pathname)
    : clampTabIndex(tab ?? 0);

  const isInsideChat =
    isChatsTabPathname(location.pathname) &&
    (room_id != null || (!isDesktop && isSideBarOpen));

  // Keep Redux tab state synchronized with the active route at all times.
  useEffect(() => {
    if (!isMainTabRoute) return;
    if (tab !== activeTab) {
      dispatch(UpdateTab({ tab: activeTab }));
    }
  }, [activeTab, dispatch, isMainTabRoute, tab]);

  const listenersRef = useRef(new Set());
  const pagerMountedCountRef = useRef(0);
  const pagerSelectRequestRef = useRef(null);
  const dragSnapshotRef = useRef({
    activeTab,
    dragOffsetPx: 0,
    containerWidth: 1,
    isDragging: false,
    isSettling: false,
    transitionDurationMs: null,
    interpolatedPosition: activeTab,
  });

  const registerPager = useCallback((onSelectTabRequest) => {
    pagerMountedCountRef.current += 1;
    if (typeof onSelectTabRequest === "function") {
      pagerSelectRequestRef.current = onSelectTabRequest;
    }
    return () => {
      pagerMountedCountRef.current = Math.max(0, pagerMountedCountRef.current - 1);
      if (pagerSelectRequestRef.current === onSelectTabRequest) {
        pagerSelectRequestRef.current = null;
      }
    };
  }, []);

  // Reset drag snapshot when outside main tabs or when no SwipeableTabs pager is mounted.
  useEffect(() => {
    if (isMainTabRoute && pagerMountedCountRef.current > 0) {
      return;
    }
    dragSnapshotRef.current = {
      activeTab,
      dragOffsetPx: 0,
      containerWidth: dragSnapshotRef.current.containerWidth || 1,
      isDragging: false,
      isSettling: false,
      transitionDurationMs: null,
      interpolatedPosition: activeTab,
    };
    listenersRef.current.forEach((cb) => {
      try {
        cb(dragSnapshotRef.current);
      } catch (_) {}
    });
  }, [activeTab, isMainTabRoute]);

  const publishDragProgress = useCallback(
    ({
      activeTab: currentTab,
      dragOffsetPx = 0,
      containerWidth = 1,
      isDragging = false,
      isSettling = false,
      transitionDurationMs = null,
      interpolatedPosition,
    }) => {
      const computedPos = Number.isFinite(Number(interpolatedPosition))
        ? Math.max(0, Math.min(SWIPE_TABS.length - 1, Number(interpolatedPosition)))
        : computeInterpolatedTabPosition(currentTab, dragOffsetPx, containerWidth);

      const nextSnapshot = {
        activeTab: currentTab,
        dragOffsetPx,
        containerWidth,
        isDragging: Boolean(isDragging),
        isSettling: Boolean(isSettling),
        transitionDurationMs: Number.isFinite(Number(transitionDurationMs))
          ? Number(transitionDurationMs)
          : null,
        interpolatedPosition: computedPos,
      };
      dragSnapshotRef.current = nextSnapshot;
      listenersRef.current.forEach((cb) => {
        try {
          cb(nextSnapshot);
        } catch (_) {}
      });
    },
    []
  );

  const subscribeDragProgress = useCallback((listener) => {
    if (typeof listener !== "function") return () => {};
    listenersRef.current.add(listener);
    try {
      listener(dragSnapshotRef.current);
    } catch (_) {}
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const latestNavStateRef = useRef({
    isDesktop,
    isMainTabRoute,
    pathname: location.pathname,
    room_id,
    isSideBarOpen,
    tab,
  });
  latestNavStateRef.current = {
    isDesktop,
    isMainTabRoute,
    pathname: location.pathname,
    room_id,
    isSideBarOpen,
    tab,
  };

  const selectTab = useCallback(
    (index, options = {}) => {
      const { closeConversationOnMobileChats = true } = options;
      const s = latestNavStateRef.current;
      const targetIndex = clampTabIndex(index);
      const targetPath = getTabPathByIndex(targetIndex);
      const currentPath = normalizePathname(s.pathname);

      if (!s.isDesktop && s.isSideBarOpen) {
        dispatch(CloseSidebar());
      }

      if (
        !s.isDesktop &&
        targetIndex === 0 &&
        s.room_id != null &&
        closeConversationOnMobileChats
      ) {
        dispatch(SelectConversation({ room_id: null }));
      }

      if (s.tab !== targetIndex) {
        dispatch(UpdateTab({ tab: targetIndex }));
      }

      if (
        currentPath !== normalizePathname(targetPath) &&
        !(targetIndex === 0 && isChatsTabPathname(currentPath))
      ) {
        navigate(targetPath);
      } else if (!s.isMainTabRoute) {
        navigate(targetPath);
      } else {
        pagerSelectRequestRef.current?.(targetIndex);
      }
    },
    [dispatch, navigate]
  );

  const value = useMemo(
    () => ({
      tabs: SWIPE_TABS,
      activeTab,
      isMainTabRoute,
      isInsideChat,
      isDesktop,
      selectTab,
      publishDragProgress,
      subscribeDragProgress,
      registerPager,
    }),
    [
      activeTab,
      isMainTabRoute,
      isInsideChat,
      isDesktop,
      selectTab,
      publishDragProgress,
      subscribeDragProgress,
      registerPager,
    ]
  );

  return (
    <SwipeTabsContext.Provider value={value}>
      {children}
    </SwipeTabsContext.Provider>
  );
}

export function useSwipeTabs() {
  return useContext(SwipeTabsContext);
}
