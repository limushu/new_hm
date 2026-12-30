export const documentName =
  /\.(?:txt|md|markdown|csv|docx?|dotx|pptx?|potx|xlsx?|xltx|wps|wpt|dpt|dps|et|ett|pdf|rtf|odt|ods|odp|png|jpe?g|gif|webp|tiff?|bmp|heic)$/i;

// The SDK event carries process paths; Markdown destinations are URI encoded.
// Only candidate names reach inspectOutput. The native layer owns all file access.
export function outputPath(raw: string, uri = true): string | undefined {
  if (typeof raw !== 'string' || raw.length > 4096) return;
  let path = raw;
  if (uri) {
    try {
      path = decodeURIComponent(path.split('#', 1)[0]);
    } catch {
      return;
    }
  }
  path = path.replaceAll('\\', '/');
  if (!uri && /^\/\/\?\/[a-z]:\//i.test(path)) path = path.slice(4);
  if (/^file:\/\/\/[a-z]:\//i.test(path)) path = path.slice(8);
  if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
  path = path.replace(/^(\.\/)+/, '');
  const tail = path.replace(/^[a-z]:\//i, '');
  if (
    (uri && !documentName.test(tail)) ||
    /[\x00-\x1f\x7f:*?"<>|\u202a-\u202e\u2066-\u2069]/.test(tail)
  )
    return;
  if (
    tail
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
      )
  )
    return;
  return path;
}

// Old responses sometimes have unescaped spaces in the link destination.
// Keep this narrow so normal prose, code and external destinations are unchanged.
export function outputMarkdown(text: string) {
  return text.replace(
    /(\[[^\]\n]{1,300}\]\()([^()\r\n<>]{1,2048})\)/g,
    (whole, start: string, dest: string) =>
      dest.includes(' ') && outputPath(dest) ? start + dest.replaceAll(' ', '%20') + ')' : whole,
  );
}
