export function matchesQuery(haystack, query) {
  const needle = normalize(query).trim();
  if (!needle) return true;
  const hay = normalize(haystack);
  if (hay.includes(needle)) return true;
  const squeezed = (value) => value.replace(/[\s,._\-/·，．]/g, "");
  const compactNeedle = squeezed(needle);
  if (compactNeedle && squeezed(hay).includes(compactNeedle)) return true;
  const onlyDigits = (value) => value.replace(/\D/g, "");
  const needleDigits = onlyDigits(needle);
  const mostlyNumeric =
    needleDigits.length >= 2 && needleDigits.length >= compactNeedle.length * 0.6;
  return mostlyNumeric && onlyDigits(hay).includes(needleDigits);
}

function normalize(value) {
  return String(value ?? "")
    .replace(/&nbsp;|&#0*160;|&#x0*a0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, digits) => fromCode(Number(digits)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCode(parseInt(hex, 16)))
    .normalize("NFKC")
    .toLowerCase();
}

function fromCode(code) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  return String.fromCodePoint(code);
}
