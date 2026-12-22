import { createSlice } from "@reduxjs/toolkit";

import axios from "../../utils/axios";
import { SelectConversation, showSnackbar } from "./app";
import { socket, connectSocket, stopSocketHeartbeat } from "../../socket";
import { clearMongoChatStores } from "../../utils/chatStatesStore";
import { BASE_URL } from "../../config";

// ----------------------------------------------------------------------

const savedToken =
  typeof window !== "undefined" ? window.localStorage.getItem("token") : "";
const savedUserId =
  typeof window !== "undefined" ? window.localStorage.getItem("user_id") : null;

const initialState = {
  isLoggedIn: Boolean(savedToken),
  token: savedToken || "",
  isLoading: false,
  user: null,
  user_id: savedUserId || null,
  email: "",
  phone: "",
  verifyChannel: "email",
  error: false,
};

const slice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    updateIsLoading(state, action) {
      state.error = action.payload.error;
      state.isLoading = action.payload.isLoading;
    },
    logIn(state, action) {
      state.isLoggedIn = action.payload.isLoggedIn;
      state.token = action.payload.token;
      state.user_id = action.payload.user_id;

      if (typeof window !== "undefined") {
        if (action.payload.token) {
          window.localStorage.setItem("token", action.payload.token);
          window.localStorage.setItem("accessToken", action.payload.token);
        }
        if (action.payload.user_id) {
          window.localStorage.setItem("user_id", action.payload.user_id);
          try {
            if (window.AndroidNotificationBridge?.setLoggedInUser) {
              window.AndroidNotificationBridge.setLoggedInUser(
                action.payload.user_id,
                action.payload.token || "",
                BASE_URL
              );
            }
          } catch (e) {}
        }
      }
    },
    signOut(state, action) {
      state.isLoggedIn = false;
      state.token = "";
      state.user_id = null;

      if (typeof window !== "undefined") {
        window.localStorage.removeItem("token");
        window.localStorage.removeItem("accessToken");
        window.localStorage.removeItem("user_id");
        try {
          if (window.AndroidNotificationBridge?.clearLoggedInUser) {
            window.AndroidNotificationBridge.clearLoggedInUser();
          }
        } catch (e) {}
      }
    },
    updateRegisterEmail(state, action) {
      state.email = action.payload.email;
    },
    updateRegisterTarget(state, action) {
      state.email = action.payload.email || "";
      state.phone = action.payload.phone || "";
      state.verifyChannel = action.payload.channel || "email";
    },
    updateToken(state, action) {
      const newToken = action.payload.token;
      state.token = newToken;
      if (typeof window !== "undefined" && newToken) {
        window.localStorage.setItem("token", newToken);
        window.localStorage.setItem("accessToken", newToken);
        try {
          if (window.AndroidNotificationBridge?.setLoggedInUser && state.user_id) {
            window.AndroidNotificationBridge.setLoggedInUser(
              state.user_id,
              newToken,
              BASE_URL
            );
          }
        } catch (e) {}
      }
    },
  },
});

export const { updateToken } = slice.actions;

// Reducer
export default slice.reducer;

export function NewPassword(formValues) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    try {
      const response = await axios.post(
        "/auth/reset-password",
        {
          ...formValues,
        },
        {
          headers: {
            "Content-Type": "application/json",
          },
        }
      );

      console.log("NewPassword response:", response);
      const token = response.data?.token;
      const user_id = response.data?.user_id;

      // Clear any previous logged-in user's socket & cached state before switching to the reset user
      const prevUserId =
        typeof window !== "undefined"
          ? window.localStorage.getItem("user_id")
          : null;
      try {
        if (socket) {
          if (prevUserId && socket.connected) {
            socket.emit("end", { user_id: prevUserId });
          }
          socket.disconnect();
        }
      } catch (err) {
        console.error("Socket disconnect error during password reset:", err);
      }

      if (typeof window !== "undefined") {
        window.localStorage.removeItem("token");
        window.localStorage.removeItem("accessToken");
        window.localStorage.removeItem("user_id");
        window.localStorage.removeItem("trackon_cached_conversations");
        if (typeof prevUserId === "string" && prevUserId) {
          window.localStorage.removeItem(`trackon_cached_conversations_${prevUserId}`);
        }
        window.localStorage.removeItem("redux-root");
        if (token) {
          window.localStorage.setItem("token", token);
          window.localStorage.setItem("accessToken", token);
        }
        if (user_id) {
          window.localStorage.setItem("user_id", user_id);
        }
        window.localStorage.setItem("show_permissions_popup", "true");
      }

      dispatch(
        slice.actions.logIn({
          isLoggedIn: true,
          token,
          user_id,
        })
      );

      try {
        if (user_id) {
          connectSocket(user_id);
        }
      } catch (err) {
        console.error("Socket connect error after password reset:", err);
      }
      dispatch(
        showSnackbar({
          severity: "success",
          message: response.data?.message || "Password reset successfully!",
        })
      );
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false })
      );
      return { success: true, data: response.data };
    } catch (error) {
      console.error("RESET PASSWORD ERROR:", error);
      const errorMessage =
        (typeof error === "object" && error !== null
          ? error.message || error.error
          : null) ||
        (typeof error === "string" ? error : null) ||
        "Password reset failed. The link may be invalid or expired.";

      dispatch(
        showSnackbar({
          severity: "error",
          message: errorMessage,
        })
      );
      dispatch(
        slice.actions.updateIsLoading({
          error: true,
          isLoading: false,
        })
      );
      return { success: false, error: errorMessage };
    }
  };
}

export function ForgotPassword(formValues) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    try {
      const cleanEmail = (formValues?.email || "").trim().toLowerCase();
      const response = await axios.post(
        "/auth/forgot-password",
        {
          ...formValues,
          email: cleanEmail,
        },
        {
          headers: {
            "Content-Type": "application/json",
          },
        }
      );

      console.log("ForgotPassword response:", response);

      const successMessage =
        response.data?.message || "Password reset link sent to your email!";

      dispatch(
        showSnackbar({ severity: "success", message: successMessage })
      );
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false })
      );

      return { success: true, data: response.data };
    } catch (error) {
      console.error("ForgotPassword error:", error);
      const errorMessage =
        (typeof error === "object" && error !== null
          ? error.response?.data?.message || error.message || error.error
          : null) ||
        (typeof error === "string" ? error : null) ||
        "Failed to send reset link. Please try again.";

      dispatch(showSnackbar({ severity: "error", message: errorMessage }));
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: true })
      );

      return { success: false, error: errorMessage };
    }
  };
}

export function LoginUser(formValues) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    try {
      const response = await axios.post(
        "/auth/login",
        {
          ...formValues,
        },
        {
          headers: {
            "Content-Type": "application/json",
          },
        },
      );

      console.log(response);

      const token = response.data?.token;
      const user_id = response.data?.user_id;

      if (typeof window !== "undefined") {
        if (token) {
          window.localStorage.setItem("token", token);
          window.localStorage.setItem("accessToken", token);
        }
        if (user_id) {
          window.localStorage.setItem("user_id", user_id);
        }
        window.localStorage.setItem("show_permissions_popup", "true");
      }

      dispatch(
        slice.actions.logIn({
          isLoggedIn: true,
          token,
          user_id,
        }),
      );

      try {
        if (user_id) {
          connectSocket(user_id);
        }
      } catch (err) {
        console.error("Socket connect error on login:", err);
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message: response.data?.message || "Logged in successfully!",
        }),
      );

      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false }),
      );

      return true;
    } catch (error) {
      console.log(error);
      dispatch(
        showSnackbar({
          severity: "error",
          message:
            error.response?.data?.message ||
            error.message ||
            "Login failed",
        }),
      );
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: true }),
      );
      return false;
    }
  };
}

export function SocialLogin(socialData) {
  return async (dispatch) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    const normalizedEmail = (socialData.email || "").trim().toLowerCase();
    const firstName =
      (socialData.firstName || "").trim() ||
      normalizedEmail.split("@")[0] ||
      "User";
    const lastName =
      (socialData.lastName || "").trim() || socialData.provider || "Account";
    const provider = socialData.provider || "Social";
    const avatar = socialData.avatar || "";

    const completeSocialLogin = (response) => {
      const { token, user_id, message } = response.data;
      dispatch(
        slice.actions.logIn({
          isLoggedIn: true,
          token,
          user_id,
        }),
      );
      window.localStorage.setItem("user_id", user_id);
      window.localStorage.setItem("token", token);
      window.localStorage.setItem("accessToken", token);
      window.localStorage.setItem("show_permissions_popup", "true");
      connectSocket(user_id);

      // Save account in local social account chooser for 1-click future sign-ins
      try {
        const savedAccounts = JSON.parse(
          window.localStorage.getItem("tawk_social_accounts") || "[]",
        );
        const filtered = savedAccounts.filter(
          (acc) =>
            !(
              acc.email === normalizedEmail &&
              acc.provider.toLowerCase() === provider.toLowerCase()
            ),
        );
        filtered.unshift({
          email: normalizedEmail,
          firstName,
          lastName,
          provider,
          avatar,
        });
        window.localStorage.setItem(
          "tawk_social_accounts",
          JSON.stringify(filtered.slice(0, 6)),
        );
      } catch (e) {
        // Ignore storage errors
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message: message || `Logged in with ${provider} successfully!`,
        }),
      );
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false }),
      );
    };

    try {
      // Strictly require a server-verified provider ID token (no insecure password fallback!)
      if (!socialData?.idToken) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: `${provider} sign-in requires a verified ID token. Please sign in with email or mobile number.`,
          })
        );
        dispatch(slice.actions.updateIsLoading({ isLoading: false, error: true }));
        return false;
      }

      const response = await axios.post(
        "/auth/social-login",
        {
          idToken: socialData.idToken,
          provider,
        },
        {
          headers: { "Content-Type": "application/json" },
        },
      );
      completeSocialLogin(response);
      return true;
    } catch (primaryError) {
      const errMsg =
        primaryError?.message ||
        `Could not sign in with ${provider}. Please use email or mobile number login.`;
      dispatch(showSnackbar({ severity: "error", message: errMsg }));
      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: true }),
      );
      return false;
    }
  };
}

export function LogoutUser() {
  return async (dispatch, getState) => {
    const user_id =
      typeof window !== "undefined" ? window.localStorage.getItem("user_id") : null;
    try {
      // Revoke current server session best-effort
      await axios.post("/auth/logout").catch(() => {});
    } catch {}
    try {
      stopSocketHeartbeat();
      if (socket) {
        if (user_id && socket.connected) {
          socket.emit("end");
        }
        socket.disconnect();
      }
    } catch (e) {
      console.error("Socket error on logout:", e);
    }

    if (typeof window !== "undefined") {
      const exactKeys = [
        "user_id",
        "token",
        "accessToken",
        "trackon_cached_conversations",
        "tawk_social_accounts",
        "verify_email",
        "verify_phone",
        "verify_channel",
        "dev_otp",
        "redux-root",
        "trackon_offline_outbox_v1",
      ];
      exactKeys.forEach((k) => window.localStorage.removeItem(k));
      if (user_id) {
        window.localStorage.removeItem(`trackon_cached_conversations_${user_id}`);
        window.localStorage.removeItem(`trackon_offline_outbox_v1_${user_id}`);
      }
      // Remove any scoped Trackon/E2EE caches belonging to logged-out session
      try {
        for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
          const key = window.localStorage.key(i);
          if (
            key &&
            (key.startsWith("trackon_cached_conversations_") ||
              key.startsWith("trackon_e2ee_") ||
              key.startsWith("Trackon_"))
          ) {
            window.localStorage.removeItem(key);
          }
        }
      } catch {}
    }

    clearMongoChatStores();
    dispatch(SelectConversation({ room_id: null }));
    dispatch(slice.actions.signOut());
    dispatch(
      showSnackbar({
        severity: "success",
        message: "Logged out successfully",
      })
    );
  };
}

export function RegisterUser(formValues) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    const channel = formValues.signupChannel === "phone" ? "phone" : "email";
    const normalizedEmail = (formValues.email || "").trim().toLowerCase();
    const rawPhone = (formValues.phone || "").trim();
    const countryCode = formValues.countryCode || "+91";

    const payload =
      channel === "phone"
        ? {
            firstName: formValues.firstName,
            lastName: formValues.lastName,
            password: formValues.password,
            signupChannel: "phone",
            phone: rawPhone,
            countryCode,
          }
        : {
            firstName: formValues.firstName,
            lastName: formValues.lastName,
            password: formValues.password,
            signupChannel: "email",
            email: normalizedEmail,
          };

    try {
      const response = await axios.post("/auth/register", payload, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      console.log("Register response:", response.data);
      const serverTarget =
        response.data?.target ||
        (channel === "phone"
          ? rawPhone.startsWith("+")
            ? rawPhone
            : `${countryCode}${rawPhone.replace(/\D/g, "")}`
          : normalizedEmail);

      dispatch(
        slice.actions.updateRegisterTarget({
          channel,
          email: channel === "email" ? serverTarget : "",
          phone: channel === "phone" ? serverTarget : "",
        }),
      );

      if (typeof window !== "undefined") {
        window.localStorage.setItem("verify_channel", channel);
        if (channel === "phone") {
          window.localStorage.setItem("verify_phone", serverTarget);
          window.localStorage.removeItem("verify_email");
        } else {
          window.localStorage.setItem("verify_email", serverTarget);
          window.localStorage.removeItem("verify_phone");
        }
        window.localStorage.removeItem("dev_otp");
        if (
          process.env.NODE_ENV === "development" &&
          (response.data?.otp || response.data?.dev_otp)
        ) {
          window.localStorage.setItem(
            "dev_otp",
            String(response.data?.otp || response.data?.dev_otp),
          );
        }
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message:
            response.data?.message ||
            (channel === "phone"
              ? "Registration successful! OTP sent to your mobile number."
              : "Registration successful! Please verify your email."),
        }),
      );

      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false }),
      );

      if (typeof window !== "undefined") {
        setTimeout(() => {
          if (window.location.pathname !== "/auth/verify") {
            window.location.href = "/auth/verify";
          }
        }, 150);
      }
      return true;
    } catch (error) {
      console.error("Register error:", error);
      let errorMsg =
        error?.response?.data?.message ||
        error?.message ||
        (typeof error === "string" ? error : "Registration failed. Please try again.");

      if (typeof errorMsg === "string" && (errorMsg.includes("<!DOCTYPE") || errorMsg.includes("<html"))) {
        errorMsg = "Backend server error. Please try again shortly.";
      }

      dispatch(showSnackbar({ severity: "error", message: errorMsg }));
      dispatch(
        slice.actions.updateIsLoading({ error: true, isLoading: false }),
      );
      return false;
    }
  };
}

export function VerifyEmail(formValues) {
  return async (dispatch, getState) => {
    console.log("VERIFY FORM VALUES:", formValues);

    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    const isPhone = formValues.channel === "phone" || (!formValues.email && Boolean(formValues.phone));
    const normalizedEmail = (formValues.email || "").trim().toLowerCase();
    const normalizedPhone = (formValues.phone || "").trim();

    const payload = isPhone
      ? {
          channel: "phone",
          phone: normalizedPhone,
          otp: formValues.otp,
        }
      : {
          channel: "email",
          email: normalizedEmail,
          otp: formValues.otp,
        };

    try {
      const response = await axios.post("/auth/verify", payload, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      console.log("Verify response:", response.data);
      dispatch(slice.actions.updateRegisterTarget({ email: "", phone: "", channel: "email" }));

      if (typeof window !== "undefined") {
        window.localStorage.removeItem("verify_email");
        window.localStorage.removeItem("verify_phone");
        window.localStorage.removeItem("verify_channel");
        window.localStorage.removeItem("dev_otp");
        if (response.data?.user_id) {
          window.localStorage.setItem("user_id", response.data.user_id);
        }
        if (response.data?.token) {
          window.localStorage.setItem("token", response.data.token);
          window.localStorage.setItem("accessToken", response.data.token);
        }
        window.localStorage.setItem("first_time_signup", "true");
        window.localStorage.setItem("show_permissions_popup", "true");
      }

      dispatch(
        slice.actions.logIn({
          isLoggedIn: true,
          token: response.data.token,
          user_id: response.data.user_id,
        }),
      );

      try {
        if (response.data?.user_id) {
          connectSocket(response.data.user_id);
        }
      } catch (err) {
        console.error("Socket connect error after verify:", err);
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message: response.data?.message || "Account verified successfully!",
        }),
      );

      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false }),
      );

      return true;
    } catch (error) {
      console.error("Verify error:", error);
      const errorMsg =
        error?.response?.data?.message ||
        error?.response?.data?.error ||
        error?.message ||
        (typeof error === "string" ? error : "OTP verification failed");

      dispatch(showSnackbar({ severity: "error", message: errorMsg }));
      dispatch(
        slice.actions.updateIsLoading({ error: true, isLoading: false }),
      );
      return false;
    }
  };
}

export const VerifyOTP = VerifyEmail;

export function ResendOTP(target) {
  return async (dispatch, getState) => {
    dispatch(slice.actions.updateIsLoading({ isLoading: true, error: false }));

    const isObj = target && typeof target === "object";
    const isPhone = isObj && (target.channel === "phone" || (!target.email && Boolean(target.phone)));
    const payload = isPhone
      ? {
          channel: "phone",
          phone: String(target.phone || "").trim(),
          countryCode: target.countryCode || "+91",
        }
      : {
          channel: "email",
          email: String(isObj ? target.email || "" : target || "").trim().toLowerCase(),
        };

    try {
      const response = await axios.post("/auth/resend-otp", payload, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      if (
        process.env.NODE_ENV === "development" &&
        typeof window !== "undefined" &&
        (response.data?.otp || response.data?.dev_otp)
      ) {
        window.localStorage.setItem(
          "dev_otp",
          String(response.data?.otp || response.data?.dev_otp),
        );
      }

      dispatch(
        showSnackbar({
          severity: "success",
          message: response.data?.message || "OTP resent successfully!",
        }),
      );

      dispatch(
        slice.actions.updateIsLoading({ isLoading: false, error: false }),
      );
      return true;
    } catch (error) {
      console.error("Resend OTP error:", error);
      const errorMsg =
        error?.response?.data?.message ||
        error?.response?.data?.error ||
        error?.message ||
        (typeof error === "string" ? error : "Failed to resend OTP");

      dispatch(showSnackbar({ severity: "error", message: errorMsg }));
      dispatch(
        slice.actions.updateIsLoading({ error: true, isLoading: false }),
      );
      return false;
    }
  };
}
