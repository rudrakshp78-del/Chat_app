// Centralized filter to exclude dummy, automated, security-audit, and legacy
// unverified social-login bot accounts (e.g., Google Play pre-launch crawlers)
// from user discovery surfaces (Explore, Get All Verified Users, Global Search).

const FAKE_SOCIAL_LAST_NAME_REGEX = /^(Google|GitHub|Twitter)\s+User$/i;

const DUMMY_EMAIL_REGEX =
  /(@(example\.(com|org|net)|trackon\.test|test\.(com|local)|invalid|localhost|github\.com|twitter\.com)$|^(test|tester|testuser\d*|test\d+|test_.*|sec_test_.*|live_health_check|johndoe|john\.doe|user)@)/i;

const DUMMY_EXACT_NAMES = new Set(["security tester"]);

const DISCOVERABLE_USER_EXCLUSIONS = [
  { isTestAccount: true },
  { hiddenFromExplore: true },
  { provider: { $in: ["GitHub", "Twitter"] } },
  { lastName: FAKE_SOCIAL_LAST_NAME_REGEX },
  { email: DUMMY_EMAIL_REGEX },
  {
    firstName: /^Security$/i,
    lastName: /^Tester$/i,
  },
];

function buildDiscoverableUserQuery(baseFilter = {}) {
  const discoverableFilter = {
    verified: true,
    isTestAccount: { $ne: true },
    hiddenFromExplore: { $ne: true },
    $nor: DISCOVERABLE_USER_EXCLUSIONS,
  };

  if (!baseFilter || Object.keys(baseFilter).length === 0) {
    return discoverableFilter;
  }

  return {
    $and: [baseFilter, discoverableFilter],
  };
}

function isDummyOrInternalTestUser(user) {
  if (!user) return true;
  if (user.isTestAccount === true || user.hiddenFromExplore === true) return true;
  if (user.provider === "GitHub" || user.provider === "Twitter") return true;

  const firstName = String(user.firstName || "").trim();
  const lastName = String(user.lastName || "").trim();
  const fullName = `${firstName} ${lastName}`.trim().toLowerCase();
  const email = String(user.email || "").trim().toLowerCase();

  if (lastName && FAKE_SOCIAL_LAST_NAME_REGEX.test(lastName)) return true;
  if (fullName && DUMMY_EXACT_NAMES.has(fullName)) return true;
  if (email && DUMMY_EMAIL_REGEX.test(email)) return true;

  return false;
}

module.exports = {
  FAKE_SOCIAL_LAST_NAME_REGEX,
  DUMMY_EMAIL_REGEX,
  DISCOVERABLE_USER_EXCLUSIONS,
  buildDiscoverableUserQuery,
  isDummyOrInternalTestUser,
};
