"use strict";
exports.__esModule = true;
const crypto_1 = require("crypto");

const ErrorCode = {
  success: 0,
  appIDInvalid: 1,
  userIDInvalid: 3,
  secretInvalid: 5,
  effectiveTimeInSecondsInvalid: 6,
};

function makeNonce() {
  return crypto_1.randomInt(-2147483648, 2147483647);
}

function makeRandomIv() {
  const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
  const bytes = crypto_1.randomBytes(16);
  let result = "";
  for (let i = 0; i < 16; i += 1) {
    result += chars.charAt(bytes[i] % chars.length);
  }
  return result;
}

function getAlgorithm(keyBase64) {
  const key = Buffer.from(keyBase64);
  switch (key.length) {
    case 16:
      return "aes-128-cbc";
    case 24:
      return "aes-192-cbc";
    case 32:
      return "aes-256-cbc";
    default:
      throw new Error("Invalid key length: " + key.length);
  }
}

function aesEncrypt(plainText, key, iv) {
  const cipher = crypto_1.createCipheriv(getAlgorithm(key), key, iv);
  cipher.setAutoPadding(true);
  const encrypted = cipher.update(plainText);
  const final = cipher.final();
  return Uint8Array.from(Buffer.concat([encrypted, final])).buffer;
}

function generateToken04(appId, userId, secret, effectiveTimeInSeconds, payload) {
  if (!appId || typeof appId !== "number") {
    const err = new Error("appID invalid");
    err.errorCode = ErrorCode.appIDInvalid;
    throw err;
  }
  if (!userId || typeof userId !== "string") {
    const err = new Error("userId invalid");
    err.errorCode = ErrorCode.userIDInvalid;
    throw err;
  }
  if (!secret || typeof secret !== "string" || Buffer.byteLength(secret, "utf8") !== 32) {
    const err = new Error("secret must be a 32 byte string");
    err.errorCode = ErrorCode.secretInvalid;
    throw err;
  }
  if (
    typeof effectiveTimeInSeconds !== "number" ||
    !Number.isInteger(effectiveTimeInSeconds) ||
    effectiveTimeInSeconds <= 0 ||
    effectiveTimeInSeconds > 86400
  ) {
    const err = new Error("effectiveTimeInSeconds invalid");
    err.errorCode = ErrorCode.effectiveTimeInSecondsInvalid;
    throw err;
  }

  const createTime = Math.floor(Date.now() / 1000);
  const tokenInfo = {
    app_id: appId,
    user_id: userId,
    nonce: makeNonce(),
    ctime: createTime,
    expire: createTime + effectiveTimeInSeconds,
    payload: payload || "",
  };

  const plainText = JSON.stringify(tokenInfo);
  const iv = makeRandomIv();
  const encryptBuf = aesEncrypt(plainText, secret, iv);

  const b1 = new Uint8Array(8);
  const b2 = new Uint8Array(2);
  const b3 = new Uint8Array(2);
  new DataView(b1.buffer).setBigInt64(0, BigInt(tokenInfo.expire), false);
  new DataView(b2.buffer).setUint16(0, iv.length, false);
  new DataView(b3.buffer).setUint16(0, encryptBuf.byteLength, false);

  const buf = Buffer.concat([
    Buffer.from(b1),
    Buffer.from(b2),
    Buffer.from(iv),
    Buffer.from(b3),
    Buffer.from(encryptBuf),
  ]);
  return "04" + Buffer.from(buf).toString("base64");
}

exports.generateToken04 = generateToken04;
