export type Mark = { name: string; kind: "class" | "function" | "method" | "type"; line: number; depth: number };

type Rule = [RegExp, Mark["kind"]];

const word = "([A-Za-z_$][\\w$]*)";
const rule = (source: string, kind: Mark["kind"]): Rule => [new RegExp(source.replaceAll("NAME", word)), kind];

const jsModifiers = "(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?";
const javaModifiers = "(?:(?:public|private|protected|internal|static|final|abstract|sealed|override|virtual|async|suspend|open|data|synchronized|partial)\\s+)*";

const rules: Record<string, Rule[]> = {
  ts: [
    rule(`^\\s*${jsModifiers}class\\s+NAME`, "class"),
    rule(`^\\s*${jsModifiers}(?:interface|enum|type)\\s+NAME`, "type"),
    rule(`^\\s*${jsModifiers}(?:async\\s+)?function\\s*\\*?\\s*NAME`, "function"),
    rule(`^(?:export\\s+)?(?:const|let)\\s+NAME\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=>`, "function"),
    rule(`^\\s+(?:(?:public|private|protected|static|async|get|set)\\s+)*NAME\\s*\\([^)]*\\)\\s*(?::[^{]+)?\\{`, "method"),
  ],
  go: [rule("^func\\s+\\([^)]*\\)\\s*NAME", "method"), rule("^func\\s+NAME", "function"), rule("^type\\s+NAME", "type")],
  py: [rule("^\\s*class\\s+NAME", "class"), rule("^\\s*(?:async\\s+)?def\\s+NAME", "function")],
  rs: [
    rule("^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:struct|enum|trait|type)\\s+NAME", "type"),
    rule("^\\s*impl(?:<[^>]*>)?\\s+(?:[\\w:]+(?:<[^>]*>)?\\s+for\\s+)?NAME", "class"),
    rule('^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:(?:async|const|unsafe|extern(?:\\s+"C")?)\\s+)*fn\\s+NAME', "function"),
  ],
  java: [
    rule(`^\\s*${javaModifiers}(?:class|interface|enum|record|object)\\s+NAME`, "class"),
    rule(`^\\s*${javaModifiers}fun\\s+(?:<[^>]*>\\s*)?(?:[\\w.]+\\.)?NAME`, "function"),
    rule(`^\\s+${javaModifiers}(?!(?:return|new|else|throw)\\b)[\\w<>\\[\\],.?]+\\s+NAME\\s*\\([^;=]*$`, "method"),
  ],
  php: [
    rule("^\\s*(?:(?:abstract|final)\\s+)?(?:class|interface|trait|enum)\\s+NAME", "class"),
    rule("^\\s*(?:(?:public|private|protected|static|abstract|final)\\s+)*function\\s+&?NAME", "function"),
  ],
  rb: [rule("^\\s*(?:class|module)\\s+NAME", "class"), rule("^\\s*def\\s+(?:self\\.)?NAME", "function")],
};

const languages: Record<string, string> = {
  ts: "ts", tsx: "ts", js: "ts", jsx: "ts", mjs: "ts", cjs: "ts",
  go: "go", py: "py", rs: "rs", java: "java", kt: "java", kts: "java", cs: "java", php: "php", rb: "rb",
};

const keywords = new Set(["if", "for", "while", "switch", "catch", "return", "function", "constructor"]);

/** The classes and functions of a file, found line by line. */
export function outline(path: string, text: string): Mark[] {
  const own = rules[languages[path.split(".").pop()?.toLowerCase() ?? ""] ?? ""];
  if (!own) return [];
  const out: Mark[] = [];
  text.split("\n").forEach((line, i) => {
    if (line.length > 300) return;
    for (const [pattern, kind] of own) {
      const name = line.match(pattern)?.[1];
      if (!name || (keywords.has(name) && name !== "constructor")) continue;
      const depth = /^\s/.test(line) ? 1 : 0;
      out.push({ name, kind: kind === "function" && depth ? "method" : kind, line: i + 1, depth });
      break;
    }
  });
  return out;
}
