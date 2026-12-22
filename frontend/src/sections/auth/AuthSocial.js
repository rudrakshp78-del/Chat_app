import React, { useEffect } from "react";
import { Divider, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { GoogleLogo } from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { SocialLogin } from "../../redux/slices/auth";
import { showSnackbar } from "../../redux/slices/app";

// ----------------------------------------------------------------------

export default function AuthSocial() {
  const dispatch = useDispatch();
  const { isLoading } = useSelector((state) => state.auth);
  const googleClientId = process.env.REACT_APP_GOOGLE_CLIENT_ID;

  // Handle verified Google OIDC id_token redirect fragment (no unverified email-only login!)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    if (hash && hash.includes("id_token=")) {
      const params = new URLSearchParams(hash.substring(1));
      const idToken = params.get("id_token");
      const returnedState = params.get("state");
      const expectedState = window.sessionStorage.getItem("google_oauth_state");
      window.sessionStorage.removeItem("google_oauth_state");
      window.history.replaceState(null, "", window.location.pathname);

      if (!idToken || (expectedState && returnedState !== expectedState)) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Google sign-in verification failed. Please try again.",
          })
        );
        return;
      }

      dispatch(SocialLogin({ idToken, provider: "Google" }));
    }
  }, [dispatch]);

  // If Google OAuth client ID is not configured, do not render fake/insecure social buttons
  if (!googleClientId) {
    return (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", textAlign: "center", mt: 2 }}
      >
        Sign in securely using your email address or mobile number above.
      </Typography>
    );
  }

  const handleGoogleLogin = () => {
    const redirectUri = `${window.location.origin}/auth/login`;
    const scope = encodeURIComponent("openid email profile");
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    window.sessionStorage.setItem("google_oauth_state", state);

    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
      googleClientId
    )}&redirect_uri=${encodeURIComponent(
      redirectUri
    )}&response_type=id_token&scope=${scope}&nonce=${encodeURIComponent(
      nonce
    )}&state=${encodeURIComponent(state)}&prompt=select_account`;
    window.location.href = authUrl;
  };

  return (
    <div>
      <Divider
        sx={{
          my: 2.5,
          typography: "overline",
          color: "text.disabled",
          "&::before, ::after": {
            borderTopStyle: "dashed",
          },
        }}
      >
        OR
      </Divider>

      <Stack direction="row" justifyContent="center" spacing={2}>
        <Tooltip title="Continue with Google">
          <IconButton
            onClick={handleGoogleLogin}
            disabled={isLoading}
            sx={{
              border: "1px solid",
              borderColor: "divider",
              p: 1.2,
              "&:hover": { bgcolor: "rgba(223, 62, 48, 0.08)" },
            }}
          >
            <GoogleLogo color="#DF3E30" size={22} weight="bold" />
          </IconButton>
        </Tooltip>
      </Stack>
    </div>
  );
}
