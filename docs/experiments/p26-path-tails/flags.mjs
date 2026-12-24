import process from "node:process";

const words = process.argv.slice(2);

/** `--name=value` from the command line. */
export function flag(name, otherwise) {
  const word = words.find((given) => given.startsWith(`--${name}=`));
  return word === undefined ? otherwise : word.slice(name.length + 3);
}

export const has = (name) => words.includes(`--${name}`);
