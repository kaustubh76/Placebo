import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# The suite never touches the real database. Every TestClient(app) runs the app's startup, which marks
# the database's queued/running trials as failed (orphans of a previous server), and some tests write
# to config.DB_PATH. Without this, `pytest` in a checkout whose server is running a trial would flip
# that live trial to "failed". An explicit PLACEBO_DB still wins.
os.environ.setdefault("PLACEBO_DB", str(Path(tempfile.mkdtemp(prefix="placebo-tests-")) / "test.sqlite"))
