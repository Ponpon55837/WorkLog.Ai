/* A loadable extension that counts the virtual-machine steps of its connection: vm_steps() answers how many so far.
 * node:sqlite shows no counters. Built by measure.mjs with: cc -shared -fPIC -O2 -o steps.so steps.c */
#include <sqlite3ext.h>
SQLITE_EXTENSION_INIT1
static sqlite3_int64 steps;
static int tick(void *unused) { (void)unused; steps++; return 0; }
static void answer(sqlite3_context *context, int count, sqlite3_value **values) {
  (void)count; (void)values;
  sqlite3_result_int64(context, steps);
}
int sqlite3_steps_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  (void)error;
  SQLITE_EXTENSION_INIT2(api);
  steps = 0;
  sqlite3_progress_handler(db, 1, tick, 0);
  return sqlite3_create_function(db, "vm_steps", 0, SQLITE_UTF8, 0, answer, 0, 0);
}
