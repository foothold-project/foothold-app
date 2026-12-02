"""Store and download the JPEG emitted by the real MuJoCo rehearsal harness."""
import os
from pathlib import Path

import pytest

from .test_maps import P, auth, maps
from .test_photos import executed, metadata, start, upload, waypoint
from .test_runs import save, scenario


@pytest.mark.skipif(not os.environ.get('FH_REHEARSAL_PHOTO'), reason='Run the MuJoCo rehearsal capture first')
def test_mujoco_frame_is_stored_and_downloadable(scenario):
    payload = Path(os.environ['FH_REHEARSAL_PHOTO']).read_bytes()
    s = start(scenario)
    response = upload(s, metadata(s, payload), payload)
    assert response.status_code == 200, response.text
    receipt = response.json()
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 3, results=executed(receipt)))['t'] == 'run.recorded'
    photo = s['client'].get(P + '/photos/' + receipt['photo_id'], headers=auth(s['client'], 'one'))
    assert photo.status_code == 200 and photo.content == payload
    assert photo.headers['content-type'] == 'image/jpeg'
    print(f"Stored and retrieved {len(payload)} bytes, sha256 {receipt['sha256']}")
