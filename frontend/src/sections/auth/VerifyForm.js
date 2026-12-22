import { useState, useEffect, useCallback } from "react";
import * as Yup from "yup";
// form
import { useForm } from "react-hook-form";
import { yupResolver } from "@hookform/resolvers/yup";
// @mui
import { Stack, Button, Typography, Link, Alert } from "@mui/material";
// components
import FormProvider from "../../components/hook-form";
import RHFCodes from "../../components/hook-form/RHFCodes";
import { useDispatch, useSelector } from "react-redux";
import { VerifyEmail, ResendOTP } from "../../redux/slices/auth";
import { showSnackbar } from "../../redux/slices/app";

// ----------------------------------------------------------------------

export default function VerifyForm() {
  const dispatch = useDispatch();
  const reduxEmail = useSelector((state) => state.auth.email);
  const reduxPhone = useSelector((state) => state.auth.phone);
  const reduxChannel = useSelector((state) => state.auth.verifyChannel);
  const isLoading = useSelector((state) => state.auth.isLoading);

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

  const isDev = process.env.NODE_ENV === "development";
  const [backupCode, setBackupCode] = useState(() => {
    return isDev && typeof window !== "undefined"
      ? window.localStorage.getItem("dev_otp")
      : null;
  });

  const VerifyCodeSchema = Yup.object().shape({
    code1: Yup.string().required("Code is required"),
    code2: Yup.string().required("Code is required"),
    code3: Yup.string().required("Code is required"),
    code4: Yup.string().required("Code is required"),
    code5: Yup.string().required("Code is required"),
    code6: Yup.string().required("Code is required"),
  });

  const defaultValues = {
    code1: "",
    code2: "",
    code3: "",
    code4: "",
    code5: "",
    code6: "",
  };

  const methods = useForm({
    mode: "onChange",
    resolver: yupResolver(VerifyCodeSchema),
    defaultValues,
  });

  const {
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = methods;

  const fillOtp = useCallback(
    (code) => {
      if (code && code.length === 6) {
        setBackupCode(code);
        reset({
          code1: code[0],
          code2: code[1],
          code3: code[2],
          code4: code[3],
          code5: code[4],
          code6: code[5],
        });
      }
    },
    [reset]
  );

  useEffect(() => {
    if (!isDev) return;
    const saved =
      typeof window !== "undefined"
        ? window.localStorage.getItem("dev_otp")
        : null;
    if (saved && saved.length === 6) {
      fillOtp(saved);
    }
  }, [fillOtp, isDev]);

  const onSubmit = async (data) => {
    try {
      const otpCode = `${data.code1}${data.code2}${data.code3}${data.code4}${data.code5}${data.code6}`;
      if (isPhone) {
        const phoneToVerify =
          phone ||
          (typeof window !== "undefined"
            ? window.localStorage.getItem("verify_phone")
            : "") ||
          "";
        if (!phoneToVerify) {
          dispatch(
            showSnackbar({
              severity: "error",
              message: "Mobile number not found. Please register again.",
            })
          );
          return;
        }
        dispatch(
          VerifyEmail({
            channel: "phone",
            phone: phoneToVerify,
            otp: otpCode,
          })
        );
      } else {
        const emailToVerify =
          email ||
          (typeof window !== "undefined"
            ? window.localStorage.getItem("verify_email")
            : "") ||
          "";

        if (!emailToVerify) {
          dispatch(
            showSnackbar({
              severity: "error",
              message: "Email address not found. Please register again.",
            })
          );
          return;
        }

        dispatch(
          VerifyEmail({
            channel: "email",
            email: emailToVerify,
            otp: otpCode,
          })
        );
      }
    } catch (error) {
      console.error(error);
    }
  };

  const handleResend = async () => {
    if (isPhone) {
      const phoneToVerify =
        phone ||
        (typeof window !== "undefined"
          ? window.localStorage.getItem("verify_phone")
          : "") ||
        "";
      if (!phoneToVerify) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Mobile number not found. Please register again.",
          })
        );
        return;
      }
      await dispatch(ResendOTP({ channel: "phone", phone: phoneToVerify }));
    } else {
      const emailToVerify =
        email ||
        (typeof window !== "undefined"
          ? window.localStorage.getItem("verify_email")
          : "") ||
        "";

      if (!emailToVerify) {
        dispatch(
          showSnackbar({
            severity: "error",
            message: "Email address not found. Please register again.",
          })
        );
        return;
      }

      await dispatch(ResendOTP({ channel: "email", email: emailToVerify }));
    }

    if (isDev) {
      const updatedOtp =
        typeof window !== "undefined"
          ? window.localStorage.getItem("dev_otp")
          : null;
      if (updatedOtp && updatedOtp.length === 6) {
        fillOtp(updatedOtp);
      }
    }
  };

  return (
    <FormProvider methods={methods} onSubmit={handleSubmit(onSubmit)}>
      <Stack spacing={3}>
        {isDev && backupCode && (
          <Alert severity="info" sx={{ borderRadius: 2 }}>
            Dev Verification Code: <strong>{backupCode}</strong> (
            {isPhone ? "SMS delivery backup" : "Email delivery backup"})
          </Alert>
        )}

        <RHFCodes
          keyName="code"
          inputs={["code1", "code2", "code3", "code4", "code5", "code6"]}
        />

        <Button
          fullWidth
          size="large"
          type="submit"
          variant="contained"
          disabled={isSubmitting || isLoading}
          sx={{
            mt: 3,
            bgcolor: "text.primary",
            color: (theme) =>
              theme.palette.mode === "light" ? "common.white" : "grey.800",
            "&:hover": {
              bgcolor: "text.primary",
              color: (theme) =>
                theme.palette.mode === "light" ? "common.white" : "grey.800",
            },
          }}
        >
          {isLoading ? "Verifying..." : "Verify"}
        </Button>

        <Stack direction="row" justifyContent="center" spacing={1} sx={{ mt: 2 }}>
          <Typography variant="body2">Didn't receive the code?</Typography>
          <Link
            variant="subtitle2"
            sx={{ cursor: "pointer" }}
            onClick={handleResend}
          >
            Resend code
          </Link>
        </Stack>
      </Stack>
    </FormProvider>
  );
}
