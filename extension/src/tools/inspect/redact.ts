// Hides secrets before the inspect tools return anything. Pure, so the tests can load this file.
// Design and sources: docs/Status/How-it-works/inspect.md, "Hiding secrets".
//
// Three layers, each catching what the others miss:
//   1. names    a header, URL parameter or field whose name looks secret has its value hidden
//   2. values   a value shaped like a secret (a login token, an API key, a card number) is hidden
//               wherever it is
//   3. login    on a login address, everything the page sent is hidden (isLoginUrl; inspect.ts)
// None is complete: a site can send a password under any name.

export const HIDDEN = "[hidden]";

/**
 * A name containing one of these is secret. The list every Sentry SDK must hide, plus cookie,
 * signature, certificate and private from Rails' and Django's defaults.
 */
const SECRET_WORDS = [
  "auth",
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "key",
  "jwt",
  "bearer",
  "sso",
  "saml",
  "csrf",
  "xsrf",
  "credentials",
  "session",
  "sid",
  "identity",
  "cookie",
  "signature",
  "certificate",
  "private",
];

/** Short words count only as the whole name: inside longer names they hit "shipping" (pin). */
const SECRET_NAMES = new Set(["otp", "pin", "pass", "cvv", "cvc", "ssn"]);

/**
 * Values hidden by their shape, from the gitleaks secret scanner's rules: only formats that are
 * very unlikely to be anything else. Long random strings in general are left alone, because
 * replies are full of ids and hashes. No pattern nests an unbounded repeat inside another, so
 * none can take long on any text.
 */
const SECRET_VALUES = [
  /\bey[A-Za-z0-9_-]{10,}\.ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, // login token (JWT)
  /\b(?:Bearer|Basic) [A-Za-z0-9._~+/=-]{8,}/g, // an Authorization value
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/g, // GitHub
  /\bgithub_pat_\w{82}/g, // GitHub fine-grained
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g, // Slack
  /\b(?:sk|rk)_(?:test|live|prod)_[A-Za-z0-9]{10,99}\b/g, // Stripe
  /\bnpm_[A-Za-z0-9]{36}\b/g, // npm
  /\b(?:AKIA|ASIA|ABIA|ACCA|A3T[A-Z0-9])[A-Z2-7]{16}\b/g, // AWS
  /\bAIza[\w-]{35}/g, // Google
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic
  /\bsk-[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}/g, // OpenAI
  /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY-----[\s\S]*?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY-----/g,
];

/** 13 to 19 digits, spaces or dashes allowed between them; hidden only if the checksum passes. */
const CARD_NUMBER = /\b\d(?:[ -]?\d){12,18}\b/g;

/** A part of a login address's path, compared whole: /api/auth/login, not /api/authors. */
const LOGIN_WORDS = new Set([
  "login",
  "logon",
  "signin",
  "sign-in",
  "sign_in",
  "signup",
  "sign-up",
  "register",
  "auth",
  "oauth",
  "token",
  "session",
  "password",
  "sso",
  "saml",
  "2fa",
  "mfa",
  "otp",
]);

export function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    SECRET_NAMES.has(lower) || SECRET_WORDS.some((word) => lower.includes(word))
  );
}

/** Layer 2 on any text: each secret-shaped value becomes HIDDEN. */
export function hideSecretValues(text: string): string {
  let hidden = text;
  for (const pattern of SECRET_VALUES) {
    hidden = hidden.replace(pattern, HIDDEN);
  }
  return hidden.replace(CARD_NUMBER, (match) =>
    passesCardChecksum(match.replace(/\D/g, "")) ? HIDDEN : match,
  );
}

export function hideHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      isSecretName(name) ? HIDDEN : hideSecretValues(value),
    ]),
  );
}

/** Hides the URL's parameters by name and value; the rest of the address is kept as it is. */
export function hideUrl(url: string): string {
  const queryStart = url.indexOf("?");
  if (queryStart < 0) {
    return url;
  }
  const hashStart = url.indexOf("#", queryStart);
  const end = hashStart < 0 ? url.length : hashStart;
  return (
    url.slice(0, queryStart + 1) +
    hidePairs(url.slice(queryStart + 1, end)) +
    url.slice(end)
  );
}

/** True when a part of the URL's path, without a file extension, is a login word. */
export function isLoginUrl(url: string): boolean {
  // Drop the scheme and host: "https://a.com/api/login?next=/" gives "/api/login".
  const path = url
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "")
    .split(/[?#]/)[0];
  return path
    .split("/")
    .some((part) =>
      LOGIN_WORDS.has(part.toLowerCase().replace(/\.[a-z0-9]+$/, "")),
    );
}

/**
 * Hides a request or reply body by its content type: JSON and form data by name and value, any
 * other body by value only. Runs on the whole body: the caller cuts it to size afterwards, so a
 * cut never leaves part of a secret.
 */
export function hideBody(
  body: string,
  contentType: string | undefined,
): string {
  const type = (contentType ?? "").toLowerCase();
  if (type.includes("json")) {
    try {
      return JSON.stringify(hideJson(JSON.parse(body)));
    } catch {
      // Labelled JSON but not valid JSON: names cannot be found, values still can.
      return hideSecretValues(body);
    }
  }
  if (type.includes("x-www-form-urlencoded")) {
    return hidePairs(body);
  }
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType ?? "")?.[1];
  if (type.startsWith("multipart/") && boundary) {
    return hideMultipart(body, boundary);
  }
  return hideSecretValues(body);
}

function hideJson(value: unknown): unknown {
  if (typeof value === "string") {
    return hideSecretValues(value);
  }
  if (Array.isArray(value)) {
    return value.map(hideJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [
        name,
        isSecretName(name) ? HIDDEN : hideJson(inner),
      ]),
    );
  }
  return value;
}

/** "a=1&pwd=x" pairs, as in a query string or a URL-encoded form; values stay encoded. */
function hidePairs(pairs: string): string {
  return pairs
    .split("&")
    .map((pair) => {
      const equals = pair.indexOf("=");
      if (equals < 0) {
        return pair;
      }
      const name = pair.slice(0, equals);
      const value = pair.slice(equals + 1);
      return `${name}=${isSecretName(decodeName(name)) ? HIDDEN : hideSecretValues(value)}`;
    })
    .join("&");
}

/** Each part of a multipart form: its content hidden when its field name looks secret. */
function hideMultipart(body: string, boundary: string): string {
  const separator = `--${boundary}`;
  return body
    .split(separator)
    .map((part) => {
      const gap = part.indexOf("\r\n\r\n");
      if (gap < 0) {
        return part;
      }
      const head = part.slice(0, gap);
      const content = part.slice(gap + 4);
      // The line break before the next boundary belongs to the format, not to the value.
      const end = content.endsWith("\r\n")
        ? content.length - 2
        : content.length;
      // The field's name, not a file's: filename="…" also contains name="…".
      const name = /[;\s]name="([^"]*)"/i.exec(head)?.[1];
      const value =
        name !== undefined && isSecretName(name)
          ? HIDDEN
          : hideSecretValues(content.slice(0, end));
      return `${head}\r\n\r\n${value}${content.slice(end)}`;
    })
    .join(separator);
}

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
}

/** The Luhn checksum card numbers carry, so most long numbers (ids, orders) are not hidden. */
function passesCardChecksum(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}
