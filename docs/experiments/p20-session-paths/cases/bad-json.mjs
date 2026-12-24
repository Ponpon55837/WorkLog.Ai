import { M1, session, T1 } from "./_shape.mjs";

const bad = (id, walk, raw) => session(id, walk, T1, ["k"], { raw });

export default [
  {
    name: "unreadable JSON is skipped with a reason and the other Sessions are projected",
    steps: [
      {
        upsert: [
          bad("a", 1, { changed_files_json: '["k"' }),
          bad("b", 2, { changed_files_json: '{"0":"k"}' }),
          bad("c", 3, { changed_files_json: '["k",7,null,""]' }),
          bad("d", 4, { changed_file_changes_json: "nonsense" }),
          bad("e", 5, { changed_file_changes_json: "{}" }),
          bad("f", 6, { changed_file_changes_json: '[null,{"path":3,"status":"added"},{"path":"z","status":"moved"}]' }),
          bad("g", 7, { verification_json: "{" }),
          bad("h", 8, { verification_json: '{"status":"ok"}' }),
          bad("i", 9, {}),
        ],
        of: Object.fromEntries(["c", "d", "e", "f", "g", "h", "i"].map((s, i) => [s, [M1, i + 3, 0, 0, 0, 1]])),
        rows: [
          ["c", "k", null, 1, null, null, 0, 0, 2],
          ...["d", "e", "f", "g", "h", "i"].map((s) => [s, "k", null, 1, null, null, 0, 0, 1]),
        ],
        stats: [["k", 7, 0, M1]],
        skips: [
          ["a", "changed_files_json", "unparseable"],
          ["b", "changed_files_json", "not_array"],
          ["c", "changed_files_json", "element_not_string"],
          ["c", "changed_files_json", "empty_path"],
          ["d", "changed_file_changes_json", "unparseable"],
          ["e", "changed_file_changes_json", "not_array"],
          ["f", "changed_file_changes_json", "bad_entry"],
          ["g", "verification_json", "unparseable"],
          ["h", "verification_json", "bad_status"],
        ],
      },
    ],
  },
];
