// Draft sessions survive prompt clears, failed sends and machine changes. Only store the opt-out.
export function draftVisibility(privateChoice: unknown) {
  return privateChoice === true ? { pantherPrivate: true as const } : {};
}
