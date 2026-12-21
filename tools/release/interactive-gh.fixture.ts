const args = Bun.argv.slice(2);
if (args[0] === "repo" && args[1] === "view") {
  console.log(
    JSON.stringify({ nameWithOwner: "example/project", url: "https://github.com/example/project" }),
  );
} else if (args[0] === "api" && args[1]?.includes("/git/matching-refs/tags/")) {
  console.log("[]");
} else if (args[0] === "api" && args[1]?.includes("/releases?")) {
  console.log("[[]]");
} else {
  throw new Error("Unexpected fixture gh command: " + args.join(" "));
}
