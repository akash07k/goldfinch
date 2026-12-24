// Matches Pi: other values, including an empty one, leave explicit actions online.
export function piOffline() {
  return /^(1|true|yes)$/i.test(process.env.PI_OFFLINE ?? "");
}
