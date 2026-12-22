const sgMail = require("@sendgrid/mail");

const apiKey = process.env.SENDGRID_API_KEY;
if (apiKey) {
  sgMail.setApiKey(apiKey);
}

const sendSGMail = async ({ to, subject, html, text }) => {
  if (!apiKey) {
    throw new Error("SENDGRID_API_KEY is not configured.");
  }
  const msg = {
    to,
    from: process.env.SENDGRID_FROM_EMAIL,
    subject,
    text,
    html,
  };
  return sgMail.send(msg);
};

module.exports = sendSGMail;
