const { extractLocalNumber } = require("../utils/phone");

/**
 * Multi-provider HTTPS SMS service (zero extra npm dependencies; uses native fetch).
 * Providers tried in order:
 *   1. Fast2SMS (FAST2SMS_API_KEY) — popular in India for OTP SMS
 *   2. Twilio   (TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_PHONE_NUMBER) — global
 *   3. MSG91    (MSG91_AUTH_KEY + MSG91_TEMPLATE_ID) — India/global transactional OTP
 *   4. Textbelt (TEXTBELT_API_KEY) — simple global fallback
 */

const getSmsConfigStatus = () => ({
  hasFast2SMS: Boolean(process.env.FAST2SMS_API_KEY && process.env.FAST2SMS_API_KEY.trim()),
  hasTwilio: Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_PHONE_NUMBER
  ),
  hasMsg91: Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID),
  hasTextbelt: Boolean(process.env.TEXTBELT_API_KEY && process.env.TEXTBELT_API_KEY.trim()),
});

const hasAnySmsProvider = () => {
  const s = getSmsConfigStatus();
  return s.hasFast2SMS || s.hasTwilio || s.hasMsg91 || s.hasTextbelt;
};

async function sendViaFast2SMS(toPhone, otpCode, messageText) {
  const apiKey = process.env.FAST2SMS_API_KEY.trim();
  const localNumber = extractLocalNumber(toPhone);
  const useOtpRoute = Boolean(otpCode);

  const body = useOtpRoute
    ? {
        route: "otp",
        variables_values: String(otpCode),
        numbers: localNumber,
      }
    : {
        route: "q",
        message: messageText,
        language: "english",
        numbers: localNumber,
      };

  const resp = await fetch("https://www.fast2sms.com/dev/bulkV2", {
    method: "POST",
    headers: {
      authorization: apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data?.return === false) {
    throw new Error(data?.message?.[0] || data?.message || `Fast2SMS HTTP ${resp.status}`);
  }
  return { provider: "fast2sms", data };
}

async function sendViaTwilio(toPhone, messageText) {
  const sid = process.env.TWILIO_ACCOUNT_SID.trim();
  const token = process.env.TWILIO_AUTH_TOKEN.trim();
  const from = process.env.TWILIO_PHONE_NUMBER.trim();
  const auth = Buffer.from(`${sid}:${token}`).toString("base64");

  const params = new URLSearchParams();
  params.append("To", toPhone);
  params.append("From", from);
  params.append("Body", messageText);

  const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.message || `Twilio HTTP ${resp.status}`);
  }
  return { provider: "twilio", sid: data?.sid };
}

async function sendViaMsg91(toPhone, otpCode) {
  const authKey = process.env.MSG91_AUTH_KEY.trim();
  const templateId = process.env.MSG91_TEMPLATE_ID.trim();
  const mobile = String(toPhone || "").replace(/\D/g, "");

  const resp = await fetch("https://control.msg91.com/api/v5/otp", {
    method: "POST",
    headers: {
      authkey: authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      template_id: templateId,
      mobile,
      otp: String(otpCode),
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data?.type === "error") {
    throw new Error(data?.message || `MSG91 HTTP ${resp.status}`);
  }
  return { provider: "msg91", data };
}

async function sendViaTextbelt(toPhone, messageText) {
  const key = process.env.TEXTBELT_API_KEY.trim();
  const resp = await fetch("https://textbelt.com/text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phone: toPhone,
      message: messageText,
      key,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data?.success) {
    throw new Error(data?.error || `Textbelt HTTP ${resp.status}`);
  }
  return { provider: "textbelt", textId: data?.textId };
}

async function sendOtpSMS({ to, otp, firstName = "there" }) {
  const messageText = `Hello ${firstName}, your Track-Chat verification OTP is ${otp}. Valid for 10 minutes. Do not share this code.`;

  const config = getSmsConfigStatus();
  const errors = [];

  if (typeof fetch !== "function") {
    throw new Error("Global fetch is not available in this Node runtime.");
  }

  if (config.hasFast2SMS) {
    try {
      return await sendViaFast2SMS(to, otp, messageText);
    } catch (err) {
      errors.push(`Fast2SMS: ${err.message}`);
    }
  }

  if (config.hasTwilio) {
    try {
      return await sendViaTwilio(to, messageText);
    } catch (err) {
      errors.push(`Twilio: ${err.message}`);
    }
  }

  if (config.hasMsg91) {
    try {
      return await sendViaMsg91(to, otp);
    } catch (err) {
      errors.push(`MSG91: ${err.message}`);
    }
  }

  if (config.hasTextbelt) {
    try {
      return await sendViaTextbelt(to, messageText);
    } catch (err) {
      errors.push(`Textbelt: ${err.message}`);
    }
  }

  if (errors.length === 0) {
    throw new Error(
      "No SMS provider configured. Set FAST2SMS_API_KEY, TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN/TWILIO_PHONE_NUMBER, or MSG91_AUTH_KEY/MSG91_TEMPLATE_ID in Backend/config.env."
    );
  }
  throw new Error(errors.join(" | "));
}

module.exports = {
  getSmsConfigStatus,
  hasAnySmsProvider,
  sendOtpSMS,
};
