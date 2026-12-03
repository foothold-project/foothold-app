"""Unit 6: expire event videos after the org's clip_retention_days (OrgSettings).

12/02 B5 (팀장): an expired clip only looks deleted. The CLIP_EXPIRED marker hides it from records,
events and media like before, but the .mp4 stays on disk while DELETE_FILES is False. The delete path
(remove) is kept and tested so it can be switched back on for a demo by setting DELETE_FILES = True.

- A clip is a sim history event video (Event.data.joint_log.video, file <files_root>/sim-history/<robot>/*.mp4).
  It is expired once its event time (Event.at) is older than clip_retention_days at sweep time.
- Only the .mp4 is removed. The event row, its joint log replay (.json) and the run stay: events are
  append-only, so the expiry is one appended CLIP_EXPIRED event per robot and sweep (data.clip_ids),
  written by the server (user_id NULL, message_code CLIP_EXPIRED; an agent event never carries that code).
- An org that never saved clip_retention_days uses the OrgSettings default (30 days, 12/03 운영 점검 M04b:
  운영 조직은 값을 저장하지 않아 만료가 한 번도 돌지 않았다). A changed value applies at the next sweep.
  A clip of a run that is not finished is kept.
- Files are deleted only strictly inside <files_root>/sim-history/<robot_id>; a symlink or any path that
  resolves elsewhere is refused and logged, a missing file is fine, errors never stop the sweep.
- A clip that is refused (link, outside path) or fails (I/O error, no joint_log.path) is recorded once
  (CLIP_EXPIRE_REFUSED, data.clip_ids, data.reason OUTSIDE · ERROR) and skipped by later sweeps, so it can
  never fill every batch. Its file is kept: a failure keeps media rather than retrying a delete forever.
"""
import logging
from datetime import timedelta
from pathlib import Path

from sqlalchemy import Text, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.orm import aliased

from apps.contracts import models as C
from .event_messages import render
from .models import Event, Organization, Run, now
from .runs import TERMINAL
from .sim_history import HISTORY_DEVICE, HISTORY_DIR

log = logging.getLogger(__name__)
CODE = 'CLIP_EXPIRED'
REFUSED = 'CLIP_EXPIRE_REFUSED'
SWEEP_INTERVAL_S = 600
BATCH = 50
# Off: expiry hides clips, files stay (B5 12/02). True restores the real delete below.
DELETE_FILES = False
last_sweep_at = None  # set by every sweep call; GET /org/clip-storage derives the next one


def clip_id(event):
    return event.data['joint_log']['video']['id']


def scene_mark():
    """Media from the mark endpoint itself. A robot report cannot set the rendered code."""
    return ((Event.code == 'RECORD_MARKED') & Event.message_code.is_not_distinct_from('RECORD_MARKED')
            & Event.user_id.is_not(None) & Event.data['mark_source']['event_id'].as_string().is_not(None))


def markers(org_id, code=CODE):
    """Server-written expiry markers of one org (agent events cannot forge message_code)."""
    mark = aliased(Event)
    return mark, select(mark).where(mark.org_id == org_id, mark.code == code, mark.message_code == code,
                                    mark.user_id.is_(None))


def marked(org_id, code=CODE):
    """EXISTS: the outer Event's video id is listed by a marker of this code (jsonb array @> jsonb string)."""
    mark, query = markers(org_id, code)
    return query.where(mark.robot_id == Event.robot_id, mark.data['clip_ids'].contains(
        Event.data['joint_log']['video']['id'])).exists()


def expired_ids(db, org_id, robot_id, ids):
    ids = [str(i) for i in ids]
    if not ids:
        return set()
    mark, query = markers(org_id)
    rows = db.scalars(query.where(mark.robot_id == robot_id, mark.data['clip_ids'].has_any(array(ids, type_=Text))))
    return {i for row in rows for i in row.data.get('clip_ids', []) if i in ids}


def due(db, org_id, cutoff, limit):
    video = Event.data['joint_log']['video']['id'].as_string()
    runs = select(Run.id).where(Run.org_id == org_id, Run.simulation.is_(True), Run.device_id == HISTORY_DEVICE,
                                Run.status.in_(TERMINAL))
    return db.scalars(select(Event)
        .where(Event.org_id == org_id, Event.run_id.in_(runs) | scene_mark(), video.is_not(None),
               Event.at < cutoff, ~marked(org_id), ~marked(org_id, REFUSED))
        .order_by(Event.at, Event.id).limit(limit)).all()


def remove(root, event):
    """Delete this clip's video: CODE when it is gone (or was already), else the refusal reason."""
    try:
        allowed = root / HISTORY_DIR / str(event.robot_id)
        candidate = (root / event.data['joint_log']['path']).with_suffix('.mp4')
        path = candidate.resolve()
        if candidate.is_symlink() or not path.is_relative_to(allowed):
            log.warning('Clip expiry refused a path outside the robot history: event=%s', event.id)
            return 'OUTSIDE'
        path.unlink(missing_ok=True)
        poster = candidate.with_suffix('.jpg')  # the list thumbnail goes with its video
        if not poster.is_symlink():
            poster.unlink(missing_ok=True)
        return CODE
    except (OSError, KeyError, TypeError, ValueError):
        log.warning('Clip expiry failed, kept and not retried: event=%s', event.id)  # no raw paths or text
        return 'ERROR'


def retention_days(db, org_id):
    """The org's clip_retention_days, or the OrgSettings default (30) when it was never saved."""
    return C.OrgSettings.from_stored(db.get(Organization, org_id).settings or {}).clip_retention_days


def sweep(factory, root, org_id, *, at=None, limit=BATCH):
    """Expire at most `limit` due clips of one org. Returns how many were expired in this call."""
    global last_sweep_at
    root = Path(root).resolve()
    last_sweep_at = at or now()
    with factory() as db:
        days = retention_days(db, org_id)
        rows = due(db, org_id, (at or now()) - timedelta(days=days), limit)
        done = {}
        for row in rows:
            # file first: a lost marker is retried, the file is already missing then
            outcome = remove(root, row) if DELETE_FILES else CODE
            done.setdefault((outcome, row.robot_id), []).append(row)
        for (outcome, robot_id), items in done.items():
            code = CODE if outcome == CODE else REFUSED
            db.add(render(db, Event(org_id=org_id, robot_id=robot_id, category='RUN', code=code,
                severity='INFO' if code == CODE else 'WARN',
                data={'clip_ids': [clip_id(r) for r in items], 'event_ids': [str(r.id) for r in items],
                      'count': len(items), 'retention_days': days,
                      **({} if code == CODE else {'reason': outcome})})))
        db.commit()
        return sum(len(items) for (outcome, _), items in done.items() if outcome == CODE)
