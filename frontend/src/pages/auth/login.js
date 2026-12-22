import React, { useState } from "react";
import { Link, Stack, Typography, Button } from "@mui/material";
import { Link as RouterLink } from "react-router-dom";
import { QrCode, LockKey } from "phosphor-react";

import AuthSocial from "../../sections/auth/AuthSocial";
import LoginForm from "../../sections/auth/LoginForm";
import LaptopQRLink from "../../sections/auth/LaptopQRLink";

const LoginPage = () => {
  const [authMode, setAuthMode] = useState("password"); // "password" | "qr"

  return (
    <Stack
      spacing={2.5}
      sx={{
        width: "100%",
        maxWidth: authMode === "qr" ? 860 : 450,
        mx: "auto",
        mt: { xs: 2, md: 4 },
        px: { xs: 1, sm: 3 },
        mb: { xs: 2, md: 4 },
        transition: "max-width 0.3s ease",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          marginBottom: "10px",
        }}
      >
        <img
          src="/Trackon Opposing Finger Gun Logo.png"
          alt="Trackon Logo"
          style={{
            width: "90px",
            height: "90px",
            objectFit: "contain",
            borderRadius: "24px",
          }}
        />
      </div>

      <Typography variant="h4" textAlign="center">
        {authMode === "qr" ? "Connect Laptop to Trackon" : "Login to Trackon"}
      </Typography>

      {/* Mode Switcher: Password vs QR Link (WhatsApp Web style) */}
      <Stack
        direction="row"
        spacing={1}
        sx={{
          p: 0.5,
          borderRadius: 2.5,
          bgcolor: (theme) =>
            theme.palette.mode === "light"
              ? "#EEF2F6"
              : "rgba(255, 255, 255, 0.06)",
          mx: "auto",
          width: "100%",
          maxWidth: 420,
        }}
      >
        <Button
          fullWidth
          size="small"
          startIcon={<LockKey size={18} />}
          onClick={() => setAuthMode("password")}
          sx={{
            py: 1,
            borderRadius: 2,
            textTransform: "none",
            fontWeight: 700,
            fontSize: "0.85rem",
            bgcolor:
              authMode === "password"
                ? (theme) => theme.palette.background.paper
                : "transparent",
            color:
              authMode === "password"
                ? "text.primary"
                : "text.secondary",
            boxShadow:
              authMode === "password"
                ? "0 2px 8px rgba(0,0,0,0.08)"
                : "none",
          }}
        >
          Email & Password
        </Button>
        <Button
          fullWidth
          size="small"
          startIcon={<QrCode size={18} />}
          onClick={() => setAuthMode("qr")}
          sx={{
            py: 1,
            borderRadius: 2,
            textTransform: "none",
            fontWeight: 700,
            fontSize: "0.85rem",
            bgcolor:
              authMode === "qr"
                ? (theme) => theme.palette.background.paper
                : "transparent",
            color:
              authMode === "qr"
                ? "#00A884"
                : "text.secondary",
            boxShadow:
              authMode === "qr"
                ? "0 2px 8px rgba(0,0,0,0.08)"
                : "none",
          }}
        >
          Link with QR Code
        </Button>
      </Stack>

      {authMode === "qr" ? (
        <LaptopQRLink />
      ) : (
        <>
          <Stack direction="row" spacing={0.5} justifyContent="center">
            <Typography variant="body2">New User?</Typography>
            <Link to="/auth/register" component={RouterLink} variant="subtitle2">
              Create an account
            </Link>
          </Stack>

          <LoginForm />

          <AuthSocial />
        </>
      )}
    </Stack>
  );
};

export default LoginPage;
