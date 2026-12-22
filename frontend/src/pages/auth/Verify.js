import { Typography, Stack } from "@mui/material";
import React from "react";
import { useSelector } from "react-redux";
import VerifyForm from "../../sections/auth/VerifyForm";

const Verify = () => {
  const reduxEmail = useSelector((state) => state.auth.email);
  const reduxPhone = useSelector((state) => state.auth.phone);
  const reduxChannel = useSelector((state) => state.auth.verifyChannel);

  const channel =
    (typeof window !== "undefined"
      ? window.localStorage.getItem("verify_channel")
      : "") ||
    reduxChannel ||
    "email";
  const email =
    reduxEmail ||
    (typeof window !== "undefined"
      ? window.localStorage.getItem("verify_email")
      : "") ||
    "";
  const phone =
    reduxPhone ||
    (typeof window !== "undefined"
      ? window.localStorage.getItem("verify_phone")
      : "") ||
    "";
  const isPhone = channel === "phone" || (!email && Boolean(phone));

  return (
    <>
      <Stack spacing={2} sx={{ mb: 5, position: "relative" }}>
        <Typography variant="h4">Please Verify OTP</Typography>

        <Stack direction={"row"} spacing={0.5}>
          <Typography variant="body2">
            {isPhone
              ? phone
                ? `Sent via SMS text message to ${phone}`
                : "Please enter the 6-digit OTP sent via SMS to your mobile number."
              : email
              ? `Sent to email (${email})`
              : "Please enter the OTP sent to your registered email."}
          </Typography>
        </Stack>
      </Stack>
      {/* verify form */}
      <VerifyForm />
    </>
  );
};

export default Verify;