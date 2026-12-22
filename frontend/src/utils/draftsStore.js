const DRAFT_PREFIX = "trackon_draft_";

export function getDraft(chatKey) {
  if (!chatKey || typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(`${DRAFT_PREFIX}${chatKey}`) || "";
  } catch {
    return "";
  }
}

export function saveDraft(chatKey, value) {
  if (!chatKey || typeof window === "undefined") return;
  try {
    if (!value || !String(value).trim()) {
      window.localStorage.removeItem(`${DRAFT_PREFIX}${chatKey}`);
    } else {
      window.localStorage.setItem(`${DRAFT_PREFIX}${chatKey}`, String(value));
    }
    window.dispatchEvent(new CustomEvent("chat_draft_updated", { detail: { chatKey } }));
  } catch {}
}

export function clearDraft(chatKey) {
  saveDraft(chatKey, "");
}
