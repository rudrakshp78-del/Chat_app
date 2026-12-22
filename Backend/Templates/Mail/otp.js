const { escapeHtml } = require("../../utils/authTokens");

module.exports = (name, otp) => {
  const currentYear = new Date().getFullYear();
  const userName = escapeHtml(name ? String(name).trim() : "there");
  const safeOtp = escapeHtml(otp);

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>Your Trackon Verification Code</title>
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    body {
      margin: 0;
      padding: 0;
      width: 100% !important;
      min-width: 100%;
      height: 100% !important;
      background-color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #1e293b;
    }
    .wrapper {
      width: 100%;
      table-layout: fixed;
      background-color: #f1f5f9;
      padding-top: 40px;
      padding-bottom: 40px;
    }
    .main-card {
      background-color: #ffffff;
      margin: 0 auto;
      max-width: 580px;
      border-radius: 12px;
      border: 1px solid #e2e8f0;
      overflow: hidden;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05);
    }
    .header-bar {
      background: linear-gradient(135deg, #0162C4 0%, #004b99 100%);
      padding: 32px 40px 28px 40px;
      text-align: center;
    }
    .brand-title {
      color: #ffffff;
      font-size: 26px;
      font-weight: 800;
      letter-spacing: 2px;
      margin: 0;
      text-transform: uppercase;
    }
    .brand-subtitle {
      color: #cbd5e1;
      font-size: 13px;
      margin-top: 6px;
      letter-spacing: 0.5px;
    }
    .content-body {
      padding: 36px 40px;
    }
    .greeting {
      font-size: 18px;
      font-weight: 700;
      color: #0f172a;
      margin: 0 0 16px 0;
    }
    .paragraph {
      font-size: 15px;
      line-height: 1.6;
      color: #334155;
      margin: 0 0 20px 0;
    }
    .otp-container {
      text-align: center;
      margin: 32px 0;
    }
    .otp-code {
      display: inline-block;
      font-size: 32px;
      font-weight: 800;
      letter-spacing: 8px;
      color: #0162C4;
      background-color: #eff6ff;
      border: 2px dashed #93c5fd;
      border-radius: 8px;
      padding: 16px 32px;
      font-family: 'Courier New', Courier, monospace;
    }
    .notice-box {
      background-color: #eff6ff;
      border-left: 4px solid #0162C4;
      padding: 14px 16px;
      border-radius: 4px;
      margin: 24px 0;
    }
    .notice-text {
      font-size: 13px;
      line-height: 1.5;
      color: #1e40af;
      margin: 0;
    }
    .footer {
      background-color: #f8fafc;
      padding: 24px 40px;
      text-align: center;
      border-top: 1px solid #e2e8f0;
    }
    .footer-text {
      font-size: 12px;
      color: #94a3b8;
      line-height: 1.5;
      margin: 0;
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="main-card">
      <div class="header-bar">
        <h1 class="brand-title">TRACKON</h1>
        <div class="brand-subtitle">Email Verification</div>
      </div>
      <div class="content-body">
        <p class="greeting">Hello ${userName},</p>
        <p class="paragraph">
          Thank you for joining Trackon. Use the verification code below to verify your email address and continue:
        </p>

        <div class="otp-container">
          <span class="otp-code">${safeOtp}</span>
        </div>

        <div class="notice-box">
          <p class="notice-text">
            <strong>Note:</strong> This verification code is valid for <strong>10 minutes</strong>. Never share this code with anyone.
          </p>
        </div>

        <p class="paragraph" style="font-size: 14px; color: #64748b;">
          If you did not initiate this request, you can safely disregard this email.
        </p>
      </div>
      <div class="footer">
        <p class="footer-text">
          &copy; ${currentYear} Trackon. All rights reserved.<br>
          This is an automated notification. Please do not reply directly to this email.
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
};
