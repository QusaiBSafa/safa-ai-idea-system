import { expect, test } from "vitest";
import { parsePatch, sideBySide } from "./diff";
import { outline } from "./outline";

const patch = `diff --git a/a.go b/a.go
index 1..2 100644
--- a/a.go
+++ b/a.go
@@ -3,3 +3,4 @@ func x() {
 keep
-old
+new
+more
 last
\\ No newline at end of file
`;

test("a patch is read with its line numbers", () => {
  expect(parsePatch(patch).map((l) => [l.kind, l.a, l.b, l.text])).toEqual([
    ["hunk", undefined, undefined, "@@ -3,3 +3,4 @@ func x() {"],
    ["same", 3, 3, "keep"],
    ["del", 4, undefined, "old"],
    ["add", undefined, 4, "new"],
    ["add", undefined, 5, "more"],
    ["same", 5, 6, "last"],
  ]);
  // A removed line that starts with dashes is not a header.
  expect(parsePatch("@@ -1 +0,0 @@\n--- a comment\n")[1]).toEqual({ kind: "del", a: 1, text: "-- a comment" });
});

test("removed and added lines are paired", () => {
  const rows = sideBySide(parsePatch(patch));
  expect(rows).toHaveLength(5);
  expect(rows[2]).toEqual({ left: { n: 4, text: "old", kind: "del" }, right: { n: 4, text: "new", kind: "add" } });
  expect(rows[3]).toEqual({ left: { kind: "none" }, right: { n: 5, text: "more", kind: "add" } });
});

test("classes and functions are found in each language", () => {
  const names = (path: string, text: string) => outline(path, text).map((m) => `${m.kind} ${m.name}`);
  expect(names("a.tsx", "export class Key {\n  expire(days: number): void {\n    if (days) {\n    }\n  }\n}\nexport const warn = async (k: Key) => {};\nfunction send() {}")).toEqual([
    "class Key", "method expire", "function warn", "function send",
  ]);
  expect(names("a.go", "type Key struct{}\nfunc (k *Key) Expire() {}\nfunc Warn() {}")).toEqual(["type Key", "method Expire", "function Warn"]);
  expect(names("a.py", "class Key:\n    async def expire(self):\n        pass\ndef warn():")).toEqual(["class Key", "method expire", "function warn"]);
  expect(names("a.rs", "pub struct Key;\nimpl Display for Key {\n    pub(crate) async fn fmt() {}\n}")).toEqual(["type Key", "class Key", "method fmt"]);
  expect(names("A.java", "public class Key {\n  public void expire(int days) {\n    return call(days);\n  }\n}")).toEqual(["class Key", "method expire"]);
  expect(names("A.kt", "data class Key(val id: String)\nfun warn() {}")).toEqual(["class Key", "function warn"]);
  expect(names("A.cs", "public sealed class Key\n{\n    public async Task Expire()\n    {")).toEqual(["class Key", "method Expire"]);
  expect(names("a.php", "class Key {\n  public function expire() {}\n}")).toEqual(["class Key", "method expire"]);
  expect(names("a.rb", "module Keys\n  def self.warn")).toEqual(["class Keys", "method warn"]);
  expect(names("a.md", "# class")).toEqual([]);
});
