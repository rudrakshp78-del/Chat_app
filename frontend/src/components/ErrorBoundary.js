import React from "react";
import { Box, Button, Typography, Stack } from "@mui/material";

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null });
    window.location.href = "/";
  };

  render() {
    if (this.state.hasError) {
      let isLight = false;
      try {
        const raw = window.localStorage.getItem("settings");
        const parsed = raw ? JSON.parse(raw) : null;
        isLight = parsed?.themeMode === "light";
      } catch (_) {}

      return (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: "100%",
            height: "100%",
            minHeight: "100vh",
            backgroundColor: isLight ? "#F8FAFF" : "#161C24",
            color: isLight ? "#212B36" : "#FFFFFF",
            p: 3,
            textAlign: "center",
          }}
        >
          <Stack spacing={2} alignItems="center" maxWidth={400}>
            <Typography variant="h5" fontWeight={700}>
              Something went wrong
            </Typography>
            <Typography variant="body2" color="text.secondary">
              An unexpected error occurred while loading this view.
            </Typography>
            <Button
              variant="contained"
              onClick={this.handleReload}
              sx={{ textTransform: "none", borderRadius: 2, px: 3 }}
            >
              Reload App
            </Button>
          </Stack>
        </Box>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
