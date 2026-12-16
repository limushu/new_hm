/** Only write on a user gesture. No clipboard reads or persistent fallback. */
export async function copyPlainText(text: string) {
  if (!navigator.clipboard?.writeText) throw Error('无法使用剪贴板，请选中原文复制。');
  await navigator.clipboard.writeText(text);
}
