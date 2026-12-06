/** Maximum length of a dashboard or studio chat message (characters). Server and client share this. */
export const MAX_MESSAGE_CHARS = 50_000;

export function messageTooLong(length: number) {
  return `Message is too long (${length} characters). The limit is ${MAX_MESSAGE_CHARS} characters.`;
}

/** null when the text may be sent. */
export function messageLengthError(text: string) {
  const n = text.trim().length;
  if (!n) return "Message is empty.";
  if (n > MAX_MESSAGE_CHARS) return messageTooLong(n);
  return null;
}
