/**
 * Phone number normalization & legitimate WhatsApp eligibility validation.
 * Enforces E.164 international format and rejects dummy/placeholder numbers.
 */

export type PhoneValidationResult = {
  valid: boolean;
  formattedPhone: string;
  countryHint?: string;
  reason?: string;
  whatsappApiChecked?: boolean;
};

const KNOWN_COUNTRY_PREFIXES: { code: string; name: string; minDigits: number; maxDigits: number }[] = [
  { code: '92', name: 'Pakistan', minDigits: 10, maxDigits: 10 },
  { code: '1', name: 'US / Canada', minDigits: 10, maxDigits: 10 },
  { code: '44', name: 'United Kingdom', minDigits: 9, maxDigits: 10 },
  { code: '971', name: 'UAE', minDigits: 8, maxDigits: 9 },
  { code: '966', name: 'Saudi Arabia', minDigits: 9, maxDigits: 9 },
  { code: '91', name: 'India', minDigits: 10, maxDigits: 10 },
  { code: '61', name: 'Australia', minDigits: 9, maxDigits: 9 },
  { code: '49', name: 'Germany', minDigits: 10, maxDigits: 11 },
  { code: '33', name: 'France', minDigits: 9, maxDigits: 9 },
  { code: '65', name: 'Singapore', minDigits: 8, maxDigits: 8 },
];

export function normalizePhoneInput(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  // Convert leading 00 to +
  let cleaned = trimmed.replace(/^00/, '+');
  // Strip spaces, dashes, parentheses, dots
  cleaned = cleaned.replace(/[\s\-().]/g, '');
  // Auto-handle Pakistani local format 03XXXXXXXXX -> +923XXXXXXXXX
  if (/^03\d{9}$/.test(cleaned)) {
    cleaned = '+92' + cleaned.slice(1);
  }
  if (!cleaned.startsWith('+') && /^\d{10,15}$/.test(cleaned)) {
    cleaned = '+' + cleaned;
  }
  return cleaned;
}

function isDummyOrRepeatingNumber(digitsOnly: string): boolean {
  // Reject all identical digits e.g. 1111111111, 0000000000
  if (/^(\d)\1{6,}$/.test(digitsOnly)) return true;

  // Check subscriber part (last 7-10 digits)
  const tail = digitsOnly.slice(-7);
  if (/^(\d)\1{6}$/.test(tail)) return true;

  const dummySequences = ['1234567', '7654321', '0123456', '12345678', '123456789', '987654321', '0000000'];
  for (const seq of dummySequences) {
    if (digitsOnly.endsWith(seq) || digitsOnly.includes('12345678')) return true;
  }
  return false;
}

export async function validateWhatsAppPhone(rawPhone: string): Promise<PhoneValidationResult> {
  const normalized = normalizePhoneInput(rawPhone);

  if (!normalized) {
    return {
      valid: false,
      formattedPhone: '',
      reason: 'Please enter a phone number in international format (e.g. +92 300 1234567).',
    };
  }

  // Strict E.164 check: + followed by 8 to 15 digits, first digit 1-9
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    return {
      valid: false,
      formattedPhone: normalized,
      reason: 'Use valid international E.164 format with country code (e.g. +923001234567 or +14155552671).',
    };
  }

  const digits = normalized.slice(1);

  if (isDummyOrRepeatingNumber(digits)) {
    return {
      valid: false,
      formattedPhone: normalized,
      reason: 'Placeholder or repeating phone numbers cannot be registered for WhatsApp notifications.',
    };
  }

  let matchedCountry: string | undefined;
  for (const prefix of KNOWN_COUNTRY_PREFIXES) {
    if (digits.startsWith(prefix.code)) {
      const subscriberLen = digits.length - prefix.code.length;
      if (subscriberLen < prefix.minDigits || subscriberLen > prefix.maxDigits) {
        return {
          valid: false,
          formattedPhone: normalized,
          countryHint: prefix.name,
          reason: `Invalid ${prefix.name} (+${prefix.code}) mobile number length. Expected ${prefix.minDigits} digits after +${prefix.code}.`,
        };
      }
      if (prefix.code === '92' && !digits.slice(2).startsWith('3')) {
        return {
          valid: false,
          formattedPhone: normalized,
          countryHint: prefix.name,
          reason: 'Pakistani WhatsApp numbers must be mobile numbers starting with +92 3XX.',
        };
      }
      matchedCountry = prefix.name;
      break;
    }
  }

  // Optional live WhatsApp Cloud API contact check if Meta credentials are configured
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (waToken && waPhoneId) {
    try {
      const res = await fetch(`https://graph.facebook.com/v19.0/${waPhoneId}/contacts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${waToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          blocking: 'wait',
          contacts: [normalized],
          force_check: true,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const contact = data?.contacts?.[0];
        if (contact && contact.status === 'invalid') {
          return {
            valid: false,
            formattedPhone: normalized,
            countryHint: matchedCountry,
            whatsappApiChecked: true,
            reason: 'No active WhatsApp account was found for this phone number.',
          };
        }
        return {
          valid: true,
          formattedPhone: normalized,
          countryHint: matchedCountry,
          whatsappApiChecked: true,
        };
      }
    } catch (err) {
      console.warn('WhatsApp Cloud API contact check fallback:', err);
    }
  }

  return {
    valid: true,
    formattedPhone: normalized,
    countryHint: matchedCountry,
    whatsappApiChecked: false,
  };
}
