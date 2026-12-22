import React from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import { useNavigate } from "react-router-dom";

const Page404 = () => {
  const navigate = useNavigate();
  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 3,
      }}
    >
      <Stack spacing={2} alignItems="center" textAlign="center">
        <Typography variant="h2" fontWeight={800}>
          404
        </Typography>
        <Typography variant="body1" color="text.secondary">
          The page you are looking for does not exist or has moved.
        </Typography>
        <Button variant="contained" onClick={() => navigate("/app")}>
          Go Back to Track-Chat
        </Button>
      </Stack>
    </Box>
  );
};

export default Page404;
