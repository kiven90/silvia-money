import os
import tempfile
from datetime import date

import pytest

os.environ.setdefault("SILVIA_DATA_DIR", tempfile.mkdtemp(prefix="silvia-test-"))

from silvia import clock  # noqa: E402
from silvia import db as dbmod  # noqa: E402
from silvia.models import Base  # noqa: E402
from silvia.services import catalog  # noqa: E402


@pytest.fixture
def db(tmp_path):
    engine = dbmod.init_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    s = dbmod.session_factory()()
    catalog.seed(s)
    s.commit()
    clock.set_today(date(2027, 1, 4))
    yield s
    s.close()
    clock.set_today(None)
    engine.dispose()


def st_id(db, code):
    from sqlalchemy import select
    from silvia.models import ServiceType
    return db.scalar(select(ServiceType).where(ServiceType.code == code)).id
