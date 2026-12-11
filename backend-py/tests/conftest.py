import os
import tempfile
from pathlib import Path

_tmp = tempfile.mkdtemp(prefix="repuestos-py-test-")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{Path(_tmp) / 'test.db'}")
os.environ.setdefault("DATA_DIR", str(Path(__file__).resolve().parents[2] / "data"))
os.environ.setdefault("AUTH_ENABLED", "false")

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c
