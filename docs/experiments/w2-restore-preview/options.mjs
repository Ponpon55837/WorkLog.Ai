import process from "node:process";

/** The value of `--name=value` on the command line, or undefined. */
export const option = (name) =>
  process.argv
    .slice(2)
    .find((given) => given.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
