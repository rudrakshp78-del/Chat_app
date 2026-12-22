import { createSlice } from "@reduxjs/toolkit";
import axios from "../../utils/axios";
import { hydrateChatStates } from "../../utils/chatStatesStore";
// import S3 from "../../utils/s3";
// eslint-disable-next-line no-unused-vars
import { v4 } from "uuid";
// eslint-disable-next-line no-unused-vars
import { S3_BUCKET_NAME } from "../../config";
// ----------------------------------------------------------------------

const initialState = {
  user: {},
  sideBar: {
    open: false,
    type: "CONTACT", // can be CONTACT, STARRED, SHARED
  },
  isLoggedIn: true,
  tab: 0, // [0, 1, 2, 3]
  snackbar: {
    open: null,
    severity: null,
    message: null,
  },
  users: [], // all users of app who are not friends and not requested yet
  all_users: [],
  friends: [], // all friends
  friendRequests: [], // all friend requests
  chat_type: null,
  room_id: null,
  call_logs: [],
};

const slice = createSlice({
  name: "app",
  initialState,
  reducers: {
    fetchCallLogs(state, action) {
      state.call_logs = action.payload.call_logs;
    },
    fetchUser(state, action) {
      state.user = action.payload.user;
    },
    updateUser(state, action) {
      state.user = action.payload.user;
    },
    // Toggle Sidebar
    toggleSideBar(state) {
      state.sideBar.open = !state.sideBar.open;
    },
    closeSideBar(state) {
      state.sideBar.open = false;
    },
    updateSideBarType(state, action) {
      state.sideBar.type = action.payload.type;
    },
    updateTab(state, action) {
      state.tab = action.payload.tab;
    },

    openSnackBar(state, action) {
      console.log(action.payload);
      state.snackbar.open = true;
      state.snackbar.severity = action.payload.severity;
      state.snackbar.message = action.payload.message;
    },
    closeSnackBar(state) {
      console.log("This is getting executed");
      state.snackbar.open = false;
      state.snackbar.message = null;
    },
    updateUsers(state, action) {
      state.users = action.payload.users;
    },
    updateAllUsers(state, action) {
      state.all_users = action.payload.users;
    },
    updateFriends(state, action) {
      state.friends = action.payload.friends;
    },
    updateFriendRequests(state, action) {
      state.friendRequests = action.payload.requests;
    },
    selectConversation(state, action) {
      state.chat_type = action.payload.room_id ? "individual" : null;
      state.room_id = action.payload.room_id;
      if (!action.payload.room_id && state.sideBar) {
        state.sideBar.open = false;
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase("persist/REHYDRATE", (state, action) => {
      if (action.payload?.app) {
        state.user = action.payload.app.user || state.user;
      }
      state.room_id = action.payload?.app?.room_id ?? null;
      state.chat_type = action.payload?.app?.chat_type ?? null;
      if (action.payload?.app?.sideBar) {
        state.sideBar = action.payload.app.sideBar;
      }
    });
  },
});

// Reducer
export default slice.reducer;

// ----------------------------------------------------------------------

export const closeSnackBar = () => async (dispatch, getState) => {
  dispatch(slice.actions.closeSnackBar());
};

export const showSnackbar =
  ({ severity, message }) =>
  async (dispatch, getState) => {
    dispatch(
      slice.actions.openSnackBar({
        message,
        severity,
      })
    );

    setTimeout(() => {
      dispatch(slice.actions.closeSnackBar());
    }, 4000);
  };

export function ToggleSidebar() {
  return async (dispatch, getState) => {
    dispatch(slice.actions.toggleSideBar());
  };
}
export function CloseSidebar() {
  return async (dispatch, getState) => {
    dispatch(slice.actions.closeSideBar());
  };
}
export function UpdateSidebarType(type) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateSideBarType({ type }));
  };
}
export function UpdateTab(tab) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateTab(tab));
  };
}

export function FetchUsers() {
  return async (dispatch, getState) => {
    await axios
      .get(
        "/user/get-users",

        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getState().auth.token}`,
          },
        }
      )
      .then((response) => {
        console.log(response);
        dispatch(slice.actions.updateUsers({ users: response.data.data }));
      })
      .catch((err) => {
        console.log(err);
      });
  };
}
export function FetchAllUsers() {
  return async (dispatch, getState) => {
    const token = getState().auth.token;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    try {
      const response = await axios.get("/user/get-all-verified-users", {
        headers,
      });
      if (Array.isArray(response?.data?.data) && response.data.data.length > 0) {
        dispatch(slice.actions.updateAllUsers({ users: response.data.data }));
        return;
      }
    } catch (err) {
      // Fallback to /user/get-friends + /user/get-users below
    }

    try {
      const [friendsRes, usersRes] = await Promise.allSettled([
        axios.get("/user/get-friends", { headers }),
        axios.get("/user/get-users", { headers }),
      ]);

      const friendsList =
        friendsRes.status === "fulfilled" &&
        Array.isArray(friendsRes.value?.data?.data)
          ? friendsRes.value.data.data
          : [];
      const usersList =
        usersRes.status === "fulfilled" &&
        Array.isArray(usersRes.value?.data?.data)
          ? usersRes.value.data.data
          : [];

      if (friendsList.length > 0) {
        dispatch(slice.actions.updateFriends({ friends: friendsList }));
      }
      if (usersList.length > 0) {
        dispatch(slice.actions.updateUsers({ users: usersList }));
      }

      const mergedMap = new Map();
      [...friendsList, ...usersList].forEach((u) => {
        if (u && u._id) {
          mergedMap.set(String(u._id), u);
        }
      });

      dispatch(
        slice.actions.updateAllUsers({ users: Array.from(mergedMap.values()) })
      );
    } catch (err) {
      console.log(err);
    }
  };
}

export function FetchFriends() {
  return async (dispatch, getState) => {
    try {
      const response = await axios.get("/user/get-friends", {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getState().auth.token}`,
        },
      });

      console.log("FULL RESPONSE:", response);
      console.log("RESPONSE DATA:", response.data);
      console.log("FRIENDS DATA:", response.data.data);
      console.log("IS ARRAY:", Array.isArray(response.data.data));

      dispatch(
        slice.actions.updateFriends({
          friends: response.data.data,
        })
      );
    } catch (err) {
      console.log(err);
    }
  };
}

export function FetchFriendRequests() {
  return async (dispatch, getState) => {
    await axios
      .get(
        "/user/get-requests",

        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getState().auth.token}`,
          },
        }
      )
      .then((response) => {
        console.log(response);
        dispatch(
          slice.actions.updateFriendRequests({ requests: response.data.data })
        );
      })
      .catch((err) => {
        console.log(err);
      });
  };
}

export const SelectConversation = ({ room_id }) => {
  return async (dispatch, getState) => {
    dispatch(slice.actions.selectConversation({ room_id }));
  };
};

export const FetchCallLogs = () => {
  return async (dispatch, getState) => {
    axios
      .get("/user/get-call-logs", {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getState().auth.token}`,
        },
      })
      .then((response) => {
        console.log(response);
        dispatch(slice.actions.fetchCallLogs({ call_logs: response.data.data }));
      })
      .catch((err) => {
        console.log(err);
      });
  };
};
export const FetchUserProfile = () => {
  return async (dispatch, getState) => {
    axios
      .get("/user/get-me", {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getState().auth.token}`,
        },
      })
      .then((response) => {
        console.log(response);
        const userDoc = response.data.data;
        hydrateChatStates(userDoc);
        dispatch(slice.actions.fetchUser({ user: userDoc }));
      })
      .catch((err) => {
        console.log(err);
      });
  };
};
export const UpdateUserProfile = (formValues) => {
  return async (dispatch, getState) => {
    try {
      const response = await axios.patch(
        "/user/update-me",
        formValues,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getState().auth.token}`,
          },
        }
      );
      dispatch(slice.actions.updateUser({ user: response.data.data }));
      dispatch(
        showSnackbar({
          severity: "success",
          message: "Profile updated successfully!",
        })
      );
      return response.data;
    } catch (err) {
      console.error("UpdateUserProfile error:", err);
      dispatch(
        showSnackbar({
          severity: "error",
          message: err?.response?.data?.message || "Failed to update profile",
        })
      );
      throw err;
    }
  };
};
