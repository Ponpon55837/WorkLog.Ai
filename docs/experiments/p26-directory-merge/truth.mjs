// The answer from the records themselves: no tables, no index, no heap and no cursor, only "which live Sessions changed
// a file directly in this directory", each once, sorted.
export function truth(sessions, directory) {
  const direct = (path) => {
    const parts = path.split("/");
    parts.pop();
    return (parts.join("/") || ".") === directory;
  };
  return [...sessions.values()]
    .filter((session) => !session.voided && session.role === "changed" && session.project === "p1")
    .filter((session) => session.paths.some(direct))
    .sort((a, b) => (a.at === b.at ? b.seq - a.seq : a.at < b.at ? 1 : -1));
}
