const express = require("express");
const router = express.Router();

const {
  getAuthCapabilities,
  register,
  sendOTP,
  resendOTP,
  verifyOTP,
  login,
  logout,
  socialLogin,
  protect,
  refreshToken,
  forgotPassword,
  resetPassword,
} = require("../controllers/auth");

const {
  initiatePairing,
  checkPairingStatus,
  verifyPairing,
  authorizePairing,
} = require("../controllers/devicePair");

router.get("/capabilities", getAuthCapabilities);
router.post("/register", register, sendOTP);
router.post("/send-otp", sendOTP);
router.post("/resend-otp", resendOTP);
router.post("/verify-otp", verifyOTP);
router.post("/verify", verifyOTP);
router.post("/login", login);
router.post("/logout", protect, logout);
router.post("/social-login", socialLogin);
router.post("/refresh-token", refreshToken);

// Device Linking / QR Pairing (WhatsApp Web style)
router.post("/device-pair/init", initiatePairing);
router.get("/device-pair/status", checkPairingStatus);
router.post("/device-pair/verify", protect, verifyPairing);
router.post("/device-pair/authorize", protect, authorizePairing);


router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);
router.patch("/reset-password", resetPassword);

module.exports = router;
