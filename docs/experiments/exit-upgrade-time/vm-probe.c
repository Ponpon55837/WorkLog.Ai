/*
 * Work counters node:sqlite does not expose: a loadable extension that, on every connection opened after it is loaded
 * (sqlite3_auto_extension), listens to SQLite's own end-of-statement event and adds up the statement's counters
 * (sqlite3_stmt_status) and the pages the connection's cache wrote (sqlite3_db_status). `wi_probe()` on the connection
 * that loaded it returns the running totals; that connection itself is not counted. Statements SQLite prepares for its
 * own use (FTS5, the check of ADD COLUMN ... CHECK) are statements of the same connection and are counted; the steps of
 * a trigger are in the statement that fired it. VACUUM turns the event off while it copies (sqlite3RunVacuum clears
 * mTrace), so its copy shows no steps there.
 *
 * `ticks` is a second count of the same steps by another route: SQLite's progress handler, called once per `stride`
 * steps (1 here) by the running program itself. It sees VACUUM's copy, and it is the check on the first count.
 *
 * Built by stage-probe.mjs with: cc -O2 -shared -fPIC -o vm-probe.so vm-probe.c
 */
#include <stdio.h>
#include <sqlite3ext.h>
SQLITE_EXTENSION_INIT1

static sqlite3 *reader = 0;
static int stride = 1;
static sqlite3_int64 ticks = 0;
static struct {
  sqlite3_int64 vmSteps, scanSteps, sorts, autoIndexRows, statements, pagesWritten, pagesSpilled, pagesRead;
} total;

static sqlite3_int64 take(sqlite3 *db, int op) {
  int current = 0, high = 0;
  /* The cache counters are reset by reading them, so each page is added once. */
  sqlite3_db_status(db, op, &current, &high, 1);
  return current;
}

static int onEvent(unsigned type, void *context, void *statement, void *nanoseconds) {
  sqlite3_stmt *stmt = (sqlite3_stmt *)statement;
  sqlite3 *db = (sqlite3 *)context;
  (void)nanoseconds;
  if (type != SQLITE_TRACE_PROFILE || db == reader) return 0;
  total.statements += 1;
  total.vmSteps += (unsigned)sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_VM_STEP, 1);
  total.scanSteps += (unsigned)sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_FULLSCAN_STEP, 1);
  total.sorts += (unsigned)sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_SORT, 1);
  total.autoIndexRows += (unsigned)sqlite3_stmt_status(stmt, SQLITE_STMTSTATUS_AUTOINDEX, 1);
  total.pagesWritten += take(db, SQLITE_DBSTATUS_CACHE_WRITE);
  total.pagesSpilled += take(db, SQLITE_DBSTATUS_CACHE_SPILL);
  total.pagesRead += take(db, SQLITE_DBSTATUS_CACHE_MISS);
  return 0;
}

static int onTick(void *context) {
  (void)context;
  ticks += 1;
  return 0;
}

static void setStride(sqlite3_context *context, int argc, sqlite3_value **argv) {
  (void)context;
  (void)argc;
  stride = sqlite3_value_int(argv[0]);
}

static int attach(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  (void)error;
  (void)api;
  sqlite3_progress_handler(db, stride, onTick, 0);
  return sqlite3_trace_v2(db, SQLITE_TRACE_PROFILE, onEvent, db);
}

static void readTotals(sqlite3_context *context, int argc, sqlite3_value **argv) {
  char text[500];
  (void)argc;
  (void)argv;
  snprintf(text, sizeof text, "[%lld,%lld,%lld,%lld,%lld,%lld,%lld,%lld,%lld]", total.vmSteps, total.scanSteps, total.sorts,
           total.autoIndexRows, total.statements, total.pagesWritten, total.pagesSpilled, total.pagesRead,
           ticks * stride);
  sqlite3_result_text(context, text, -1, SQLITE_TRANSIENT);
}

int sqlite3_vmprobe_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  int rc;
  SQLITE_EXTENSION_INIT2(api);
  (void)error;
  reader = db;
  rc = sqlite3_create_function(db, "wi_probe", 0, SQLITE_UTF8, 0, readTotals, 0, 0);
  if (rc == SQLITE_OK) rc = sqlite3_create_function(db, "wi_stride", 1, SQLITE_UTF8, 0, setStride, 0, 0);
  if (rc == SQLITE_OK) rc = sqlite3_auto_extension((void (*)(void))attach);
  return rc == SQLITE_OK ? SQLITE_OK_LOAD_PERMANENTLY : rc;
}
