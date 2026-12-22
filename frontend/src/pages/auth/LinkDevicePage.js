import React from "react";
import { Stack, Typography, Link, Box } from "@mui/material";
import { Link as RouterLink } from "react-router-dom";
import LaptopQRLink from "../../sections/auth/LaptopQRLink";

const LinkDevicePage = () => {
  return (
    <Stack
      spacing={3}
      alignItems="center"
      sx={{
        width: "100%",
        maxWidth: 900,
        mx: "auto",
        mt: { xs: 2, md: 5 },
        px: { xs: 2, sm: 3 },
        mb: { xs: 3, md: 6 },
      }}
    >
      <Box
        sx={{
          display: "flex",
          justifyContent: "center",
          mb: 1,
        }}
      >
        <img
          src="/Trackon Opposing Finger Gun Logo.png"
          alt="Trackon Logo"
          style={{
            width: "80px",
            height: "80px",
            objectFit: "contain",
            borderRadius: "20px",
          }}
        />
      </Box>

      {/* Main Laptop QR Link component */}
      <LaptopQRLink />

      <Stack direction="row" spacing={1} sx={{ pt: 1 }}>
        <Typography variant="body2" color="text.secondary">
          Want to sign in with email and password instead?
        </Typography>
        <Link to="/auth/login" component={RouterLink} variant="subtitle2" sx={{ fontWeight: 700 }}>
          Sign In here
        </Link>
      </Stack>
    </Stack>
  );
};

export default LinkDevicePage;
