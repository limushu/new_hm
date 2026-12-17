type BusyEnterBehavior = 'steer' | 'queue'
type InputSubmitMode = BusyEnterBehavior
type ComposerSubmitGesture = 'enter' | 'accelerated'
export function resolveSubmitMode(
  preferred: BusyEnterBehavior,
  running: boolean,
  gesture: ComposerSubmitGesture,
  steeringAvailable: boolean,
): InputSubmitMode {
  if (!running || !steeringAvailable) return 'queue'
  if (gesture === 'enter') return preferred
  return preferred === 'queue' ? 'steer' : 'queue'
}
