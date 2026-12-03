"""Dry-run approval, a pre-write PostgreSQL dump, and scoped undo for S4."""
from datetime import datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from uuid import UUID

from psycopg.conninfo import make_conninfo
from sqlalchemy import create_engine, delete, select, text

from apps.server.fh_server import sim_history as H
from apps.server.fh_server.models import Event, Run, RunReport, RunStep


class BatchError(ValueError):
    pass


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def replace_json(path, value):
    pending = path.with_suffix('.tmp')
    pending.write_text(json.dumps(value, ensure_ascii=False, indent=1, default=str))
    pending.replace(path)


def identity(engine):
    args, opts = engine.dialect.create_connect_args(engine.url)
    # Refuse indirections whose identity could change between plan and apply.
    if args or 'service' in opts:
        raise BatchError('use an explicit PostgreSQL database URL')
    with engine.connect() as conn:
        name, oid, server, port = conn.execute(text(
            'SELECT datname, oid, inet_server_addr()::text, inet_server_port() '
            'FROM pg_database WHERE datname = current_database()')).one()
    return digest([name, oid, server, port, opts.get('host'), opts.get('hostaddr'), opts.get('port')])


def read_review(out, target):
    review_path = out / 'review.json'
    if not review_path.is_file():
        raise BatchError('run --dry-run and review manifest.json first')
    review = json.loads(review_path.read_text())
    if review['target'] != target:
        raise BatchError('dry run belongs to a different database, organization or files root')
    return review


def backup(engine, out):
    dump = out / 'before-apply.pgdump'
    if dump.is_file():
        with dump.open('rb') as stream:
            if stream.read(5) != b'PGDMP':
                raise BatchError('existing database backup has an invalid header')
        return
    backup_url = os.environ.get('FH_MIGRATE_DATABASE_URL')
    owner = create_engine(backup_url) if backup_url else engine
    try:
        if owner is not engine and identity(owner) != identity(engine):
            raise BatchError('backup URL must target the reviewed database')
        opts = owner.url.translate_connect_args(username='user', database='dbname') | dict(owner.url.query)
        password = opts.pop('password', None)
        env = os.environ.copy()
        if password is not None:
            env['PGPASSWORD'] = password
        pending = dump.with_suffix('.partial')
        try:
            fd = os.open(pending, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, 'wb') as stream:
                subprocess.run([os.environ.get('FH_PG_DUMP', 'pg_dump'), '--format=custom', '--no-password',
                                '--dbname', make_conninfo(**opts)], env=env, stdout=stream,
                               stderr=subprocess.DEVNULL, check=True)
                stream.flush()
                os.fsync(stream.fileno())
            with pending.open('rb') as stream:
                if stream.read(5) != b'PGDMP':
                    raise BatchError('pg_dump did not produce a custom backup')
            pending.replace(dump)
        except (OSError, subprocess.CalledProcessError) as exc:
            raise BatchError('pg_dump failed; check the executable and database backup privileges') from exc
        finally:
            pending.unlink(missing_ok=True)
    finally:
        if owner is not engine:
            owner.dispose()


def rollback(factory, org_id, files_root, batch, review, out):
    """Remove only the reviewed batch. A retry can finish cleaning its files."""
    if not (out / 'before-apply.pgdump').is_file():
        raise BatchError('no backup for an applied batch')
    root = (Path(files_root) / H.HISTORY_DIR).resolve()
    if root != Path(files_root).resolve() / H.HISTORY_DIR:
        raise BatchError('history directory must be inside the files root')
    removed = 0
    entries = [(UUID(robot), *H.history_identity(batch, robot, datetime.fromisoformat(start))[1:])
               for robot, start in review['runs']]
    for robot_id, _, _ in entries:
        if (root / str(robot_id)).is_symlink():
            raise BatchError('history robot directory must not be a symbolic link')
    with factory.begin() as db:
        for robot_id, run_id, instance in entries:
            run = db.get(Run, run_id, with_for_update=True)
            if run is None:
                continue
            if ((run.org_id, run.robot_id, run.agent_instance_id, run.device_id)
                    != (org_id, robot_id, instance, H.HISTORY_DEVICE)
                    or not run.simulation or run.status not in ('COMPLETED', 'FAILED')):
                raise BatchError('a planned run has different provenance; rollback stopped')
            events = db.scalars(select(Event).where(Event.org_id == org_id, Event.run_id == run_id)).all()
            terminal = [event for event in events if event.code in ('RUN_COMPLETED', 'RUN_FAILED')]
            if (len(terminal) != 1 or (terminal[0].data or {}).get('sim_history', {}).get('batch') != batch
                    or any(event.robot_id != robot_id or not run.started_at <= event.at <= run.ended_at
                           for event in events)):
                raise BatchError('a planned run has unexpected events; rollback stopped')
            db.execute(delete(Event).where(Event.org_id == org_id, Event.run_id == run_id))
            db.execute(delete(RunStep).where(RunStep.org_id == org_id, RunStep.run_id == run_id))
            db.execute(delete(RunReport).where(RunReport.org_id == org_id, RunReport.robot_id == robot_id,
                                               RunReport.agent_instance_id == instance))
            db.delete(run)
            removed += 1
    for robot_id, run_id, _ in entries:
        for path in (root / str(robot_id)).glob(f'{run_id}-*'):
            if path.suffix in ('.json', '.mp4', '.jpg'):
                path.unlink(missing_ok=True)
    return removed
