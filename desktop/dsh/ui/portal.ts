// Native showModal() makes nodes outside the dialog inert, regardless of z-index.
// Keep the SDK's anchors and their popups in the same browser top layer.
export function portalHost() {
  return document.querySelector<HTMLElement>('dialog.ca-dialog:modal:has(.dsh)') ?? document.body
}
