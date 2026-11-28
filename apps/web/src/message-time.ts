export function messageTime(timestamp: number) {
  const date = new Date(timestamp);
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

export function relativeMessageTime(timestamp: number, now = Date.now()) {
  const seconds = (timestamp - now) / 1_000;
  const magnitude = Math.floor(Math.abs(seconds));
  if (magnitude === 0) return "now";

  const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
  let duration: string;
  if (magnitude < 60) {
    duration = unit(magnitude, "second");
  } else if (magnitude < 3_600) {
    duration = unit(Math.floor(magnitude / 60), "minute");
  } else if (magnitude < 86_400) {
    const minutes = Math.floor((magnitude % 3_600) / 60);
    duration = unit(Math.floor(magnitude / 3_600), "hour");
    if (minutes) duration += `, ${unit(minutes, "minute")}`;
  } else {
    const hours = Math.floor((magnitude % 86_400) / 3_600);
    duration = unit(Math.floor(magnitude / 86_400), "day");
    if (hours) duration += `, ${unit(hours, "hour")}`;
  }
  return seconds < 0 ? `${duration} ago` : `in ${duration}`;
}
