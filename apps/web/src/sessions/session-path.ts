let backendPathStyle: "windows" | "posix" = "windows";

export function setBackendPathStyle(style: "windows" | "posix") {
  backendPathStyle = style;
}

export function sessionPathKey(path: string, style = backendPathStyle) {
  if (style === "posix") return path.replace(/\/+$/u, "") || "/";
  return path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
}
