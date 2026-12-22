import { createSlice } from "@reduxjs/toolkit";
import { socket } from "../../socket";
import axios, { refreshTokenNow } from "../../utils/axios";
import { isTokenExpiredOrNear, getSavedToken } from "../../utils/jwt";
import {
  extractApiErrorMessage,
  initiateCallRequest,
} from "../../utils/webrtcConfig";
import { showSnackbar } from "./app";

const initialState = {
  open_video_dialog: false,
  open_video_notification_dialog: false,
  call_queue: [], // can have max 1 call at any point of time
  incoming: false,
};

const slice = createSlice({
  name: "videoCall",
  initialState,
  reducers: {
    pushToVideoCallQueue(state, action) {
      const incomingCall = action.payload?.call;
      if (!incomingCall) return;
      const isDialogActive =
        Boolean(state.open_video_dialog) ||
        Boolean(state.open_video_notification_dialog);

      if (state.call_queue.length === 0 || !isDialogActive) {
        state.call_queue = [incomingCall];
        if (action.payload.incoming) {
          state.open_video_notification_dialog = true; // this will open up the call notification dialog
          state.open_video_dialog = false;
          state.incoming = true;
        } else {
          state.open_video_dialog = true;
          state.open_video_notification_dialog = false;
          state.incoming = false;
        }
      } else {
        const currentRoom =
          state.call_queue[0]?.roomID || state.call_queue[0]?.call_id;
        const incomingRoom = incomingCall?.roomID || incomingCall?.call_id;
        if (
          currentRoom &&
          incomingRoom &&
          currentRoom.toString() === incomingRoom.toString()
        ) {
          // Merge any richer caller profile fields (e.g. avatar/name) without disturbing active state
          state.call_queue[0] = {
            ...incomingCall,
            ...state.call_queue[0],
            from_user: state.call_queue[0]?.from_user?.avatar
              ? state.call_queue[0].from_user
              : incomingCall.from_user || state.call_queue[0]?.from_user,
            to_user: state.call_queue[0]?.to_user || incomingCall.to_user,
          };
          return;
        }
        // if queue is not empty then emit user_is_busy => in turn server will send this event to sender of call
        socket.emit("user_is_busy_video_call", { ...action.payload });
      }
    },
    resetVideoCallQueue(state, action) {
      state.call_queue = [];
      state.open_video_dialog = false;
      state.open_video_notification_dialog = false;
      state.incoming = false;
    },
    closeNotificationDialog(state, action) {
      state.open_video_notification_dialog = false;
    },
    updateCallDialog(state, action) {
      state.open_video_dialog = action.payload.state;
      state.open_video_notification_dialog = false;
    },
  },
});

// Reducer
export default slice.reducer;

// ----------------------------------------------------------------------

export const StartVideoCall = (id) => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.resetVideoCallQueue());

    const token = getSavedToken() || getState().auth?.token;

    if (!token) {
      dispatch(
        showSnackbar({
          severity: "error",
          message: "Please log in again to make calls",
        })
      );
      return;
    }

    try {
      const callData = await initiateCallRequest({
        endpoint: "/user/start-video-call",
        id,
        token,
        axiosInstance: axios,
        refreshTokenNow,
        isTokenExpiredOrNear,
        fallbackErrorMessage: "Failed to initiate video call. Please try again.",
      });

      dispatch(
        slice.actions.pushToVideoCallQueue({
          call: callData,
          incoming: false,
        })
      );
    } catch (err) {
      console.error("StartVideoCall error:", err);
      const errMsg = extractApiErrorMessage(
        err,
        "Failed to initiate video call. Please try again."
      );
      dispatch(
        showSnackbar({
          severity: "error",
          message: errMsg,
        })
      );
    }
  };
};

export const PushToVideoCallQueue = (call) => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.pushToVideoCallQueue({call, incoming: true}));
  };
};

export const ResetVideoCallQueue = () => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.resetVideoCallQueue());
  };
};

export const CloseVideoNotificationDialog = () => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.closeNotificationDialog());
  };
};

export const UpdateVideoCallDialog = ({ state }) => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateCallDialog({ state }));
  };
};