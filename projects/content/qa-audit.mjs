export const MIN_CHARACTER_SPACING = 0.72

// Inspect the whole timeline, including the first and last frame of every shot.
// The director supplies the active cast even when an actor is outside the camera crop.
export function auditCharacterSpacing(totalFrames, frameState) {
  let minimumDistance = Infinity
  const violations = []
  for (let frame = 0; frame < totalFrames; frame++) {
    const {shot, actors} = frameState(frame)
    for (let a = 0; a < actors.length; a++) {
      const actorA = actors[a]
      for (let b = a + 1; b < actors.length; b++) {
        const actorB = actors[b]
        const distance = Math.hypot(actorA.x - actorB.x, actorA.z - actorB.z)
        minimumDistance = Math.min(minimumDistance, distance)
        if (distance < MIN_CHARACTER_SPACING) {
          violations.push({frame, shot, actorA: actorA.id, actorB: actorB.id, distance})
        }
      }
    }
  }
  return {totalFrames, minimumDistance: minimumDistance === Infinity ? null : minimumDistance, violations}
}
