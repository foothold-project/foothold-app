"""Stage scoped MuJoCo corridors from the eight reviewed UI1 approved map routes."""
import argparse
import base64
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
import json
import math
import os
from pathlib import Path
import secrets
import struct
import zlib
from uuid import UUID

from sqlalchemy import create_engine, func, or_, select
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server.models import Building, Floor, MapVersion, Organization, Robot, Site, Upload, User, now
from apps.server.fh_server.sim_maps import identifier
from apps.server.fh_server.ui1_factory import APPROVED_SHA
from apps.server.tools import s30_dayframe as F
from apps.server.tools import sim_daily_history as D
from apps.server.tools import sim_history as S
from apps.server.tools import sim_history_batch as B

# Source hashes and approved approach segments from the UI1 map import.
FACTORY_YARD = 's30_factory_yard/f1'
MAPS = (
    ('factory-yard', '큰 공장 · 1층 마당과 배관', APPROVED_SHA.hex(),
     (350., -284.5), (364.2857, -284.5), 3., ('사람 감지', '지게차 통행', '교대 작업'), 9),
    ('factory-inside', '큰 공장 · 2층 공정동 안', '84736a23805274cf81ce774186c5fccb17445084cdc3bda07e89dbf675ec076c',
     (4.75, -86.), (12., -86.), 2., ('교대 인수', '출입구 작업자', '운반차 통행'), 3),
    ('factory-roof', '큰 공장 · 지붕 배관층', '942451a704643ef87f410cbdc45edef230a2d1d5b90e5be8f6a21db510949692',
     (12., -101.), (18., -101.), 1.8, ('강풍 작업 중지', '배관 정비 구간', '교대 작업'), 2),
    ('tunnel-a', '지하 공동구 · 구간 A', 'e1d66e96eb2c42a54e9d076ce68b96a30bd30f3d63b2d809ea595b9508e28096',
     (10.828, 13.006), (24.83, 13.786), .85, ('좁은 통로 양보', '조명 저하', '통신 끊김', '침수 확인', '가스 경보', '온도 상승'), 3),
    ('tunnel-b', '지하 공동구 · 구간 B', 'd13214c777b1eeabac7bd555ac07f46755a4c8be7e67d9cd17d553e6cda27e57',
     (18.66, 16.891), (24.403, 18.746), .9, ('통신 끊김', '방화문 통제', '침수 확인', '가스 경보', '조명 저하', '온도 상승'), 3),
    ('overseas-ground', '해외 플랜트 · 1층 공정 구역', 'f03a772d85c4c44770e36f6e51ceadf62f897af3b197cbdb9767a2ccd6c1064c',
     (340., -720.), (375., -720.), 3.5, ('외곽 차량 통행', '서문 정차', '고온 작업'), 3),
    ('overseas-pipes', '해외 플랜트 · 배관 층', '5eabb4ba5be8c4b5ac69d208705a6defef71fcddbabad6e3165131aa4d942186',
     (323.75, -62.82), (325., -62.82), .9, ('계단 쉼판 양보', '상부 작업 허가', '조명 저하'), 2),
    ('arena', '장애물 경기장', '1f97d84a158c375e417574569c6802f14faa772c4c935ed157c3388eb1e006d9',
     (63.5, -83.), (68., -83.), 2.2, ('장애물 진입 중지', '발판 재점검', '출발 구간 통제'), 2),
)

S8_HISTORY_MAP = {
    'K-02': FACTORY_YARD, 'K-03': FACTORY_YARD, 'K-05': FACTORY_YARD,
    'K-04': 's30_tunnel_a/f1', 'K-06': FACTORY_YARD,
    'K-08': FACTORY_YARD, 'K-07': 's30_arena/f1',
}


def fleet_history_links(path):
    rows = json.loads(path.read_text())
    ids = {UUID(row['robot_id']) for row in rows}
    by_name = {row['name']: UUID(row['robot_id']) for row in rows if row['name'] in S8_HISTORY_MAP}
    if set(by_name) != set(S8_HISTORY_MAP) or len(set(by_name.values())) != len(S8_HISTORY_MAP):
        raise B.BatchError('the fleet registry must contain unique UUIDs for K-02 through K-08')
    return {robot: S8_HISTORY_MAP[name] for name, robot in by_name.items()}, ids - set(by_name.values())


def validate_fleet_roster(rosters, links, excluded, *, s8_only=False):
    by_robot = {robot: world for world, ids in rosters.items() for robot in ids}
    if len(by_robot) != sum(map(len, rosters.values())) or set(by_robot) & excluded:
        raise B.BatchError('each rehearsal robot must appear once, excluding off-screen fleet members')
    if s8_only and (set(by_robot) != set(links) or set(rosters) != set(links.values())):
        raise B.BatchError('the S8-only roster must contain exactly the seven visible simulators')
    if any(by_robot.get(robot) != world for robot, world in links.items()):
        raise B.BatchError('the roster must keep the seven S8 simulation UUIDs on their assigned history maps')


def validate_roster_owners(db, org, roster, *, s8_only=False, auxiliary_only=False):
    """Check ownership in the registry before creating the rehearsal maps."""
    robot_ids = list(dict.fromkeys(robot for members in roster.values() for robot in members))
    query = (select(Robot.id, Robot.owner_user_id)
        .join(User, (User.id == Robot.owner_user_id) & (User.org_id == Robot.org_id))
        .where(Robot.id.in_(robot_ids), Robot.org_id == org, Robot.simulation.is_(True),
               or_(Robot.archived_at.is_(None), Robot.history_only.is_(True)),
               User.archived_at.is_(None), User.locked.is_(False)))
    if auxiliary_only:
        query = query.where(Robot.history_only.is_(True))
    owners = dict(db.execute(query).all())
    if len(owners) != len(robot_ids):
        raise B.BatchError('rehearsal robots must be active simulators with active owners in the organization')
    for world, members in roster.items():
        if (not s8_only and world.startswith(('s30_tunnel_', 's30_overseas_'))
                and len({owners[robot] for robot in members}) != 2):
            raise B.BatchError(f'{world}: assign this rehearsal area to two distinct operators')


def lock_rehearsal_registry(db, org):
    site_id = identifier(org, 's30/ui1')
    db.execute(select(func.pg_advisory_xact_lock(int.from_bytes(site_id.bytes[:8], 'big', signed=True))))
    return site_id


def provision_history_robots(db, org, roster, manifest):
    """Create or verify only the auxiliary records named in the reviewed roster."""
    from apps.server.fh_server.demo_org import COMPANY
    from apps.server.fh_server.org_roster_0052 import DIRECTOR, REHEARSAL, WORLD_SITE

    requested = {world: [UUID(row['id']) for row in rows] for world, rows in manifest.items()}
    if requested != roster:
        raise B.BatchError('the history robot manifest does not match the roster')
    names = [row['name'] for rows in manifest.values() for row in rows]
    if len(set(names)) != len(names):
        raise B.BatchError('history robot names must be unique in the roster')
    lock_rehearsal_registry(db, org)
    organization = db.get(Organization, org)
    scoped_org = organization is not None and organization.name == COMPANY and db.scalar(select(User.id).where(
        User.org_id == org, User.role == 'ORG_ADMIN', User.display_name == DIRECTOR,
        User.archived_at.is_(None)).limit(1)) is not None
    for world, rows in manifest.items():
        labels = dict(REHEARSAL.get(world, ())) if scoped_org else {}
        for row in rows:
            robot_id = UUID(row['id'])
            name = row['name'].strip()
            if (not name or name != row['name'] or len(name) > 64 or name == 'Go2 X'
                    or D.is_live_demo(robot_id, name, set())):
                raise B.BatchError('the history robot manifest contains an invalid robot name')
            display = f'운영자 {labels[name]}' if name in labels else row['owner']
            owners = db.scalars(select(User.id).where(User.org_id == org, User.display_name == display,
                User.archived_at.is_(None), User.locked.is_(False))).all()
            if len(owners) != 1:
                raise B.BatchError(f'{name}: expected exactly one active owner in the organization')
            robot = db.get(Robot, robot_id)
            if robot is None:
                if db.scalar(select(Robot.id).where(Robot.org_id == org, Robot.name == name,
                        or_(Robot.archived_at.is_(None), Robot.history_only.is_(True))).limit(1)):
                    raise B.BatchError(f'{name}: an existing robot already uses this name')
                db.add(Robot(id=robot_id, org_id=org, name=name, model='unitree_go2',
                    simulation=True, history_only=True, archived_at=now(), owner_user_id=owners[0],
                    lease_site=WORLD_SITE.get(world) if name in labels else None,
                    agent_token_hash=hashlib.sha256(secrets.token_bytes(32)).digest()))
            elif (robot.org_id != org or not robot.history_only or robot.name != name
                    or robot.owner_user_id != owners[0]):
                raise B.BatchError(f'{name}: the existing robot does not match the history manifest')


def grayscale_png(width, height, pixels):
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
    rows = b''.join(b'\0' + pixels[i:i+width] for i in range(0, len(pixels), width))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 0, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def segment_distance(x, y, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = min(1., max(0., ((x-a[0])*dx + (y-a[1])*dy) / (dx*dx + dy*dy)))
    return math.hypot(x - (a[0]+dx*t), y - (a[1]+dy*t))


def corridor(assets, world, a, target, half_width):
    length = math.dist(a, target)
    travel = min(length, 4.)
    b = tuple(x+(y-x)*travel/length for x,y in zip(a, target))
    angle = math.atan2(b[1]-a[1], b[0]-a[0])
    padding, res = half_width + 1.2, .10
    ox, oy = (round(min(x,y)-padding, 3) for x,y in zip(a,b))
    w, h = (math.ceil((max(x,y)-o+padding)/res) for x,y,o in zip(a,b,(ox,oy)))
    pixels = bytes(254 if segment_distance(ox+(c+.5)*res, oy+(h-r-.5)*res, a,b) < half_width + .25 else 0
                   for r in range(h) for c in range(w))
    map_id = S.mujoco_map(world)
    directory = assets / map_id
    directory.mkdir(parents=True, exist_ok=True)
    cx, cy = ((x+y)/2 for x,y in zip(a,b))
    side = (-math.sin(angle), math.cos(angle))
    walls = []
    for sign in (-1, 1):
        x, y = cx+side[0]*half_width*sign, cy+side[1]*half_width*sign
        walls.append(f'<geom group="1" type="box" pos="{x} {y} .55" size="{travel/2+.55} .08 .55" euler="0 0 {angle}" rgba=".28 .37 .43 1"/>')
    (directory / f'{map_id}.xml').write_text(
        f'<mujoco><compiler angle="radian"/><worldbody><geom group="1" type="plane" pos="{cx} {cy} 0" size="0 0 .1" rgba=".35 .44 .49 1"/>'
        + ''.join(walls) + '</worldbody></mujoco>')
    B.replace_json(directory/'map.json', dict(origin=[ox,oy,0.], res=res, w=w, h=h, floor_z=0.,
        spawn_xyyaw=[*a, angle], px=base64.b64encode(pixels).decode()))
    return grayscale_png(w,h,pixels), (ox,oy,0.), res, w,h,b,pixels


def stage(db, source_org, target_org, actor, source_files, files, assets, *, worlds=None):
    """Add simulation corridors without altering the approved source floors."""
    assets.mkdir(exist_ok=True, parents=True, mode=0o700)
    site_id = lock_rehearsal_registry(db, target_org)
    site = db.get(Site, site_id)
    if site is None:
        db.add(Site(id=site_id, org_id=target_org, name='UI1 승인 지도 · 모의 예행', purpose='SIM'))
        db.flush()
    elif site.org_id != target_org or site.archived_at or site.purpose != 'SIM':
        raise B.BatchError('the existing rehearsal site cannot be reused')
    entries = {}
    for key, name, checksum, origin, target, width, conditions, count in MAPS:
        world = 's30_' + key.replace('-', '_')
        world_key = world + '/f1'
        if worlds is not None and world_key not in worlds:
            continue
        source = db.scalar(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
            .where(MapVersion.org_id == source_org, MapVersion.status == 'APPROVED',
                   MapVersion.image_sha256 == bytes.fromhex(checksum), Floor.archived_at.is_(None)))
        if source is None or (source.origin_yaw != 0 or hashlib.sha256(
                (source_files / source.image_path).read_bytes()).hexdigest() != checksum):
            raise B.BatchError(f'{name}: UI1 approved source bytes or coordinates changed')
        for x, y in (origin, target):
            if not (source.origin_x <= x <= source.origin_x + source.width*source.resolution
                    and source.origin_y <= y <= source.origin_y + source.height*source.resolution):
                raise B.BatchError(f'{name}: published route is outside the approved map')
        raw, xy, res, w, h, endpoint, cells = corridor(assets, world, origin, target, width)
        pixel_sha = hashlib.sha256(raw).digest()
        bld, floor_id = identifier(target_org, 'world/'+world), identifier(target_org, 'world/'+world+'/f1')
        relative = f'maps/s30/{S.mujoco_map(world)}-{pixel_sha.hex()[:12]}.png'
        path = files / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.is_file() and hashlib.sha256(path.read_bytes()).digest() != pixel_sha:
            raise B.BatchError(f'{name}: existing rehearsal image differs from approved corridor')
        if not path.is_file():
            pending = path.with_suffix('.partial')
            pending.write_bytes(raw)
            pending.replace(path)
        source_map = dict(map_version_id=str(source.id), sha256=checksum, name=name, geometry='approved_waypoint_corridor')
        proof = dict(world_id=world, ros_floor_id='f1', source='SIMULATION', sha256=pixel_sha.hex(),
                     source_pgm_sha256=hashlib.sha256(f'P5\n{w} {h}\n255\n'.encode()+cells).hexdigest())
        metadata = dict(origin=list(xy), resolution=res, connected_gt=proof, source_map=source_map)
        building, floor = db.get(Building, bld), db.get(Floor, floor_id)
        if building is None and floor is None:
            db.add(Building(id=bld, org_id=target_org, site_id=site_id, name=name, sim_world_id=world))
            db.flush()
            floor = Floor(id=floor_id, org_id=target_org, building_id=bld, name=name, level=1,
                          provenance='SIMULATION', sim_floor_id='f1', floor_z=0.)
            db.add(floor)
            db.flush()
            upload = Upload(org_id=target_org, provenance='SIMULATION', image_path=relative, image_sha256=pixel_sha,
                png_sha256=pixel_sha, size_bytes=len(raw), width=w, height=h, created_by=actor,
                metadata_json=metadata)
            db.add(upload)
            db.flush()
            version = MapVersion(org_id=target_org, floor_id=floor.id, number=1, upload_id=upload.id, status='APPROVED',
                provenance='SIMULATION', source='IMPORT', image_path=relative, image_sha256=pixel_sha, width=w, height=h,
                resolution=res, origin_x=xy[0], origin_y=xy[1], origin_yaw=0., created_by=actor,
                reason='UI1 승인 원본의 지점 경로를 사용한 2.5D 모의 예행',
                features=dict(zones=[], waypoints=[], connectors=[], edits=[]))
            db.add(version)
            db.flush()
            floor.approved_version_id = version.id
        else:
            version = db.get(MapVersion, floor.approved_version_id) if floor and floor.approved_version_id else None
            upload = db.get(Upload, version.upload_id) if version else None
            if (building is None or floor is None or building.org_id != target_org or building.site_id != site_id
                    or building.sim_world_id != world or building.archived_at or floor.archived_at
                    or floor.org_id != target_org or floor.building_id != bld or floor.sim_floor_id != 'f1'
                    or floor.floor_z != 0 or version is None or version.floor_id != floor.id
                    or version.status != 'APPROVED' or version.image_sha256 != pixel_sha or version.image_path != relative
                    or upload is None or upload.metadata_json != metadata):
                raise B.BatchError(f'{name}: existing rehearsal map differs from the approved corridor')
        entries[world_key] = dict(name=name, world_id=world, floor_id='f1', floor_z=0., endpoints=[origin,endpoint],
                                  conditions=conditions, source_map=source_map, source_floor_id=str(source.floor_id),
                                  simulation_map_version_id=str(version.id), count=count)
    B.replace_json(assets/'maps.json', [dict(id=S.mujoco_map(e['world_id']), name=e['name']) for e in entries.values()])
    return entries


def select_clips(specs, episodes):
    eligible = defaultdict(list)
    for index, (spec, episode) in enumerate(zip(specs, episodes, strict=True)):
        priority = 0 if spec['condition'] else 1 if spec['drill'] == 'opposing' else 2 if spec['drill'] == 'battery' else 3
        for key, _ in D.H.clip_marks(episode):
            eligible[spec['robot']].append((priority, index, key))
    keep = {min(candidates)[1:3] for candidates in eligible.values()}
    if len(keep) != len({spec['robot'] for spec in specs}):
        raise B.BatchError('each rehearsal robot requires at least one measured incident')
    for index, episode in enumerate(episodes):
        episode['clip_keys'] = [key for i, key in keep if i == index]
        marks = [stamp for _, stamp in D.H.clip_marks(episode)]
        episode['frames']['items'] = S.clip_frames(episode['frames']['items'], marks)


def rehearse(factory, org, files, output, profiles, rosters, excluded, *, seed, end_day, jobs=16,
             fleet_links=None, frame=None, ids=None):
    """frame/ids: a s30_dayframe frame and robot name -> UUID; the frame then sets every run of each world."""
    if fleet_links is not None and frame is None:
        validate_fleet_roster(rosters, fleet_links, excluded)
    if set(profiles) != set(rosters):
        raise B.BatchError('each roster floor must have a verified UI1 map')
    approved = {'s30_' + key.replace('-', '_') + '/f1': checksum for key, _, checksum, *_ in MAPS}
    tasks = []
    groups = []
    for world, entry in profiles.items():
        if (not entry or world not in approved
                or entry.get('source_map', {}).get('sha256') != approved[world]):
            raise B.BatchError(f'{world}: a verified UI1 source map is required')
        batch = world.replace('/', '-')
        specs, grid, thresholds = D.prepare_plan(factory, org, files, rosters[world], batch, seed, end_day,
            world_key=world, overlay=entry, excluded=excluded, full_roster=True, retain_names=True,
            dates=F.calendar(frame, world, ids) if frame else None)
        groups.append((world, batch, specs))
        tasks.extend((spec, grid, thresholds) for spec in specs)
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        results = iter(pool.map(lambda args: D.measure(*args), tasks))
        reviewed = []
        for world, batch, specs in groups:
            episodes = [next(results) for _ in specs]
            pairs = [(spec, episode) for spec, episode in zip(specs, episodes) if spec['drill'] == 'opposing']
            if pairs:
                (a, left), (b, right) = pairs
                D.record_conflict(left, right, a, b)
            select_clips(specs, episodes)
            reviewed.append((world,batch,specs,episodes))
            print('MEASURED', world, len(episodes), flush=True)
    for world, batch, specs, episodes in reviewed:
        for episode in episodes:
            episode['videos'] = S.episode_videos(episode, output/'videos', render=True)
        reports = D.write_all(factory, org, files, batch, specs, episodes, output/'videos')
        refused = [row for row in reports if row['status'] not in ('WRITTEN', 'EXISTS')]
        if len(reports) != (len(specs) if frame else D.DAYS * len(rosters[world])) or refused:
            raise B.BatchError(f'{world}: rehearsal storage rejected a run: {refused[:3]}')
        B.replace_json(output/f'{batch}.json', D.summary(specs, episodes, reports))
        print('STORED', world, len(reports), sum(len(episode['videos']) for episode in episodes), flush=True)


def frame_robot_ids(org, frame):
    """Active simulation robots of the organization named in the frame, by name."""
    names = sorted({run['robot'] for run in frame['runs']})
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    try:
        with sessionmaker(engine)() as db:
            rows = db.execute(select(Robot.name, Robot.id).where(Robot.org_id == org, Robot.name.in_(names),
                Robot.simulation.is_(True), Robot.archived_at.is_(None))).all()
    finally:
        engine.dispose()
    ids = dict(rows)
    if len(rows) != len(names) or set(ids) != set(names):
        raise B.BatchError(f'day frame robots are not unique active simulators: {sorted(set(names) - set(ids))}')
    return ids


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-org', required=True, type=UUID)
    parser.add_argument('--org', required=True, type=UUID)
    parser.add_argument('--actor', required=True, type=UUID, help='active admin in the rehearsal organization')
    parser.add_argument('--approved-files', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    team = parser.add_mutually_exclusive_group(required=True)
    team.add_argument('--roster', type=Path, help='JSON mapping world/floor to distinct simulation robot UUIDs')
    team.add_argument('--day-frame', type=Path, help='s30_dayframe JSON: robots by name, runs and times per world')
    parser.add_argument('--fleet', '--exclude-fleet', dest='fleet', required=True, type=Path,
                        help='S8 fleet8.json, used to pin the seven real registry UUIDs for simulation history')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--s8-only', action='store_true', help='backfill only the seven existing S8 simulators')
    mode.add_argument('--auxiliary-only', action='store_true', help='backfill only the 20 history-only simulators')
    parser.add_argument('--provision-history', type=Path,
                        help='with --auxiliary-only, create missing history-only robots from the reviewed manifest')
    parser.add_argument('--end-date', required=True, type=date.fromisoformat)
    parser.add_argument('--seed', required=True, type=int)
    parser.add_argument('--jobs', type=int, default=16, choices=range(1, 17))
    args = parser.parse_args(argv)
    if args.source_org != args.org or args.end_date >= now().astimezone(D.H.ZONE).date():
        parser.error('use the organization that owns the S8 robot UUIDs and an approved historical end date')
    counts = {'s30_' + entry[0].replace('-', '_') + '/f1': entry[-1] for entry in MAPS}
    links, excluded = fleet_history_links(args.fleet)
    frame = ids = None
    if args.day_frame:
        if args.s8_only or args.auxiliary_only:
            parser.error('--day-frame sets its own roster; do not combine it with --s8-only or --auxiliary-only')
        frame = F.load(args.day_frame)
        if frame['end_day'] != str(args.end_date) or frame['seed'] != args.seed:
            parser.error('--end-date and --seed must match the day frame')
        ids = frame_robot_ids(args.org, frame)
        roster = {world: [ids[name] for name in F.robots_for(frame, world)]
                  for world in sorted({run['world'] for run in frame['runs']})}
        links = {}  # the frame's crews replace the S8 history pins
    else:
        roster = {key: [UUID(value) for value in ids] for key, ids in json.loads(args.roster.read_text()).items()}
    if args.provision_history and not args.auxiliary_only:
        parser.error('--provision-history requires --auxiliary-only')
    if args.auxiliary_only:
        excluded |= set(links)
        counts = Counter(counts) - Counter(links.values())
        links = {}
    if frame:  # a frame crew robot may cover two maps of its crew (s30_dayframe.assign_maps)
        if {robot for members in roster.values() for robot in members} & excluded:
            parser.error('the day frame uses an off-screen fleet member')
    else:
        validate_fleet_roster(roster, links, excluded, s8_only=args.s8_only)
    if not frame and not args.s8_only and {key: len(ids) for key, ids in roster.items()} != counts:
        parser.error('roster must contain the required number of simulation robots per map')
    args.out.mkdir(mode=0o700, exist_ok=True, parents=True)
    files, assets = Path(os.environ['FH_FILES_ROOT']), args.out / 'assets'
    os.environ['FH_SIM_MAPS_DIR'] = str(assets)
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    try:
        factory = sessionmaker(engine)
        B.backup(engine, args.out)
        with factory.begin() as db:
            actor = db.get(User, args.actor)
            if (actor is None or actor.org_id != args.org or actor.role != 'ORG_ADMIN'
                    or actor.locked or actor.archived_at is not None):
                raise B.BatchError('rehearsal administrator is not active')
            if args.provision_history:
                provision_history_robots(db, args.org, roster, json.loads(args.provision_history.read_text()))
            validate_roster_owners(db, args.org, roster, s8_only=args.s8_only, auxiliary_only=args.auxiliary_only)
            profiles = stage(db, args.source_org, args.org, args.actor,
                             args.approved_files, files, assets, worlds=roster)
        B.replace_json(args.out/'source-maps.json', profiles)
        rehearse(factory, args.org, files, args.out, profiles, roster, excluded, seed=args.seed,
                 end_day=args.end_date, jobs=args.jobs, fleet_links=links, frame=frame, ids=ids)
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
