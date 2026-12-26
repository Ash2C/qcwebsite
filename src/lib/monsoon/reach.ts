// Whether a contact can be reached by a link the app builds: one plain email address, or one phone
// number WhatsApp can open. Pure, so the server and the browser decide it the same way.

const ADDRESS_BAD = /[\s@?&#<>"',;\u0000-\u001f\u007f]/;

/** The trimmed address when it is one plain address (nothing that could carry a second recipient or a body); else null. */
export function plainEmail(value: string | null | undefined): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  const parts = text.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1] || ADDRESS_BAD.test(parts[0]) || ADDRESS_BAD.test(parts[1])) return null;
  return text;
}

/** A tel: link for a field holding one number (digits with spaces, dots, hyphens, brackets, an optional +); else null. */
export function telHref(phone: string | null | undefined): string | null {
  const text = typeof phone === "string" ? phone.trim() : "";
  if (!/^\+?[\d \t().-]+$/.test(text)) return null;
  const digits = text.replace(/\(0\)/, "").replace(/\D/g, "");
  if (digits.length < 3 || digits.length > 15) return null;
  return `tel:${text.startsWith("+") ? "+" : ""}${digits}`;
}

// Only what one written number holds: a leading +, digits, spaces, dots, hyphens and brackets.
const ONE_NUMBER = /^\+[\d \t().-]+$/;

/**
 * The digits wa.me takes, for a field holding one number written with its country code (a leading +).
 * A field with a label, an extension or several numbers gives null: the wrong number is worse than none.
 */
export function whatsappDigits(phone: string | null | undefined): string | null {
  const text = typeof phone === "string" ? phone.trim() : "";
  if (!ONE_NUMBER.test(text)) return null;
  // The trunk "(0)" written after a country code is not dialled internationally.
  const digits = text.replace(/\(0\)/, "").replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}
