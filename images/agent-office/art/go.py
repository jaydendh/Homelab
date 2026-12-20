# Runs a script inside Blender and writes a log, because the Store launcher shows no output.
import os
import sys
import time
import traceback

here = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[sys.argv.index("--") + 1:]
log = open(os.path.join(here, "go.log"), "w", encoding="utf-8", buffering=1)
sys.stdout = sys.stderr = log
start = time.time()
try:
    path = os.path.join(here, args[0])
    with open(path, encoding="utf-8") as f:
        exec(compile(f.read(), path, "exec"), {"__name__": "__main__", "__file__": path, "ARGS": args[1:]})
    print("DONE in %.0f s" % (time.time() - start))
except BaseException:
    traceback.print_exc()
    print("FAILED")
log.close()
