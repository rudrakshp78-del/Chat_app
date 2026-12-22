/**
 * Normalizes a mobile phone number into E.164 format (e.g. +919876543210).
 * Rejects strings containing unexpected letters instead of silently stripping them.
 */
function normalizePhone(rawPhone, defaultCountryCode = "+91") {
  if (!rawPhone || typeof rawPhone !== "string") return "";
  const trimmed = rawPhone.trim();
  if (!trimmed) return "";

  // Reject letters or unexpected characters (allow digits, +, spaces, hyphens, parens, dots)
  if (/[^0-9+\s().-]/.test(trimmed)) return "";

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";

  if (hasPlus) {
    return `+${digits}`;
  }

  // Drop single leading trunk 0 on local 11-digit numbers (e.g. 09876543210)
  const cleanDigits = digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;

  if (cleanDigits.length > 10 && cleanDigits.length <= 15) {
    return `+${cleanDigits}`;
  }

  const ccDigits = String(defaultCountryCode || "+91").replace(/\D/g, "") || "91";
  return `+${ccDigits}${cleanDigits}`;
}

function isValidPhone(normalizedPhone) {
  if (!normalizedPhone || typeof normalizedPhone !== "string") return false;
  return /^\+[1-9]\d{7,14}$/.test(normalizedPhone);
}

function extractLocalNumber(normalizedPhone) {
  const digits = String(normalizedPhone || "").replace(/\D/g, "");
  if (digits.startsWith("91") && digits.length === 12) {
    return digits.slice(2);
  }
  return digits.slice(-10);
}

function maskPhone(normalizedPhone) {
  if (!normalizedPhone) return "";
  if (normalizedPhone.length <= 6) return normalizedPhone;
  return `${normalizedPhone.slice(0, 4)}****${normalizedPhone.slice(-3)}`;
}

module.exports = {
  normalizePhone,
  isValidPhone,
  extractLocalNumber,
  maskPhone,
};
